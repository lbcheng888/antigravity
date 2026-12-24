package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

var (
	ErrTrajectoryNotFound = errors.New("trajectory not found")
	ErrInvalidArgument    = errors.New("invalid argument")
)

const maxStoredEvents = 200

type UserSettings struct {
	ThemePreference        string         `json:"themePreference,omitempty"`
	OpenMostRecentChat     bool           `json:"openMostRecentChatConversation,omitempty"`
	LastSelectedModelName  string         `json:"lastSelectedModelName,omitempty"`
	CascadeAllowedCommands []string       `json:"cascadeAllowedCommands,omitempty"`
	CascadeDeniedCommands  []string       `json:"cascadeDeniedCommands,omitempty"`
	DisableTelemetry       bool           `json:"disableTelemetry,omitempty"`
	Locale                 string         `json:"locale,omitempty"`
	Extra                  map[string]any `json:"-"`
	raw                    map[string]any
}

type WorkingDirectoryInfo struct {
	AbsoluteURI  string `json:"absoluteUri"`
	RelativePath string `json:"relativePath"`
	Status       string `json:"status"`
	Error        string `json:"error,omitempty"`
}

type WorkspaceInfo struct {
	WorkspaceURI string `json:"workspaceUri"`
	GitRootURI   string `json:"gitRootUri,omitempty"`
}

type StepMetadata struct {
	CreatedAt            string `json:"createdAt"`
	ViewableAt           string `json:"viewableAt,omitempty"`
	FinishedGeneratingAt string `json:"finishedGeneratingAt,omitempty"`
}

type TextOrScopeItem struct {
	Text string `json:"text,omitempty"`
}

type CortexStepUserInput struct {
	Items        []TextOrScopeItem `json:"items,omitempty"`
	UserResponse string            `json:"userResponse,omitempty"`
}

type CortexStepPlannerResponse struct {
	Response string `json:"response"`
	Thinking string `json:"thinking,omitempty"`
}

type TrajectoryStep struct {
	Type            string                     `json:"type"`
	Status          string                     `json:"status"`
	Metadata        StepMetadata               `json:"metadata"`
	UserInput       *CortexStepUserInput       `json:"userInput,omitempty"`
	PlannerResponse *CortexStepPlannerResponse `json:"plannerResponse,omitempty"`
}

type Trajectory struct {
	TrajectoryID   string           `json:"trajectoryId"`
	CascadeID      string           `json:"cascadeId"`
	TrajectoryType string           `json:"trajectoryType"`
	Source         string           `json:"source"`
	Steps          []TrajectoryStep `json:"steps"`
}

type CascadeTrajectorySummary struct {
	Summary           string   `json:"summary"`
	StepCount         uint32   `json:"stepCount"`
	LastModifiedTime  string   `json:"lastModifiedTime"`
	TrajectoryID      string   `json:"trajectoryId"`
	Status            string   `json:"status"`
	CreatedTime       string   `json:"createdTime"`
	LastUserInputTime string   `json:"lastUserInputTime,omitempty"`
	LastUserInputStep *uint32  `json:"lastUserInputStepIndex,omitempty"`
	Source            string   `json:"source"`
	TrajectoryType    string   `json:"trajectoryType"`
	NotFullyIdle      bool     `json:"notFullyIdle"`
	HasActivity       bool     `json:"hasActivity"`
	WorkspaceURIs     []string `json:"-"`
}

type TurnSummary struct {
	StartStepIndex  uint32          `json:"startStepIndex"`
	FirstStep       *TrajectoryStep `json:"firstStep,omitempty"`
	ResponsePreview string          `json:"responsePreview"`
}

type ConversationChapter struct {
	StartStepIndex        int32  `json:"startStepIndex"`
	EndStepIndexExclusive int32  `json:"endStepIndexExclusive"`
	Title                 string `json:"title"`
	GeneratedAt           string `json:"generatedAt"`
}

type StepRange struct {
	StartStepIndex        int32 `json:"startStepIndex"`
	EndStepIndexExclusive int32 `json:"endStepIndexExclusive"`
}

type TrajectoryRecord struct {
	CascadeID     string                   `json:"cascadeId"`
	Summary       CascadeTrajectorySummary `json:"summary"`
	Trajectory    Trajectory               `json:"trajectory"`
	Chapters      []ConversationChapter    `json:"chapters"`
	WorkspaceURIs []string                 `json:"workspaceUris,omitempty"`
	ParentCascade string                   `json:"parentConversationId,omitempty"`
}

type ClientEventRecord struct {
	EventName string            `json:"eventName"`
	Timestamp string            `json:"timestamp"`
	Extra     map[string]string `json:"extra,omitempty"`
	SourceRPC string            `json:"sourceRpc"`
}

type PersistedState struct {
	SchemaVersion int                          `json:"schemaVersion"`
	Version       uint64                       `json:"version"`
	UserSettings  map[string]any               `json:"userSettings"`
	Workspaces    []WorkspaceInfo              `json:"workspaces"`
	Trajectories  map[string]*TrajectoryRecord `json:"trajectories"`
	Events        []ClientEventRecord          `json:"events"`
}

type StoreUpdate struct {
	Version   uint64
	CascadeID string
	Kind      string
}

type Store struct {
	mu          sync.RWMutex
	dataDir     string
	statePath   string
	state       PersistedState
	subMu       sync.Mutex
	nextSubID   uint64
	subscribers map[uint64]chan StoreUpdate
}

func OpenStore(dataDir string) (*Store, error) {
	if dataDir == "" {
		return nil, fmt.Errorf("data dir must not be empty")
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	s := &Store{
		dataDir:     dataDir,
		statePath:   filepath.Join(dataDir, "state.json"),
		subscribers: make(map[uint64]chan StoreUpdate),
	}

	raw, err := os.ReadFile(s.statePath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("read state file: %w", err)
		}
		s.state = seedInitialState(dataDir)
		if err := s.saveLocked(); err != nil {
			return nil, fmt.Errorf("persist seeded state: %w", err)
		}
		return s, nil
	}

	if err := json.Unmarshal(raw, &s.state); err != nil {
		return nil, fmt.Errorf("parse state file %s: %w", s.statePath, err)
	}
	if s.state.UserSettings == nil {
		s.state.UserSettings = defaultUserSettings()
	}
	if s.state.Trajectories == nil {
		s.state.Trajectories = make(map[string]*TrajectoryRecord)
	}
	if len(s.state.Trajectories) == 0 {
		rec := buildSampleTrajectory(dataDir)
		s.state.Trajectories[rec.CascadeID] = rec
		s.state.Version++
		if err := s.saveLocked(); err != nil {
			return nil, fmt.Errorf("persist sample trajectory: %w", err)
		}
	}
	return s, nil
}

func defaultUserSettings() map[string]any {
	return map[string]any{
		"themePreference":                "THEME_PREFERENCE_DARK",
		"openMostRecentChatConversation": true,
		"lastSelectedModelName":          "gemini-2.5-pro",
		"cascadeAllowedCommands":         []string{},
		"cascadeDeniedCommands":          []string{},
		"disableTelemetry":               true,
	}
}

func seedInitialState(dataDir string) PersistedState {
	absDir, err := filepath.Abs(dataDir)
	if err != nil {
		absDir = dataDir
	}
	uri := "file://" + filepath.ToSlash(absDir)
	sample := buildSampleTrajectory(absDir)
	return PersistedState{
		SchemaVersion: 1,
		Version:       1,
		UserSettings:  defaultUserSettings(),
		Workspaces: []WorkspaceInfo{
			{
				WorkspaceURI: uri,
				GitRootURI:   uri,
			},
		},
		Trajectories: map[string]*TrajectoryRecord{
			sample.CascadeID: sample,
		},
		Events: []ClientEventRecord{},
	}
}

func buildSampleTrajectory(absDir string) *TrajectoryRecord {
	const (
		cascadeID    = "00000000-0000-4000-8000-000000000001"
		trajectoryID = "00000000-0000-4000-9000-000000000001"
	)
	base := time.Date(2026, 12, 25, 6, 0, 0, 0, time.UTC)
	ts := func(offsetSec int) string {
		return base.Add(time.Duration(offsetSec) * time.Second).Format(time.RFC3339)
	}
	uri := "file://" + filepath.ToSlash(absDir)
	lastUserStep := uint32(4)

	steps := []TrajectoryStep{
		{
			Type:   "CORTEX_STEP_TYPE_USER_INPUT",
			Status: "CORTEX_STEP_STATUS_DONE",
			Metadata: StepMetadata{
				CreatedAt:  ts(0),
				ViewableAt: ts(0),
			},
			UserInput: &CortexStepUserInput{
				Items:        []TextOrScopeItem{{Text: "How is the standalone Antigravity web host structured?"}},
				UserResponse: "How is the standalone Antigravity web host structured?",
			},
		},
		{
			Type:   "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
			Status: "CORTEX_STEP_STATUS_DONE",
			Metadata: StepMetadata{
				CreatedAt:            ts(2),
				ViewableAt:           ts(2),
				FinishedGeneratingAt: ts(4),
			},
			PlannerResponse: &CortexStepPlannerResponse{
				Thinking: "Outline webhost.go, connect.go, store.go, and rpc_handlers.go responsibilities.",
				Response: "The standalone server splits cleanly into four components: webhost.go serves static assets and injects window.__APP_CONFIG__ into index.html with 12-route SPA fallback; connect.go enforces x-codeium-csrf-token and handles Connect JSON unary and 5-byte envelope streaming; store.go persists trajectories atomically to disk; rpc_handlers.go serves core LanguageServerService RPCs.",
			},
		},
		{
			Type:   "CORTEX_STEP_TYPE_USER_INPUT",
			Status: "CORTEX_STEP_STATUS_DONE",
			Metadata: StepMetadata{
				CreatedAt:  ts(30),
				ViewableAt: ts(30),
			},
			UserInput: &CortexStepUserInput{
				Items:        []TextOrScopeItem{{Text: "Which ConnectRPC headers and framing does the browser client require?"}},
				UserResponse: "Which ConnectRPC headers and framing does the browser client require?",
			},
		},
		{
			Type:   "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
			Status: "CORTEX_STEP_STATUS_DONE",
			Metadata: StepMetadata{
				CreatedAt:            ts(32),
				ViewableAt:           ts(32),
				FinishedGeneratingAt: ts(35),
			},
			PlannerResponse: &CortexStepPlannerResponse{
				Thinking: "Cite x-codeium-csrf-token, Connect-Protocol-Version, and 5-byte envelope framing.",
				Response: "Requests must include x-codeium-csrf-token matching window.__APP_CONFIG__.csrfToken. Unary calls use application/json. Server streams use application/connect+json with 5-byte frames [flags:1][length:4 BE] terminated by a flags=0x02 end-stream trailer frame.",
			},
		},
		{
			Type:   "CORTEX_STEP_TYPE_USER_INPUT",
			Status: "CORTEX_STEP_STATUS_DONE",
			Metadata: StepMetadata{
				CreatedAt:  ts(60),
				ViewableAt: ts(60),
			},
			UserInput: &CortexStepUserInput{
				Items:        []TextOrScopeItem{{Text: "How do Conversation Navigator and Chapters load this trajectory?"}},
				UserResponse: "How do Conversation Navigator and Chapters load this trajectory?",
			},
		},
		{
			Type:   "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
			Status: "CORTEX_STEP_STATUS_DONE",
			Metadata: StepMetadata{
				CreatedAt:            ts(62),
				ViewableAt:           ts(62),
				FinishedGeneratingAt: ts(64),
			},
			PlannerResponse: &CortexStepPlannerResponse{
				Thinking: "Explain GetTrajectoryTurns and GetChapterTitles.",
				Response: "Conversation Navigator calls GetTrajectoryTurns to fetch one TurnSummary per user turn (startStepIndex, firstStep, responsePreview). Conversation Chapters calls GetChapterTitles with step ranges and renders titled chapter dividers for this 3-turn sample conversation.",
			},
		},
	}

	chapters := []ConversationChapter{
		{
			StartStepIndex:        0,
			EndStepIndexExclusive: 2,
			Title:                 "Standalone Server Architecture",
			GeneratedAt:           ts(5),
		},
		{
			StartStepIndex:        2,
			EndStepIndexExclusive: 6,
			Title:                 "ConnectRPC Framing & Navigation",
			GeneratedAt:           ts(65),
		},
	}

	summary := CascadeTrajectorySummary{
		Summary:           "Standalone Server Architecture & ConnectRPC",
		StepCount:         uint32(len(steps)),
		LastModifiedTime:  ts(64),
		TrajectoryID:      trajectoryID,
		Status:            "CASCADE_RUN_STATUS_IDLE",
		CreatedTime:       ts(0),
		LastUserInputTime: ts(60),
		LastUserInputStep: &lastUserStep,
		Source:            "CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT",
		TrajectoryType:    "CORTEX_TRAJECTORY_TYPE_USER_MAINLINE",
		NotFullyIdle:      false,
		HasActivity:       true,
	}

	return &TrajectoryRecord{
		CascadeID: cascadeID,
		Summary:   summary,
		Trajectory: Trajectory{
			TrajectoryID:   trajectoryID,
			CascadeID:      cascadeID,
			TrajectoryType: "CORTEX_TRAJECTORY_TYPE_USER_MAINLINE",
			Source:         "CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT",
			Steps:          steps,
		},
		Chapters:      chapters,
		WorkspaceURIs: []string{uri},
	}
}

func (s *Store) saveLocked() error {
	payload, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal state: %w", err)
	}
	payload = append(payload, '\n')

	tmp, err := os.CreateTemp(s.dataDir, "state-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp state file: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod temp state file: %w", err)
	}
	if _, err := tmp.Write(payload); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp state file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp state file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp state file: %w", err)
	}
	if err := os.Rename(tmpPath, s.statePath); err != nil {
		return fmt.Errorf("rename temp state file: %w", err)
	}
	cleanup = false
	return nil
}

func (s *Store) Subscribe() (uint64, <-chan StoreUpdate) {
	ch := make(chan StoreUpdate, 16)
	s.subMu.Lock()
	s.nextSubID++
	id := s.nextSubID
	s.subscribers[id] = ch
	s.subMu.Unlock()
	return id, ch
}

func (s *Store) Unsubscribe(id uint64) {
	s.subMu.Lock()
	if ch, ok := s.subscribers[id]; ok {
		delete(s.subscribers, id)
		close(ch)
	}
	s.subMu.Unlock()
}

func (s *Store) publish(u StoreUpdate) {
	s.subMu.Lock()
	for _, ch := range s.subscribers {
		select {
		case ch <- u:
		default:
		}
	}
	s.subMu.Unlock()
}

func (s *Store) Version() uint64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.state.Version
}

func (s *Store) GetUserSettings() map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneMap(s.state.UserSettings)
}

func (s *Store) SetUserSettings(patch map[string]any) (map[string]any, error) {
	s.mu.Lock()
	if s.state.UserSettings == nil {
		s.state.UserSettings = make(map[string]any)
	}
	for k, v := range patch {
		s.state.UserSettings[k] = v
	}
	s.state.Version++
	ver := s.state.Version
	snapshot := cloneMap(s.state.UserSettings)
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "settings"})
	return snapshot, nil
}

func (s *Store) GetWorkspaces() []WorkspaceInfo {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]WorkspaceInfo, len(s.state.Workspaces))
	copy(out, s.state.Workspaces)
	return out
}

func (s *Store) GetAllTrajectories(excludeSub bool) map[string]CascadeTrajectorySummary {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]CascadeTrajectorySummary, len(s.state.Trajectories))
	for id, rec := range s.state.Trajectories {
		if excludeSub && rec.ParentCascade != "" {
			continue
		}
		out[id] = rec.Summary
	}
	return out
}

func (s *Store) GetTrajectory(cascadeID string) (*TrajectoryRecord, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok {
		return nil, ErrTrajectoryNotFound
	}
	return cloneTrajectoryRecord(rec), nil
}

func (s *Store) StartCascade(requestedID string, workspaceURIs []string, parentID string) (*TrajectoryRecord, error) {
	s.mu.Lock()
	id := requestedID
	if id == "" {
		var err error
		id, err = randomUUID()
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
	}
	if existing, ok := s.state.Trajectories[id]; ok {
		cp := cloneTrajectoryRecord(existing)
		s.mu.Unlock()
		return cp, nil
	}
	trajID, err := randomUUID()
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	uris := append([]string(nil), workspaceURIs...)
	if len(uris) == 0 && len(s.state.Workspaces) > 0 {
		uris = []string{s.state.Workspaces[0].WorkspaceURI}
	}
	rec := &TrajectoryRecord{
		CascadeID: id,
		Summary: CascadeTrajectorySummary{
			Summary:          "New conversation",
			StepCount:        0,
			LastModifiedTime: now,
			TrajectoryID:     trajID,
			Status:           "CASCADE_RUN_STATUS_IDLE",
			CreatedTime:      now,
			Source:           "CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT",
			TrajectoryType:   "CORTEX_TRAJECTORY_TYPE_USER_MAINLINE",
			NotFullyIdle:     false,
			HasActivity:      false,
		},
		Trajectory: Trajectory{
			TrajectoryID:   trajID,
			CascadeID:      id,
			TrajectoryType: "CORTEX_TRAJECTORY_TYPE_USER_MAINLINE",
			Source:         "CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT",
			Steps:          []TrajectoryStep{},
		},
		Chapters:      []ConversationChapter{},
		WorkspaceURIs: uris,
		ParentCascade: parentID,
	}
	s.state.Trajectories[id] = rec
	s.state.Version++
	ver := s.state.Version
	cp := cloneTrajectoryRecord(rec)
	saveErr := s.saveLocked()
	s.mu.Unlock()
	if saveErr != nil {
		return nil, saveErr
	}
	s.publish(StoreUpdate{Version: ver, CascadeID: id, Kind: "cascade_started"})
	return cp, nil
}

func (s *Store) AppendUserMessage(cascadeID, text string) (*TrajectoryRecord, error) {
	if cascadeID == "" {
		return nil, fmt.Errorf("%w: cascadeId is required", ErrInvalidArgument)
	}
	if text == "" {
		return nil, fmt.Errorf("%w: message text is required", ErrInvalidArgument)
	}

	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok {
		s.mu.Unlock()
		return nil, ErrTrajectoryNotFound
	}
	now := time.Now().UTC().Format(time.RFC3339)
	userIdx := uint32(len(rec.Trajectory.Steps))
	userStep := TrajectoryStep{
		Type:   "CORTEX_STEP_TYPE_USER_INPUT",
		Status: "CORTEX_STEP_STATUS_DONE",
		Metadata: StepMetadata{
			CreatedAt:  now,
			ViewableAt: now,
		},
		UserInput: &CortexStepUserInput{
			Items:        []TextOrScopeItem{{Text: text}},
			UserResponse: text,
		},
	}
	replyText := fmt.Sprintf("Recorded locally by standalone language_server (no remote model backend attached): %q", text)
	assistantStep := TrajectoryStep{
		Type:   "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
		Status: "CORTEX_STEP_STATUS_DONE",
		Metadata: StepMetadata{
			CreatedAt:            now,
			ViewableAt:           now,
			FinishedGeneratingAt: now,
		},
		PlannerResponse: &CortexStepPlannerResponse{
			Response: replyText,
		},
	}
	rec.Trajectory.Steps = append(rec.Trajectory.Steps, userStep, assistantStep)

	if rec.Summary.Summary == "New conversation" || rec.Summary.Summary == "" {
		rec.Summary.Summary = truncate(text, 72)
	}
	rec.Summary.StepCount = uint32(len(rec.Trajectory.Steps))
	rec.Summary.LastModifiedTime = now
	rec.Summary.LastUserInputTime = now
	rec.Summary.LastUserInputStep = &userIdx
	rec.Summary.HasActivity = true
	rec.Summary.Status = "CASCADE_RUN_STATUS_IDLE"

	// Ensure chapter coverage stays synchronized with turns.
	endIdx := int32(len(rec.Trajectory.Steps))
	if len(rec.Chapters) == 0 {
		rec.Chapters = append(rec.Chapters, ConversationChapter{
			StartStepIndex:        0,
			EndStepIndexExclusive: endIdx,
			Title:                 truncate(text, 48),
			GeneratedAt:           now,
		})
	} else {
		last := &rec.Chapters[len(rec.Chapters)-1]
		if endIdx-last.StartStepIndex >= 6 {
			rec.Chapters = append(rec.Chapters, ConversationChapter{
				StartStepIndex:        int32(userIdx),
				EndStepIndexExclusive: endIdx,
				Title:                 truncate(text, 48),
				GeneratedAt:           now,
			})
		} else {
			last.EndStepIndexExclusive = endIdx
		}
	}

	s.state.Version++
	ver := s.state.Version
	cp := cloneTrajectoryRecord(rec)
	saveErr := s.saveLocked()
	s.mu.Unlock()
	if saveErr != nil {
		return nil, saveErr
	}
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "message_appended"})
	return cp, nil
}

func (s *Store) RecordEvents(events []ClientEventRecord) error {
	if len(events) == 0 {
		return nil
	}
	s.mu.Lock()
	s.state.Events = append(s.state.Events, events...)
	if len(s.state.Events) > maxStoredEvents {
		s.state.Events = append([]ClientEventRecord(nil), s.state.Events[len(s.state.Events)-maxStoredEvents:]...)
	}
	err := s.saveLocked()
	s.mu.Unlock()
	return err
}

func (s *Store) EventCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.state.Events)
}

func (s *Store) SortedCascadeIDs() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.state.Trajectories))
	for id := range s.state.Trajectories {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func BuildTurns(rec *TrajectoryRecord, filterIndices []uint32) []TurnSummary {
	filter := make(map[uint32]struct{}, len(filterIndices))
	for _, idx := range filterIndices {
		filter[idx] = struct{}{}
	}
	turns := []TurnSummary{}
	steps := rec.Trajectory.Steps
	for i := 0; i < len(steps); i++ {
		st := steps[i]
		if st.Type != "CORTEX_STEP_TYPE_USER_INPUT" {
			continue
		}
		if len(filter) > 0 {
			if _, ok := filter[uint32(i)]; !ok {
				continue
			}
		}
		preview := ""
		for j := i + 1; j < len(steps); j++ {
			if steps[j].Type == "CORTEX_STEP_TYPE_USER_INPUT" {
				break
			}
			if steps[j].PlannerResponse != nil && steps[j].PlannerResponse.Response != "" {
				preview = truncate(steps[j].PlannerResponse.Response, 140)
				break
			}
		}
		stepCopy := st
		turns = append(turns, TurnSummary{
			StartStepIndex:  uint32(i),
			FirstStep:       &stepCopy,
			ResponsePreview: preview,
		})
	}
	return turns
}

func BuildChapters(rec *TrajectoryRecord, ranges []StepRange) []ConversationChapter {
	if len(ranges) == 0 {
		out := make([]ConversationChapter, len(rec.Chapters))
		copy(out, rec.Chapters)
		return out
	}
	now := time.Now().UTC().Format(time.RFC3339)
	out := make([]ConversationChapter, 0, len(ranges))
	for _, r := range ranges {
		matched := false
		for _, ch := range rec.Chapters {
			if ch.StartStepIndex == r.StartStepIndex && ch.EndStepIndexExclusive == r.EndStepIndexExclusive {
				out = append(out, ch)
				matched = true
				break
			}
		}
		if matched {
			continue
		}
		title := fmt.Sprintf("Steps %d–%d", r.StartStepIndex+1, r.EndStepIndexExclusive)
		for i := int(r.StartStepIndex); i >= 0 && i < int(r.EndStepIndexExclusive) && i < len(rec.Trajectory.Steps); i++ {
			if u := rec.Trajectory.Steps[i].UserInput; u != nil {
				if u.UserResponse != "" {
					title = truncate(u.UserResponse, 48)
					break
				}
				if len(u.Items) > 0 && u.Items[0].Text != "" {
					title = truncate(u.Items[0].Text, 48)
					break
				}
			}
		}
		out = append(out, ConversationChapter{
			StartStepIndex:        r.StartStepIndex,
			EndStepIndexExclusive: r.EndStepIndexExclusive,
			Title:                 title,
			GeneratedAt:           now,
		})
	}
	return out
}

func truncate(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max-1]) + "…"
}

func randomUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("generate uuid: %w", err)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	hx := hex.EncodeToString(b[:])
	return hx[0:8] + "-" + hx[8:12] + "-" + hx[12:16] + "-" + hx[16:20] + "-" + hx[20:32], nil
}

func cloneMap(src map[string]any) map[string]any {
	if src == nil {
		return map[string]any{}
	}
	raw, err := json.Marshal(src)
	if err != nil {
		out := make(map[string]any, len(src))
		for k, v := range src {
			out[k] = v
		}
		return out
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return map[string]any{}
	}
	return out
}

func cloneTrajectoryRecord(rec *TrajectoryRecord) *TrajectoryRecord {
	if rec == nil {
		return nil
	}
	cp := *rec
	if rec.Summary.LastUserInputStep != nil {
		v := *rec.Summary.LastUserInputStep
		cp.Summary.LastUserInputStep = &v
	}
	cp.Trajectory.Steps = make([]TrajectoryStep, len(rec.Trajectory.Steps))
	copy(cp.Trajectory.Steps, rec.Trajectory.Steps)
	cp.Chapters = make([]ConversationChapter, len(rec.Chapters))
	copy(cp.Chapters, rec.Chapters)
	if rec.WorkspaceURIs != nil {
		cp.WorkspaceURIs = append([]string(nil), rec.WorkspaceURIs...)
	}
	return &cp
}
