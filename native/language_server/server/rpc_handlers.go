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
}

func RegisterHandlers(router *ConnectRouter, env *ServerEnv) {
	// --- Exact exa.language_server_pb.LanguageServerService (2.43.1) ---

	router.HandleUnary("Heartbeat", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"lastExtensionHeartbeat": time.Now().UTC().Format(time.RFC3339),
		}, nil
	})

	router.HandleUnary("GetStatus", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"status": map[string]any{
				"level":   "STATUS_LEVEL_INFO",
				"message": fmt.Sprintf("standalone language_server %s ready (%d trajectories)", env.AppConfig.AppVersion, len(env.Store.SortedCascadeIDs())),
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
					"clientModelConfigs": env.DefaultMods,
				},
			},
			"planInfo": map[string]any{},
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

	router.HandleUnary("GetAllCascadeTrajectories", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			ExcludeSubtrajectories bool `json:"excludeSubtrajectories"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse GetAllCascadeTrajectoriesRequest: %v", err))
		}
		return map[string]any{
			"trajectorySummaries": env.Store.GetAllTrajectories(req.ExcludeSubtrajectories),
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
		return map[string]any{
			"trajectory":                rec.Trajectory,
			"status":                    rec.Summary.Status,
			"numTotalSteps":             uint32(len(rec.Trajectory.Steps)),
			"numTotalGeneratorMetadata": 0,
			"numTotalExecutorMetadata":  0,
		}, nil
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

	router.HandleUnary("SendUserCascadeMessage", func(_ context.Context, reqJSON []byte) (any, error) {
		var req struct {
			CascadeID string            `json:"cascadeId"`
			Items     []TextOrScopeItem `json:"items"`
		}
		if err := json.Unmarshal(reqJSON, &req); err != nil {
			return nil, NewConnectError("invalid_argument", fmt.Sprintf("parse SendUserCascadeMessageRequest: %v", err))
		}
		text := ""
		for _, item := range req.Items {
			if item.Text != "" {
				if text != "" {
					text += "\n"
				}
				text += item.Text
			}
		}
		if _, err := env.Store.AppendUserMessage(req.CascadeID, text); err != nil {
			if errors.Is(err, ErrInvalidArgument) || errors.Is(err, ErrTrajectoryNotFound) {
				return nil, err
			}
			return nil, err
		}
		return map[string]any{}, nil
	})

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

	// Additional boot RPCs directly invoked by web-bundle-2.43.1/main.js.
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
				"sandboxAvailable":                       false,
				"supportsRemoteSessionCancelRunningTurn": false,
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

	router.HandleUnary("GetMcpServerStates", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"states":    []any{},
			"isLoading": false,
		}, nil
	})

	router.HandleUnary("GetCustomizationStates", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"states": []any{},
		}, nil
	})

	router.HandleUnary("GetCascadeModelConfigData", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"clientModelConfigs": env.DefaultMods,
		}, nil
	})

	router.HandleUnary("ListAvailableModels", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"models":               []any{},
			"defaultAgentModelId":  "gemini-2.5-pro",
			"defaultThreadModelId": "gemini-2.5-flash",
		}, nil
	})

	router.HandleUnary("GetAvailableModels", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"response": map[string]any{},
		}, nil
	})

	router.HandleUnary("ListProjects", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"projectIds": []string{},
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

	router.HandleUnary("GetAllSkills", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"skills": []any{},
		}, nil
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

	router.HandleUnary("GetAllWorkflows", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"workflows": []any{},
		}, nil
	})

	router.HandleUnary("ListMcpPrompts", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"prompts": []any{},
		}, nil
	})

	router.HandleUnary("GetAllRules", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"memories": []any{},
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

	router.HandleUnary("RetrieveUserQuotaSummary", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"response":           map[string]any{},
			"fromBusinessAiCode": false,
		}, nil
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
				if err := emit(buildAgentStateUpdate(rec)); err != nil {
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
				if targetID != "" && upd.CascadeID != "" && upd.CascadeID != targetID {
					continue
				}
				id := upd.CascadeID
				if id == "" {
					id = targetID
				}
				if id == "" {
					continue
				}
				rec, err := env.Store.GetTrajectory(id)
				if err != nil {
					continue
				}
				if err := emit(buildAgentStateUpdate(rec)); err != nil {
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
		if err := emit(map[string]any{"states": []any{}, "isLoading": false}); err != nil {
			return err
		}
		<-ctx.Done()
		return ctx.Err()
	})

	router.HandleStream("SubscribeToSidecars", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		if err := emit(map[string]any{"sidecars": []any{}}); err != nil {
			return err
		}
		<-ctx.Done()
		return ctx.Err()
	})

	router.HandleStream("ProjectUpdatesStream", func(ctx context.Context, _ []byte, emit StreamEmitter) error {
		if err := emit(map[string]any{}); err != nil {
			return err
		}
		<-ctx.Done()
		return ctx.Err()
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

	// --- Compatibility RPCs (explicitly documented in README.md; not in 2.43.1 LanguageServerService proto) ---

	router.HandleUnary("ListMcpServers", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"servers": []any{},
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
			"clientModelConfigs": env.DefaultMods,
		}, nil
	})

	router.HandleUnary("GetCommandModelConfigs", func(_ context.Context, _ []byte) (any, error) {
		return map[string]any{
			"clientModelConfigs": env.DefaultMods,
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

func buildAgentStateUpdate(rec *TrajectoryRecord) map[string]any {
	return map[string]any{
		"update": map[string]any{
			"conversationId":     rec.CascadeID,
			"trajectoryId":       rec.Trajectory.TrajectoryID,
			"status":             rec.Summary.Status,
			"executableStatus":   rec.Summary.Status,
			"executorLoopStatus": rec.Summary.Status,
			"fullyIdle":          !rec.Summary.NotFullyIdle,
			"mainTrajectoryUpdate": map[string]any{
				"stepsUpdate": map[string]any{
					"steps":       rec.Trajectory.Steps,
					"totalLength": len(rec.Trajectory.Steps),
				},
			},
		},
	}
}

func defaultModelConfigs() []map[string]any {
	return []map[string]any{
		{
			"label":          "Gemini 2.5 Pro",
			"modelId":        "gemini-2.5-pro",
			"description":    "Local standalone server model metadata entry",
			"supportsImages": true,
		},
		{
			"label":          "Gemini 2.5 Flash",
			"modelId":        "gemini-2.5-flash",
			"description":    "Local standalone server model metadata entry",
			"supportsImages": true,
		},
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
