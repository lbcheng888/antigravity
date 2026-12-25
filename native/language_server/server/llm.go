package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	defaultOpenAIBaseURL = "https://api.openai.com/v1"
	localAssistantBanner = "[Local offline assistant — no AGY_LLM_API_KEY configured]"
)

// LLMConfig controls optional OpenAI-compatible HTTP chat completion.
// When APIKey is empty, the server runs in honest deterministic local workspace assistant mode.
type LLMConfig struct {
	APIKey  string
	BaseURL string
	Model   string
	Client  *http.Client
}

func LoadLLMConfigFromEnv() LLMConfig {
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("AGY_LLM_BASE_URL")), "/")
	if base == "" {
		base = defaultOpenAIBaseURL
	}
	return LLMConfig{
		APIKey:  strings.TrimSpace(os.Getenv("AGY_LLM_API_KEY")),
		BaseURL: base,
		Model:   strings.TrimSpace(os.Getenv("AGY_LLM_MODEL")),
	}
}

func (c LLMConfig) Enabled() bool {
	return strings.TrimSpace(c.APIKey) != ""
}

func (c LLMConfig) httpClient() *http.Client {
	if c.Client != nil {
		return c.Client
	}
	return &http.Client{Timeout: 120 * time.Second}
}

func (c LLMConfig) resolvedModel(requested string) string {
	if strings.TrimSpace(c.Model) != "" {
		return strings.TrimSpace(c.Model)
	}
	if strings.TrimSpace(requested) != "" {
		return strings.TrimSpace(requested)
	}
	return defaultAgentModelID
}

type llmMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type llmResult struct {
	Text     string
	Thinking string
	Model    string
	Provider string // "openai-compatible" or "local-offline"
}

// GenerateReply streams a response from either the configured OpenAI-compatible HTTP endpoint
// (strictly fail-closed on HTTP/transport/parse errors) or the honest deterministic local workspace assistant.
func GenerateReply(
	ctx context.Context,
	cfg LLMConfig,
	store *Store,
	rec *TrajectoryRecord,
	userText string,
	requestedModel string,
	onChunk func(delta string, accumulated string) error,
) (llmResult, error) {
	model := cfg.resolvedModel(requestedModel)
	if cfg.Enabled() {
		return generateOpenAICompatible(ctx, cfg, rec, userText, model, onChunk)
	}
	return generateLocalWorkspaceReply(ctx, store, rec, userText, model, onChunk)
}

func buildHistoryMessages(rec *TrajectoryRecord, currentUserText string) []llmMessage {
	msgs := []llmMessage{}
	if rec != nil {
		for _, step := range rec.Trajectory.Steps {
			switch step.Type {
			case "CORTEX_STEP_TYPE_USER_INPUT":
				txt := extractStepUserText(step)
				if txt != "" {
					msgs = append(msgs, llmMessage{Role: "user", Content: txt})
				}
			case "CORTEX_STEP_TYPE_PLANNER_RESPONSE":
				if step.PlannerResponse != nil && step.PlannerResponse.Response != "" {
					msgs = append(msgs, llmMessage{Role: "assistant", Content: step.PlannerResponse.Response})
				}
			}
		}
	}
	// Only append currentUserText if caller hasn't already appended it as the trailing user step.
	if len(msgs) == 0 || msgs[len(msgs)-1].Role != "user" || msgs[len(msgs)-1].Content != currentUserText {
		msgs = append(msgs, llmMessage{Role: "user", Content: currentUserText})
	}
	return msgs
}

func generateOpenAICompatible(
	ctx context.Context,
	cfg LLMConfig,
	rec *TrajectoryRecord,
	userText string,
	model string,
	onChunk func(delta string, accumulated string) error,
) (llmResult, error) {
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if base == "" {
		base = defaultOpenAIBaseURL
	}
	endpoint := base + "/chat/completions"

	reqBody := map[string]any{
		"model":    model,
		"messages": buildHistoryMessages(rec, userText),
		"stream":   true,
	}
	bodyBytes, err := json.Marshal(reqBody)
	if err != nil {
		return llmResult{}, NewConnectError("internal", fmt.Sprintf("marshal LLM request: %v", err))
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return llmResult{}, NewConnectError("invalid_argument", fmt.Sprintf("build LLM request: %v", err))
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream, application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)

	resp, err := cfg.httpClient().Do(req)
	if err != nil {
		return llmResult{}, NewConnectError("unavailable", fmt.Sprintf("LLM HTTP request failed (%s): %v", endpoint, err))
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		code := "unavailable"
		switch resp.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			code = "unauthenticated"
		case http.StatusTooManyRequests:
			code = "resource_exhausted"
		case http.StatusBadRequest:
			code = "invalid_argument"
		}
		msg := strings.TrimSpace(string(errBody))
		if msg == "" {
			msg = http.StatusText(resp.StatusCode)
		}
		return llmResult{}, NewConnectError(code, fmt.Sprintf("LLM upstream HTTP %d: %s", resp.StatusCode, truncate(msg, 300)))
	}

	ct := baseMediaType(resp.Header.Get("Content-Type"))
	if ct == "text/event-stream" {
		var acc strings.Builder
		var sawEvent bool
		scanner := bufio.NewScanner(resp.Body)
		scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, ":") {
				continue
			}
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if data == "[DONE]" {
				break
			}
			var chunk struct {
				Choices []struct {
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
					Message struct {
						Content string `json:"content"`
					} `json:"message"`
				} `json:"choices"`
				Error *struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal([]byte(data), &chunk); err != nil {
				return llmResult{}, NewConnectError("internal", fmt.Sprintf("invalid LLM SSE chunk: %v", err))
			}
			if chunk.Error != nil && chunk.Error.Message != "" {
				return llmResult{}, NewConnectError("internal", fmt.Sprintf("LLM stream error: %s", chunk.Error.Message))
			}
			sawEvent = true
			if len(chunk.Choices) > 0 {
				delta := chunk.Choices[0].Delta.Content
				if delta == "" {
					delta = chunk.Choices[0].Message.Content
				}
				if delta != "" {
					acc.WriteString(delta)
					if onChunk != nil {
						if err := onChunk(delta, acc.String()); err != nil {
							return llmResult{}, err
						}
					}
				}
			}
		}
		if err := scanner.Err(); err != nil {
			return llmResult{}, NewConnectError("unavailable", fmt.Sprintf("read LLM SSE stream: %v", err))
		}
		if !sawEvent || acc.Len() == 0 {
			return llmResult{}, NewConnectError("internal", "LLM SSE stream returned empty response")
		}
		return llmResult{
			Text:     acc.String(),
			Thinking: fmt.Sprintf("Streamed from OpenAI-compatible endpoint %s using model %s.", base, model),
			Model:    model,
			Provider: "openai-compatible",
		}, nil
	}

	// Non-streaming JSON response from an OpenAI-compatible endpoint.
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return llmResult{}, NewConnectError("unavailable", fmt.Sprintf("read LLM response: %v", err))
	}
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return llmResult{}, NewConnectError("internal", fmt.Sprintf("invalid LLM JSON response: %v", err))
	}
	if parsed.Error != nil && parsed.Error.Message != "" {
		return llmResult{}, NewConnectError("internal", fmt.Sprintf("LLM error: %s", parsed.Error.Message))
	}
	if len(parsed.Choices) == 0 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return llmResult{}, NewConnectError("internal", "LLM returned no choices content")
	}
	full := parsed.Choices[0].Message.Content
	if onChunk != nil {
		if err := onChunk(full, full); err != nil {
			return llmResult{}, err
		}
	}
	return llmResult{
		Text:     full,
		Thinking: fmt.Sprintf("Completed via OpenAI-compatible endpoint %s using model %s.", base, model),
		Model:    model,
		Provider: "openai-compatible",
	}, nil
}

func generateLocalWorkspaceReply(
	ctx context.Context,
	store *Store,
	rec *TrajectoryRecord,
	userText string,
	model string,
	onChunk func(delta string, accumulated string) error,
) (llmResult, error) {
	if err := ctx.Err(); err != nil {
		return llmResult{}, err
	}

	var b strings.Builder
	b.WriteString(localAssistantBanner)
	b.WriteString("\n\n")

	turnCount := 1
	if rec != nil {
		// Count completed/current user turns.
		c := 0
		for _, st := range rec.Trajectory.Steps {
			if st.Type == "CORTEX_STEP_TYPE_USER_INPUT" {
				c++
			}
		}
		if c > 0 {
			turnCount = c
		}
	}

	ws := store.GetWorkspaces()
	projects := store.ListProjects()
	skills := store.ListSkills()
	rules := store.ListRules()
	workflows := store.ListWorkflows()
	mcps := store.ListMcpServers()
	trajCount := len(store.SortedCascadeIDs())

	lower := strings.ToLower(strings.TrimSpace(userText))

	fmt.Fprintf(&b, "Model alias: `%s` | Turn: %d | Trajectories: %d | Projects: %d\n", model, turnCount, trajCount, len(projects))

	switch {
	case strings.Contains(lower, "file") || strings.Contains(lower, "dir") || strings.Contains(lower, "list") || strings.Contains(lower, "structure") || strings.Contains(lower, "workspace"):
		b.WriteString("\nWorkspace metadata:\n")
		for _, w := range ws {
			localPath := fileURIToPath(w.WorkspaceURI)
			fmt.Fprintf(&b, "- `%s`", w.WorkspaceURI)
			if localPath != "" {
				if entries, err := readTopEntries(localPath, 12); err == nil && len(entries) > 0 {
					fmt.Fprintf(&b, " (%d top entries: %s)", len(entries), strings.Join(entries, ", "))
				} else if err != nil && !errors.Is(err, os.ErrNotExist) {
					fmt.Fprintf(&b, " (unreadable: %v)", err)
				}
			}
			b.WriteByte('\n')
		}
		if len(projects) > 0 {
			names := make([]string, 0, len(projects))
			for _, p := range projects {
				names = append(names, p.Name)
			}
			sort.Strings(names)
			fmt.Fprintf(&b, "- Saved projects: %s\n", strings.Join(names, ", "))
		}
	case strings.Contains(lower, "project"):
		if len(projects) == 0 {
			b.WriteString("\nNo projects are saved in state.json yet. Use CreateProject to add one.\n")
		} else {
			b.WriteString("\nSaved projects:\n")
			for _, p := range projects {
				status := "active"
				if p.Archived {
					status = "archived"
				}
				fmt.Fprintf(&b, "- %s (`%s`, %s)\n", p.Name, p.ID, status)
			}
		}
	case strings.Contains(lower, "skill") || strings.Contains(lower, "rule") || strings.Contains(lower, "workflow") || strings.Contains(lower, "mcp"):
		fmt.Fprintf(&b, "\nCustomizations persisted in state.json: %d skill(s), %d rule(s), %d workflow(s), %d MCP server(s).\n",
			len(skills), len(rules), len(workflows), len(mcps))
	default:
		fmt.Fprintf(&b, "\nReceived prompt: %q\n", truncate(userText, 240))
		if turnCount > 1 && rec != nil {
			prev := previousUserPrompt(rec, userText)
			if prev != "" {
				fmt.Fprintf(&b, "Previous turn context: %q\n", truncate(prev, 160))
			}
		}
		fmt.Fprintf(&b, "State summary: %d project(s), %d skill(s), %d rule(s), %d workflow(s), %d MCP server(s).\n",
			len(projects), len(skills), len(rules), len(workflows), len(mcps))
		b.WriteString("Set `AGY_LLM_API_KEY` (and optional `AGY_LLM_BASE_URL` / `AGY_LLM_MODEL`) to enable real OpenAI-compatible cloud completions.\n")
	}

	full := strings.TrimSpace(b.String())
	if onChunk != nil {
		// Emit deterministic chunked frames so streaming clients exercise incremental updates.
		chunks := splitIntoChunks(full, 64)
		var acc strings.Builder
		for _, ch := range chunks {
			if err := ctx.Err(); err != nil {
				return llmResult{}, err
			}
			acc.WriteString(ch)
			if err := onChunk(ch, acc.String()); err != nil {
				return llmResult{}, err
			}
		}
	}

	return llmResult{
		Text:     full,
		Thinking: "Running in deterministic local offline assistant mode because AGY_LLM_API_KEY is not set; reading local state.json and workspace metadata only.",
		Model:    model,
		Provider: "local-offline",
	}, nil
}

func splitIntoChunks(s string, approxRunes int) []string {
	if approxRunes <= 0 {
		return []string{s}
	}
	runes := []rune(s)
	if len(runes) <= approxRunes {
		return []string{s}
	}
	out := make([]string, 0, (len(runes)/approxRunes)+1)
	for i := 0; i < len(runes); i += approxRunes {
		end := i + approxRunes
		if end > len(runes) {
			end = len(runes)
		}
		out = append(out, string(runes[i:end]))
	}
	return out
}

func extractStepUserText(st TrajectoryStep) string {
	if st.UserInput == nil {
		return ""
	}
	if st.UserInput.UserResponse != "" {
		return st.UserInput.UserResponse
	}
	var parts []string
	for _, it := range st.UserInput.Items {
		if it.Text != "" {
			parts = append(parts, it.Text)
		}
	}
	return strings.Join(parts, "\n")
}

func previousUserPrompt(rec *TrajectoryRecord, current string) string {
	var prompts []string
	for _, st := range rec.Trajectory.Steps {
		if st.Type == "CORTEX_STEP_TYPE_USER_INPUT" {
			t := extractStepUserText(st)
			if t != "" {
				prompts = append(prompts, t)
			}
		}
	}
	if len(prompts) >= 2 && prompts[len(prompts)-1] == current {
		return prompts[len(prompts)-2]
	}
	if len(prompts) >= 1 && prompts[len(prompts)-1] != current {
		return prompts[len(prompts)-1]
	}
	return ""
}

func fileURIToPath(uri string) string {
	if !strings.HasPrefix(uri, "file://") {
		return ""
	}
	u, err := url.Parse(uri)
	if err != nil {
		return ""
	}
	return filepath.Clean(u.Path)
}

func readTopEntries(dir string, limit int) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() {
			name += "/"
		}
		names = append(names, name)
		if limit > 0 && len(names) >= limit {
			break
		}
	}
	return names, nil
}
