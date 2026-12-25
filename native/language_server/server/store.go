package main

import (
	"context"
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
	ErrProjectNotFound    = errors.New("project not found")
	ErrItemNotFound       = errors.New("item not found")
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

type ToolCallRecord struct {
	ToolCallID string `json:"toolCallId"`
	Name       string `json:"name"`
	Title      string `json:"title,omitempty"`
	Status     string `json:"status"`
	IsError    bool   `json:"isError"`
}

type PermissionOption struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name,omitempty"`
	Kind     string `json:"kind"`
}

type PendingInteraction struct {
	ID        string             `json:"id"`
	CascadeID string             `json:"cascadeId"`
	Method    string             `json:"method"`
	Title     string             `json:"title"`
	Options   []PermissionOption `json:"options"`
	CreatedAt string             `json:"createdAt"`
}

type InteractionResolution struct {
	Outcome  string `json:"outcome"`
	OptionID string `json:"optionId,omitempty"`
}

type pendingInteractionEntry struct {
	interaction PendingInteraction
	replyCh     chan InteractionResolution
}

type TrajectoryStep struct {
	Type            string                     `json:"type"`
	Status          string                     `json:"status"`
	Metadata        StepMetadata               `json:"metadata"`
	UserInput       *CortexStepUserInput       `json:"userInput,omitempty"`
	PlannerResponse *CortexStepPlannerResponse `json:"plannerResponse,omitempty"`
	ToolCalls       []ToolCallRecord           `json:"toolCalls,omitempty"`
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
	ACPSessionID      string   `json:"acpSessionId,omitempty"`
	ACPPid            int      `json:"acpPid,omitempty"`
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
	CascadeID         string                   `json:"cascadeId"`
	AgyConversationID string                   `json:"agyConversationId,omitempty"`
	Summary           CascadeTrajectorySummary `json:"summary"`
	Trajectory        Trajectory               `json:"trajectory"`
	Chapters          []ConversationChapter    `json:"chapters"`
	WorkspaceURIs     []string                 `json:"workspaceUris,omitempty"`
	ParentCascade     string                   `json:"parentConversationId,omitempty"`
}

type ProjectResources struct {
	Resources []map[string]any `json:"resources,omitempty"`
}

type ProjectRecord struct {
	ID               string           `json:"id"`
	Name             string           `json:"name"`
	Description      string           `json:"description,omitempty"`
	ProjectResources ProjectResources `json:"projectResources,omitempty"`
	IsWorkspaceOnly  bool             `json:"isWorkspaceOnly,omitempty"`
	Settings         map[string]any   `json:"settings,omitempty"`
	Archived         bool             `json:"archived,omitempty"`
	CreatedAt        string           `json:"createdAt,omitempty"`
	UpdatedAt        string           `json:"updatedAt,omitempty"`
}

type SkillRecord struct {
	SkillID     string `json:"skillId"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Content     string `json:"content,omitempty"`
	Path        string `json:"path,omitempty"`
	Enabled     bool   `json:"enabled"`
	Scope       string `json:"scope,omitempty"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
}

type RuleRecord struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Content     string `json:"content,omitempty"`
	Enabled     bool   `json:"enabled"`
	Scope       string `json:"scope,omitempty"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
}

type WorkflowRecord struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Content     string `json:"content,omitempty"`
	Enabled     bool   `json:"enabled"`
	Scope       string `json:"scope,omitempty"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
}

type McpServerRecord struct {
	ServerName string            `json:"serverName"`
	Command    string            `json:"command,omitempty"`
	Args       []string          `json:"args,omitempty"`
	Env        map[string]string `json:"env,omitempty"`
	URL        string            `json:"url,omitempty"`
	Enabled    bool              `json:"enabled"`
	Status     string            `json:"status"`
	Tools      []map[string]any  `json:"tools"`
	UpdatedAt  string            `json:"updatedAt,omitempty"`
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
	Projects      map[string]*ProjectRecord    `json:"projects"`
	Skills        map[string]*SkillRecord      `json:"skills"`
	Rules         map[string]*RuleRecord       `json:"rules"`
	Workflows     map[string]*WorkflowRecord   `json:"workflows"`
	McpServers    map[string]*McpServerRecord  `json:"mcpServers"`
	Trajectories  map[string]*TrajectoryRecord `json:"trajectories"`
	Events        []ClientEventRecord          `json:"events"`
}

type StoreUpdate struct {
	Version   uint64
	CascadeID string
	ProjectID string
	Kind      string
}

type Store struct {
	mu           sync.RWMutex
	dataDir      string
	statePath    string
	state        PersistedState
	subMu        sync.Mutex
	nextSubID    uint64
	subscribers  map[uint64]chan StoreUpdate
	interMu      sync.RWMutex
	interactions map[string]*pendingInteractionEntry
}

func OpenStore(dataDir string) (*Store, error) {
	if dataDir == "" {
		return nil, fmt.Errorf("data dir must not be empty")
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	s := &Store{
		dataDir:      dataDir,
		statePath:    filepath.Join(dataDir, "state.json"),
		subscribers:  make(map[uint64]chan StoreUpdate),
		interactions: make(map[string]*pendingInteractionEntry),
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
	needsSave := false
	if s.state.SchemaVersion < 2 {
		s.state.SchemaVersion = 2
		needsSave = true
	}
	if s.state.UserSettings == nil {
		s.state.UserSettings = defaultUserSettings()
		needsSave = true
	}
	if s.state.Projects == nil {
		s.state.Projects = make(map[string]*ProjectRecord)
	}
	if s.state.Skills == nil {
		s.state.Skills = make(map[string]*SkillRecord)
	}
	if s.state.Rules == nil {
		s.state.Rules = make(map[string]*RuleRecord)
	}
	if s.state.Workflows == nil {
		s.state.Workflows = make(map[string]*WorkflowRecord)
	}
	if s.state.McpServers == nil {
		s.state.McpServers = make(map[string]*McpServerRecord)
	}
	if s.state.Trajectories == nil {
		s.state.Trajectories = make(map[string]*TrajectoryRecord)
	}
	if len(s.state.Trajectories) == 0 {
		rec := buildSampleTrajectory(dataDir)
		s.state.Trajectories[rec.CascadeID] = rec
		s.state.Version++
		needsSave = true
	}
	if needsSave {
		if err := s.saveLocked(); err != nil {
			return nil, fmt.Errorf("upgrade state file: %w", err)
		}
	}
	return s, nil
}

func defaultUserSettings() map[string]any {
	return map[string]any{
		"themePreference":                "THEME_PREFERENCE_DARK",
		"openMostRecentChatConversation": true,
		"lastSelectedModelName":          defaultAgentModelID,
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
		SchemaVersion: 2,
		Version:       1,
		UserSettings:  defaultUserSettings(),
		Workspaces: []WorkspaceInfo{
			{
				WorkspaceURI: uri,
				GitRootURI:   uri,
			},
		},
		Projects:   make(map[string]*ProjectRecord),
		Skills:     make(map[string]*SkillRecord),
		Rules:      make(map[string]*RuleRecord),
		Workflows:  make(map[string]*WorkflowRecord),
		McpServers: make(map[string]*McpServerRecord),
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
				Thinking: "Outline webhost.go, connect.go, ws.go, store.go, models.go, llm.go, and rpc_handlers.go responsibilities.",
				Response: "The standalone server splits cleanly into focused stdlib modules: webhost.go serves static assets and injects window.__APP_CONFIG__ into index.html with 12-route SPA fallback; ws.go multiplexes Connect RPCs over RFC 6455 /connect-websocket; connect.go enforces x-codeium-csrf-token and handles Connect JSON unary and 5-byte envelope streaming; store.go persists state atomically to disk; models.go and llm.go power model metadata, quotas, and optional OpenAI-compatible or local offline responses.",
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
				Thinking: "Cite x-codeium-csrf-token, Connect-Protocol-Version, /connect-websocket, and 5-byte envelope framing.",
				Response: "Requests must include x-codeium-csrf-token matching window.__APP_CONFIG__.csrfToken. By default main.js uses /connect-websocket with JSON frames whose headers map values are string arrays. HTTP unary calls use application/json, and HTTP server streams use application/connect+json with 5-byte frames [flags:1][length:4 BE] terminated by a flags=0x02 end-stream trailer frame.",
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
	if dirF, err := os.Open(s.dataDir); err == nil {
		_ = dirF.Sync()
		_ = dirF.Close()
	}
	cleanup = false
	return nil
}

func (s *Store) Subscribe() (uint64, <-chan StoreUpdate) {
	ch := make(chan StoreUpdate, 32)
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

// --- Settings ---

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

// --- Workspaces ---

func (s *Store) GetWorkspaces() []WorkspaceInfo {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]WorkspaceInfo, len(s.state.Workspaces))
	copy(out, s.state.Workspaces)
	return out
}

// --- Projects CRUD ---

func (s *Store) ListProjectIDs() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.state.Projects))
	for id := range s.state.Projects {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func (s *Store) ListProjects() []*ProjectRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.state.Projects))
	for id := range s.state.Projects {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]*ProjectRecord, 0, len(ids))
	for _, id := range ids {
		out = append(out, cloneProjectRecord(s.state.Projects[id]))
	}
	return out
}

func (s *Store) GetProject(id string) (*ProjectRecord, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p, ok := s.state.Projects[id]
	if !ok {
		return nil, ErrProjectNotFound
	}
	return cloneProjectRecord(p), nil
}

func (s *Store) CreateProject(in ProjectRecord) (*ProjectRecord, error) {
	if in.Name == "" {
		return nil, fmt.Errorf("%w: project name is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if s.state.Projects == nil {
		s.state.Projects = make(map[string]*ProjectRecord)
	}
	id := in.ID
	if id == "" {
		var err error
		id, err = randomUUID()
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
	}
	if _, exists := s.state.Projects[id]; exists {
		s.mu.Unlock()
		return nil, NewConnectError("already_exists", fmt.Sprintf("project %q already exists", id))
	}
	now := time.Now().UTC().Format(time.RFC3339)
	rec := &ProjectRecord{
		ID:               id,
		Name:             in.Name,
		Description:      in.Description,
		ProjectResources: cloneProjectResources(in.ProjectResources),
		IsWorkspaceOnly:  in.IsWorkspaceOnly,
		Settings:         cloneMap(in.Settings),
		Archived:         in.Archived,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	s.state.Projects[id] = rec
	s.state.Version++
	ver := s.state.Version
	cp := cloneProjectRecord(rec)
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, ProjectID: id, Kind: "project_created"})
	return cp, nil
}

func (s *Store) UpdateProject(in ProjectRecord, hasName, hasDesc, hasResources, hasSettings, hasWorkspaceOnly, hasArchived bool) (*ProjectRecord, error) {
	if in.ID == "" {
		return nil, fmt.Errorf("%w: project id is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	rec, ok := s.state.Projects[in.ID]
	if !ok {
		s.mu.Unlock()
		return nil, ErrProjectNotFound
	}
	if hasName {
		if in.Name == "" {
			s.mu.Unlock()
			return nil, fmt.Errorf("%w: project name must not be empty", ErrInvalidArgument)
		}
		rec.Name = in.Name
	}
	if hasDesc {
		rec.Description = in.Description
	}
	if hasResources {
		rec.ProjectResources = cloneProjectResources(in.ProjectResources)
	}
	if hasSettings {
		rec.Settings = cloneMap(in.Settings)
	}
	if hasWorkspaceOnly {
		rec.IsWorkspaceOnly = in.IsWorkspaceOnly
	}
	if hasArchived {
		rec.Archived = in.Archived
	}
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	s.state.Version++
	ver := s.state.Version
	cp := cloneProjectRecord(rec)
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, ProjectID: in.ID, Kind: "project_updated"})
	return cp, nil
}

func (s *Store) SetProjectArchived(id string, archived bool) (*ProjectRecord, error) {
	return s.UpdateProject(ProjectRecord{ID: id, Archived: archived}, false, false, false, false, false, true)
}

func (s *Store) DeleteProject(id string) error {
	if id == "" {
		return fmt.Errorf("%w: project id is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if _, ok := s.state.Projects[id]; !ok {
		s.mu.Unlock()
		return ErrProjectNotFound
	}
	delete(s.state.Projects, id)
	s.state.Version++
	ver := s.state.Version
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.publish(StoreUpdate{Version: ver, ProjectID: id, Kind: "project_deleted"})
	return nil
}

// --- Skills CRUD ---

func (s *Store) ListSkills() []*SkillRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.state.Skills))
	for id := range s.state.Skills {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]*SkillRecord, 0, len(ids))
	for _, id := range ids {
		cp := *s.state.Skills[id]
		out = append(out, &cp)
	}
	return out
}

func (s *Store) UpsertSkill(in SkillRecord) (*SkillRecord, error) {
	if in.Name == "" && in.SkillID == "" {
		return nil, fmt.Errorf("%w: skillId or name is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if s.state.Skills == nil {
		s.state.Skills = make(map[string]*SkillRecord)
	}
	id := in.SkillID
	if id == "" {
		var err error
		id, err = randomUUID()
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
	}
	now := time.Now().UTC().Format(time.RFC3339)
	name := in.Name
	if name == "" {
		name = id
	}
	scope := in.Scope
	if scope == "" {
		scope = "local"
	}
	rec := &SkillRecord{
		SkillID:     id,
		Name:        name,
		Description: in.Description,
		Content:     in.Content,
		Path:        in.Path,
		Enabled:     in.Enabled,
		Scope:       scope,
		UpdatedAt:   now,
	}
	s.state.Skills[id] = rec
	s.state.Version++
	ver := s.state.Version
	cp := *rec
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "skill"})
	return &cp, nil
}

func (s *Store) DeleteSkill(skillID string) error {
	if skillID == "" {
		return fmt.Errorf("%w: skillId is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if _, ok := s.state.Skills[skillID]; !ok {
		s.mu.Unlock()
		return ErrItemNotFound
	}
	delete(s.state.Skills, skillID)
	s.state.Version++
	ver := s.state.Version
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "skill"})
	return nil
}

// --- Rules CRUD ---

func (s *Store) ListRules() []*RuleRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.state.Rules))
	for id := range s.state.Rules {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]*RuleRecord, 0, len(ids))
	for _, id := range ids {
		cp := *s.state.Rules[id]
		out = append(out, &cp)
	}
	return out
}

func (s *Store) UpsertRule(in RuleRecord) (*RuleRecord, error) {
	if in.Name == "" && in.ID == "" {
		return nil, fmt.Errorf("%w: rule id or name is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if s.state.Rules == nil {
		s.state.Rules = make(map[string]*RuleRecord)
	}
	id := in.ID
	if id == "" {
		var err error
		id, err = randomUUID()
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
	}
	name := in.Name
	if name == "" {
		name = id
	}
	scope := in.Scope
	if scope == "" {
		scope = "local"
	}
	rec := &RuleRecord{
		ID:          id,
		Name:        name,
		Description: in.Description,
		Content:     in.Content,
		Enabled:     in.Enabled,
		Scope:       scope,
		UpdatedAt:   time.Now().UTC().Format(time.RFC3339),
	}
	s.state.Rules[id] = rec
	s.state.Version++
	ver := s.state.Version
	cp := *rec
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "rule"})
	return &cp, nil
}

func (s *Store) DeleteRule(id string) error {
	if id == "" {
		return fmt.Errorf("%w: rule id is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if _, ok := s.state.Rules[id]; !ok {
		s.mu.Unlock()
		return ErrItemNotFound
	}
	delete(s.state.Rules, id)
	s.state.Version++
	ver := s.state.Version
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "rule"})
	return nil
}

// --- Workflows CRUD ---

func (s *Store) ListWorkflows() []*WorkflowRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.state.Workflows))
	for id := range s.state.Workflows {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]*WorkflowRecord, 0, len(ids))
	for _, id := range ids {
		cp := *s.state.Workflows[id]
		out = append(out, &cp)
	}
	return out
}

func (s *Store) UpsertWorkflow(in WorkflowRecord) (*WorkflowRecord, error) {
	if in.Name == "" && in.ID == "" {
		return nil, fmt.Errorf("%w: workflow id or name is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if s.state.Workflows == nil {
		s.state.Workflows = make(map[string]*WorkflowRecord)
	}
	id := in.ID
	if id == "" {
		var err error
		id, err = randomUUID()
		if err != nil {
			s.mu.Unlock()
			return nil, err
		}
	}
	name := in.Name
	if name == "" {
		name = id
	}
	scope := in.Scope
	if scope == "" {
		scope = "local"
	}
	rec := &WorkflowRecord{
		ID:          id,
		Name:        name,
		Description: in.Description,
		Content:     in.Content,
		Enabled:     in.Enabled,
		Scope:       scope,
		UpdatedAt:   time.Now().UTC().Format(time.RFC3339),
	}
	s.state.Workflows[id] = rec
	s.state.Version++
	ver := s.state.Version
	cp := *rec
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "workflow"})
	return &cp, nil
}

func (s *Store) DeleteWorkflow(id string) error {
	if id == "" {
		return fmt.Errorf("%w: workflow id is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if _, ok := s.state.Workflows[id]; !ok {
		s.mu.Unlock()
		return ErrItemNotFound
	}
	delete(s.state.Workflows, id)
	s.state.Version++
	ver := s.state.Version
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "workflow"})
	return nil
}

// --- MCP Servers CRUD ---

func (s *Store) ListMcpServers() []*McpServerRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	names := make([]string, 0, len(s.state.McpServers))
	for name := range s.state.McpServers {
		names = append(names, name)
	}
	sort.Strings(names)
	out := make([]*McpServerRecord, 0, len(names))
	for _, name := range names {
		out = append(out, cloneMcpServerRecord(s.state.McpServers[name]))
	}
	return out
}

func (s *Store) UpsertMcpServer(in McpServerRecord) (*McpServerRecord, error) {
	if in.ServerName == "" {
		return nil, fmt.Errorf("%w: serverName is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if s.state.McpServers == nil {
		s.state.McpServers = make(map[string]*McpServerRecord)
	}
	status := "MCP_SERVER_STATUS_DISCONNECTED"
	if in.Enabled {
		status = "MCP_SERVER_STATUS_READY"
	}
	tools := in.Tools
	if tools == nil {
		tools = []map[string]any{}
	}
	var args []string
	if in.Args != nil {
		args = append([]string(nil), in.Args...)
	} else {
		args = []string{}
	}
	envCopy := make(map[string]string, len(in.Env))
	for k, v := range in.Env {
		envCopy[k] = v
	}
	rec := &McpServerRecord{
		ServerName: in.ServerName,
		Command:    in.Command,
		Args:       args,
		Env:        envCopy,
		URL:        in.URL,
		Enabled:    in.Enabled,
		Status:     status,
		Tools:      tools,
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}
	s.state.McpServers[in.ServerName] = rec
	s.state.Version++
	ver := s.state.Version
	cp := cloneMcpServerRecord(rec)
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "mcp"})
	return cp, nil
}

func (s *Store) ToggleMcpServer(serverName string, enabled bool) (*McpServerRecord, error) {
	if serverName == "" {
		return nil, fmt.Errorf("%w: serverName is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	rec, ok := s.state.McpServers[serverName]
	if !ok {
		s.mu.Unlock()
		return nil, ErrItemNotFound
	}
	rec.Enabled = enabled
	if enabled {
		rec.Status = "MCP_SERVER_STATUS_READY"
	} else {
		rec.Status = "MCP_SERVER_STATUS_DISCONNECTED"
	}
	rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	s.state.Version++
	ver := s.state.Version
	cp := cloneMcpServerRecord(rec)
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "mcp"})
	return cp, nil
}

func (s *Store) DeleteMcpServer(serverName string) error {
	if serverName == "" {
		return fmt.Errorf("%w: serverName is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if _, ok := s.state.McpServers[serverName]; !ok {
		s.mu.Unlock()
		return ErrItemNotFound
	}
	delete(s.state.McpServers, serverName)
	s.state.Version++
	ver := s.state.Version
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.publish(StoreUpdate{Version: ver, Kind: "mcp"})
	return nil
}

// --- Trajectories ---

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

func (s *Store) DeleteTrajectory(cascadeID string) error {
	if cascadeID == "" {
		return fmt.Errorf("%w: cascadeId is required", ErrInvalidArgument)
	}
	s.mu.Lock()
	if _, ok := s.state.Trajectories[cascadeID]; !ok {
		s.mu.Unlock()
		return ErrTrajectoryNotFound
	}
	delete(s.state.Trajectories, cascadeID)
	s.state.Version++
	ver := s.state.Version
	err := s.saveLocked()
	s.mu.Unlock()
	if err != nil {
		return err
	}
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "cascade_deleted"})
	return nil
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

// BeginAssistantTurn appends a completed user input step and a generating assistant step atomically.
func (s *Store) BeginAssistantTurn(cascadeID, text string) (*TrajectoryRecord, int, error) {
	if cascadeID == "" {
		return nil, -1, fmt.Errorf("%w: cascadeId is required", ErrInvalidArgument)
	}
	if text == "" {
		return nil, -1, fmt.Errorf("%w: message text is required", ErrInvalidArgument)
	}

	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok {
		s.mu.Unlock()
		return nil, -1, ErrTrajectoryNotFound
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
	assistantIdx := len(rec.Trajectory.Steps) + 1
	assistantStep := TrajectoryStep{
		Type:   "CORTEX_STEP_TYPE_PLANNER_RESPONSE",
		Status: "CORTEX_STEP_STATUS_GENERATING",
		Metadata: StepMetadata{
			CreatedAt:  now,
			ViewableAt: now,
		},
		PlannerResponse: &CortexStepPlannerResponse{
			Response: "",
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
	rec.Summary.Status = "CASCADE_RUN_STATUS_RUNNING"
	rec.Summary.NotFullyIdle = true

	updateChaptersLocked(rec, int32(userIdx), int32(len(rec.Trajectory.Steps)), text, now)

	s.state.Version++
	ver := s.state.Version
	cp := cloneTrajectoryRecord(rec)
	saveErr := s.saveLocked()
	s.mu.Unlock()
	if saveErr != nil {
		return nil, -1, saveErr
	}
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "message_streaming"})
	return cp, assistantIdx, nil
}

// UpdateAssistantTurn publishes incremental streaming content to subscribers without fsyncing per token.
func (s *Store) UpdateAssistantTurn(cascadeID string, stepIdx int, accumulated, thinking string) {
	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok || stepIdx < 0 || stepIdx >= len(rec.Trajectory.Steps) {
		s.mu.Unlock()
		return
	}
	st := &rec.Trajectory.Steps[stepIdx]
	if st.PlannerResponse == nil {
		st.PlannerResponse = &CortexStepPlannerResponse{}
	}
	if accumulated != "" {
		st.PlannerResponse.Response = accumulated
	}
	if thinking != "" {
		st.PlannerResponse.Thinking = thinking
	}
	st.Status = "CORTEX_STEP_STATUS_GENERATING"
	rec.Summary.LastModifiedTime = time.Now().UTC().Format(time.RFC3339)
	s.state.Version++
	ver := s.state.Version
	s.mu.Unlock()
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "message_streaming"})
}

// UpsertAssistantToolCall updates or appends a live tool call record on the assistant step and broadcasts it.
func (s *Store) UpsertAssistantToolCall(cascadeID string, stepIdx int, tc ToolCallRecord) {
	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok || stepIdx < 0 || stepIdx >= len(rec.Trajectory.Steps) {
		s.mu.Unlock()
		return
	}
	st := &rec.Trajectory.Steps[stepIdx]
	found := false
	for i := range st.ToolCalls {
		if st.ToolCalls[i].ToolCallID == tc.ToolCallID {
			st.ToolCalls[i] = tc
			found = true
			break
		}
	}
	if !found {
		st.ToolCalls = append(st.ToolCalls, tc)
	}
	st.Status = "CORTEX_STEP_STATUS_GENERATING"
	rec.Summary.LastModifiedTime = time.Now().UTC().Format(time.RFC3339)
	s.state.Version++
	ver := s.state.Version
	s.mu.Unlock()
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "tool_call_updated"})
}

// CancelAssistantTurn marks an interrupted assistant turn cleanly without discarding streamed content.
func (s *Store) CancelAssistantTurn(cascadeID string, stepIdx int, partialText, partialThinking string, toolCalls []ToolCallRecord) (*TrajectoryRecord, error) {
	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok {
		s.mu.Unlock()
		return nil, ErrTrajectoryNotFound
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if stepIdx >= 0 && stepIdx < len(rec.Trajectory.Steps) {
		st := &rec.Trajectory.Steps[stepIdx]
		st.Status = "CORTEX_STEP_STATUS_CANCELED"
		st.Metadata.FinishedGeneratingAt = now
		if st.PlannerResponse == nil {
			st.PlannerResponse = &CortexStepPlannerResponse{}
		}
		if partialText != "" {
			st.PlannerResponse.Response = partialText
		}
		if partialThinking != "" {
			st.PlannerResponse.Thinking = partialThinking
		}
		if len(toolCalls) > 0 {
			st.ToolCalls = append([]ToolCallRecord(nil), toolCalls...)
		}
	}
	rec.Summary.StepCount = uint32(len(rec.Trajectory.Steps))
	rec.Summary.LastModifiedTime = now
	rec.Summary.Status = "CASCADE_RUN_STATUS_IDLE"
	rec.Summary.NotFullyIdle = false
	s.state.Version++
	ver := s.state.Version
	cp := cloneTrajectoryRecord(rec)
	saveErr := s.saveLocked()
	s.mu.Unlock()
	if saveErr != nil {
		return nil, saveErr
	}
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "message_canceled"})
	return cp, nil
}

// --- Ephemeral Pending Interactions (ACP session/request_permission) ---

func (s *Store) AddPendingInteraction(inter PendingInteraction, replyCh chan InteractionResolution) {
	cp := clonePendingInteraction(inter)
	s.interMu.Lock()
	if s.interactions == nil {
		s.interactions = make(map[string]*pendingInteractionEntry)
	}
	s.interactions[cp.ID] = &pendingInteractionEntry{
		interaction: cp,
		replyCh:     replyCh,
	}
	s.interMu.Unlock()

	s.mu.Lock()
	s.state.Version++
	ver := s.state.Version
	s.mu.Unlock()
	s.publish(StoreUpdate{Version: ver, CascadeID: cp.CascadeID, Kind: "interaction_changed"})
}

func (s *Store) ListPendingInteractions(cascadeID string) []PendingInteraction {
	s.interMu.RLock()
	out := make([]PendingInteraction, 0, len(s.interactions))
	for _, entry := range s.interactions {
		if cascadeID != "" && entry.interaction.CascadeID != cascadeID {
			continue
		}
		out = append(out, clonePendingInteraction(entry.interaction))
	}
	s.interMu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt == out[j].CreatedAt {
			return out[i].ID < out[j].ID
		}
		return out[i].CreatedAt < out[j].CreatedAt
	})
	return out
}

func (s *Store) ResolvePendingInteraction(interactionID, cascadeID, decision, optionID string) (PendingInteraction, InteractionResolution, error) {
	if interactionID == "" {
		return PendingInteraction{}, InteractionResolution{}, fmt.Errorf("%w: interactionId is required", ErrInvalidArgument)
	}
	s.interMu.Lock()
	entry, ok := s.interactions[interactionID]
	if !ok {
		s.interMu.Unlock()
		return PendingInteraction{}, InteractionResolution{}, ErrItemNotFound
	}
	if cascadeID != "" && entry.interaction.CascadeID != cascadeID {
		s.interMu.Unlock()
		return PendingInteraction{}, InteractionResolution{}, fmt.Errorf("%w: interaction %q does not belong to cascade %q", ErrInvalidArgument, interactionID, cascadeID)
	}
	if optionID == "" {
		switch decision {
		case "allow", "deny", "cancel":
		default:
			s.interMu.Unlock()
			return PendingInteraction{}, InteractionResolution{}, fmt.Errorf("%w: decision must be allow, deny, or cancel (or provide optionId)", ErrInvalidArgument)
		}
	}
	outcomeMap := resolvePermissionOutcome(entry.interaction.Options, decision, optionID)
	res := InteractionResolution{
		Outcome: "cancelled",
	}
	if o, ok := outcomeMap["outcome"].(string); ok {
		res.Outcome = o
	}
	if oid, ok := outcomeMap["optionId"].(string); ok {
		res.OptionID = oid
	}
	interCopy := clonePendingInteraction(entry.interaction)
	ch := entry.replyCh
	delete(s.interactions, interactionID)
	s.interMu.Unlock()

	select {
	case ch <- res:
	default:
	}

	s.mu.Lock()
	s.state.Version++
	ver := s.state.Version
	s.mu.Unlock()
	s.publish(StoreUpdate{Version: ver, CascadeID: interCopy.CascadeID, Kind: "interaction_changed"})
	return interCopy, res, nil
}

func (s *Store) RemovePendingInteraction(interactionID string) {
	if interactionID == "" {
		return
	}
	s.interMu.Lock()
	entry, ok := s.interactions[interactionID]
	if !ok {
		s.interMu.Unlock()
		return
	}
	cascadeID := entry.interaction.CascadeID
	delete(s.interactions, interactionID)
	s.interMu.Unlock()

	s.mu.Lock()
	s.state.Version++
	ver := s.state.Version
	s.mu.Unlock()
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "interaction_changed"})
}

func (s *Store) CancelPendingInteractionsForCascade(cascadeID string) int {
	if cascadeID == "" {
		return 0
	}
	s.interMu.Lock()
	var toCancel []*pendingInteractionEntry
	for id, entry := range s.interactions {
		if entry.interaction.CascadeID == cascadeID {
			toCancel = append(toCancel, entry)
			delete(s.interactions, id)
		}
	}
	s.interMu.Unlock()
	if len(toCancel) == 0 {
		return 0
	}
	for _, entry := range toCancel {
		select {
		case entry.replyCh <- InteractionResolution{Outcome: "cancelled"}:
		default:
		}
	}
	s.mu.Lock()
	s.state.Version++
	ver := s.state.Version
	s.mu.Unlock()
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "interaction_changed"})
	return len(toCancel)
}

func (s *Store) SetAgyConversationID(cascadeID, agyConvID string) error {
	if cascadeID == "" || agyConvID == "" {
		return nil
	}
	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok {
		s.mu.Unlock()
		return ErrTrajectoryNotFound
	}
	if rec.AgyConversationID == agyConvID {
		s.mu.Unlock()
		return nil
	}
	rec.AgyConversationID = agyConvID
	s.state.Version++
	err := s.saveLocked()
	s.mu.Unlock()
	return err
}

func (s *Store) FinishAssistantTurn(cascadeID string, stepIdx int, fullText, thinking string) (*TrajectoryRecord, error) {
	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok {
		s.mu.Unlock()
		return nil, ErrTrajectoryNotFound
	}
	if stepIdx < 0 || stepIdx >= len(rec.Trajectory.Steps) {
		s.mu.Unlock()
		return nil, fmt.Errorf("%w: step index out of bounds", ErrInvalidArgument)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	st := &rec.Trajectory.Steps[stepIdx]
	st.Status = "CORTEX_STEP_STATUS_DONE"
	st.Metadata.FinishedGeneratingAt = now
	if st.PlannerResponse == nil {
		st.PlannerResponse = &CortexStepPlannerResponse{}
	}
	st.PlannerResponse.Response = fullText
	if thinking != "" {
		st.PlannerResponse.Thinking = thinking
	}
	rec.Summary.StepCount = uint32(len(rec.Trajectory.Steps))
	rec.Summary.LastModifiedTime = now
	rec.Summary.Status = "CASCADE_RUN_STATUS_IDLE"
	rec.Summary.NotFullyIdle = false
	rec.Summary.HasActivity = true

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

func (s *Store) FailAssistantTurn(cascadeID string, stepIdx int, errMsg string) (*TrajectoryRecord, error) {
	s.mu.Lock()
	rec, ok := s.state.Trajectories[cascadeID]
	if !ok {
		s.mu.Unlock()
		return nil, ErrTrajectoryNotFound
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if stepIdx >= 0 && stepIdx < len(rec.Trajectory.Steps) {
		st := &rec.Trajectory.Steps[stepIdx]
		st.Status = "CORTEX_STEP_STATUS_ERROR"
		st.Metadata.FinishedGeneratingAt = now
		st.PlannerResponse = &CortexStepPlannerResponse{
			Response: "Error: " + errMsg,
			Thinking: "Upstream LLM request failed; fail-closed without fallback.",
		}
	}
	rec.Summary.LastModifiedTime = now
	rec.Summary.Status = "CASCADE_RUN_STATUS_IDLE"
	rec.Summary.NotFullyIdle = false
	s.state.Version++
	ver := s.state.Version
	cp := cloneTrajectoryRecord(rec)
	saveErr := s.saveLocked()
	s.mu.Unlock()
	if saveErr != nil {
		return nil, saveErr
	}
	s.publish(StoreUpdate{Version: ver, CascadeID: cascadeID, Kind: "message_failed"})
	return cp, nil
}

// AppendUserMessage synchronously appends a user message and deterministic local assistant reply.
func (s *Store) AppendUserMessage(cascadeID, text string) (*TrajectoryRecord, error) {
	rec, stepIdx, err := s.BeginAssistantTurn(cascadeID, text)
	if err != nil {
		return nil, err
	}
	res, err := generateLocalWorkspaceReply(
		context.Background(),
		s,
		rec,
		text,
		defaultAgentModelID,
		nil,
	)
	if err != nil {
		_, _ = s.FailAssistantTurn(cascadeID, stepIdx, err.Error())
		return nil, err
	}
	return s.FinishAssistantTurn(cascadeID, stepIdx, res.Text, res.Thinking)
}

func updateChaptersLocked(rec *TrajectoryRecord, userIdx, endIdx int32, text, now string) {
	if len(rec.Chapters) == 0 {
		rec.Chapters = append(rec.Chapters, ConversationChapter{
			StartStepIndex:        0,
			EndStepIndexExclusive: endIdx,
			Title:                 truncate(text, 48),
			GeneratedAt:           now,
		})
		return
	}
	last := &rec.Chapters[len(rec.Chapters)-1]
	if endIdx-last.StartStepIndex >= 6 {
		rec.Chapters = append(rec.Chapters, ConversationChapter{
			StartStepIndex:        userIdx,
			EndStepIndexExclusive: endIdx,
			Title:                 truncate(text, 48),
			GeneratedAt:           now,
		})
	} else {
		last.EndStepIndexExclusive = endIdx
	}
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

func cloneProjectResources(src ProjectResources) ProjectResources {
	if src.Resources == nil {
		return ProjectResources{Resources: []map[string]any{}}
	}
	out := make([]map[string]any, len(src.Resources))
	for i, m := range src.Resources {
		out[i] = cloneMap(m)
	}
	return ProjectResources{Resources: out}
}

func cloneProjectRecord(p *ProjectRecord) *ProjectRecord {
	if p == nil {
		return nil
	}
	cp := *p
	cp.ProjectResources = cloneProjectResources(p.ProjectResources)
	cp.Settings = cloneMap(p.Settings)
	return &cp
}

func cloneMcpServerRecord(m *McpServerRecord) *McpServerRecord {
	if m == nil {
		return nil
	}
	cp := *m
	if m.Args != nil {
		cp.Args = append([]string(nil), m.Args...)
	} else {
		cp.Args = []string{}
	}
	if m.Env != nil {
		cp.Env = make(map[string]string, len(m.Env))
		for k, v := range m.Env {
			cp.Env[k] = v
		}
	} else {
		cp.Env = map[string]string{}
	}
	if m.Tools != nil {
		cp.Tools = make([]map[string]any, len(m.Tools))
		for i, t := range m.Tools {
			cp.Tools[i] = cloneMap(t)
		}
	} else {
		cp.Tools = []map[string]any{}
	}
	return &cp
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
	for i, st := range rec.Trajectory.Steps {
		if st.UserInput != nil {
			ui := *st.UserInput
			if ui.Items != nil {
				items := make([]TextOrScopeItem, len(ui.Items))
				copy(items, ui.Items)
				ui.Items = items
			}
			st.UserInput = &ui
		}
		if st.PlannerResponse != nil {
			pr := *st.PlannerResponse
			st.PlannerResponse = &pr
		}
		if st.ToolCalls != nil {
			tcs := make([]ToolCallRecord, len(st.ToolCalls))
			copy(tcs, st.ToolCalls)
			st.ToolCalls = tcs
		}
		cp.Trajectory.Steps[i] = st
	}
	cp.Chapters = make([]ConversationChapter, len(rec.Chapters))
	copy(cp.Chapters, rec.Chapters)
	if rec.WorkspaceURIs != nil {
		cp.WorkspaceURIs = append([]string(nil), rec.WorkspaceURIs...)
	}
	return &cp
}

func clonePendingInteraction(in PendingInteraction) PendingInteraction {
	cp := in
	if in.Options != nil {
		opts := make([]PermissionOption, len(in.Options))
		copy(opts, in.Options)
		cp.Options = opts
	} else {
		cp.Options = []PermissionOption{}
	}
	return cp
}
