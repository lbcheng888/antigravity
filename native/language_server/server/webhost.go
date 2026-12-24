package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// AppConfig matches all window.__APP_CONFIG__ keys read by web-bundle-2.43.1/main.js.
type AppConfig struct {
	AllowedDomains           []string `json:"allowedDomains"`
	AppVersion               string   `json:"appVersion"`
	CSRFToken                string   `json:"csrfToken"`
	DevMode                  bool     `json:"devMode"`
	IsRemoteAgents           bool     `json:"isRemoteAgents"`
	IsRemoteAgentsEnterprise bool     `json:"isRemoteAgentsEnterprise"`
	IsRemoteControl          bool     `json:"isRemoteControl"`
	Locale                   string   `json:"locale"`
	ProductName              string   `json:"productName"`
	ReleaseChannel           string   `json:"releaseChannel"`
}

var spaRoutes = map[string]struct{}{
	"/":                       {},
	"/artifact":               {},
	"/chatski-connect":        {},
	"/customizations":         {},
	"/customizations/bundles": {},
	"/feeds":                  {},
	"/onboarding":             {},
	"/s":                      {},
	"/settings":               {},
	"/settings-standalone":    {},
	"/sidecars":               {},
	"/terminal-standalone":    {},
}

var extraMIMETypes = map[string]string{
	".js":    "application/javascript; charset=utf-8",
	".mjs":   "application/javascript; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".json":  "application/json; charset=utf-8",
	".svg":   "image/svg+xml",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".webp":  "image/webp",
	".ico":   "image/x-icon",
	".mp3":   "audio/mpeg",
	".wav":   "audio/wav",
	".woff":  "font/woff",
	".woff2": "font/woff2",
	".wasm":  "application/wasm",
	".html":  "text/html; charset=utf-8",
	".map":   "application/json; charset=utf-8",
	".txt":   "text/plain; charset=utf-8",
	".pdf":   "application/pdf",
}

type WebHost struct {
	bundleDir string
	cfg       AppConfig
}

func NewWebHost(bundleDir string, cfg AppConfig) (*WebHost, error) {
	absDir, err := filepath.Abs(bundleDir)
	if err != nil {
		return nil, fmt.Errorf("resolve web bundle dir: %w", err)
	}
	indexPath := filepath.Join(absDir, "index.html")
	if info, err := os.Stat(indexPath); err != nil || info.IsDir() {
		return nil, fmt.Errorf("web bundle missing index.html at %s", indexPath)
	}
	if cfg.AllowedDomains == nil {
		cfg.AllowedDomains = []string{}
	}
	return &WebHost{
		bundleDir: absDir,
		cfg:       cfg,
	}, nil
}

func IsSPARoute(urlPath string) bool {
	if urlPath == "" || urlPath == "/" {
		return true
	}
	clean := path.Clean(urlPath)
	if !strings.HasPrefix(clean, "/") {
		clean = "/" + clean
	}
	_, ok := spaRoutes[clean]
	return ok
}

func (w *WebHost) ServeHTTP(rw http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(rw, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	reqPath := r.URL.Path
	if reqPath == "/healthz" {
		rw.Header().Set("Content-Type", "application/json; charset=utf-8")
		rw.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(rw).Encode(map[string]any{
			"ok":         true,
			"appVersion": w.cfg.AppVersion,
		})
		return
	}

	if strings.ContainsRune(reqPath, '\x00') || strings.Contains(reqPath, "..") {
		http.Error(rw, "invalid path", http.StatusBadRequest)
		return
	}

	cleanPath := path.Clean("/" + strings.TrimPrefix(reqPath, "/"))
	if IsSPARoute(cleanPath) {
		w.serveIndex(rw, r)
		return
	}

	rel := strings.TrimPrefix(cleanPath, "/")
	fullPath := filepath.Join(w.bundleDir, filepath.FromSlash(rel))
	if !isWithinDir(w.bundleDir, fullPath) {
		http.Error(rw, "forbidden", http.StatusForbidden)
		return
	}

	info, err := os.Stat(fullPath)
	if err != nil || info.IsDir() {
		http.NotFound(rw, r)
		return
	}

	if ct := contentTypeForExt(filepath.Ext(fullPath)); ct != "" {
		rw.Header().Set("Content-Type", ct)
	}
	if r.URL.Query().Get("v") != "" {
		rw.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		rw.Header().Set("Cache-Control", "no-cache")
	}
	f, err := os.Open(fullPath)
	if err != nil {
		http.NotFound(rw, r)
		return
	}
	defer f.Close()
	http.ServeContent(rw, r, info.Name(), info.ModTime(), f)
}

func (w *WebHost) serveIndex(rw http.ResponseWriter, r *http.Request) {
	raw, err := os.ReadFile(filepath.Join(w.bundleDir, "index.html"))
	if err != nil {
		http.Error(rw, fmt.Sprintf("read index.html: %v", err), http.StatusInternalServerError)
		return
	}
	injected, err := InjectAppConfig(raw, w.cfg)
	if err != nil {
		http.Error(rw, fmt.Sprintf("inject __APP_CONFIG__: %v", err), http.StatusInternalServerError)
		return
	}
	rw.Header().Set("Content-Type", "text/html; charset=utf-8")
	rw.Header().Set("Cache-Control", "no-store")
	rw.Header().Set("Content-Length", fmt.Sprintf("%d", len(injected)))
	rw.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = rw.Write(injected)
	}
}

func InjectAppConfig(htmlBytes []byte, cfg AppConfig) ([]byte, error) {
	cfgJSON, err := json.Marshal(cfg)
	if err != nil {
		return nil, fmt.Errorf("marshal app config: %w", err)
	}
	// Prevent closing </script> tags inside JSON values.
	safeJSON := bytes.ReplaceAll(cfgJSON, []byte("</"), []byte(`<\/`))
	scriptTag := append([]byte(`<script>window.__APP_CONFIG__ = `), safeJSON...)
	scriptTag = append(scriptTag, []byte(";</script>\n    ")...)

	lower := bytes.ToLower(htmlBytes)
	headIdx := bytes.Index(lower, []byte("<head"))
	if headIdx >= 0 {
		gtRel := bytes.IndexByte(lower[headIdx:], '>')
		if gtRel >= 0 {
			insertAt := headIdx + gtRel + 1
			out := make([]byte, 0, len(htmlBytes)+len(scriptTag)+5)
			out = append(out, htmlBytes[:insertAt]...)
			out = append(out, '\n')
			out = append(out, []byte("    ")...)
			out = append(out, scriptTag...)
			out = append(out, htmlBytes[insertAt:]...)
			return out, nil
		}
	}
	out := make([]byte, 0, len(scriptTag)+len(htmlBytes))
	out = append(out, scriptTag...)
	out = append(out, htmlBytes...)
	return out, nil
}

func contentTypeForExt(ext string) string {
	lower := strings.ToLower(ext)
	if ct, ok := extraMIMETypes[lower]; ok {
		return ct
	}
	return mime.TypeByExtension(lower)
}

func isWithinDir(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
