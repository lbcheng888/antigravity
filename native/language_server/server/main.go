package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func buildHandler(webHost *WebHost, rpc *ConnectRouter) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == ConnectWebSocketPath {
			rpc.ServeWebSocket(w, r)
			return
		}
		if rpc.Matches(r.URL.Path) {
			rpc.ServeHTTP(w, r)
			return
		}
		webHost.ServeHTTP(w, r)
	})
}

func generateCSRFToken() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("generate csrf token: %w", err)
	}
	return hex.EncodeToString(b[:]), nil
}

func main() {
	var (
		addr           = flag.String("addr", "127.0.0.1:8765", "HTTP listen address")
		webBundle      = flag.String("web-bundle", "", "Path to web-bundle-2.43.1/ or web-ui/dist/")
		dataDir        = flag.String("data-dir", "./data", "Directory for atomic JSON workspace state persistence")
		csrfToken      = flag.String("csrf-token", "", "CSRF token for x-codeium-csrf-token (random 32-hex if omitted)")
		locale         = flag.String("locale", "en", "Default UI locale")
		releaseChannel = flag.String("release-channel", "stable", "Release channel for __APP_CONFIG__")
		devMode        = flag.Bool("dev-mode", false, "Set devMode in __APP_CONFIG__")
		allowedDomains = flag.String("allowed-domains", "", "Comma-separated allowedDomains for __APP_CONFIG__")
	)
	flag.Parse()

	logger := log.New(os.Stdout, "", log.LstdFlags)

	bundlePath := *webBundle
	if bundlePath == "" {
		candidates := []string{
			"../../../web-bundle-2.43.1",
			"web-bundle-2.43.1",
		}
		for _, c := range candidates {
			if _, err := os.Stat(filepath.Join(c, "index.html")); err == nil {
				bundlePath = c
				break
			}
		}
		if bundlePath == "" {
			logger.Fatalf("missing --web-bundle flag and could not locate web-bundle-2.43.1/index.html")
		}
	}

	token := strings.TrimSpace(*csrfToken)
	if token == "" {
		var err error
		token, err = generateCSRFToken()
		if err != nil {
			logger.Fatalf("%v", err)
		}
	}

	var domains []string
	if strings.TrimSpace(*allowedDomains) != "" {
		for _, part := range strings.Split(*allowedDomains, ",") {
			if d := strings.TrimSpace(part); d != "" {
				domains = append(domains, d)
			}
		}
	}
	if domains == nil {
		domains = []string{}
	}

	absDataDir, err := filepath.Abs(*dataDir)
	if err != nil {
		logger.Fatalf("resolve data dir: %v", err)
	}
	store, err := OpenStore(absDataDir)
	if err != nil {
		logger.Fatalf("open store: %v", err)
	}

	homeDir, err := os.UserHomeDir()
	if err != nil {
		homeDir = absDataDir
	}

	appCfg := AppConfig{
		AllowedDomains:           domains,
		AppVersion:               "2.43.1",
		CSRFToken:                token,
		DevMode:                  *devMode,
		IsRemoteAgents:           false,
		IsRemoteAgentsEnterprise: false,
		IsRemoteControl:          false,
		Locale:                   *locale,
		ProductName:              "Antigravity",
		ReleaseChannel:           *releaseChannel,
	}

	webHost, err := NewWebHost(bundlePath, appCfg)
	if err != nil {
		logger.Fatalf("init web host: %v", err)
	}

	rpcRouter := NewConnectRouter(token, logger)
	llmCfg := LoadLLMConfigFromEnv()
	acpMgr := NewACPManager(store)
	defer acpMgr.Close()
	env := &ServerEnv{
		Store:       store,
		AppConfig:   appCfg,
		DataDir:     absDataDir,
		HomeDir:     homeDir,
		GeminiDir:   filepath.Join(homeDir, ".gemini"),
		ConfigDir:   filepath.Join(absDataDir, "config"),
		DefaultMods: defaultModelConfigs(),
		LLMConfig:   llmCfg,
		ACPManager:  acpMgr,
	}
	RegisterHandlers(rpcRouter, env)

	srv := &http.Server{
		Addr:              *addr,
		Handler:           buildHandler(webHost, rpcRouter),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
		<-sigCh
		logger.Printf("shutting down...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
		acpMgr.Close()
	}()

	var llmMode string
	switch llmCfg.ProviderName() {
	case "agy-acp":
		llmMode = fmt.Sprintf("agy-acp (sandbox=%v, lean=%v)", llmCfg.AgyACPSandboxEnabled(), llmCfg.ACPLean)
	case "agy-cli":
		llmMode = "agy-cli (cli-print)"
	case "openai-compatible":
		llmMode = fmt.Sprintf("openai-compatible (%s)", llmCfg.BaseURL)
	default:
		llmMode = "local-offline (no AGY_APP_DATA_DIR or AGY_LLM_API_KEY)"
	}
	logger.Printf("antigravity standalone language_server 2.43.1")
	logger.Printf("  url:         http://%s/", *addr)
	logger.Printf("  grpc-web:    http://%s/?useWebSocket=false", *addr)
	logger.Printf("  csrf-token:  %s", token)
	logger.Printf("  web-bundle:  %s", webHost.bundleDir)
	logger.Printf("  data-dir:    %s", absDataDir)
	logger.Printf("  llm-mode:    %s", llmMode)
	logger.Printf("  rpcs:        %d registered (%s)", len(rpcRouter.Methods()), LanguageServerServicePrefix)

	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Fatalf("server failed: %v", err)
	}
}
