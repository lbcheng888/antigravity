package main

import "time"

const (
	defaultAgentModelID  = "gemini-2.5-pro"
	defaultThreadModelID = "gemini-2.5-flash"
)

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

func defaultModelConfigs() []map[string]any {
	reset5h := time.Now().UTC().Add(4*time.Hour + 30*time.Minute).Format(time.RFC3339)
	resetWeekly := time.Now().UTC().Add(5*24*time.Hour + 12*time.Hour).Format(time.RFC3339)
	textOnlyMimes := map[string]bool{
		"text/plain":       true,
		"text/markdown":    true,
		"application/json": true,
	}
	return []map[string]any{
		{
			"label":                      "Gemini 2.5 Pro",
			"modelId":                    "gemini-2.5-pro",
			"modelOrAlias":               map[string]any{"model": "MODEL_GOOGLE_GEMINI_2_5_PRO"},
			"description":                "High-capability reasoning and coding model ($1.25 / $10.00 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             true,
			"supportsThoughtCirculation": true,
			"supportedMimeTypes":         defaultSupportedMimeTypes(),
			"tagTitle":                   "Default",
			"tagDescription":             "Recommended default model for complex coding and multi-turn tasks",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.86,
				"resetTime":         reset5h,
			},
			"contextWindowOptions": []map[string]any{
				{"name": "200k", "description": "Standard 200K context window", "expensive": false},
				{"name": "1M", "description": "Extended 1M context window", "expensive": true},
			},
		},
		{
			"label":                      "Gemini 2.5 Flash",
			"modelId":                    "gemini-2.5-flash",
			"modelOrAlias":               map[string]any{"model": "MODEL_GOOGLE_GEMINI_2_5_FLASH"},
			"description":                "Fast, low-latency model for quick edits and chat ($0.15 / $0.60 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             true,
			"supportsThoughtCirculation": true,
			"supportedMimeTypes":         defaultSupportedMimeTypes(),
			"tagTitle":                   "Fast",
			"tagDescription":             "Low-latency general assistant",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.94,
				"resetTime":         reset5h,
			},
			"contextWindowOptions": []map[string]any{
				{"name": "200k", "description": "Standard 200K context window", "expensive": false},
				{"name": "1M", "description": "Extended 1M context window", "expensive": true},
			},
		},
		{
			"label":                      "Gemini 2.5 Flash Thinking",
			"modelId":                    "gemini-2.5-flash-thinking",
			"modelOrAlias":               map[string]any{"model": "MODEL_GOOGLE_GEMINI_2_5_FLASH_THINKING"},
			"description":                "Fast reasoning model with visible thought traces ($0.30 / $3.50 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             true,
			"supportsThoughtCirculation": true,
			"supportedMimeTypes":         defaultSupportedMimeTypes(),
			"tagTitle":                   "Thinking",
			"tagDescription":             "Extended reasoning traces at Flash latency",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.89,
				"resetTime":         reset5h,
			},
			"contextWindowOptions": []map[string]any{
				{"name": "200k", "description": "Standard 200K context window", "expensive": false},
			},
		},
		{
			"label":                      "Gemini 2.5 Flash Lite",
			"modelId":                    "gemini-2.5-flash-lite",
			"modelOrAlias":               map[string]any{"model": "MODEL_GOOGLE_GEMINI_2_5_FLASH_LITE"},
			"description":                "Ultra-lightweight model for rapid summaries and titles ($0.10 / $0.40 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             false,
			"supportsThoughtCirculation": false,
			"supportedMimeTypes":         textOnlyMimes,
			"tagTitle":                   "Lite",
			"tagDescription":             "Lowest-cost model for lightweight tasks",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.98,
				"resetTime":         resetWeekly,
			},
		},
		{
			"label":                      "Claude Sonnet 4.5",
			"modelId":                    "claude-sonnet-4-5",
			"modelOrAlias":               map[string]any{"model": "MODEL_CLAUDE_4_5_SONNET"},
			"description":                "Anthropic Claude Sonnet 4.5 alias ($3.00 / $15.00 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             true,
			"supportsThoughtCirculation": false,
			"supportedMimeTypes":         defaultSupportedMimeTypes(),
			"tagTitle":                   "Partner",
			"tagDescription":             "Balanced engineering and analysis model",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.78,
				"resetTime":         reset5h,
			},
			"contextWindowOptions": []map[string]any{
				{"name": "200k", "description": "Standard 200K context window", "expensive": false},
			},
		},
		{
			"label":                      "Claude Sonnet 4.5 Thinking",
			"modelId":                    "claude-sonnet-4-5-thinking",
			"modelOrAlias":               map[string]any{"model": "MODEL_CLAUDE_4_5_SONNET_THINKING"},
			"description":                "Anthropic Claude Sonnet 4.5 with extended thinking ($3.00 / $15.00 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             true,
			"supportsThoughtCirculation": true,
			"supportedMimeTypes":         defaultSupportedMimeTypes(),
			"tagTitle":                   "Thinking",
			"tagDescription":             "Deep reasoning partner model",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.72,
				"resetTime":         reset5h,
			},
			"contextWindowOptions": []map[string]any{
				{"name": "200k", "description": "Standard 200K context window", "expensive": false},
			},
		},
		{
			"label":                      "Claude Opus 4",
			"modelId":                    "claude-opus-4",
			"modelOrAlias":               map[string]any{"model": "MODEL_CLAUDE_4_OPUS"},
			"description":                "Anthropic Claude Opus 4 flagship alias ($15.00 / $75.00 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             true,
			"supportsThoughtCirculation": true,
			"supportedMimeTypes":         defaultSupportedMimeTypes(),
			"tagTitle":                   "Max",
			"tagDescription":             "Flagship reasoning capacity",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.64,
				"resetTime":         resetWeekly,
			},
			"contextWindowOptions": []map[string]any{
				{"name": "200k", "description": "Standard 200K context window", "expensive": false},
			},
		},
		{
			"label":                      "GPT-OSS 120B (Medium)",
			"modelId":                    "gpt-oss-120b-medium",
			"modelOrAlias":               map[string]any{"model": "MODEL_OPENAI_GPT_OSS_120B_MEDIUM"},
			"description":                "Open-weights GPT-OSS 120B alias ($0.50 / $1.50 per 1M tokens)",
			"disabled":                   false,
			"supportsImages":             false,
			"supportsThoughtCirculation": true,
			"supportedMimeTypes":         textOnlyMimes,
			"tagTitle":                   "OSS",
			"tagDescription":             "Open-weights GPT alias for structured coding",
			"quotaInfo": map[string]any{
				"remainingFraction": 0.88,
				"resetTime":         resetWeekly,
			},
			"contextWindowOptions": []map[string]any{
				{"name": "128k", "description": "Standard 128K context window", "expensive": false},
			},
		},
	}
}

func defaultModelSorts() []map[string]any {
	return []map[string]any{
		{
			"name": "Recommended",
			"groups": []map[string]any{
				{
					"groupName": "Gemini",
					"modelLabels": []string{
						"Gemini 2.5 Pro",
						"Gemini 2.5 Flash",
						"Gemini 2.5 Flash Thinking",
						"Gemini 2.5 Flash Lite",
					},
				},
				{
					"groupName": "Claude and GPT",
					"modelLabels": []string{
						"Claude Sonnet 4.5",
						"Claude Sonnet 4.5 Thinking",
						"Claude Opus 4",
						"GPT-OSS 120B (Medium)",
					},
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

	modeDesc := "Local offline mode (no AGY_LLM_API_KEY configured). Quota figures are local metadata placeholders."
	if llmCfg.Enabled() {
		modeDesc = "External OpenAI-compatible provider configured (" + llmCfg.BaseURL + "). Local rolling window metadata."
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
							"displayName":       "Gemini 2.5 Pro / Flash",
							"window":            "5h",
							"remainingFraction": 0.86,
							"resetTime":         reset5h,
							"description":       "5-hour rolling window",
							"disabled":          false,
						},
						{
							"bucketId":          "gemini-weekly",
							"displayName":       "Gemini Weekly",
							"window":            "weekly",
							"remainingFraction": 0.94,
							"resetTime":         resetWeekly,
							"description":       "Weekly rolling window",
							"disabled":          false,
						},
					},
				},
				{
					"displayName": "Claude and GPT",
					"buckets": []map[string]any{
						{
							"bucketId":          "claude-gpt-5h",
							"displayName":       "Claude and GPT 5h",
							"window":            "5h",
							"remainingFraction": 0.78,
							"resetTime":         reset5h,
							"description":       "5-hour rolling window",
							"disabled":          false,
						},
						{
							"bucketId":          "claude-gpt-weekly",
							"displayName":       "Claude and GPT Weekly",
							"window":            "weekly",
							"remainingFraction": 0.88,
							"resetTime":         resetWeekly,
							"description":       "Weekly rolling window",
							"disabled":          false,
						},
					},
				},
			},
			"modelAvailabilities": map[string]any{
				"gemini-2.5-pro":             map[string]any{"available": true},
				"gemini-2.5-flash":           map[string]any{"available": true},
				"gemini-2.5-flash-thinking":  map[string]any{"available": true},
				"gemini-2.5-flash-lite":      map[string]any{"available": true},
				"claude-sonnet-4-5":          map[string]any{"available": true},
				"claude-sonnet-4-5-thinking": map[string]any{"available": true},
				"claude-opus-4":              map[string]any{"available": true},
				"gpt-oss-120b-medium":        map[string]any{"available": true},
			},
		},
		"fromBusinessAiCode": false,
	}
}
