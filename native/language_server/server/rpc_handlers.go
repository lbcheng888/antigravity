package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

type ServerEnv struct {
	Store       *Store
	AppConfig   AppConfig
	DataDir     string
	HomeDir     string
	GeminiDir   string
	ConfigDir   string
	DefaultMods []map[string]any
	LLMConfig   LLMConfig
	ACPManager  *ACPManager
}

func RegisterHandlers(router *ConnectRouter, env *ServerEnv) {
	// --- Core exa.language_server_pb.LanguageServerService (2.43.1) ---

	router.HandleUnary("Heartbeat", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"lastExtensionHeartbeat": time.Now().UTC().Format(time.RFC3339),
		}, nil
	})

	router.HandleUnary("GetStatus", func(_ context.Context, _ []byte) (any, error) {
		mode := env.LLMConfig.ProviderName()
		return map[string]any{
			"status": map[string]any{
				"level":   "STATUS_LEVEL_INFO",
				"message": fmt.Sprintf("standalone language_server %s ready (%d trajectories, %d projects, llm=%s)", env.AppConfig.AppVersion, len(env.Store.SortedCascadeIDs()), len(env.Store.ListProjectIDs()), mode),
			},
		}, nil
	})

	router.HandleUnary("GetUserStatus", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"userStatus": map[string]any{
				"pro":                             false,
				"disableTelemetry":                true,
				"name":                            localUsername(),
				"email":                           localUsername() + "@localhost",
				"hasUsedAntigravity":              true,
				"acceptedLatestTermsOfService":    true,
				"userDataCollectionForceDisabled": true,
				"cascadeModelConfigData": map[string]any{
					"clientModelConfigs": env.modelConfigs(),
					"clientModelSorts":   defaultModelSorts(),
				},
			},
			"planInfo": map[string]any{
				"planName": func() string {
					switch env.LLMConfig.ProviderName() {
					case "agy-acp":
						return "Live agy-acp"
					case "agy-cli":
						return "Live agy-cli"
					case "openai-compatible":
						return "OpenAI-Compatible BYOK"
					default:
						return "Local Standalone"
					}
				}(),
			},
		}, nil
	})

	router.HandleUnary("GetUserSettings", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"userSettings": env.Store.GetUserSettings(),
		}, nil
	})

	router.HandleUnary("SetUserSettings", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			UserSettings map[string]any `json:"userSettings"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SetUserSettingsRequest: %v", err))
		}
		if req.UserSettings == nil {
			return nil, NewConnectError("invalid_argument", "userSettings object is required")
		}
		updated, err := env.Store.SetUserSettings(req.UserSettings)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"userSettings": updated,
		}, nil
	})

	// --- Cascades & Multi-turn Chat ---

	router.HandleUnary("GetAllCascadeTrajectories", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ExcludeSubtrajectories bool `json:"excludeSubtrajectories"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetAllCascadeTrajectoriesRequest: %v", err))
		}
		summaries := env.Store.GetAllTrajectories(req.ExcludeSubtrajectories)
		for id, sum := range summaries {
			if sid, pid := env.acpSessionInfo(id); sid != "" || pid > 0 {
				sum.ACPSessionID = sid
				sum.ACPPid = pid
				summaries[id] = sum
			}
		}
		return map[string]any{
			"trajectorySummaries": summaries,
		}, nil
	})

	router.HandleUnary("GetCascadeTrajectory", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID string `json:"cascadeId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetCascadeTrajectoryRequest: %v", err))
		}
		if req.CascadeID == "" {
			return nil, NewConnectError("invalid_argument", "cascadeId is required")
		}
		rec, err := env.Store.GetTrajectory(req.CascadeID)
		if err != nil {
			return nil, err
		}
		resp := map[string]any{
			"trajectory":                rec.Trajectory,
			"status":                    rec.Summary.Status,
			"numTotalSteps":             uint32(len(rec.Trajectory.Steps)),
			"numTotalGeneratorMetadata": 0,
			"numTotalExecutorMetadata":  0,
		}
		if rec.AgyConversationID != "" {
			resp["agyConversationId"] = rec.AgyConversationID
		}
		if sid, pid := env.acpSessionInfo(req.CascadeID); sid != "" || pid > 0 {
			if sid != "" {
				resp["acpSessionId"] = sid
			}
			if pid > 0 {
				resp["acpPid"] = pid
			}
		} else if env.LLMConfig.AgyACPEnabled() && rec.AgyConversationID != "" {
			resp["acpSessionId"] = rec.AgyConversationID
		}
		return resp, nil
	})

	router.HandleUnary("DeleteCascadeTrajectory", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID string `json:"cascadeId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse DeleteCascadeTrajectoryRequest: %v", err))
		}
		if err := env.Store.DeleteTrajectory(req.CascadeID); err != nil {
			return nil, err
		}
		if env.ACPManager != nil {
			env.ACPManager.CloseSession(req.CascadeID)
		}
		return map[string]any{}, nil
	})

	router.HandleUnary("CancelCascadeInvocation", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID string `json:"cascadeId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse CancelCascadeInvocationRequest: %v", err))
		}
		if strings.TrimSpace(req.CascadeID) == "" {
			return nil, NewConnectError("invalid_argument", "cascadeId is required")
		}
		canceled := false
		if env.ACPManager != nil {
			canceled = env.ACPManager.CancelCascade(req.CascadeID)
		} else {
			env.Store.CancelPendingInteractionsForCascade(req.CascadeID)
		}
		return map[string]any{
			"cascadeId": req.CascadeID,
			"canceled":  canceled,
		}, nil
	})

	router.HandleUnary("GetPendingInteractions", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID string `json:"cascadeId"`
		}
		if len(reqJSON) > 0 {
			if err := json.Unmarshal(reqJSON, &req); err != nil {
				return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetPendingInteractionsRequest: %v", err))
			}
		}
		return map[string]any{
			"interactions": env.Store.ListPendingInteractions(strings.TrimSpace(req.CascadeID)),
		}, nil
	})

	router.HandleUnary("HandleCascadeUserInteraction", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			InteractionID string `json:"interactionId"`
			CascadeID     string `json:"cascadeId"`
			Decision      string `json:"decision"`
			OptionID      string `json:"optionId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse HandleCascadeUserInteractionRequest: %v", err))
		}
		inter, res, err := env.Store.ResolvePendingInteraction(
			strings.TrimSpace(req.InteractionID),
			strings.TrimSpace(req.CascadeID),
			strings.ToLower(strings.TrimSpace(req.Decision)),
			strings.TrimSpace(req.OptionID),
		)
		if err != nil {
			if errors.Is(err, ErrItemNotFound) {
				return nil, NewConnectError("not_found", fmt.Sprintf("pending interaction %q not found", req.InteractionID))
			}
			if errors.Is(err, ErrInvalidArgument) {
				return nil, NewConnectError("invalid_argument", err.Error())
			}
			return nil, err
		}
		resp := map[string]any{
			"interactionId": inter.ID,
			"cascadeId":     inter.CascadeID,
			"resolved":      true,
			"outcome":       res.Outcome,
		}
		if res.OptionID != "" {
			resp["optionId"] = res.OptionID
		}
		return resp, nil
	})

	router.HandleUnary("GetTrajectoryTurns", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID   string   `json:"cascadeId"`
			StepIndices []uint32 `json:"stepIndices"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetTrajectoryTurnsRequest: %v", err))
		}
		if req.CascadeID == "" {
			return nil, NewConnectError("invalid_argument", "cascadeId is required")
		}
		rec, err := env.Store.GetTrajectory(req.CascadeID)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"turns": BuildTurns(rec, req.StepIndices),
		}, nil
	})

	router.HandleUnary("GetChapterTitles", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID string      `json:"cascadeId"`
			Ranges    []StepRange `json:"ranges"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetChapterTitlesRequest: %v", err))
		}
		if req.CascadeID == "" {
			return nil, NewConnectError("invalid_argument", "cascadeId is required")
		}
		rec, err := env.Store.GetTrajectory(req.CascadeID)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"chapters": BuildChapters(rec, req.Ranges),
		}, nil
	})

	router.HandleUnary("StartCascade", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID            string   `json:"cascadeId"`
			WorkspaceURIs        []string `json:"workspaceUris"`
			OverrideWorkspaceURI []string `json:"overrideWorkspaceUris"`
			ParentConversationID string   `json:"parentConversationId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse StartCascadeRequest: %v", err))
		}
		uris := req.WorkspaceURIs
		if len(req.OverrideWorkspaceURI) > 0 {
			uris = req.OverrideWorkspaceURI
		}
		rec, err := env.Store.StartCascade(req.CascadeID, uris, req.ParentConversationID)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"cascadeId":     rec.CascadeID,
			"workspaceUris": rec.WorkspaceURIs,
		}, nil
	})

	router.HandleUnary("SendUserCascadeMessage", func(ctx context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID     string            `json:"cascadeId"`
			Items         []TextOrScopeItem `json:"items"`
			Model         string            `json:"model"`
			ModelID       string            `json:"modelId"`
			Mode          string            `json:"mode"`
			CascadeConfig struct {
				PlannerConfig struct {
					RequestedModel struct {
						Model string `json:"model"`
					} `json:"requestedModel"`
				} `json:"plannerConfig"`
			} `json:"cascadeConfig"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SendUserCascadeMessageRequest: %v", err))
		}
		mode, err := normalizeACPMode(req.Mode)
		if err != nil {
			return nil, err
		}
		var parts []string
		for _, item := range req.Items {
			if item.Text != "" {
				parts = append(parts, item.Text)
			}
		}
		text := strings.Join(parts, "\n")

		requestedModel := req.ModelID
		if requestedModel == "" {
			requestedModel = req.Model
		}
		if requestedModel == "" {
			requestedModel = req.CascadeConfig.PlannerConfig.RequestedModel.Model
		}
		if requestedModel == "" {
			if sel, ok := env.Store.GetUserSettings()["lastSelectedModelName"].(string); ok && sel != "" {
				requestedModel = sel
			}
		}

		rec, stepIdx, err := env.Store.BeginAssistantTurn(req.CascadeID, text)
		if err != nil {
			return nil, err
		}

		if env.LLMConfig.AgyACPEnabled() && env.ACPManager != nil {
			var (
				liveMu      sync.Mutex
				liveText    string
				liveThought string
			)
			acpRes, acpErr := env.ACPManager.RunTurn(
				ctx,
				env.LLMConfig,
				rec,
				req.CascadeID,
				text,
				requestedModel,
				mode,
				ACPTurnCallbacks{
					OnTextDelta: func(_, accumulated string) {
						liveMu.Lock()
						liveText = accumulated
						th := liveThought
						liveMu.Unlock()
						env.Store.UpdateAssistantTurn(req.CascadeID, stepIdx, accumulated, th)
					},
					OnThoughtDelta: func(_, accumulated string) {
						liveMu.Lock()
						liveThought = accumulated
						tx := liveText
						liveMu.Unlock()
						env.Store.UpdateAssistantTurn(req.CascadeID, stepIdx, tx, accumulated)
					},
					OnToolCall: func(tc ToolCallRecord) {
						env.Store.UpsertAssistantToolCall(req.CascadeID, stepIdx, tc)
					},
				},
			)
			if acpErr != nil {
				if acpRes.Canceled || errors.Is(acpErr, context.Canceled) {
					_, _ = env.Store.CancelAssistantTurn(req.CascadeID, stepIdx, acpRes.Text, acpRes.Thinking, acpRes.ToolCalls)
					return nil, acpErr
				}
				_, _ = env.Store.FailAssistantTurn(req.CascadeID, stepIdx, acpErr.Error())
				return nil, acpErr
			}
			if acpRes.SessionID != "" {
				_ = env.Store.SetAgyConversationID(req.CascadeID, acpRes.SessionID)
			}
			updated, err := env.Store.FinishAssistantTurn(req.CascadeID, stepIdx, acpRes.Text, acpRes.Thinking)
			if err != nil {
				return nil, err
			}
			resp := map[string]any{
				"cascadeId": updated.CascadeID,
				"stepCount": updated.Summary.StepCount,
				"model":     acpRes.Model,
				"provider":  "agy-acp",
				"mode":      acpRes.Mode,
			}
			if acpRes.SessionID != "" {
				resp["agyConversationId"] = acpRes.SessionID
				resp["acpSessionId"] = acpRes.SessionID
			}
			if acpRes.PID > 0 {
				resp["acpPid"] = acpRes.PID
			}
			return resp, nil
		}

		res, genErr := GenerateReply(ctx, env.LLMConfig, env.Store, rec, text, requestedModel, func(_, accumulated string) error {
			env.Store.UpdateAssistantTurn(req.CascadeID, stepIdx, accumulated, "")
			return nil
		})
		if genErr != nil {
			_, _ = env.Store.FailAssistantTurn(req.CascadeID, stepIdx, genErr.Error())
			return nil, genErr
		}

		if res.ConversationID != "" {
			_ = env.Store.SetAgyConversationID(req.CascadeID, res.ConversationID)
		}
		updated, err := env.Store.FinishAssistantTurn(req.CascadeID, stepIdx, res.Text, res.Thinking)
		if err != nil {
			return nil, err
		}
		resp := map[string]any{
			"cascadeId": updated.CascadeID,
			"stepCount": updated.Summary.StepCount,
			"model":     res.Model,
			"provider":  res.Provider,
			"mode":      mode,
		}
		if res.ConversationID != "" {
			resp["agyConversationId"] = res.ConversationID
		}
		return resp, nil
	})

	router.HandleUnary("GetModelResponse", func(ctx context.Context, reqJSON []byte) (any, error) {
		var req struct {
			Prompt    string `json:"prompt"`
			Model     string `json:"model"`
			ModelID   string `json:"modelId"`
			CascadeID string `json:"cascadeId"`
			Mode      string `json:"mode"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetModelResponseRequest: %v", err))
		}
		if strings.TrimSpace(req.Prompt) == "" {
			return nil, NewConnectError("invalid_argument", "prompt is required")
		}
		mode, err := normalizeACPMode(req.Mode)
		if err != nil {
			return nil, err
		}
		var rec *TrajectoryRecord
		if req.CascadeID != "" {
			rec, _ = env.Store.GetTrajectory(req.CascadeID)
		}
		model := req.ModelID
		if model == "" {
			model = req.Model
		}
		if env.LLMConfig.AgyACPEnabled() && env.ACPManager != nil {
			cid := req.CascadeID
			if cid == "" {
				cid = "__stateless__"
			}
			acpRes, err := env.ACPManager.RunTurn(ctx, env.LLMConfig, rec, cid, req.Prompt, model, mode, ACPTurnCallbacks{})
			if err != nil {
				return nil, err
			}
			if req.CascadeID != "" && acpRes.SessionID != "" {
				_ = env.Store.SetAgyConversationID(req.CascadeID, acpRes.SessionID)
			}
			resp := map[string]any{
				"response": acpRes.Text,
				"model":    acpRes.Model,
				"provider": "agy-acp",
				"mode":     acpRes.Mode,
			}
			if acpRes.SessionID != "" {
				resp["agyConversationId"] = acpRes.SessionID
				resp["acpSessionId"] = acpRes.SessionID
			}
			if acpRes.PID > 0 {
				resp["acpPid"] = acpRes.PID
			}
			return resp, nil
		}
		res, err := GenerateReply(ctx, env.LLMConfig, env.Store, rec, req.Prompt, model, nil)
		if err != nil {
			return nil, err
		}
		if req.CascadeID != "" && res.ConversationID != "" {
			_ = env.Store.SetAgyConversationID(req.CascadeID, res.ConversationID)
		}
		resp := map[string]any{
			"response": res.Text,
			"model":    res.Model,
			"provider": res.Provider,
		}
		if res.ConversationID != "" {
			resp["agyConversationId"] = res.ConversationID
		}
		return resp, nil
	})

	router.HandleStream("StreamModelResponse", func(ctx context.Context, reqJSON []byte, emit StreamEmitter) error {
		var req struct {
			Prompt    string `json:"prompt"`
			Model     string `json:"model"`
			ModelID   string `json:"modelId"`
			CascadeID string `json:"cascadeId"`
			Mode      string `json:"mode"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return NewConnectError("invalid_argument", fmt.Sprintf("parse StreamModelResponseRequest: %v", err))
		}
		if strings.TrimSpace(req.Prompt) == "" {
			return NewConnectError("invalid_argument", "prompt is required")
		}
		mode, err := normalizeACPMode(req.Mode)
		if err != nil {
			return err
		}
		var rec *TrajectoryRecord
		if req.CascadeID != "" {
			rec, _ = env.Store.GetTrajectory(req.CascadeID)
		}
		model := req.ModelID
		if model == "" {
			model = req.Model
		}
		if env.LLMConfig.AgyACPEnabled() && env.ACPManager != nil {
			cid := req.CascadeID
			if cid == "" {
				cid = "__stateless__"
			}
			var emitErrMu sync.Mutex
			var emitErr error
			acpRes, err := env.ACPManager.RunTurn(ctx, env.LLMConfig, rec, cid, req.Prompt, model, mode, ACPTurnCallbacks{
				OnTextDelta: func(delta, _ string) {
					emitErrMu.Lock()
					if emitErr != nil {
						emitErrMu.Unlock()
						return
					}
					emitErrMu.Unlock()
					if e := emit(map[string]any{"response": delta}); e != nil {
						emitErrMu.Lock()
						emitErr = e
						emitErrMu.Unlock()
					}
				},
			})
			if err != nil {
				return err
			}
			emitErrMu.Lock()
			firstEmitErr := emitErr
			emitErrMu.Unlock()
			if firstEmitErr != nil {
				return firstEmitErr
			}
			if req.CascadeID != "" && acpRes.SessionID != "" {
				_ = env.Store.SetAgyConversationID(req.CascadeID, acpRes.SessionID)
			}
			return nil
		}
		res, err := GenerateReply(ctx, env.LLMConfig, env.Store, rec, req.Prompt, model, func(delta, _ string) error {
			return emit(map[string]any{
				"response": delta,
			})
		})
		if err != nil {
			return err
		}
		if req.CascadeID != "" && res.ConversationID != "" {
			_ = env.Store.SetAgyConversationID(req.CascadeID, res.ConversationID)
		}
		return nil
	})

	// --- Workspaces & Server Configuration ---

	router.HandleUnary("GetWorkingDirectories", func(_ context.Context, _ []byte) (any, error) {
		ws := env.Store.GetWorkspaces()
		dirs := make([]WorkingDirectoryInfo, 0, len(ws))
		for _, w := range ws {
			dirs = append(dirs, WorkingDirectoryInfo{
				AbsoluteURI:  w.WorkspaceURI,
				RelativePath: ".",
				Status:       "WORKING_DIRECTORY_STATUS_READY",
			})
		}
		return map[string]any{
			"directories": dirs,
		}, nil
	})

	router.HandleUnary("GetWorkspaceInfos", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"homeDirPath":    env.HomeDir,
			"homeDirUri":     "file://" + filepath.ToSlash(env.HomeDir),
			"geminiDirUri":   "file://" + filepath.ToSlash(env.GeminiDir),
			"workspaceInfos": env.Store.GetWorkspaces(),
		}, nil
	})

	router.HandleUnary("GetServerConfiguration", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"config": map[string]any{
				"devMode":                                env.AppConfig.DevMode,
				"isGoogleEnvironment":                    false,
				"standalone":                             true,
				"isJetski":                               true,
				"appDataDir":                             env.DataDir,
				"configDir":                              env.ConfigDir,
				"antigravityHub":                         true,
				"sandboxAvailable":                       env.LLMConfig.AgyACPEnabled() && env.LLMConfig.AgyACPSandboxEnabled(),
				"supportsRemoteSessionCancelRunningTurn": true,
			},
		}, nil
	})

	router.HandleUnary("GetAuthStatus", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"authResult": map[string]any{
				"hasValidAuth": true,
				"uiMessage":    "Local standalone server session",
			},
		}, nil
	})

	router.HandleUnary("HasAuthToken", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"hasToken":                true,
			"hasUncommittedCandidate": false,
			"sessionGeneration":       1,
		}, nil
	})

	router.HandleUnary("GetLocalUserInfo", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"username":    localUsername(),
			"homeDirUri":  "file://" + filepath.ToSlash(env.HomeDir),
			"machineType": runtime.GOOS + "/" + runtime.GOARCH,
		}, nil
	})

	// --- Models & Quota ---

	router.HandleUnary("GetCascadeModelConfigData", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"clientModelConfigs": env.modelConfigs(),
			"clientModelSorts":   defaultModelSorts(),
		}, nil
	})

	router.HandleUnary("ListAvailableModels", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"models":               defaultAvailableModelsList(),
			"defaultAgentModelId":  defaultAgentModelID,
			"defaultThreadModelId": defaultThreadModelID,
		}, nil
	})

	router.HandleUnary("GetAvailableModels", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"response": map[string]any{
				"models":               defaultAvailableModelsList(),
				"defaultAgentModelId":  defaultAgentModelID,
				"defaultThreadModelId": defaultThreadModelID,
			},
		}, nil
	})

	router.HandleUnary("RetrieveUserQuotaSummary", func(_ context.Context, _ []byte) (any, error) {
		return defaultQuotaSummary(env.LLMConfig), nil
	})

	router.HandleUnary("GetUserQuotaSummary", func(_ context.Context, _ []byte) (any, error) {
		return defaultQuotaSummary(env.LLMConfig), nil
	})

	// --- Projects CRUD (persisted atomically in state.json) ---

	router.HandleUnary("ListProjects", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"projectIds": env.Store.ListProjectIDs(),
		}, nil
	})

	router.HandleUnary("ReadProject", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse ReadProjectRequest: %v", err))
		}
		if req.ID == "" {
			return nil, NewConnectError("invalid_argument", "project id is required")
		}
		p, err := env.Store.GetProject(req.ID)
		if err != nil {
			if errors.Is(err, ErrProjectNotFound) {
				return map[string]any{
					"notFoundOnDisk": true,
					"errorMessage":   fmt.Sprintf("project %q not found", req.ID),
				}, nil
			}
			return nil, err
		}
		return map[string]any{
			"project":        p,
			"notFoundOnDisk": false,
			"errorMessage":   "",
		}, nil
	})

	router.HandleUnary("ReadProjects", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			IDs []string `json:"ids"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse ReadProjectsRequest: %v", err))
		}
		projects := make([]*ProjectRecord, 0, len(req.IDs))
		notFound := []string{}
		for _, id := range req.IDs {
			p, err := env.Store.GetProject(id)
			if err != nil {
				if errors.Is(err, ErrProjectNotFound) {
					notFound = append(notFound, id)
					continue
				}
				return nil, err
			}
			projects = append(projects, p)
		}
		return map[string]any{
			"projects":    projects,
			"notFoundIds": notFound,
		}, nil
	})

	router.HandleUnary("CreateProject", func(_ context.Context, reqJSON []byte) (any, error) {
		var req ProjectRecord
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse CreateProjectRequest: %v", err))
		}
		created, err := env.Store.CreateProject(req)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"project": created,
		}, nil
	})

	router.HandleUnary("UpdateProject", func(_ context.Context, reqJSON []byte) (any, error) {
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(reqJSON, &raw); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse UpdateProjectRequest: %v", err))
		}
		var req ProjectRecord
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse UpdateProjectRequest: %v", err))
		}
		_, hasName := raw["name"]
		_, hasDesc := raw["description"]
		_, hasRes := raw["projectResources"]
		_, hasSettings := raw["settings"]
		_, hasWSOnly := raw["isWorkspaceOnly"]
		_, hasArch := raw["archived"]
		updated, err := env.Store.UpdateProject(req, hasName, hasDesc, hasRes, hasSettings, hasWSOnly, hasArch)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"project": updated,
		}, nil
	})

	router.HandleUnary("SetProjectArchived", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ID       string `json:"id"`
			Archived bool   `json:"archived"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SetProjectArchivedRequest: %v", err))
		}
		updated, err := env.Store.SetProjectArchived(req.ID, req.Archived)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"project": updated,
		}, nil
	})

	router.HandleUnary("DeleteProject", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse DeleteProjectRequest: %v", err))
		}
		if err := env.Store.DeleteProject(req.ID); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})

	// --- Skills CRUD (persisted atomically in state.json) ---

	router.HandleUnary("GetAllSkills", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"skills": env.Store.ListSkills(),
		}, nil
	})

	router.HandleUnary("UploadSkill", func(_ context.Context, reqJSON []byte) (any, error) {
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(reqJSON, &raw); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse UploadSkillRequest: %v", err))
		}
		var req SkillRecord
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse UploadSkillRequest: %v", err))
		}
		if _, hasEnabled := raw["enabled"]; !hasEnabled {
			req.Enabled = true
		}
		saved, err := env.Store.UpsertSkill(req)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"skill": saved,
		}, nil
	})

	router.HandleUnary("DeleteSkill", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			SkillID string `json:"skillId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse DeleteSkillRequest: %v", err))
		}
		if err := env.Store.DeleteSkill(req.SkillID); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})

	// --- Rules CRUD (persisted atomically in state.json) ---

	router.HandleUnary("GetAllRules", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"memories": env.Store.ListRules(),
		}, nil
	})

	router.HandleUnary("SaveRule", func(_ context.Context, reqJSON []byte) (any, error) {
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(reqJSON, &raw); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SaveRuleRequest: %v", err))
		}
		var req RuleRecord
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SaveRuleRequest: %v", err))
		}
		if _, hasEnabled := raw["enabled"]; !hasEnabled {
			req.Enabled = true
		}
		saved, err := env.Store.UpsertRule(req)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"memory": saved,
		}, nil
	})

	router.HandleUnary("DeleteRule", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse DeleteRuleRequest: %v", err))
		}
		if err := env.Store.DeleteRule(req.ID); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})

	// --- Workflows CRUD (persisted atomically in state.json) ---

	router.HandleUnary("GetAllWorkflows", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"workflows": env.Store.ListWorkflows(),
		}, nil
	})

	router.HandleUnary("SaveWorkflow", func(_ context.Context, reqJSON []byte) (any, error) {
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(reqJSON, &raw); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SaveWorkflowRequest: %v", err))
		}
		var req WorkflowRecord
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SaveWorkflowRequest: %v", err))
		}
		if _, hasEnabled := raw["enabled"]; !hasEnabled {
			req.Enabled = true
		}
		saved, err := env.Store.UpsertWorkflow(req)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"workflow": saved,
		}, nil
	})

	router.HandleUnary("DeleteWorkflow", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse DeleteWorkflowRequest: %v", err))
		}
		if err := env.Store.DeleteWorkflow(req.ID); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})

	// --- MCP Servers CRUD (persisted atomically in state.json) ---

	router.HandleUnary("GetMcpServerStates", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"states":    env.Store.ListMcpServers(),
			"isLoading": false,
		}, nil
	})

	router.HandleUnary("RefreshMcpServers", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"states":    env.Store.ListMcpServers(),
			"isLoading": false,
		}, nil
	})

	router.HandleUnary("SaveMcpServer", func(_ context.Context, reqJSON []byte) (any, error) {
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(reqJSON, &raw); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SaveMcpServerRequest: %v", err))
		}
		var req McpServerRecord
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SaveMcpServerRequest: %v", err))
		}
		if _, hasEnabled := raw["enabled"]; !hasEnabled {
			req.Enabled = true
		}
		saved, err := env.Store.UpsertMcpServer(req)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"state": saved,
		}, nil
	})

	router.HandleUnary("ToggleMcpServer", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ServerName string `json:"serverName"`
			Enabled    bool   `json:"enabled"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse ToggleMcpServerRequest: %v", err))
		}
		updated, err := env.Store.ToggleMcpServer(req.ServerName, req.Enabled)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"state": updated,
		}, nil
	})

	router.HandleUnary("DeleteMcpServer", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ServerName string `json:"serverName"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse DeleteMcpServerRequest: %v", err))
		}
		if err := env.Store.DeleteMcpServer(req.ServerName); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})

	// --- Remaining Boot & Settings RPCs ---

	router.HandleUnary("GetCustomizationStates", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"states": []any{},
		}, nil
	})

	router.HandleUnary("GetCascadeNuxes", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"nuxes": []any{},
		}, nil
	})

	router.HandleUnary("GetUpdateStatus", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"status": map[string]any{},
		}, nil
	})

	router.HandleUnary("GetPermissionSettings", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"globalPreset":             "AGENT_PERMISSION_PRESET_UNSPECIFIED",
			"globalArtifactReviewMode": "ARTIFACT_REVIEW_MODE_UNSPECIFIED",
		}, nil
	})

	router.HandleUnary("RecordAnalyticsEvent", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			EventName string            `json:"eventName"`
			Extra     map[string]string `json:"extra"`
			Events    []struct {
				EventName string            `json:"eventName"`
				Extra     map[string]string `json:"extra"`
			} `json:"events"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse RecordAnalyticsEventRequest: %v", err))
		}
		now := time.Now().UTC().Format(time.RFC3339)
		recs := make([]ClientEventRecord, 0, len(req.Events)+1)
		if req.EventName != "" {
			recs = append(recs, ClientEventRecord{
				EventName: req.EventName,
				Timestamp: now,
				Extra:     req.Extra,
				SourceRPC: "RecordAnalyticsEvent",
			})
		}
		for _, ev := range req.Events {
			if ev.EventName != "" {
				recs = append(recs, ClientEventRecord{
					EventName: ev.EventName,
					Timestamp: now,
					Extra:     ev.Extra,
					SourceRPC: "RecordAnalyticsEvent",
				})
			}
		}
		if err := env.Store.RecordEvents(recs); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})

	router.HandleUnary("FetchAdminControls", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"adminControlsApplicable": false,
		}, nil
	})

	router.HandleUnary("GetMendelFlags", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"experimentConfig": map[string]any{},
			"webrtcMeshReady":  false,
		}, nil
	})

	router.HandleUnary("WarmUpEnvironment", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{}, nil
	})

	router.HandleUnary("GetRemoteControlInfo", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"enabled":            false,
			"instanceId":         "",
			"companionOrigin":    "",
			"enterpriseMode":     false,
			"hostPairingEnabled": false,
		}, nil
	})

	router.HandleUnary("ListRemotePlugins", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"plugins": []any{},
		}, nil
	})

	router.HandleUnary("ListMcpPrompts", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"prompts": []any{},
		}, nil
	})

	router.HandleUnary("GetAgentScripts", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"agentScripts":        []any{},
			"agentCustomizations": []any{},
		}, nil
	})

	router.HandleUnary("GetAllPlugins", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"plugins": []any{},
		}, nil
	})

	router.HandleUnary("GetSidecars", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"sidecars": []any{},
		}, nil
	})

	router.HandleUnary("RecordError", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ErrorTrace struct {
				ErrorMessage string `json:"errorMessage"`
			} `json:"errorTrace"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse RecordErrorRequest: %v", err))
		}
		extra := map[string]string{}
		if req.ErrorTrace.ErrorMessage != "" {
			extra["errorMessage"] = truncate(req.ErrorTrace.ErrorMessage, 256)
		}
		if err := env.Store.RecordEvents([]ClientEventRecord{
			{
				EventName: "client_error",
				Timestamp: time.Now().UTC().Format(time.RFC3339),
				Extra:     extra,
				SourceRPC: "RecordError",
			},
		}); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})

	router.HandleUnary("FetchUserInfo", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"userSettings":         env.Store.GetUserSettings(),
			"telemetryLockRelaxed": false,
		}, nil
	})

	router.HandleUnary("JetboxReadAppState", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{}, nil
	})

	router.HandleUnary("JetboxReadUserConfig", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{}, nil
	})

	router.HandleUnary("ListPluginPermissionGrants", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"grants": []any{},
		}, nil
	})

	// --- Server-streaming RPCs (2.43.1) ---

	router.HandleStream("StreamAgentStateUpdates", func(ctx context.Context, reqJSON []byte, emit StreamEmitter) error {
		var req struct {
			ConversationID string `json:"conversationId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return NewConnectError("invalid_argument", fmt.Sprintf("parse StreamAgentStateUpdatesRequest: %v", err))
		}
		targetID := req.ConversationID
		if targetID == "" {
			ids := env.Store.SortedCascadeIDs()
			if len(ids) > 0 {
				targetID = ids[0]
			}
		}

		subID, ch := env.Store.Subscribe()
		defer env.Store.Unsubscribe(subID)

		if targetID != "" {
			if rec, err := env.Store.GetTrajectory(targetID); err == nil {
				if err := emit(buildAgentStateUpdate(rec, env)); err != nil {
					return err
				}
			}
		}

		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case upd, ok := <-ch:
				if !ok {
					return nil
				}
				if upd.CascadeID == "" {
					continue
				}
				if targetID != "" && upd.CascadeID != targetID {
					continue
				}
				rec, err := env.Store.GetTrajectory(upd.CascadeID)
				if err != nil {
					continue
				}
				if err := emit(buildAgentStateUpdate(rec, env)); err != nil {
					return err
				}
			}
		}
	})

	router.HandleStream("StreamCascadeReactiveUpdates", func(ctx context.Context, reqJSON []byte, emit StreamEmitter) error {
		var req struct {
			ProtocolVersion uint32 `json:"protocolVersion"`
			ID              string `json:"id"`
			SubscriberID    string `json:"subscriberId"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return NewConnectError("invalid_argument", fmt.Sprintf("parse StreamReactiveUpdatesRequest: %v", err))
		}

		subID, ch := env.Store.Subscribe()
		defer env.Store.Unsubscribe(subID)

		if err := emit(map[string]any{
			"version": fmt.Sprintf("%d", env.Store.Version()),
		}); err != nil {
			return err
		}

		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case upd, ok := <-ch:
				if !ok {
					return nil
				}
				if req.ID != "" && upd.CascadeID != "" && upd.CascadeID != req.ID {
					continue
				}
				if err := emit(map[string]any{
					"version": fmt.Sprintf("%d", upd.Version),
				}); err != nil {
					return err
				}
			}
		}
	})

	router.HandleStream("SubscribeToMcpServerStates", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		subID, ch := env.Store.Subscribe()
		defer env.Store.Unsubscribe(subID)

		if err := emit(map[string]any{
			"states":    env.Store.ListMcpServers(),
			"isLoading": false,
		}); err != nil {
			return err
		}
		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case upd, ok := <-ch:
				if !ok {
					return nil
				}
				if upd.Kind != "mcp" {
					continue
				}
				if err := emit(map[string]any{
					"states":    env.Store.ListMcpServers(),
					"isLoading": false,
				}); err != nil {
					return err
				}
			}
		}
	})

	router.HandleStream("SubscribeToSidecars", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		if err := emit(map[string]any{"sidecars": []any{}}); err != nil {
			return err
		}
		<-ctx.Done()
		return ctx.Err()
	})

	router.HandleStream("ProjectUpdatesStream", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		subID, ch := env.Store.Subscribe()
		defer env.Store.Unsubscribe(subID)

		if err := emit(map[string]any{
			"projectList": map[string]any{
				"projectIds": env.Store.ListProjectIDs(),
			},
		}); err != nil {
			return err
		}
		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case upd, ok := <-ch:
				if !ok {
					return nil
				}
				switch upd.Kind {
				case "project_created", "project_deleted":
					if err := emit(map[string]any{
						"projectList": map[string]any{
							"projectIds": env.Store.ListProjectIDs(),
						},
					}); err != nil {
						return err
					}
				case "project_updated":
					if err := emit(map[string]any{
						"projectUpdatedId": upd.ProjectID,
					}); err != nil {
						return err
					}
				}
			}
		}
	})

	router.HandleStream("JetboxSubscribeToState", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		if err := emit(map[string]any{}); err != nil {
			return err
		}
		<-ctx.Done()
		return ctx.Err()
	})

	router.HandleStream("JetboxSubscribeToSummaries", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		subID, ch := env.Store.Subscribe()
		defer env.Store.Unsubscribe(subID)

		if err := emit(map[string]any{
			"updates":                 env.Store.GetAllTrajectories(false),
			"deletes":                 []string{},
			"listingPermissionDenied": false,
		}); err != nil {
			return err
		}

		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case upd, ok := <-ch:
				if !ok {
					return nil
				}
				if upd.CascadeID == "" {
					continue
				}
				if upd.Kind == "cascade_deleted" {
					if err := emit(map[string]any{
						"updates":                 map[string]CascadeTrajectorySummary{},
						"deletes":                 []string{upd.CascadeID},
						"listingPermissionDenied": false,
					}); err != nil {
						return err
					}
					continue
				}
				rec, err := env.Store.GetTrajectory(upd.CascadeID)
				if err != nil {
					continue
				}
				if err := emit(map[string]any{
					"updates": map[string]CascadeTrajectorySummary{
						rec.CascadeID: rec.Summary,
					},
					"deletes":                 []string{},
					"listingPermissionDenied": false,
				}); err != nil {
					return err
				}
			}
		}
	})

	router.HandleStream("SubscribeToNuxes", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		if err := emit(map[string]any{
			"catalogNuxes":    []any{},
			"ephemeralEvents": []any{},
			"catalogLoaded":   true,
		}); err != nil {
			return err
		}
		<-ctx.Done()
		return ctx.Err()
	})

	router.HandleStream("SubscribeToPlugins", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		if err := emit(map[string]any{
			"plugins": []any{},
		}); err != nil {
			return err
		}
		<-ctx.Done()
		return ctx.Err()
	})

	// --- Compatibility RPCs (explicitly documented in README.md) ---

	router.HandleUnary("GetProject", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetProjectRequest: %v", err))
		}
		p, err := env.Store.GetProject(req.ID)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"project": p,
		}, nil
	})

	router.HandleUnary("ListMcpServers", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"servers": env.Store.ListMcpServers(),
		}, nil
	})

	router.HandleUnary("GetCustomizations", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"customizations": []any{},
		}, nil
	})

	router.HandleUnary("GetUnleashData", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"context": map[string]any{
				"appName":     env.AppConfig.ProductName,
				"appVersion":  env.AppConfig.AppVersion,
				"environment": env.AppConfig.ReleaseChannel,
			},
			"experimentConfig": map[string]any{},
			"flags":            []any{},
		}, nil
	})

	router.HandleUnary("GetModelConfigs", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"clientModelConfigs": env.modelConfigs(),
			"clientModelSorts":   defaultModelSorts(),
		}, nil
	})

	router.HandleUnary("GetCommandModelConfigs", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"clientModelConfigs": env.modelConfigs(),
			"clientModelSorts":   defaultModelSorts(),
		}, nil
	})

	router.HandleUnary("RecordClientEvent", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			EventName string            `json:"eventName"`
			EventType string            `json:"eventType"`
			Extra     map[string]string `json:"extra"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse RecordClientEventRequest: %v", err))
		}
		name := req.EventName
		if name == "" {
			name = req.EventType
		}
		if name == "" {
			name = "client_event"
		}
		if err := env.Store.RecordEvents([]ClientEventRecord{
			{
				EventName: name,
				Timestamp: time.Now().UTC().Format(time.RFC3339),
				Extra:     req.Extra,
				SourceRPC: "RecordClientEvent",
			},
		}); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	})
}

func (env *ServerEnv) modelConfigs() []map[string]any {
	if len(env.DefaultMods) > 0 {
		return env.DefaultMods
	}
	return defaultModelConfigs()
}

func (env *ServerEnv) acpSessionInfo(cascadeID string) (string, int) {
	if env == nil || env.ACPManager == nil {
		return "", 0
	}
	return env.ACPManager.SessionInfo(cascadeID)
}

func buildAgentStateUpdate(rec *TrajectoryRecord, env *ServerEnv) map[string]any {
	upd := map[string]any{
		"conversationId":      rec.CascadeID,
		"trajectoryId":        rec.Trajectory.TrajectoryID,
		"status":              rec.Summary.Status,
		"executableStatus":    rec.Summary.Status,
		"executorLoopStatus":  rec.Summary.Status,
		"fullyIdle":           !rec.Summary.NotFullyIdle,
		"pendingInteractions": env.Store.ListPendingInteractions(rec.CascadeID),
		"mainTrajectoryUpdate": map[string]any{
			"stepsUpdate": map[string]any{
				"steps":       rec.Trajectory.Steps,
				"totalLength": len(rec.Trajectory.Steps),
			},
		},
	}
	if sid, pid := env.acpSessionInfo(rec.CascadeID); sid != "" || pid > 0 {
		if sid != "" {
			upd["acpSessionId"] = sid
		}
		if pid > 0 {
			upd["acpPid"] = pid
		}
	} else if env != nil && env.LLMConfig.AgyACPEnabled() && rec.AgyConversationID != "" {
		upd["acpSessionId"] = rec.AgyConversationID
	}
	return map[string]any{
		"update": upd,
	}
}

func localUsername() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	if name := os.Getenv("USER"); name != "" {
		return name
	}
	return "local"
}
