package main

import (
	"strings"
	"time"
)

const (
	defaultAgentModelID  = "gemini-4-neon-high"
	defaultThreadModelID = "gemini-helium-low"
)

type modelSpec struct {
	label                      string
	modelID                    string
	enumName                   string
	description                string
	group                      string // "Gemini" or "Claude"
	supportsImages             bool
	supportsThoughtCirculation bool
	tagTitle                   string
	tagDescription             string
	remainingFraction          float64
	weekly                     bool
	contextWindows             []map[string]any
}

var legacyModelToAgy = map[string]string{
	"gemini-2.5-pro":                         "gemini-4-neon-high",
	"MODEL_GOOGLE_GEMINI_2_5_PRO":            "gemini-4-neon-high",
	"gemini-2.5-flash":                       "gemini-helium-low",
	"MODEL_GOOGLE_GEMINI_2_5_FLASH":          "gemini-helium-low",
	"gemini-2.5-flash-thinking":              "gemini-4-hydrogen-medium",
	"MODEL_GOOGLE_GEMINI_2_5_FLASH_THINKING": "gemini-4-hydrogen-medium",
	"gemini-2.5-flash-lite":                  "gemini-helium-low",
	"MODEL_GOOGLE_GEMINI_2_5_FLASH_LITE":     "gemini-helium-low",
	"claude-sonnet-4-5":                      "claude-sonnet-5-5-medium",
	"MODEL_CLAUDE_4_5_SONNET":                "claude-sonnet-5-5-medium",
	"claude-sonnet-4-5-thinking":             "claude-sonnet-5-5-high",
	"MODEL_CLAUDE_4_5_SONNET_THINKING":       "claude-sonnet-5-5-high",
	"claude-opus-4":                          "claude-opus-5-5-high",
	"MODEL_CLAUDE_4_OPUS":                    "claude-opus-5-5-high",
	"gpt-oss-120b-medium":                    "gemini-4-carbon-medium",
	"MODEL_OPENAI_GPT_OSS_120B_MEDIUM":       "gemini-4-carbon-medium",
}

func mapLegacyModelToAgy(model string) string {
	trimmed := strings.TrimSpace(model)
	if trimmed == "" {
		return defaultAgentModelID
	}
	if mapped, ok := legacyModelToAgy[trimmed]; ok {
		return mapped
	}
	return trimmed
}

func defaultSupportedMimeTypes() map[string]bool {
	return map[string]bool{
		"text/plain":       true,
		"text/markdown":    true,
		"application/json": true,
		"image/png":        true,
		"image/jpeg":       true,
		"image/webp":       true,
		"application/pdf":  true,
	}
}

func liveModelSpecs() []modelSpec {
	std200k := []map[string]any{
		{"name": "200k", "description": "Standard 200K context window", "expensive": false},
	}
	geminiCtx := []map[string]any{
		{"name": "200k", "description": "Standard 200K context window", "expensive": false},
		{"name": "1M", "description": "Extended 1M context window", "expensive": true},
	}
	return []modelSpec{
		// Gemini 4 Neon
		{label: "Gemini 4 Neon (High)", modelID: "gemini-4-neon-high", enumName: "MODEL_GOOGLE_GEMINI_4_NEON_HIGH", description: "Flagship reasoning and coding model (High effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Default", tagDescription: "Recommended default model for complex coding and multi-turn tasks", remainingFraction: 0.88, contextWindows: geminiCtx},
		{label: "Gemini 4 Neon (XHigh)", modelID: "gemini-4-neon-xhigh", enumName: "MODEL_GOOGLE_GEMINI_4_NEON_XHIGH", description: "Flagship reasoning and coding model (XHigh effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "XHigh", tagDescription: "Maximum deliberation effort", remainingFraction: 0.82, contextWindows: geminiCtx},
		{label: "Gemini 4 Neon (Medium)", modelID: "gemini-4-neon-medium", enumName: "MODEL_GOOGLE_GEMINI_4_NEON_MEDIUM", description: "Flagship reasoning and coding model (Medium effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Balanced", tagDescription: "Balanced speed and reasoning", remainingFraction: 0.90, contextWindows: geminiCtx},
		{label: "Gemini 4 Neon (Low)", modelID: "gemini-4-neon-low", enumName: "MODEL_GOOGLE_GEMINI_4_NEON_LOW", description: "Flagship reasoning and coding model (Low effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Fast", tagDescription: "Lower latency Neon tier", remainingFraction: 0.92, contextWindows: geminiCtx},
		// Gemini 4 Carbon
		{label: "Gemini 4 Carbon (High)", modelID: "gemini-4-carbon-high", enumName: "MODEL_GOOGLE_GEMINI_4_CARBON_HIGH", description: "Gemini 4 Carbon general model (High effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.89, contextWindows: geminiCtx},
		{label: "Gemini 4 Carbon (Medium)", modelID: "gemini-4-carbon-medium", enumName: "MODEL_GOOGLE_GEMINI_4_CARBON_MEDIUM", description: "Gemini 4 Carbon general model (Medium effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.91, contextWindows: geminiCtx},
		{label: "Gemini 4 Carbon (Low)", modelID: "gemini-4-carbon-low", enumName: "MODEL_GOOGLE_GEMINI_4_CARBON_LOW", description: "Gemini 4 Carbon general model (Low effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.93, contextWindows: geminiCtx},
		// Gemini Helium
		{label: "Gemini Helium (High)", modelID: "gemini-helium-high", enumName: "MODEL_GOOGLE_GEMINI_HELIUM_HIGH", description: "Fast Gemini Helium model (High effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Fast", tagDescription: "Low-latency general assistant", remainingFraction: 0.94, contextWindows: geminiCtx},
		{label: "Gemini Helium (XHigh)", modelID: "gemini-helium-xhigh", enumName: "MODEL_GOOGLE_GEMINI_HELIUM_XHIGH", description: "Fast Gemini Helium model (XHigh effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.92, contextWindows: geminiCtx},
		{label: "Gemini Helium (Medium)", modelID: "gemini-helium-medium", enumName: "MODEL_GOOGLE_GEMINI_HELIUM_MEDIUM", description: "Fast Gemini Helium model (Medium effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.95, contextWindows: geminiCtx},
		{label: "Gemini Helium (Low)", modelID: "gemini-helium-low", enumName: "MODEL_GOOGLE_GEMINI_HELIUM_LOW", description: "Ultra-fast Gemini Helium model (Low effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: false, tagTitle: "Lite", tagDescription: "Lowest-latency model for quick turns and threads", remainingFraction: 0.98, contextWindows: geminiCtx},
		// Gemini 4 Hydrogen
		{label: "Gemini 4 Hydrogen (High)", modelID: "gemini-4-hydrogen-high", enumName: "MODEL_GOOGLE_GEMINI_4_HYDROGEN_HIGH", description: "Gemini 4 Hydrogen reasoning model (High effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.87, contextWindows: geminiCtx},
		{label: "Gemini 4 Hydrogen (XHigh)", modelID: "gemini-4-hydrogen-xhigh", enumName: "MODEL_GOOGLE_GEMINI_4_HYDROGEN_XHIGH", description: "Gemini 4 Hydrogen reasoning model (XHigh effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.84, contextWindows: geminiCtx},
		{label: "Gemini 4 Hydrogen (Medium)", modelID: "gemini-4-hydrogen-medium", enumName: "MODEL_GOOGLE_GEMINI_4_HYDROGEN_MEDIUM", description: "Gemini 4 Hydrogen reasoning model (Medium effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Thinking", tagDescription: "Extended reasoning at balanced latency", remainingFraction: 0.90, contextWindows: geminiCtx},
		{label: "Gemini 4 Hydrogen (Low)", modelID: "gemini-4-hydrogen-low", enumName: "MODEL_GOOGLE_GEMINI_4_HYDROGEN_LOW", description: "Gemini 4 Hydrogen reasoning model (Low effort)", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, remainingFraction: 0.93, contextWindows: geminiCtx},
		// Orchestrators
		{label: "Gemini Pro Orchestrator (Neon)", modelID: "gemini-pro-orchestrator-neon", enumName: "MODEL_GOOGLE_GEMINI_PRO_ORCHESTRATOR_NEON", description: "Gemini Pro multi-step orchestrator backed by Neon", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Orchestrator", tagDescription: "Multi-step planning and coordination", remainingFraction: 0.80, weekly: true, contextWindows: geminiCtx},
		{label: "Gemini Pro Orchestrator", modelID: "gemini-pro-orchestrator", enumName: "MODEL_GOOGLE_GEMINI_PRO_ORCHESTRATOR", description: "Gemini Pro multi-step orchestrator", group: "Gemini", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Orchestrator", tagDescription: "Multi-step planning and coordination", remainingFraction: 0.83, weekly: true, contextWindows: geminiCtx},
		// Claude Opus 5.5
		{label: "Claude Opus 5.5 (Low)", modelID: "claude-opus-5-5-low", enumName: "MODEL_CLAUDE_5_5_OPUS_LOW", description: "Anthropic Claude Opus 5.5 (Low effort)", group: "Claude", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Partner", tagDescription: "Flagship reasoning partner model", remainingFraction: 0.76, weekly: true, contextWindows: std200k},
		{label: "Claude Opus 5.5 (Medium)", modelID: "claude-opus-5-5-medium", enumName: "MODEL_CLAUDE_5_5_OPUS_MEDIUM", description: "Anthropic Claude Opus 5.5 (Medium effort)", group: "Claude", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Partner", tagDescription: "Flagship reasoning partner model", remainingFraction: 0.72, weekly: true, contextWindows: std200k},
		{label: "Claude Opus 5.5 (High)", modelID: "claude-opus-5-5-high", enumName: "MODEL_CLAUDE_5_5_OPUS_HIGH", description: "Anthropic Claude Opus 5.5 (High effort)", group: "Claude", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Max", tagDescription: "Maximum Claude reasoning capacity", remainingFraction: 0.66, weekly: true, contextWindows: std200k},
		// Claude Sonnet 5.5
		{label: "Claude Sonnet 5.5 (Low)", modelID: "claude-sonnet-5-5-low", enumName: "MODEL_CLAUDE_5_5_SONNET_LOW", description: "Anthropic Claude Sonnet 5.5 (Low effort)", group: "Claude", supportsImages: true, supportsThoughtCirculation: false, tagTitle: "Partner", tagDescription: "Fast engineering partner model", remainingFraction: 0.84, contextWindows: std200k},
		{label: "Claude Sonnet 5.5 (Medium)", modelID: "claude-sonnet-5-5-medium", enumName: "MODEL_CLAUDE_5_5_SONNET_MEDIUM", description: "Anthropic Claude Sonnet 5.5 (Medium effort)", group: "Claude", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Partner", tagDescription: "Balanced engineering and analysis model", remainingFraction: 0.80, contextWindows: std200k},
		{label: "Claude Sonnet 5.5 (High)", modelID: "claude-sonnet-5-5-high", enumName: "MODEL_CLAUDE_5_5_SONNET_HIGH", description: "Anthropic Claude Sonnet 5.5 (High effort)", group: "Claude", supportsImages: true, supportsThoughtCirculation: true, tagTitle: "Thinking", tagDescription: "Deep reasoning partner model", remainingFraction: 0.74, contextWindows: std200k},
	}
}

func defaultModelConfigs() []map[string]any {
	reset5h := time.Now().UTC().Add(4*time.Hour + 30*time.Minute).Format(time.RFC3339)
	resetWeekly := time.Now().UTC().Add(5*24*time.Hour + 12*time.Hour).Format(time.RFC3339)
	specs := liveModelSpecs()
	out := make([]map[string]any, 0, len(specs))
	for _, sp := range specs {
		reset := reset5h
		if sp.weekly {
			reset = resetWeekly
		}
		entry := map[string]any{
			"label":                      sp.label,
			"modelId":                    sp.modelID,
			"modelOrAlias":               map[string]any{"model": sp.enumName},
			"description":                sp.description,
			"disabled":                   false,
			"supportsImages":             sp.supportsImages,
			"supportsThoughtCirculation": sp.supportsThoughtCirculation,
			"supportedMimeTypes":         defaultSupportedMimeTypes(),
			"quotaInfo": map[string]any{
				"remainingFraction": sp.remainingFraction,
				"resetTime":         reset,
			},
			"contextWindowOptions": sp.contextWindows,
		}
		if sp.tagTitle != "" {
			entry["tagTitle"] = sp.tagTitle
		}
		if sp.tagDescription != "" {
			entry["tagDescription"] = sp.tagDescription
		}
		out = append(out, entry)
	}
	return out
}

func defaultModelSorts() []map[string]any {
	specs := liveModelSpecs()
	geminiLabels := make([]string, 0, len(specs))
	claudeLabels := make([]string, 0, len(specs))
	for _, sp := range specs {
		if sp.group == "Claude" {
			claudeLabels = append(claudeLabels, sp.label)
		} else {
			geminiLabels = append(geminiLabels, sp.label)
		}
	}
	return []map[string]any{
		{
			"name": "Recommended",
			"groups": []map[string]any{
				{
					"groupName":   "Gemini",
					"modelLabels": geminiLabels,
				},
				{
					"groupName":   "Claude",
					"modelLabels": claudeLabels,
				},
			},
		},
	}
}

func defaultAvailableModelsList() []map[string]any {
	configs := defaultModelConfigs()
	out := make([]map[string]any, 0, len(configs))
	for _, cfg := range configs {
		out = append(out, map[string]any{
			"id":            cfg["modelId"],
			"modelId":       cfg["modelId"],
			"displayName":   cfg["label"],
			"label":         cfg["label"],
			"description":   cfg["description"],
			"supportsImage": cfg["supportsImages"],
			"isDefault":     cfg["modelId"] == defaultAgentModelID,
		})
	}
	return out
}

func defaultQuotaSummary(llmCfg LLMConfig) map[string]any {
	now := time.Now().UTC()
	reset5h := now.Add(4*time.Hour + 30*time.Minute).Format(time.RFC3339)
	resetWeekly := now.Add(5*24*time.Hour + 12*time.Hour).Format(time.RFC3339)

	var modeDesc string
	switch llmCfg.ProviderName() {
	case "agy-cli":
		modeDesc = "Live agy-cli provider configured. Quota figures are local metadata placeholders."
	case "openai-compatible":
		modeDesc = "External OpenAI-compatible provider configured (" + llmCfg.BaseURL + "). Local rolling window metadata."
	default:
		modeDesc = "Local offline mode (no AGY_APP_DATA_DIR or AGY_LLM_API_KEY configured). Quota figures are local metadata placeholders."
	}

	avail := make(map[string]any, len(liveModelSpecs()))
	for _, sp := range liveModelSpecs() {
		avail[sp.modelID] = map[string]any{"available": true}
	}

	return map[string]any{
		"response": map[string]any{
			"description":  modeDesc,
			"bankedResets": []any{},
			"groups": []map[string]any{
				{
					"displayName": "Gemini Models",
					"buckets": []map[string]any{
						{
							"bucketId":          "gemini-5h",
							"displayName":       "Gemini 4 Neon / Carbon / Helium / Hydrogen",
							"window":            "5h",
							"remainingFraction": 0.88,
							"resetTime":         reset5h,
							"description":       "5-hour rolling window",
							"disabled":          false,
						},
						{
							"bucketId":          "gemini-weekly",
							"displayName":       "Gemini Weekly / Orchestrator",
							"window":            "weekly",
							"remainingFraction": 0.94,
							"resetTime":         resetWeekly,
							"description":       "Weekly rolling window",
							"disabled":          false,
						},
					},
				},
				{
					"displayName": "Claude Models",
					"buckets": []map[string]any{
						{
							"bucketId":          "claude-5h",
							"displayName":       "Claude Sonnet 5.5",
							"window":            "5h",
							"remainingFraction": 0.80,
							"resetTime":         reset5h,
							"description":       "5-hour rolling window",
							"disabled":          false,
						},
						{
							"bucketId":          "claude-weekly",
							"displayName":       "Claude Opus 5.5 Weekly",
							"window":            "weekly",
							"remainingFraction": 0.72,
							"resetTime":         resetWeekly,
							"description":       "Weekly rolling window",
							"disabled":          false,
						},
					},
				},
			},
			"modelAvailabilities": avail,
		},
		"fromBusinessAiCode": false,
	}
}
