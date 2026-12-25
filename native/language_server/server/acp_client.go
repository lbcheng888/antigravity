package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	defaultACPInitTimeout      = 15 * time.Second
	defaultACPNewTimeout       = 20 * time.Second
	defaultACPConfigTimeout    = 10 * time.Second
	defaultACPPromptTimeout    = 5 * time.Minute
	defaultACPCancelGrace      = 2 * time.Second
	defaultACPShutdownGrace    = 1500 * time.Millisecond
	maxACPLineBytes            = 16 * 1024 * 1024 // >= 4 MiB required
	defaultACPPermissionWaitMs = 15000
)

// ACPTurnCallbacks receives live streaming events during an ACP session/prompt turn.
type ACPTurnCallbacks struct {
	OnTextDelta    func(delta, accumulated string)
	OnThoughtDelta func(delta, accumulated string)
	OnToolCall     func(tc ToolCallRecord)
}

// ACPTurnResult holds the final outcome of an ACP session/prompt turn.
type ACPTurnResult struct {
	Text       string
	Thinking   string
	ToolCalls  []ToolCallRecord
	Model      string
	Mode       string
	SessionID  string
	PID        int
	StopReason string
	Usage      map[string]any
	Canceled   bool
}

type acpRPCResponse struct {
	result json.RawMessage
	errMsg string
	errObj json.RawMessage
}

type acpWireMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   json.RawMessage `json:"error,omitempty"`
}

type acpSession struct {
	manager    *ACPManager
	cascadeID  string
	cfg        LLMConfig
	binPath    string
	cwd        string
	appDataDir string
	sandbox    bool
	lean       bool

	cmd       *exec.Cmd
	pid       int
	stdin     io.WriteCloser
	stdout    io.ReadCloser
	stderrBuf *limitedBuffer

	lifeCtx    context.Context
	lifeCancel context.CancelFunc
	waitDone   chan struct{}
	exitErr    error

	writeMu sync.Mutex
	stateMu sync.Mutex
	turnMu  sync.Mutex

	alive     bool
	sessionID string
	curModel  string
	curMode   string
	nextID    int64
	pending   map[int64]chan acpRPCResponse

	activeMu        sync.Mutex
	activeTurnCtx   context.Context
	activeCallbacks *ACPTurnCallbacks
	activeText      strings.Builder
	activeThought   strings.Builder
	activeTools     []ToolCallRecord
}

type activeACPTurn struct {
	session *acpSession
	cancel  context.CancelFunc
}

// ACPManager manages persistent per-cascade `agy acp --stdio` child processes.
type ACPManager struct {
	mu          sync.Mutex
	closed      bool
	store       *Store
	sessions    map[string]*acpSession
	activeTurns map[string]*activeACPTurn
}

func NewACPManager(store *Store) *ACPManager {
	return &ACPManager{
		store:       store,
		sessions:    make(map[string]*acpSession),
		activeTurns: make(map[string]*activeACPTurn),
	}
}

// normalizeACPMode validates and normalizes the requested ACP session mode.
func normalizeACPMode(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "default":
		return "default", nil
	case "plan":
		return "plan", nil
	case "accept-edits", "edit":
		return "accept-edits", nil
	default:
		return "", NewConnectError("invalid_argument", fmt.Sprintf("unsupported mode %q (expected default, plan, or accept-edits)", raw))
	}
}

// SessionInfo returns the live ACP sessionId and child PID (0 if no live process exists).
func (m *ACPManager) SessionInfo(cascadeID string) (sessionID string, pid int) {
	if m == nil || cascadeID == "" {
		return "", 0
	}
	m.mu.Lock()
	sess := m.sessions[cascadeID]
	m.mu.Unlock()
	if sess == nil {
		return "", 0
	}
	if !sess.isAlive() {
		return "", 0
	}
	sess.stateMu.Lock()
	defer sess.stateMu.Unlock()
	return sess.sessionID, sess.pid
}

// CancelCascade immediately sends ACP session/cancel, cancels the active turn context,
// and cancels any pending permission requests for cascadeID.
func (m *ACPManager) CancelCascade(cascadeID string) bool {
	if m == nil || cascadeID == "" {
		return false
	}
	if m.store != nil {
		m.store.CancelPendingInteractionsForCascade(cascadeID)
	}
	m.mu.Lock()
	turn := m.activeTurns[cascadeID]
	sess := m.sessions[cascadeID]
	m.mu.Unlock()

	if turn != nil {
		if turn.session != nil {
			_ = turn.session.sendCancelNotification()
		}
		turn.cancel()
		return true
	}
	if sess != nil && sess.isAlive() {
		// No active Go-tracked turn; don't claim canceled.
		return false
	}
	return false
}

// CloseSession terminates and reaps the persistent ACP child process for a single cascade.
func (m *ACPManager) CloseSession(cascadeID string) {
	if m == nil || cascadeID == "" {
		return
	}
	if m.store != nil {
		m.store.CancelPendingInteractionsForCascade(cascadeID)
	}
	m.mu.Lock()
	turn := m.activeTurns[cascadeID]
	delete(m.activeTurns, cascadeID)
	sess := m.sessions[cascadeID]
	delete(m.sessions, cascadeID)
	m.mu.Unlock()

	if turn != nil {
		turn.cancel()
	}
	if sess != nil {
		sess.stop()
	}
}

// Close terminates and reaps all persistent ACP child processes cleanly.
func (m *ACPManager) Close() {
	if m == nil {
		return
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	turns := make([]*activeACPTurn, 0, len(m.activeTurns))
	for id, t := range m.activeTurns {
		turns = append(turns, t)
		delete(m.activeTurns, id)
	}
	sessions := make([]*acpSession, 0, len(m.sessions))
	for id, s := range m.sessions {
		sessions = append(sessions, s)
		delete(m.sessions, id)
	}
	m.mu.Unlock()

	for _, s := range sessions {
		if m.store != nil {
			m.store.CancelPendingInteractionsForCascade(s.cascadeID)
		}
	}
	for _, t := range turns {
		if t.session != nil {
			_ = t.session.sendCancelNotification()
		}
		t.cancel()
	}
	var wg sync.WaitGroup
	for _, s := range sessions {
		wg.Add(1)
		go func(sess *acpSession) {
			defer wg.Done()
			sess.stop()
		}(s)
	}
	wg.Wait()
}

func (m *ACPManager) resolveCwd(rec *TrajectoryRecord, fallbackDir string) string {
	candidates := []string{}
	if rec != nil {
		for _, uri := range rec.WorkspaceURIs {
			if p := fileURIToPath(uri); p != "" {
				candidates = append(candidates, p)
			}
		}
	}
	if m.store != nil {
		for _, w := range m.store.GetWorkspaces() {
			if p := fileURIToPath(w.WorkspaceURI); p != "" {
				candidates = append(candidates, p)
			}
		}
	}
	if wd, err := os.Getwd(); err == nil && wd != "" {
		candidates = append(candidates, wd)
	}
	if fallbackDir != "" {
		candidates = append(candidates, fallbackDir)
	}
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && info.IsDir() {
			return c
		}
	}
	return os.TempDir()
}

func (m *ACPManager) getOrCreateSession(
	ctx context.Context,
	cfg LLMConfig,
	cascadeID string,
	cwd string,
) (*acpSession, error) {
	appDataDir := strings.TrimSpace(cfg.AgyAppDataDir)
	if appDataDir == "" {
		return nil, NewConnectError("failed_precondition", "AGY_APP_DATA_DIR is required for agy-acp mode")
	}
	sandbox := cfg.AgyACPSandboxEnabled()
	lean := cfg.ACPLean
	binPath, err := cfg.resolveAgyBin()
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, NewConnectError("unavailable", "ACP manager is shut down")
	}
	existing := m.sessions[cascadeID]
	if existing != nil && existing.matches(binPath, cwd, appDataDir, sandbox, lean) && existing.isAlive() {
		m.mu.Unlock()
		return existing, nil
	}
	if existing != nil {
		delete(m.sessions, cascadeID)
	}
	m.mu.Unlock()

	if existing != nil {
		existing.stop()
	}

	sess, err := spawnACPSession(m, cfg, cascadeID, binPath, cwd, appDataDir, sandbox, lean)
	if err != nil {
		return nil, err
	}

	if err := sess.handshake(ctx); err != nil {
		sess.stop()
		return nil, err
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		sess.stop()
		return nil, NewConnectError("unavailable", "ACP manager is shut down")
	}
	if prev := m.sessions[cascadeID]; prev != nil {
		// Another goroutine raced to spawn; keep existing live one and stop ours.
		if prev.isAlive() && prev.matches(binPath, cwd, appDataDir, sandbox, lean) {
			m.mu.Unlock()
			sess.stop()
			return prev, nil
		}
		delete(m.sessions, cascadeID)
		m.mu.Unlock()
		prev.stop()
		m.mu.Lock()
		m.sessions[cascadeID] = sess
		m.mu.Unlock()
		return sess, nil
	}
	m.sessions[cascadeID] = sess
	m.mu.Unlock()
	return sess, nil
}

// RunTurn executes a prompt turn on the persistent ACP session for cascadeID.
func (m *ACPManager) RunTurn(
	ctx context.Context,
	cfg LLMConfig,
	rec *TrajectoryRecord,
	cascadeID string,
	userText string,
	requestedModel string,
	requestedMode string,
	callbacks ACPTurnCallbacks,
) (ACPTurnResult, error) {
	if cascadeID == "" {
		return ACPTurnResult{}, NewConnectError("invalid_argument", "cascadeId is required")
	}
	mode, err := normalizeACPMode(requestedMode)
	if err != nil {
		return ACPTurnResult{}, err
	}
	model := mapLegacyModelToAgy(cfg.resolvedModel(requestedModel))
	cwd := m.resolveCwd(rec, "")

	sess, err := m.getOrCreateSession(ctx, cfg, cascadeID, cwd)
	if err != nil {
		return ACPTurnResult{}, err
	}

	if m.store != nil {
		sess.stateMu.Lock()
		sid := sess.sessionID
		sess.stateMu.Unlock()
		if sid != "" {
			_ = m.store.SetAgyConversationID(cascadeID, sid)
		}
	}

	turnCtx, turnCancel := context.WithTimeout(ctx, defaultACPPromptTimeout)
	defer turnCancel()

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return ACPTurnResult{}, NewConnectError("unavailable", "ACP manager is shut down")
	}
	m.activeTurns[cascadeID] = &activeACPTurn{
		session: sess,
		cancel:  turnCancel,
	}
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		delete(m.activeTurns, cascadeID)
		m.mu.Unlock()
	}()

	res, err := sess.runTurn(turnCtx, model, mode, userText, callbacks)
	if err != nil {
		// If the child died or protocol broke, remove from manager so next turn respawns cleanly.
		if !sess.isAlive() {
			m.mu.Lock()
			if m.sessions[cascadeID] == sess {
				delete(m.sessions, cascadeID)
			}
			m.mu.Unlock()
		}
		return res, err
	}
	return res, nil
}

func spawnACPSession(
	m *ACPManager,
	cfg LLMConfig,
	cascadeID string,
	binPath string,
	cwd string,
	appDataDir string,
	sandbox bool,
	lean bool,
) (*acpSession, error) {
	args := []string{"acp", "--stdio"}
	if sandbox {
		args = append(args, "--sandbox")
	}
	if lean {
		args = append(args, "--include-default-customizations=false")
	}
	args = append(args, "--app_data_dir", appDataDir)

	cmd := exec.Command(binPath, args...)
	cmd.Dir = cwd
	cmd.Env = buildAgyEnv(cfg.ForceFileTokenStorage)

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, NewConnectError("internal", fmt.Sprintf("open agy-acp stdin pipe: %v", err))
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, NewConnectError("internal", fmt.Sprintf("open agy-acp stdout pipe: %v", err))
	}
	stderrBuf := &limitedBuffer{limit: maxAgyStderrBytes}
	cmd.Stderr = stderrBuf

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		return nil, NewConnectError("unavailable", fmt.Sprintf("start agy-acp (%s): %v", binPath, err))
	}

	lifeCtx, lifeCancel := context.WithCancel(context.Background())
	sess := &acpSession{
		manager:    m,
		cascadeID:  cascadeID,
		cfg:        cfg,
		binPath:    binPath,
		cwd:        cwd,
		appDataDir: appDataDir,
		sandbox:    sandbox,
		lean:       lean,
		cmd:        cmd,
		pid:        cmd.Process.Pid,
		stdin:      stdin,
		stdout:     stdout,
		stderrBuf:  stderrBuf,
		lifeCtx:    lifeCtx,
		lifeCancel: lifeCancel,
		waitDone:   make(chan struct{}),
		alive:      true,
		nextID:     1,
		pending:    make(map[int64]chan acpRPCResponse),
	}

	go sess.waitLoop()
	go sess.readLoop()
	return sess, nil
}

func (s *acpSession) matches(binPath, cwd, appDataDir string, sandbox, lean bool) bool {
	return s.binPath == binPath &&
		s.cwd == cwd &&
		s.appDataDir == appDataDir &&
		s.sandbox == sandbox &&
		s.lean == lean
}

func (s *acpSession) isAlive() bool {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.alive
}

func (s *acpSession) waitLoop() {
	err := s.cmd.Wait()
	s.stateMu.Lock()
	s.exitErr = err
	s.alive = false
	pending := s.pending
	s.pending = make(map[int64]chan acpRPCResponse)
	s.stateMu.Unlock()

	msg := "agy-acp process exited"
	if err != nil {
		msg = fmt.Sprintf("agy-acp process exited: %v", err)
	}
	if stderrStr := s.stderrBuf.String(); stderrStr != "" {
		msg += fmt.Sprintf(" (stderr: %s)", truncate(stderrStr, 400))
	}
	for _, ch := range pending {
		ch <- acpRPCResponse{errMsg: msg}
	}
	s.lifeCancel()
	close(s.waitDone)
}

func (s *acpSession) stop() {
	s.lifeCancel()

	s.writeMu.Lock()
	if s.stdin != nil {
		_ = s.stdin.Close()
		s.stdin = nil
	}
	s.writeMu.Unlock()

	if s.cmd != nil && s.cmd.Process != nil {
		select {
		case <-s.waitDone:
			return
		default:
			_ = s.cmd.Process.Signal(syscall.SIGTERM)
		}
		timer := time.NewTimer(defaultACPShutdownGrace)
		defer timer.Stop()
		select {
		case <-s.waitDone:
			return
		case <-timer.C:
			_ = s.cmd.Process.Kill()
			<-s.waitDone
		}
	}
}

func (s *acpSession) writeJSON(v any) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return NewConnectError("internal", fmt.Sprintf("marshal agy-acp JSON-RPC message: %v", err))
	}
	payload = append(payload, '\n')
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.stdin == nil {
		return NewConnectError("unavailable", "agy-acp stdin closed")
	}
	if _, err := s.stdin.Write(payload); err != nil {
		return NewConnectError("unavailable", fmt.Sprintf("write agy-acp stdin: %v", err))
	}
	return nil
}

func (s *acpSession) sendCancelNotification() error {
	s.stateMu.Lock()
	sid := s.sessionID
	s.stateMu.Unlock()
	if sid == "" {
		return nil
	}
	return s.writeJSON(map[string]any{
		"jsonrpc": "2.0",
		"method":  "session/cancel",
		"params": map[string]any{
			"sessionId": sid,
		},
	})
}

func (s *acpSession) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	id := atomic.AddInt64(&s.nextID, 1) - 1
	ch := make(chan acpRPCResponse, 1)

	s.stateMu.Lock()
	if !s.alive {
		errMsg := "agy-acp process is not running"
		if stderrStr := s.stderrBuf.String(); stderrStr != "" {
			errMsg += fmt.Sprintf(" (stderr: %s)", truncate(stderrStr, 400))
		}
		s.stateMu.Unlock()
		return nil, NewConnectError("unavailable", errMsg)
	}
	s.pending[id] = ch
	s.stateMu.Unlock()

	req := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
		"params":  params,
	}
	if err := s.writeJSON(req); err != nil {
		s.stateMu.Lock()
		delete(s.pending, id)
		s.stateMu.Unlock()
		return nil, err
	}

	select {
	case resp := <-ch:
		if resp.errMsg != "" {
			return nil, NewConnectError("unavailable", resp.errMsg)
		}
		if len(resp.errObj) > 0 {
			var rpcErr struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			}
			_ = json.Unmarshal(resp.errObj, &rpcErr)
			msg := strings.TrimSpace(rpcErr.Message)
			if msg == "" {
				msg = string(resp.errObj)
			}
			return nil, NewConnectError("internal", fmt.Sprintf("agy-acp %s error: %s", method, truncate(msg, 400)))
		}
		return resp.result, nil
	case <-ctx.Done():
		if method == "session/prompt" {
			_ = s.sendCancelNotification()
			grace := time.NewTimer(defaultACPCancelGrace)
			defer grace.Stop()
			select {
			case resp := <-ch:
				if resp.errMsg == "" && len(resp.errObj) == 0 {
					return resp.result, ctx.Err()
				}
			case <-grace.C:
				// Child failed to finish cancelled turn promptly; stop so next turn respawns cleanly.
				go s.stop()
			case <-s.waitDone:
			}
		}
		s.stateMu.Lock()
		delete(s.pending, id)
		s.stateMu.Unlock()
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, NewConnectError("deadline_exceeded", fmt.Sprintf("agy-acp %s timed out", method))
		}
		return nil, NewConnectError("canceled", fmt.Sprintf("agy-acp %s canceled", method))
	case <-s.lifeCtx.Done():
		s.stateMu.Lock()
		delete(s.pending, id)
		s.stateMu.Unlock()
		msg := fmt.Sprintf("agy-acp disconnected during %s", method)
		if stderrStr := s.stderrBuf.String(); stderrStr != "" {
			msg += fmt.Sprintf(" (stderr: %s)", truncate(stderrStr, 400))
		}
		return nil, NewConnectError("unavailable", msg)
	}
}

func readNDJSONLine(br *bufio.Reader, maxBytes int) ([]byte, error) {
	var buf []byte
	for {
		frag, err := br.ReadSlice('\n')
		if len(buf)+len(frag) > maxBytes {
			return nil, fmt.Errorf("agy-acp NDJSON line exceeds %d bytes", maxBytes)
		}
		buf = append(buf, frag...)
		if err == nil {
			return bytes.TrimSpace(buf), nil
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if errors.Is(err, io.EOF) {
			if len(bytes.TrimSpace(buf)) > 0 {
				return bytes.TrimSpace(buf), nil
			}
			return nil, io.EOF
		}
		return nil, err
	}
}

func (s *acpSession) readLoop() {
	br := bufio.NewReaderSize(s.stdout, 64*1024)
	for {
		line, err := readNDJSONLine(br, maxACPLineBytes)
		if err != nil {
			if !errors.Is(err, io.EOF) {
				s.failAllPending(fmt.Sprintf("read agy-acp stdout: %v", err))
			}
			return
		}
		if len(line) == 0 {
			continue
		}
		if line[0] != '{' {
			continue
		}
		var msg acpWireMessage
		if err := json.Unmarshal(line, &msg); err != nil {
			s.failAllPending(fmt.Sprintf("malformed agy-acp JSON-RPC frame: %v", err))
			go s.stop()
			return
		}
		if msg.Method != "" {
			switch msg.Method {
			case "session/update":
				s.handleSessionUpdate(msg.Params)
			case "session/request_permission":
				rawID := append(json.RawMessage(nil), msg.ID...)
				rawParams := append(json.RawMessage(nil), msg.Params...)
				go s.handlePermissionRequest(rawID, rawParams)
			default:
				// If server sent an unknown request with an ID, reply method not found.
				if len(bytes.TrimSpace(msg.ID)) > 0 && string(bytes.TrimSpace(msg.ID)) != "null" {
					_ = s.writeJSON(map[string]any{
						"jsonrpc": "2.0",
						"id":      msg.ID,
						"error": map[string]any{
							"code":    -32601,
							"message": "method not found: " + msg.Method,
						},
					})
				}
			}
			continue
		}
		if len(bytes.TrimSpace(msg.ID)) == 0 {
			continue
		}
		var id int64
		if err := json.Unmarshal(msg.ID, &id); err != nil {
			continue
		}
		s.stateMu.Lock()
		ch, ok := s.pending[id]
		if ok {
			delete(s.pending, id)
		}
		s.stateMu.Unlock()
		if ok {
			ch <- acpRPCResponse{
				result: msg.Result,
				errObj: msg.Error,
			}
		}
	}
}

func (s *acpSession) failAllPending(reason string) {
	s.stateMu.Lock()
	pending := s.pending
	s.pending = make(map[int64]chan acpRPCResponse)
	s.stateMu.Unlock()
	for _, ch := range pending {
		ch <- acpRPCResponse{errMsg: reason}
	}
}

func (s *acpSession) handshake(ctx context.Context) error {
	initCtx, initCancel := context.WithTimeout(ctx, defaultACPInitTimeout)
	defer initCancel()

	_, err := s.call(initCtx, "initialize", map[string]any{
		"protocolVersion": 1,
		"clientInfo": map[string]any{
			"name":    "Antigravity Standalone Server",
			"version": "2.43.1",
		},
		"clientCapabilities": map[string]any{},
	})
	if err != nil {
		return err
	}

	newCtx, newCancel := context.WithTimeout(ctx, defaultACPNewTimeout)
	defer newCancel()

	rawRes, err := s.call(newCtx, "session/new", map[string]any{
		"cwd":        s.cwd,
		"mcpServers": []any{},
	})
	if err != nil {
		return err
	}
	var res struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(rawRes, &res); err != nil {
		return NewConnectError("internal", fmt.Sprintf("parse agy-acp session/new result: %v", err))
	}
	if strings.TrimSpace(res.SessionID) == "" {
		return NewConnectError("internal", "agy-acp session/new returned empty sessionId")
	}

	s.stateMu.Lock()
	s.sessionID = strings.TrimSpace(res.SessionID)
	s.curModel = ""
	s.curMode = ""
	s.stateMu.Unlock()
	return nil
}

func (s *acpSession) runTurn(
	ctx context.Context,
	model string,
	mode string,
	promptText string,
	callbacks ACPTurnCallbacks,
) (ACPTurnResult, error) {
	s.turnMu.Lock()
	defer s.turnMu.Unlock()

	s.stateMu.Lock()
	sid := s.sessionID
	curModel := s.curModel
	curMode := s.curMode
	pid := s.pid
	s.stateMu.Unlock()

	if sid == "" {
		return ACPTurnResult{}, NewConnectError("internal", "agy-acp session not initialized")
	}

	if model != "" && model != curModel {
		mCtx, mCancel := context.WithTimeout(ctx, defaultACPConfigTimeout)
		_, err := s.call(mCtx, "session/set_model", map[string]any{
			"sessionId": sid,
			"modelId":   model,
		})
		mCancel()
		if err != nil {
			return ACPTurnResult{}, err
		}
		s.stateMu.Lock()
		s.curModel = model
		s.stateMu.Unlock()
	}

	if mode != "" && mode != curMode {
		mdCtx, mdCancel := context.WithTimeout(ctx, defaultACPConfigTimeout)
		_, err := s.call(mdCtx, "session/set_mode", map[string]any{
			"sessionId": sid,
			"modeId":    mode,
		})
		mdCancel()
		if err != nil {
			return ACPTurnResult{}, err
		}
		s.stateMu.Lock()
		s.curMode = mode
		s.stateMu.Unlock()
	}

	cb := callbacks
	s.activeMu.Lock()
	s.activeTurnCtx = ctx
	s.activeCallbacks = &cb
	s.activeText.Reset()
	s.activeThought.Reset()
	s.activeTools = nil
	s.activeMu.Unlock()

	defer func() {
		s.activeMu.Lock()
		s.activeTurnCtx = nil
		s.activeCallbacks = nil
		s.activeMu.Unlock()
	}()

	rawRes, err := s.call(ctx, "session/prompt", map[string]any{
		"sessionId": sid,
		"prompt": []map[string]any{
			{
				"type": "text",
				"text": promptText,
			},
		},
	})

	s.activeMu.Lock()
	finalText := s.activeText.String()
	finalThought := s.activeThought.String()
	toolCalls := append([]ToolCallRecord(nil), s.activeTools...)
	s.activeMu.Unlock()

	var promptRes struct {
		StopReason string         `json:"stopReason"`
		Usage      map[string]any `json:"usage"`
	}
	if len(rawRes) > 0 {
		_ = json.Unmarshal(rawRes, &promptRes)
	}

	isCanceled := errors.Is(err, context.Canceled) ||
		errors.Is(ctx.Err(), context.Canceled) ||
		promptRes.StopReason == "cancelled"

	out := ACPTurnResult{
		Text:       finalText,
		Thinking:   finalThought,
		ToolCalls:  toolCalls,
		Model:      model,
		Mode:       mode,
		SessionID:  sid,
		PID:        pid,
		StopReason: promptRes.StopReason,
		Usage:      promptRes.Usage,
		Canceled:   isCanceled,
	}

	if isCanceled {
		return out, NewConnectError("canceled", "cascade invocation canceled")
	}
	if err != nil {
		return out, err
	}
	if strings.TrimSpace(out.Text) == "" && strings.TrimSpace(out.Thinking) == "" {
		return out, NewConnectError("internal", "agy-acp returned empty response")
	}
	return out, nil
}

func (s *acpSession) handleSessionUpdate(rawParams json.RawMessage) {
	var params struct {
		SessionID string `json:"sessionId"`
		Update    struct {
			SessionUpdate string `json:"sessionUpdate"`
			ToolCallID    string `json:"toolCallId"`
			Name          string `json:"name"`
			Title         string `json:"title"`
			Status        string `json:"status"`
			IsError       bool   `json:"isError"`
			Content       struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"update"`
	}
	if err := json.Unmarshal(rawParams, &params); err != nil {
		return
	}
	upd := params.Update

	s.activeMu.Lock()
	cb := s.activeCallbacks
	switch upd.SessionUpdate {
	case "agent_message_chunk":
		delta := upd.Content.Text
		if delta == "" {
			s.activeMu.Unlock()
			return
		}
		s.activeText.WriteString(delta)
		acc := s.activeText.String()
		s.activeMu.Unlock()
		if cb != nil && cb.OnTextDelta != nil {
			cb.OnTextDelta(delta, acc)
		}
	case "agent_thought_chunk":
		delta := upd.Content.Text
		if delta == "" {
			s.activeMu.Unlock()
			return
		}
		s.activeThought.WriteString(delta)
		acc := s.activeThought.String()
		s.activeMu.Unlock()
		if cb != nil && cb.OnThoughtDelta != nil {
			cb.OnThoughtDelta(delta, acc)
		}
	case "tool_call", "tool_call_update":
		tcID := strings.TrimSpace(upd.ToolCallID)
		if tcID == "" {
			tcID = fmt.Sprintf("acp_tool_%d", len(s.activeTools)+1)
		}
		name := strings.TrimSpace(upd.Name)
		title := strings.TrimSpace(upd.Title)
		status := strings.TrimSpace(upd.Status)
		isErr := upd.IsError || status == "failed" || status == "error"

		idx := -1
		for i := range s.activeTools {
			if s.activeTools[i].ToolCallID == tcID {
				idx = i
				break
			}
		}
		var merged ToolCallRecord
		if idx >= 0 {
			merged = s.activeTools[idx]
			if name != "" {
				merged.Name = name
			}
			if title != "" {
				merged.Title = title
				if merged.Name == "" {
					merged.Name = title
				}
			}
			if status != "" {
				merged.Status = status
			}
			if isErr {
				merged.IsError = true
			}
			s.activeTools[idx] = merged
		} else {
			if name == "" {
				name = title
			}
			if name == "" {
				name = "tool"
			}
			if status == "" {
				if upd.SessionUpdate == "tool_call" {
					status = "in_progress"
				} else {
					status = "completed"
				}
			}
			merged = ToolCallRecord{
				ToolCallID: tcID,
				Name:       name,
				Title:      title,
				Status:     status,
				IsError:    isErr,
			}
			s.activeTools = append(s.activeTools, merged)
		}
		s.activeMu.Unlock()
		if cb != nil && cb.OnToolCall != nil {
			cb.OnToolCall(merged)
		}
	default:
		s.activeMu.Unlock()
	}
}

func (s *acpSession) handlePermissionRequest(rawID json.RawMessage, rawParams json.RawMessage) {
	if len(bytes.TrimSpace(rawID)) == 0 {
		return
	}
	var params struct {
		SessionID string `json:"sessionId"`
		Title     string `json:"title"`
		ToolCall  *struct {
			ToolCallID string `json:"toolCallId"`
			Name       string `json:"name"`
			Title      string `json:"title"`
		} `json:"toolCall"`
		Options []PermissionOption `json:"options"`
	}
	_ = json.Unmarshal(rawParams, &params)

	title := strings.TrimSpace(params.Title)
	if title == "" && params.ToolCall != nil {
		title = strings.TrimSpace(params.ToolCall.Title)
		if title == "" {
			title = strings.TrimSpace(params.ToolCall.Name)
		}
	}
	if title == "" {
		title = "Permission requested"
	}
	options := params.Options
	if options == nil {
		options = []PermissionOption{}
	}

	writeOutcome := func(outcome map[string]any) {
		_ = s.writeJSON(map[string]any{
			"jsonrpc": "2.0",
			"id":      rawID,
			"result": map[string]any{
				"outcome": outcome,
			},
		})
	}

	policy := strings.ToLower(strings.TrimSpace(s.cfg.ACPPermissionPolicy))
	switch policy {
	case "allow":
		writeOutcome(resolvePermissionOutcome(options, "allow", ""))
		return
	case "deny":
		writeOutcome(resolvePermissionOutcome(options, "deny", ""))
		return
	}

	// Default: fail-closed interactive approval via Store + HandleCascadeUserInteraction.
	if s.manager == nil || s.manager.store == nil {
		writeOutcome(resolvePermissionOutcome(options, "deny", ""))
		return
	}
	interID, err := randomUUID()
	if err != nil {
		writeOutcome(resolvePermissionOutcome(options, "deny", ""))
		return
	}
	inter := PendingInteraction{
		ID:        interID,
		CascadeID: s.cascadeID,
		Method:    "session/request_permission",
		Title:     title,
		Options:   options,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	replyCh := make(chan InteractionResolution, 1)
	s.manager.store.AddPendingInteraction(inter, replyCh)

	s.activeMu.Lock()
	turnCtx := s.activeTurnCtx
	s.activeMu.Unlock()
	if turnCtx == nil {
		turnCtx = s.lifeCtx
	}

	timeout := s.cfg.PermissionTimeout()
	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case res := <-replyCh:
		if res.Outcome == "selected" && res.OptionID != "" {
			writeOutcome(map[string]any{
				"outcome":  "selected",
				"optionId": res.OptionID,
			})
			return
		}
		writeOutcome(map[string]any{
			"outcome": "cancelled",
		})
	case <-timer.C:
		s.manager.store.RemovePendingInteraction(interID)
		writeOutcome(resolvePermissionOutcome(options, "deny", ""))
	case <-turnCtx.Done():
		s.manager.store.RemovePendingInteraction(interID)
		writeOutcome(map[string]any{
			"outcome": "cancelled",
		})
	case <-s.lifeCtx.Done():
		s.manager.store.RemovePendingInteraction(interID)
	}
}

func resolvePermissionOutcome(options []PermissionOption, decision, explicitOptionID string) map[string]any {
	if opt := strings.TrimSpace(explicitOptionID); opt != "" {
		return map[string]any{
			"outcome":  "selected",
			"optionId": opt,
		}
	}
	switch strings.ToLower(strings.TrimSpace(decision)) {
	case "allow":
		for _, opt := range options {
			if strings.HasPrefix(strings.ToLower(opt.Kind), "allow") && opt.OptionID != "" {
				return map[string]any{
					"outcome":  "selected",
					"optionId": opt.OptionID,
				}
			}
		}
		if len(options) > 0 && options[0].OptionID != "" {
			return map[string]any{
				"outcome":  "selected",
				"optionId": options[0].OptionID,
			}
		}
		return map[string]any{
			"outcome":  "selected",
			"optionId": "allow",
		}
	case "deny":
		for _, opt := range options {
			if strings.HasPrefix(strings.ToLower(opt.Kind), "reject") && opt.OptionID != "" {
				return map[string]any{
					"outcome":  "selected",
					"optionId": opt.OptionID,
				}
			}
		}
		return map[string]any{
			"outcome": "cancelled",
		}
	default:
		return map[string]any{
			"outcome": "cancelled",
		}
	}
}
