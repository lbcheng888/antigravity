package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func newTestServer(t *testing.T, csrf string) (*httptest.Server, *Store, string) {
	return newTestServerWithLLM(t, csrf, LLMConfig{})
}

func newTestServerWithLLM(t *testing.T, csrf string, llmCfg LLMConfig) (*httptest.Server, *Store, string) {
	ts, store, dataDir, _ := newTestServerWithACP(t, csrf, llmCfg)
	return ts, store, dataDir
}

func newTestServerWithACP(t *testing.T, csrf string, llmCfg LLMConfig) (*httptest.Server, *Store, string, *ACPManager) {
	t.Helper()
	bundleDir := t.TempDir()
	dataDir := t.TempDir()

	indexHTML := `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Jetski Web</title>
  </head>
  <body><div id="root"></div><script src="/main.js"></script></body>
</html>`
	writeTestFile(t, filepath.Join(bundleDir, "index.html"), []byte(indexHTML))
	writeTestFile(t, filepath.Join(bundleDir, "main.js"), []byte("console.log('antigravity');"))
	writeTestFile(t, filepath.Join(bundleDir, "worker.mjs"), []byte("export const ok = true;"))
	writeTestFile(t, filepath.Join(bundleDir, "style.css"), []byte("body{margin:0}"))
	writeTestFile(t, filepath.Join(bundleDir, "data.json"), []byte(`{"ok":true}`))
	writeTestFile(t, filepath.Join(bundleDir, "icon.svg"), []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`))
	writeTestFile(t, filepath.Join(bundleDir, "img.png"), []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a})
	writeTestFile(t, filepath.Join(bundleDir, "snd.mp3"), []byte{'I', 'D', '3', 0x03, 0x00})

	store, err := OpenStore(dataDir)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	cfg := AppConfig{
		AllowedDomains: []string{"127.0.0.1"},
		AppVersion:     "2.43.1",
		CSRFToken:      csrf,
		DevMode:        false,
		Locale:         "en",
		ProductName:    "Antigravity",
		ReleaseChannel: "stable",
	}
	webHost, err := NewWebHost(bundleDir, cfg)
	if err != nil {
		t.Fatalf("NewWebHost: %v", err)
	}
	rpc := NewConnectRouter(csrf, log.New(io.Discard, "", 0))
	acpMgr := NewACPManager(store)
	RegisterHandlers(rpc, &ServerEnv{
		Store:       store,
		AppConfig:   cfg,
		DataDir:     dataDir,
		HomeDir:     dataDir,
		GeminiDir:   filepath.Join(dataDir, ".gemini"),
		ConfigDir:   filepath.Join(dataDir, "config"),
		DefaultMods: defaultModelConfigs(),
		LLMConfig:   llmCfg,
		ACPManager:  acpMgr,
	})

	ts := httptest.NewServer(buildHandler(webHost, rpc))
	t.Cleanup(func() {
		acpMgr.Close()
		ts.Close()
	})
	return ts, store, dataDir, acpMgr
}

func writeTestFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func postUnary(t *testing.T, ts *httptest.Server, method, csrf, body string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, ts.URL+LanguageServerServicePrefix+method, strings.NewReader(body))
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Connect-Protocol-Version", "1")
	if csrf != "" {
		req.Header.Set(CSRFHeader, csrf)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do(%s): %v", method, err)
	}
	return resp
}

func TestStaticServingConfigInjectionAndSPAFallback(t *testing.T) {
	const token = "0123456789abcdef0123456789abcdef"
	ts, _, _ := newTestServer(t, token)

	routes := []string{
		"/", "/artifact", "/chatski-connect", "/customizations",
		"/customizations/bundles", "/feeds", "/onboarding", "/s",
		"/settings", "/settings-standalone", "/sidecars", "/terminal-standalone",
	}
	for _, route := range routes {
		resp, err := http.Get(ts.URL + route)
		if err != nil {
			t.Fatalf("GET %s: %v", route, err)
		}
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s status=%d want=200", route, resp.StatusCode)
		}
		if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Fatalf("GET %s Content-Type=%q want text/html", route, ct)
		}
		text := string(body)
		for _, needle := range []string{
			"window.__APP_CONFIG__ =",
			`"csrfToken":"` + token + `"`,
			`"appVersion":"2.43.1"`,
			`"productName":"Antigravity"`,
			`"locale":"en"`,
			`"devMode":false`,
			`"allowedDomains":["127.0.0.1"]`,
			`"releaseChannel":"stable"`,
		} {
			if !strings.Contains(text, needle) {
				t.Fatalf("GET %s missing %q in HTML", route, needle)
			}
		}
	}

	mimeChecks := map[string]string{
		"/main.js":    "application/javascript",
		"/worker.mjs": "application/javascript",
		"/style.css":  "text/css",
		"/data.json":  "application/json",
		"/icon.svg":   "image/svg+xml",
		"/img.png":    "image/png",
		"/snd.mp3":    "audio/mpeg",
	}
	for p, wantPrefix := range mimeChecks {
		resp, err := http.Get(ts.URL + p)
		if err != nil {
			t.Fatalf("GET %s: %v", p, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s status=%d want=200", p, resp.StatusCode)
		}
		if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, wantPrefix) {
			t.Fatalf("GET %s Content-Type=%q want prefix %q", p, ct, wantPrefix)
		}
	}

	// Missing asset must return 404, not SPA index.html.
	resp, err := http.Get(ts.URL + "/missing.js")
	if err != nil {
		t.Fatalf("GET /missing.js: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET /missing.js status=%d want=404", resp.StatusCode)
	}
}

func TestCSRFRejectionAndUnimplementedAndUnsupportedMediaType(t *testing.T) {
	const token = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	ts, _, _ := newTestServer(t, token)

	for name, tok := range map[string]string{"missing": "", "wrong": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"} {
		resp := postUnary(t, ts, "Heartbeat", tok, `{}`)
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("%s token: status=%d want=401 body=%s", name, resp.StatusCode, body)
		}
		var errResp struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		if err := json.Unmarshal(body, &errResp); err != nil {
			t.Fatalf("%s token: invalid json %q: %v", name, body, err)
		}
		if errResp.Code != "unauthenticated" {
			t.Fatalf("%s token: code=%q want=unauthenticated", name, errResp.Code)
		}
	}

	// Unknown RPC must return explicit 404 unimplemented.
	resp := postUnary(t, ts, "DoesNotExistRpc", token, `{}`)
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown RPC status=%d want=404 body=%s", resp.StatusCode, body)
	}
	if !strings.Contains(string(body), `"code":"unimplemented"`) {
		t.Fatalf("unknown RPC missing unimplemented code: %s", body)
	}

	// Binary application/proto must return explicit 415.
	req, _ := http.NewRequest(http.MethodPost, ts.URL+LanguageServerServicePrefix+"Heartbeat", bytes.NewReader(nil))
	req.Header.Set("Content-Type", "application/proto")
	req.Header.Set(CSRFHeader, token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("proto request: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("application/proto status=%d want=415", resp.StatusCode)
	}
}

func TestUnaryRPCsAndPersistenceRoundtrip(t *testing.T) {
	const token = "cccccccccccccccccccccccccccccccc"
	ts, _, dataDir := newTestServer(t, token)

	// Heartbeat
	resp := postUnary(t, ts, "Heartbeat", token, `{}`)
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "lastExtensionHeartbeat") {
		t.Fatalf("Heartbeat failed status=%d body=%s", resp.StatusCode, body)
	}

	// Boot RPCs sanity check.
	for _, tc := range []struct {
		method string
		body   string
		needle string
	}{
		{"GetUserStatus", `{}`, `"userStatus"`},
		{"GetUserSettings", `{}`, `"userSettings"`},
		{"GetWorkingDirectories", `{}`, `"WORKING_DIRECTORY_STATUS_READY"`},
		{"GetWorkspaceInfos", `{}`, `"workspaceInfos"`},
		{"GetStatus", `{}`, `"STATUS_LEVEL_INFO"`},
		{"ListMcpServers", `{}`, `"servers"`},
		{"GetCustomizations", `{}`, `"customizations"`},
		{"GetUnleashData", `{}`, `"flags"`},
		{"GetModelConfigs", `{}`, `"clientModelConfigs"`},
		{"GetCommandModelConfigs", `{}`, `"clientModelConfigs"`},
		{"RecordClientEvent", `{"eventName":"test_boot"}`, `{}`},
		{"GetServerConfiguration", `{}`, `"antigravityHub":true`},
		{"GetAuthStatus", `{}`, `"hasValidAuth":true`},
		{"FetchAdminControls", `{}`, `"adminControlsApplicable":false`},
		{"GetMendelFlags", `{}`, `"experimentConfig":{}`},
		{"WarmUpEnvironment", `{}`, `{}`},
		{"GetAllSkills", `{}`, `"skills":[]`},
		{"GetRemoteControlInfo", `{}`, `"enabled":false`},
		{"ListRemotePlugins", `{}`, `"plugins":[]`},
		{"GetAllWorkflows", `{}`, `"workflows":[]`},
		{"ListMcpPrompts", `{}`, `"prompts":[]`},
		{"GetAllRules", `{}`, `"memories":[]`},
		{"GetAgentScripts", `{}`, `"agentCustomizations":[]`},
		{"GetAllPlugins", `{}`, `"plugins":[]`},
		{"RecordError", `{"errorTrace":{"errorMessage":"sample diagnostic"}}`, `{}`},
		{"RetrieveUserQuotaSummary", `{}`, `"fromBusinessAiCode":false`},
		{"FetchUserInfo", `{}`, `"userSettings"`},
		{"JetboxReadAppState", `{}`, `{}`},
		{"JetboxReadUserConfig", `{}`, `{}`},
		{"ListPluginPermissionGrants", `{}`, `"grants":[]`},
	} {
		r := postUnary(t, ts, tc.method, token, tc.body)
		b, _ := io.ReadAll(r.Body)
		_ = r.Body.Close()
		if r.StatusCode != http.StatusOK || !strings.Contains(string(b), tc.needle) {
			t.Fatalf("%s status=%d body=%s missing %q", tc.method, r.StatusCode, b, tc.needle)
		}
	}

	// SetUserSettings persists across store reopen.
	r := postUnary(t, ts, "SetUserSettings", token, `{"userSettings":{"themePreference":"THEME_PREFERENCE_LIGHT"}}`)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || !strings.Contains(string(b), "THEME_PREFERENCE_LIGHT") {
		t.Fatalf("SetUserSettings status=%d body=%s", r.StatusCode, b)
	}

	// Sample seeded trajectory should immediately expose turns & chapters.
	r = postUnary(t, ts, "GetAllCascadeTrajectories", token, `{}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK {
		t.Fatalf("GetAllCascadeTrajectories status=%d body=%s", r.StatusCode, b)
	}
	var allResp struct {
		TrajectorySummaries map[string]CascadeTrajectorySummary `json:"trajectorySummaries"`
	}
	if err := json.Unmarshal(b, &allResp); err != nil {
		t.Fatalf("unmarshal GetAllCascadeTrajectories: %v", err)
	}
	if len(allResp.TrajectorySummaries) != 1 {
		t.Fatalf("seeded trajectories=%d want=1", len(allResp.TrajectorySummaries))
	}
	var seededID string
	for id := range allResp.TrajectorySummaries {
		seededID = id
	}

	// Turns & Chapters on seeded sample.
	r = postUnary(t, ts, "GetTrajectoryTurns", token, `{"cascadeId":"`+seededID+`"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	var turnsResp struct {
		Turns []TurnSummary `json:"turns"`
	}
	if err := json.Unmarshal(b, &turnsResp); err != nil || len(turnsResp.Turns) != 3 {
		t.Fatalf("GetTrajectoryTurns status=%d len=%d err=%v body=%s", r.StatusCode, len(turnsResp.Turns), err, b)
	}

	r = postUnary(t, ts, "GetChapterTitles", token, `{"cascadeId":"`+seededID+`"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	var chapResp struct {
		Chapters []ConversationChapter `json:"chapters"`
	}
	if err := json.Unmarshal(b, &chapResp); err != nil || len(chapResp.Chapters) != 2 {
		t.Fatalf("GetChapterTitles status=%d len=%d err=%v body=%s", r.StatusCode, len(chapResp.Chapters), err, b)
	}

	// StartCascade + SendUserCascadeMessage roundtrip persisted to disk.
	r = postUnary(t, ts, "StartCascade", token, `{}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	var startResp struct {
		CascadeID string `json:"cascadeId"`
	}
	if err := json.Unmarshal(b, &startResp); err != nil || startResp.CascadeID == "" {
		t.Fatalf("StartCascade failed status=%d body=%s err=%v", r.StatusCode, b, err)
	}

	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+startResp.CascadeID+`","items":[{"text":"Hello standalone server"}]}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK {
		t.Fatalf("SendUserCascadeMessage failed status=%d body=%s", r.StatusCode, b)
	}

	reopened, err := OpenStore(dataDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	if got := reopened.GetUserSettings()["themePreference"]; got != "THEME_PREFERENCE_LIGHT" {
		t.Fatalf("persisted themePreference=%v want=THEME_PREFERENCE_LIGHT", got)
	}
	rec, err := reopened.GetTrajectory(startResp.CascadeID)
	if err != nil {
		t.Fatalf("reopened GetTrajectory: %v", err)
	}
	if len(rec.Trajectory.Steps) != 2 {
		t.Fatalf("persisted steps=%d want=2", len(rec.Trajectory.Steps))
	}
	if len(rec.Chapters) != 1 {
		t.Fatalf("persisted chapters=%d want=1", len(rec.Chapters))
	}
}

func TestConnectEnvelopeStreaming(t *testing.T) {
	const token = "dddddddddddddddddddddddddddddddd"
	ts, _, _ := newTestServer(t, token)

	var reqBuf bytes.Buffer
	if err := WriteEnvelopeFrame(&reqBuf, 0x00, []byte(`{"protocolVersion":1,"id":"00000000-0000-4000-8000-000000000001","subscriberId":"test"}`)); err != nil {
		t.Fatalf("WriteEnvelopeFrame: %v", err)
	}
	req, err := http.NewRequest(http.MethodPost, ts.URL+LanguageServerServicePrefix+"StreamCascadeReactiveUpdates", &reqBuf)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Header.Set("Content-Type", "application/connect+json")
	req.Header.Set("Connect-Protocol-Version", "1")
	req.Header.Set("Connect-Timeout-Ms", "300")
	req.Header.Set(CSRFHeader, token)

	respCh := make(chan *http.Response, 1)
	errCh := make(chan error, 1)
	go func() {
		r, e := http.DefaultClient.Do(req)
		if e != nil {
			errCh <- e
			return
		}
		respCh <- r
	}()

	var resp *http.Response
	select {
	case resp = <-respCh:
	case err := <-errCh:
		t.Fatalf("stream Do: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("stream status=%d want=200", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "application/connect+json" {
		t.Fatalf("stream Content-Type=%q want=application/connect+json", ct)
	}

	// Read initial snapshot frame (flags=0x00).
	flags, payload, err := ReadEnvelopeFrame(resp.Body)
	if err != nil {
		t.Fatalf("read frame 1: %v", err)
	}
	if flags != 0x00 {
		t.Fatalf("frame 1 flags=0x%02x want=0x00", flags)
	}
	if !strings.Contains(string(payload), `"version"`) {
		t.Fatalf("frame 1 payload=%s missing version", payload)
	}

	// Trigger a live update while stream is open.
	time.AfterFunc(40*time.Millisecond, func() {
		r := postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"00000000-0000-4000-8000-000000000001","items":[{"text":"Live stream check"}]}`)
		_ = r.Body.Close()
	})

	// Expect live update frame (flags=0x00) followed by end-stream trailer (flags=0x02).
	sawLiveUpdate := false
	sawEndStream := false
	for {
		f, p, err := ReadEnvelopeFrame(resp.Body)
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("read subsequent frame: %v", err)
		}
		if f == 0x00 {
			if strings.Contains(string(p), `"version"`) {
				sawLiveUpdate = true
			}
			continue
		}
		if f == connectFlagEndStream {
			if string(bytes.TrimSpace(p)) != "{}" {
				t.Fatalf("end-stream payload=%s want={}", p)
			}
			sawEndStream = true
			break
		}
		t.Fatalf("unexpected frame flags=0x%02x payload=%s", f, p)
	}
	if !sawLiveUpdate {
		t.Fatalf("did not receive live update frame")
	}
	if !sawEndStream {
		t.Fatalf("did not receive flags=0x02 end-stream trailer frame")
	}
}

func TestGRPCWebJSONInteroperability(t *testing.T) {
	const token = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	ts, _, _ := newTestServer(t, token)

	var reqBuf bytes.Buffer
	_ = WriteEnvelopeFrame(&reqBuf, 0x00, []byte(`{}`))
	req, _ := http.NewRequest(http.MethodPost, ts.URL+LanguageServerServicePrefix+"Heartbeat", &reqBuf)
	req.Header.Set("Content-Type", "application/grpc-web+json")
	req.Header.Set("X-Grpc-Web", "1")
	req.Header.Set(CSRFHeader, token)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("grpc-web Heartbeat: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("grpc-web status=%d want=200", resp.StatusCode)
	}
	f1, p1, err := ReadEnvelopeFrame(resp.Body)
	if err != nil || f1 != 0x00 || !strings.Contains(string(p1), "lastExtensionHeartbeat") {
		t.Fatalf("grpc-web frame1 flags=0x%02x payload=%s err=%v", f1, p1, err)
	}
	f2, p2, err := ReadEnvelopeFrame(resp.Body)
	if err != nil || f2 != grpcWebFlagTrailer || !strings.Contains(string(p2), "grpc-status: 0") {
		t.Fatalf("grpc-web trailer flags=0x%02x payload=%q err=%v", f2, p2, err)
	}
}

func TestBootStreamingRPCs(t *testing.T) {
	const token = "ffffffffffffffffffffffffffffffff"
	ts, _, _ := newTestServer(t, token)

	for _, tc := range []struct {
		method string
		needle string
	}{
		{"JetboxSubscribeToSummaries", `"00000000-0000-4000-8000-000000000001"`},
		{"SubscribeToNuxes", `"catalogLoaded":true`},
		{"SubscribeToPlugins", `"plugins":[]`},
	} {
		var reqBuf bytes.Buffer
		_ = WriteEnvelopeFrame(&reqBuf, 0x00, []byte(`{}`))
		req, _ := http.NewRequest(http.MethodPost, ts.URL+LanguageServerServicePrefix+tc.method, &reqBuf)
		req.Header.Set("Content-Type", "application/connect+json")
		req.Header.Set("Connect-Protocol-Version", "1")
		req.Header.Set("Connect-Timeout-Ms", "150")
		req.Header.Set(CSRFHeader, token)

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s request: %v", tc.method, err)
		}
		f1, p1, err := ReadEnvelopeFrame(resp.Body)
		if err != nil || f1 != 0x00 || !strings.Contains(string(p1), tc.needle) {
			_ = resp.Body.Close()
			t.Fatalf("%s frame1 flags=0x%02x payload=%s err=%v (want %q)", tc.method, f1, p1, err, tc.needle)
		}
		f2, p2, err := ReadEnvelopeFrame(resp.Body)
		_ = resp.Body.Close()
		if err != nil || f2 != connectFlagEndStream || string(bytes.TrimSpace(p2)) != "{}" {
			t.Fatalf("%s trailer flags=0x%02x payload=%s err=%v", tc.method, f2, p2, err)
		}
	}
}

func writeMaskedWSClientText(t *testing.T, conn net.Conn, payload []byte) {
	t.Helper()
	var mask [4]byte
	_, _ = rand.Read(mask[:])
	var hdr []byte
	hdr = append(hdr, 0x81) // FIN + text
	n := len(payload)
	switch {
	case n < 126:
		hdr = append(hdr, 0x80|byte(n))
	case n <= 65535:
		hdr = append(hdr, 0x80|126, byte(n>>8), byte(n))
	default:
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(n))
		hdr = append(hdr, 0x80|127)
		hdr = append(hdr, ext[:]...)
	}
	hdr = append(hdr, mask[:]...)
	masked := make([]byte, n)
	for i := range payload {
		masked[i] = payload[i] ^ mask[i&3]
	}
	if _, err := conn.Write(append(hdr, masked...)); err != nil {
		t.Fatalf("writeMaskedWSClientText: %v", err)
	}
}

func readWSServerFrame(t *testing.T, br *bufio.Reader) (byte, []byte) {
	t.Helper()
	var h [2]byte
	if _, err := io.ReadFull(br, h[:]); err != nil {
		t.Fatalf("readWSServerFrame hdr: %v", err)
	}
	op := h[0] & 0x0f
	length := uint64(h[1] & 0x7f)
	if length == 126 {
		var ext [2]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			t.Fatalf("readWSServerFrame ext16: %v", err)
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	} else if length == 127 {
		var ext [8]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			t.Fatalf("readWSServerFrame ext64: %v", err)
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(br, payload); err != nil {
		t.Fatalf("readWSServerFrame payload: %v", err)
	}
	return op, payload
}

func TestConnectWebSocketMultiplexing(t *testing.T) {
	const token = "1234567890abcdef1234567890abcdef"
	ts, _, _ := newTestServer(t, token)

	u, err := url.Parse(ts.URL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	conn, err := net.DialTimeout("tcp", u.Host, 2*time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

	var keyBytes [16]byte
	_, _ = rand.Read(keyBytes[:])
	wsKey := base64.StdEncoding.EncodeToString(keyBytes[:])
	upgradeReq := "GET /connect-websocket HTTP/1.1\r\n" +
		"Host: " + u.Host + "\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Key: " + wsKey + "\r\n" +
		"Sec-WebSocket-Version: 13\r\n\r\n"
	if _, err := conn.Write([]byte(upgradeReq)); err != nil {
		t.Fatalf("write upgrade: %v", err)
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatalf("read upgrade response: %v", err)
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade status=%d want=101", resp.StatusCode)
	}

	// Open all 6 concurrent long-lived boot streams on a single WebSocket connection.
	longStreams := []string{
		"JetboxSubscribeToState",
		"SubscribeToNuxes",
		"JetboxSubscribeToSummaries",
		"ProjectUpdatesStream",
		"SubscribeToPlugins",
		"SubscribeToMcpServerStates",
	}
	for i, name := range longStreams {
		msg, _ := json.Marshal(map[string]any{
			"streamId":  "s" + string(rune('0'+i)),
			"type":      "start",
			"procedure": LanguageServerServicePrefix + name,
			"stream":    true,
			"headers":   map[string][]string{CSRFHeader: {token}},
			"payload":   map[string]any{},
		})
		writeMaskedWSClientText(t, conn, msg)
	}

	// While all 6 streams stay open, unary Heartbeat MUST complete immediately without starvation.
	unaryMsg, _ := json.Marshal(map[string]any{
		"streamId":  "u1",
		"type":      "start",
		"procedure": LanguageServerServicePrefix + "Heartbeat",
		"stream":    false,
		"headers":   map[string][]string{CSRFHeader: {token}},
		"payload":   map[string]any{},
	})
	writeMaskedWSClientText(t, conn, unaryMsg)

	// Missing CSRF on WebSocket RPC must fail with 401 unauthenticated.
	badAuthMsg, _ := json.Marshal(map[string]any{
		"streamId":  "u_bad",
		"type":      "start",
		"procedure": LanguageServerServicePrefix + "Heartbeat",
		"stream":    false,
		"headers":   map[string][]string{},
		"payload":   map[string]any{},
	})
	writeMaskedWSClientText(t, conn, badAuthMsg)

	// Unknown RPC on WebSocket must fail with 404 unimplemented.
	unimplMsg, _ := json.Marshal(map[string]any{
		"streamId":  "u_unimpl",
		"type":      "start",
		"procedure": LanguageServerServicePrefix + "NoSuchWsRpc",
		"stream":    false,
		"headers":   map[string][]string{CSRFHeader: {token}},
		"payload":   map[string]any{},
	})
	writeMaskedWSClientText(t, conn, unimplMsg)

	streamDataCount := 0
	sawUnaryData := false
	sawUnaryEnd := false
	sawBadAuth := false
	sawUnimpl := false

	for !(streamDataCount == len(longStreams) && sawUnaryData && sawUnaryEnd && sawBadAuth && sawUnimpl) {
		op, payload := readWSServerFrame(t, br)
		if op != wsOpText {
			t.Fatalf("unexpected opcode=%d", op)
		}
		var f struct {
			StreamID   string          `json:"streamId"`
			Type       string          `json:"type"`
			Payload    json.RawMessage `json:"payload"`
			StatusCode int             `json:"statusCode"`
			Error      struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(payload, &f); err != nil {
			t.Fatalf("unmarshal ws frame %q: %v", payload, err)
		}
		switch f.StreamID {
		case "u1":
			if f.Type == "data" && strings.Contains(string(f.Payload), "lastExtensionHeartbeat") {
				sawUnaryData = true
			} else if f.Type == "end" && f.StatusCode == 200 {
				sawUnaryEnd = true
			}
		case "u_bad":
			if f.Type == "end" && f.StatusCode == 401 && f.Error.Code == "unauthenticated" {
				sawBadAuth = true
			}
		case "u_unimpl":
			if f.Type == "end" && f.StatusCode == 404 && f.Error.Code == "unimplemented" {
				sawUnimpl = true
			}
		default:
			if strings.HasPrefix(f.StreamID, "s") && f.Type == "data" {
				streamDataCount++
			}
		}
	}

	// Cancel all 6 open streams cleanly.
	for i := range longStreams {
		cancelMsg, _ := json.Marshal(map[string]any{
			"streamId": "s" + string(rune('0'+i)),
			"type":     "cancel",
		})
		writeMaskedWSClientText(t, conn, cancelMsg)
	}
}

func TestModelsAndQuotaSummarySchema(t *testing.T) {
	const token = "22222222222222222222222222222222"
	ts, _, _ := newTestServer(t, token)

	for _, method := range []string{"GetUserStatus", "GetCascadeModelConfigData", "GetModelConfigs", "GetCommandModelConfigs"} {
		resp := postUnary(t, ts, method, token, `{}`)
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s status=%d body=%s", method, resp.StatusCode, body)
		}
		var parsed map[string]any
		if err := json.Unmarshal(body, &parsed); err != nil {
			t.Fatalf("%s invalid json: %v", method, err)
		}
		var configs []any
		if method == "GetUserStatus" {
			us := parsed["userStatus"].(map[string]any)
			data := us["cascadeModelConfigData"].(map[string]any)
			configs = data["clientModelConfigs"].([]any)
			if _, ok := data["clientModelSorts"]; !ok {
				t.Fatalf("GetUserStatus missing clientModelSorts")
			}
		} else {
			configs = parsed["clientModelConfigs"].([]any)
		}
		if len(configs) < 8 {
			t.Fatalf("%s expected >=8 model configs, got %d", method, len(configs))
		}
		geminiCount := 0
		hasClaude := false
		hasOrchestrator := false
		for _, raw := range configs {
			m := raw.(map[string]any)
			label, _ := m["label"].(string)
			lower := strings.ToLower(label)
			if strings.Contains(lower, "gemini") {
				geminiCount++
			}
			if strings.Contains(lower, "claude") {
				hasClaude = true
			}
			if strings.Contains(lower, "orchestrator") {
				hasOrchestrator = true
			}
			moa, ok := m["modelOrAlias"].(map[string]any)
			if !ok || moa["model"] == "" {
				t.Fatalf("%s model %q missing modelOrAlias.model", method, label)
			}
			if _, ok := m["quotaInfo"].(map[string]any); !ok {
				t.Fatalf("%s model %q missing quotaInfo", method, label)
			}
		}
		if geminiCount < 4 || !hasClaude || !hasOrchestrator {
			t.Fatalf("%s models incomplete: gemini=%d claude=%v orchestrator=%v", method, geminiCount, hasClaude, hasOrchestrator)
		}
	}

	// Verify RetrieveUserQuotaSummary matches gBa / eBa / Tnb expectations.
	for _, method := range []string{"RetrieveUserQuotaSummary", "GetUserQuotaSummary"} {
		resp := postUnary(t, ts, method, token, `{}`)
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s status=%d body=%s", method, resp.StatusCode, body)
		}
		var q struct {
			Response struct {
				Groups []struct {
					DisplayName string `json:"displayName"`
					Buckets     []struct {
						BucketID          string  `json:"bucketId"`
						DisplayName       string  `json:"displayName"`
						Window            string  `json:"window"`
						RemainingFraction float64 `json:"remainingFraction"`
						ResetTime         string  `json:"resetTime"`
					} `json:"buckets"`
				} `json:"groups"`
				ModelAvailabilities map[string]any `json:"modelAvailabilities"`
			} `json:"response"`
			FromBusinessAiCode bool `json:"fromBusinessAiCode"`
		}
		if err := json.Unmarshal(body, &q); err != nil {
			t.Fatalf("%s invalid json: %v", method, err)
		}
		if len(q.Response.Groups) < 2 {
			t.Fatalf("%s expected >=2 groups, got %d", method, len(q.Response.Groups))
		}
		sawGeminiGroup := false
		for _, g := range q.Response.Groups {
			if strings.Contains(strings.ToLower(g.DisplayName), "gemini") {
				sawGeminiGroup = true
			}
			if len(g.Buckets) == 0 {
				t.Fatalf("%s group %q has no buckets", method, g.DisplayName)
			}
			for _, b := range g.Buckets {
				if b.BucketID == "" || b.Window == "" || b.RemainingFraction <= 0 || b.ResetTime == "" {
					t.Fatalf("%s invalid bucket: %+v", method, b)
				}
			}
		}
		if !sawGeminiGroup {
			t.Fatalf("%s missing Gemini group matching Rn()", method)
		}
		if len(q.Response.ModelAvailabilities) == 0 {
			t.Fatalf("%s missing modelAvailabilities", method)
		}
	}
}

func TestOpenAICompatibleStreamingAndFailClosed(t *testing.T) {
	// Mock OpenAI-compatible SSE server.
	var lastAuth string
	var lastModel string
	var lastMsgCount int
	var failStatus int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastAuth = r.Header.Get("Authorization")
		if failStatus != 0 {
			w.WriteHeader(failStatus)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream failure"}}`))
			return
		}
		var req struct {
			Model    string       `json:"model"`
			Messages []llmMessage `json:"messages"`
			Stream   bool         `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		lastModel = req.Model
		lastMsgCount = len(req.Messages)

		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		fl, _ := w.(http.Flusher)
		for _, part := range []string{"Hello ", "from ", "real HTTP SSE."} {
			chunk, _ := json.Marshal(map[string]any{
				"choices": []map[string]any{{"delta": map[string]any{"content": part}}},
			})
			_, _ = w.Write([]byte("data: " + string(chunk) + "\n\n"))
			if fl != nil {
				fl.Flush()
			}
		}
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer upstream.Close()

	const token = "33333333333333333333333333333333"
	ts, _, dataDir := newTestServerWithLLM(t, token, LLMConfig{
		APIKey:  "test-key-not-real",
		BaseURL: upstream.URL,
		Model:   "custom-model-v1",
	})

	// Start cascade + send 2 turns.
	r := postUnary(t, ts, "StartCascade", token, `{}`)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	var sc struct {
		CascadeID string `json:"cascadeId"`
	}
	_ = json.Unmarshal(b, &sc)

	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"Turn 1"}]}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || !strings.Contains(string(b), `"provider":"openai-compatible"`) {
		t.Fatalf("turn 1 failed status=%d body=%s", r.StatusCode, b)
	}
	if lastAuth != "Bearer test-key-not-real" || lastModel != "custom-model-v1" || lastMsgCount != 1 {
		t.Fatalf("unexpected upstream request auth=%q model=%q msgs=%d", lastAuth, lastModel, lastMsgCount)
	}

	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"Turn 2"}]}`)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || lastMsgCount != 3 {
		t.Fatalf("turn 2 expected 3 history messages (u1,a1,u2), got status=%d msgs=%d", r.StatusCode, lastMsgCount)
	}

	// StreamModelResponse over /connect-websocket must yield real SSE chunks as data frames.
	u, _ := url.Parse(ts.URL)
	conn, err := net.DialTimeout("tcp", u.Host, 2*time.Second)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	var keyBytes [16]byte
	_, _ = rand.Read(keyBytes[:])
	wsKey := base64.StdEncoding.EncodeToString(keyBytes[:])
	_, _ = conn.Write([]byte("GET /connect-websocket HTTP/1.1\r\nHost: " + u.Host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + wsKey + "\r\nSec-WebSocket-Version: 13\r\n\r\n"))
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != 101 {
		t.Fatalf("ws upgrade failed: %v", err)
	}
	streamMsg, _ := json.Marshal(map[string]any{
		"streamId":  "llm1",
		"type":      "start",
		"procedure": LanguageServerServicePrefix + "StreamModelResponse",
		"stream":    true,
		"headers":   map[string][]string{CSRFHeader: {token}},
		"payload":   map[string]any{"prompt": "hi stream"},
	})
	writeMaskedWSClientText(t, conn, streamMsg)

	var combined strings.Builder
	dataFrames := 0
	for {
		op, p := readWSServerFrame(t, br)
		if op != wsOpText {
			t.Fatalf("unexpected opcode %d", op)
		}
		var f struct {
			StreamID   string `json:"streamId"`
			Type       string `json:"type"`
			StatusCode int    `json:"statusCode"`
			Payload    struct {
				Response string `json:"response"`
			} `json:"payload"`
		}
		if err := json.Unmarshal(p, &f); err != nil {
			t.Fatalf("unmarshal ws: %v", err)
		}
		if f.Type == "data" {
			dataFrames++
			combined.WriteString(f.Payload.Response)
		} else if f.Type == "end" {
			if f.StatusCode != 200 {
				t.Fatalf("stream end status=%d want=200", f.StatusCode)
			}
			break
		}
	}
	if dataFrames != 3 || combined.String() != "Hello from real HTTP SSE." {
		t.Fatalf("stream mismatch frames=%d text=%q", dataFrames, combined.String())
	}

	// Fail-closed test: upstream HTTP 500 MUST return error and record ERROR step (never fake success).
	failStatus = http.StatusInternalServerError
	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"Should fail"}]}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode < 500 {
		t.Fatalf("expected upstream 500 failure to fail-closed, got status=%d body=%s", r.StatusCode, b)
	}
	reopened, err := OpenStore(dataDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	rec, err := reopened.GetTrajectory(sc.CascadeID)
	if err != nil {
		t.Fatalf("GetTrajectory: %v", err)
	}
	lastStep := rec.Trajectory.Steps[len(rec.Trajectory.Steps)-1]
	if lastStep.Status != "CORTEX_STEP_STATUS_ERROR" {
		t.Fatalf("expected last step ERROR after upstream 500, got %s", lastStep.Status)
	}
}

func TestFullCRUDAtomicPersistenceAcrossRestart(t *testing.T) {
	const token = "44444444444444444444444444444444"
	ts, _, dataDir := newTestServer(t, token)

	// --- Projects CRUD ---
	r := postUnary(t, ts, "CreateProject", token, `{"name":"Alpha Project","description":"Initial desc","projectResources":{"resources":[{"folderUri":"file:///tmp/alpha"}]}}`)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK {
		t.Fatalf("CreateProject status=%d body=%s", r.StatusCode, b)
	}
	var cp struct {
		Project ProjectRecord `json:"project"`
	}
	if err := json.Unmarshal(b, &cp); err != nil || cp.Project.ID == "" {
		t.Fatalf("CreateProject decode err=%v body=%s", err, b)
	}
	pid := cp.Project.ID

	// Partial UpdateProject preserves untouched description.
	r = postUnary(t, ts, "UpdateProject", token, `{"id":"`+pid+`","name":"Alpha Renamed"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || !strings.Contains(string(b), "Alpha Renamed") || !strings.Contains(string(b), "Initial desc") {
		t.Fatalf("UpdateProject failed status=%d body=%s", r.StatusCode, b)
	}

	r = postUnary(t, ts, "SetProjectArchived", token, `{"id":"`+pid+`","archived":true}`)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK {
		t.Fatalf("SetProjectArchived failed status=%d", r.StatusCode)
	}

	// --- Skills CRUD ---
	r = postUnary(t, ts, "UploadSkill", token, `{"name":"Code Review","description":"Reviews diffs","content":"Check invariants"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	var skResp struct {
		Skill SkillRecord `json:"skill"`
	}
	if r.StatusCode != http.StatusOK || json.Unmarshal(b, &skResp) != nil || skResp.Skill.SkillID == "" {
		t.Fatalf("UploadSkill failed status=%d body=%s", r.StatusCode, b)
	}

	// --- Rules CRUD ---
	r = postUnary(t, ts, "SaveRule", token, `{"name":"No Fallbacks","content":"Fail closed"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	var ruResp struct {
		Memory RuleRecord `json:"memory"`
	}
	if r.StatusCode != http.StatusOK || json.Unmarshal(b, &ruResp) != nil || ruResp.Memory.ID == "" {
		t.Fatalf("SaveRule failed status=%d body=%s", r.StatusCode, b)
	}

	// --- Workflows CRUD ---
	r = postUnary(t, ts, "SaveWorkflow", token, `{"name":"Release Check","content":"Run tests"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	var wfResp struct {
		Workflow WorkflowRecord `json:"workflow"`
	}
	if r.StatusCode != http.StatusOK || json.Unmarshal(b, &wfResp) != nil || wfResp.Workflow.ID == "" {
		t.Fatalf("SaveWorkflow failed status=%d body=%s", r.StatusCode, b)
	}

	// --- MCP CRUD ---
	r = postUnary(t, ts, "SaveMcpServer", token, `{"serverName":"local-mcp","command":"echo","args":["hi"],"enabled":true}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || !strings.Contains(string(b), "MCP_SERVER_STATUS_READY") {
		t.Fatalf("SaveMcpServer failed status=%d body=%s", r.StatusCode, b)
	}
	r = postUnary(t, ts, "ToggleMcpServer", token, `{"serverName":"local-mcp","enabled":false}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || !strings.Contains(string(b), "MCP_SERVER_STATUS_DISCONNECTED") {
		t.Fatalf("ToggleMcpServer failed status=%d body=%s", r.StatusCode, b)
	}

	// --- Multi-turn local offline assistant + auto chapters ---
	r = postUnary(t, ts, "StartCascade", token, `{}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	var sc struct {
		CascadeID string `json:"cascadeId"`
	}
	_ = json.Unmarshal(b, &sc)
	for _, prompt := range []string{"Turn one prompt", "List workspace files", "Summarize projects", "Check skills and mcp"} {
		r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"`+prompt+`"}]}`)
		b, _ = io.ReadAll(r.Body)
		_ = r.Body.Close()
		if r.StatusCode != http.StatusOK || !strings.Contains(string(b), `"provider":"local-offline"`) {
			t.Fatalf("local turn %q failed status=%d body=%s", prompt, r.StatusCode, b)
		}
	}

	// Reopen store from disk (simulating full server restart) and verify EVERY entity survived atomically.
	reopened, err := OpenStore(dataDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	proj, err := reopened.GetProject(pid)
	if err != nil || proj.Name != "Alpha Renamed" || proj.Description != "Initial desc" || !proj.Archived {
		t.Fatalf("persisted project mismatch: proj=%+v err=%v", proj, err)
	}
	if len(reopened.ListSkills()) != 1 || reopened.ListSkills()[0].Name != "Code Review" {
		t.Fatalf("persisted skills mismatch: %+v", reopened.ListSkills())
	}
	if len(reopened.ListRules()) != 1 || reopened.ListRules()[0].Name != "No Fallbacks" {
		t.Fatalf("persisted rules mismatch: %+v", reopened.ListRules())
	}
	if len(reopened.ListWorkflows()) != 1 || reopened.ListWorkflows()[0].Name != "Release Check" {
		t.Fatalf("persisted workflows mismatch: %+v", reopened.ListWorkflows())
	}
	if len(reopened.ListMcpServers()) != 1 || reopened.ListMcpServers()[0].Enabled {
		t.Fatalf("persisted mcp mismatch: %+v", reopened.ListMcpServers())
	}
	traj, err := reopened.GetTrajectory(sc.CascadeID)
	if err != nil || len(traj.Trajectory.Steps) != 8 || len(traj.Chapters) < 2 {
		t.Fatalf("persisted trajectory mismatch: steps=%d chapters=%d err=%v", len(traj.Trajectory.Steps), len(traj.Chapters), err)
	}
	if !strings.Contains(traj.Trajectory.Steps[1].PlannerResponse.Response, localAssistantBanner) {
		t.Fatalf("expected honest local offline banner in reply, got: %s", traj.Trajectory.Steps[1].PlannerResponse.Response)
	}

	// Delete operations also persist cleanly.
	for _, tc := range []struct {
		method string
		body   string
	}{
		{"DeleteProject", `{"id":"` + pid + `"}`},
		{"DeleteSkill", `{"skillId":"` + skResp.Skill.SkillID + `"}`},
		{"DeleteRule", `{"id":"` + ruResp.Memory.ID + `"}`},
		{"DeleteWorkflow", `{"id":"` + wfResp.Workflow.ID + `"}`},
		{"DeleteMcpServer", `{"serverName":"local-mcp"}`},
		{"DeleteCascadeTrajectory", `{"cascadeId":"` + sc.CascadeID + `"}`},
	} {
		r = postUnary(t, ts, tc.method, token, tc.body)
		b, _ = io.ReadAll(r.Body)
		_ = r.Body.Close()
		if r.StatusCode != http.StatusOK {
			t.Fatalf("%s failed status=%d body=%s", tc.method, r.StatusCode, b)
		}
	}

	reopened2, err := OpenStore(dataDir)
	if err != nil {
		t.Fatalf("reopen2 store: %v", err)
	}
	if len(reopened2.ListProjects()) != 0 || len(reopened2.ListSkills()) != 0 ||
		len(reopened2.ListRules()) != 0 || len(reopened2.ListWorkflows()) != 0 ||
		len(reopened2.ListMcpServers()) != 0 {
		t.Fatalf("deletes did not persist across restart")
	}
	if _, err := reopened2.GetTrajectory(sc.CascadeID); err != ErrTrajectoryNotFound {
		t.Fatalf("deleted trajectory still found: err=%v", err)
	}

	// ReadProject on missing ID reports notFoundOnDisk=true per 2.43.1 main.js.
	r = postUnary(t, ts, "ReadProject", token, `{"id":"`+pid+`"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK || !strings.Contains(string(b), `"notFoundOnDisk":true`) {
		t.Fatalf("ReadProject missing mismatch status=%d body=%s", r.StatusCode, b)
	}
}

func TestAgyCLIStreamingMultiTurnAndFailClosed(t *testing.T) {
	tmpDir := t.TempDir()
	argsLog := filepath.Join(tmpDir, "args.log")
	modeFile := filepath.Join(tmpDir, "mode.txt")
	fakeBin := filepath.Join(tmpDir, "fake-agy")

	if err := os.WriteFile(modeFile, []byte("ok"), 0o600); err != nil {
		t.Fatalf("write modeFile: %v", err)
	}

	script := `#!/bin/sh
set -eu
MODE="$(cat "` + modeFile + `")"
printf 'ENV_FORCE=%s ARGS=%s\n' "${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-}" "$*" >> "` + argsLog + `"
CONV="conv-live-001"
PREV=""
for arg in "$@"; do
  if [ "$PREV" = "--conversation" ]; then
    CONV="$arg"
  fi
  PREV="$arg"
done
case "$MODE" in
  ok)
    printf '{"event":"init","conversation_id":"%s"}\n' "$CONV"
    printf '{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"Hello "}}\n'
    printf '{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"from "}}\n'
    printf '{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"agy-cli!"}}\n'
    printf '{"event":"result","result":{"conversation_id":"%s","status":"SUCCESS","response":"Hello from agy-cli!","duration_seconds":0.42,"usage":{"input_tokens":10,"output_tokens":5}}}\n' "$CONV"
    ;;
  fail_exit)
    echo "simulated cli crash" >&2
    exit 2
    ;;
  fail_status)
    printf '{"event":"init","conversation_id":"%s"}\n' "$CONV"
    printf '{"event":"result","result":{"conversation_id":"%s","status":"ERROR","error":"quota exceeded"}}\n' "$CONV"
    ;;
  fail_json)
    printf '{not valid json\n'
    ;;
  *)
    echo "unknown mode: $MODE" >&2
    exit 3
    ;;
esac
`
	if err := os.WriteFile(fakeBin, []byte(script), 0o755); err != nil {
		t.Fatalf("write fakeBin: %v", err)
	}

	const token = "55555555555555555555555555555555"
	ts, _, dataDir := newTestServerWithLLM(t, token, LLMConfig{
		AgyAppDataDir: "TestProfile",
		AgyBin:        fakeBin,
		LLMMode:       "cli-print",
	})

	// Turn 1: legacy model gemini-2.5-pro maps to gemini-4-neon-high; no --conversation yet.
	r := postUnary(t, ts, "StartCascade", token, `{}`)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	var sc struct {
		CascadeID string `json:"cascadeId"`
	}
	if err := json.Unmarshal(b, &sc); err != nil || sc.CascadeID == "" {
		t.Fatalf("StartCascade failed status=%d body=%s err=%v", r.StatusCode, b, err)
	}

	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","modelId":"gemini-2.5-pro","items":[{"text":"First live turn"}]}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK {
		t.Fatalf("turn 1 failed status=%d body=%s", r.StatusCode, b)
	}
	var t1 struct {
		Provider          string `json:"provider"`
		Model             string `json:"model"`
		AgyConversationID string `json:"agyConversationId"`
	}
	if err := json.Unmarshal(b, &t1); err != nil {
		t.Fatalf("decode turn 1: %v", err)
	}
	if t1.Provider != "agy-cli" || t1.Model != "gemini-4-neon-high" || t1.AgyConversationID != "conv-live-001" {
		t.Fatalf("turn 1 unexpected response: %+v", t1)
	}

	// Verify state.json persisted AgyConversationID across reopen (restart simulation).
	reopened, err := OpenStore(dataDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	rec, err := reopened.GetTrajectory(sc.CascadeID)
	if err != nil {
		t.Fatalf("reopened GetTrajectory: %v", err)
	}
	if rec.AgyConversationID != "conv-live-001" {
		t.Fatalf("persisted AgyConversationID=%q want=conv-live-001", rec.AgyConversationID)
	}
	if strings.Contains(rec.Trajectory.Steps[1].PlannerResponse.Response, "[Local offline assistant") {
		t.Fatalf("unexpected offline banner in live reply")
	}

	// Turn 2: legacy model gemini-2.5-flash maps to gemini-helium-low; reuses --conversation conv-live-001.
	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","modelId":"gemini-2.5-flash","items":[{"text":"Second live turn"}]}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK {
		t.Fatalf("turn 2 failed status=%d body=%s", r.StatusCode, b)
	}
	var t2 struct {
		Provider          string `json:"provider"`
		Model             string `json:"model"`
		AgyConversationID string `json:"agyConversationId"`
	}
	if err := json.Unmarshal(b, &t2); err != nil {
		t.Fatalf("decode turn 2: %v", err)
	}
	if t2.Model != "gemini-helium-low" || t2.AgyConversationID != "conv-live-001" {
		t.Fatalf("turn 2 unexpected response: %+v", t2)
	}

	// Check args log for turn 1 & turn 2.
	logBytes, err := os.ReadFile(argsLog)
	if err != nil {
		t.Fatalf("read argsLog: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(logBytes)), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 fake-agy calls, got %d:\n%s", len(lines), string(logBytes))
	}
	if !strings.Contains(lines[0], "ENV_FORCE=1") || !strings.Contains(lines[0], "--model gemini-4-neon-high") || strings.Contains(lines[0], "--conversation") {
		t.Fatalf("turn 1 args mismatch: %s", lines[0])
	}
	if !strings.Contains(lines[1], "ENV_FORCE=1") || !strings.Contains(lines[1], "--model gemini-helium-low") || !strings.Contains(lines[1], "--conversation conv-live-001") {
		t.Fatalf("turn 2 args mismatch: %s", lines[1])
	}

	// (a) Verify StreamModelResponse over /connect-websocket emits live NDJSON text_delta frames.
	u, _ := url.Parse(ts.URL)
	conn, err := net.DialTimeout("tcp", u.Host, 2*time.Second)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	var keyBytes [16]byte
	_, _ = rand.Read(keyBytes[:])
	wsKey := base64.StdEncoding.EncodeToString(keyBytes[:])
	_, _ = conn.Write([]byte("GET /connect-websocket HTTP/1.1\r\nHost: " + u.Host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + wsKey + "\r\nSec-WebSocket-Version: 13\r\n\r\n"))
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != 101 {
		t.Fatalf("ws upgrade failed: %v", err)
	}
	streamMsg, _ := json.Marshal(map[string]any{
		"streamId":  "agy1",
		"type":      "start",
		"procedure": LanguageServerServicePrefix + "StreamModelResponse",
		"stream":    true,
		"headers":   map[string][]string{CSRFHeader: {token}},
		"payload":   map[string]any{"prompt": "stream check", "modelId": "gemini-helium-low"},
	})
	writeMaskedWSClientText(t, conn, streamMsg)

	var combined strings.Builder
	dataFrames := 0
	for {
		op, p := readWSServerFrame(t, br)
		if op != wsOpText {
			t.Fatalf("unexpected opcode %d", op)
		}
		var f struct {
			Type       string `json:"type"`
			StatusCode int    `json:"statusCode"`
			Payload    struct {
				Response string `json:"response"`
			} `json:"payload"`
		}
		if err := json.Unmarshal(p, &f); err != nil {
			t.Fatalf("unmarshal ws: %v", err)
		}
		if f.Type == "data" {
			dataFrames++
			combined.WriteString(f.Payload.Response)
		} else if f.Type == "end" {
			if f.StatusCode != 200 {
				t.Fatalf("stream end status=%d want=200", f.StatusCode)
			}
			break
		}
	}
	if dataFrames != 3 || combined.String() != "Hello from agy-cli!" {
		t.Fatalf("agy-cli stream mismatch frames=%d text=%q", dataFrames, combined.String())
	}

	// (c) Fail-closed checks: non-zero exit, non-SUCCESS status, malformed JSON.
	for _, mode := range []string{"fail_exit", "fail_status", "fail_json"} {
		if err := os.WriteFile(modeFile, []byte(mode), 0o600); err != nil {
			t.Fatalf("write mode %s: %v", mode, err)
		}
		r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"Trigger `+mode+`"}]}`)
		b, _ = io.ReadAll(r.Body)
		_ = r.Body.Close()
		if r.StatusCode < 500 {
			t.Fatalf("mode %s expected HTTP >=500 fail-closed, got %d body=%s", mode, r.StatusCode, b)
		}
		if strings.Contains(string(b), "[Local offline assistant") {
			t.Fatalf("mode %s leaked offline banner: %s", mode, b)
		}
		reopenedFail, err := OpenStore(dataDir)
		if err != nil {
			t.Fatalf("reopen store (%s): %v", mode, err)
		}
		recFail, err := reopenedFail.GetTrajectory(sc.CascadeID)
		if err != nil {
			t.Fatalf("GetTrajectory (%s): %v", mode, err)
		}
		last := recFail.Trajectory.Steps[len(recFail.Trajectory.Steps)-1]
		if last.Status != "CORTEX_STEP_STATUS_ERROR" {
			t.Fatalf("mode %s expected last step ERROR, got %s", mode, last.Status)
		}
		if strings.Contains(last.PlannerResponse.Response, "[Local offline assistant") {
			t.Fatalf("mode %s persisted offline banner in ERROR step", mode)
		}
	}
}

func writeFakeACPBin(t *testing.T, dir string) (fakeBin string, logFile string) {
	t.Helper()
	logFile = filepath.Join(dir, "acp.log")
	fakeBin = filepath.Join(dir, "fake-acp")
	script := `#!/bin/sh
set -eu
LOG="` + logFile + `"
printf 'PID=%s ENV_FORCE=%s ARGS=%s\n' "$$" "${AGY_CLI_FORCE_FILE_TOKEN_STORAGE:-}" "$*" >> "$LOG"
SID="acp-sess-$$"

extract_id() {
  printf '%s' "$1" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p'
}

while IFS= read -r line; do
  printf 'RX=%s\n' "$line" >> "$LOG"
  case "$line" in
    *'"method":"initialize"'*)
      id="$(extract_id "$line")"
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentInfo":{"name":"fake-agy-acp"}}}\n' "$id"
      ;;
    *'"method":"session/new"'*)
      id="$(extract_id "$line")"
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"%s"}}\n' "$id" "$SID"
      ;;
    *'"method":"session/set_model"'*)
      id="$(extract_id "$line")"
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      ;;
    *'"method":"session/set_mode"'*)
      id="$(extract_id "$line")"
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$id"
      ;;
    *'"method":"session/prompt"'*)
      id="$(extract_id "$line")"
      case "$line" in
        *'"CANCEL_ME"'*)
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Working..."}}}}\n' "$SID"
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"partial-"}}}}\n' "$SID"
          if IFS= read -r cancel_line; then
            printf 'RX_CANCEL=%s\n' "$cancel_line" >> "$LOG"
          fi
          printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"cancelled"}}\n' "$id"
          ;;
        *'"ASK_PERM"'*)
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"tool_call","toolCallId":"tc-perm","name":"run_command","title":"Run shell","status":"pending"}}}\n' "$SID"
          printf '{"jsonrpc":"2.0","id":9001,"method":"session/request_permission","params":{"sessionId":"%s","toolCall":{"toolCallId":"tc-perm","name":"run_command","title":"Approve shell command"},"options":[{"optionId":"opt_allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"opt_reject_once","name":"Reject once","kind":"reject_once"}]}}\n' "$SID"
          if IFS= read -r perm_line; then
            printf 'PERM_RESP=%s\n' "$perm_line" >> "$LOG"
          else
            perm_line=""
          fi
          case "$perm_line" in
            *'opt_allow_once'*)
              printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"tool_call_update","toolCallId":"tc-perm","status":"completed","isError":false}}}\n' "$SID"
              printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"PERM_ALLOWED"}}}}\n' "$SID"
              ;;
            *)
              printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"tool_call_update","toolCallId":"tc-perm","status":"failed","isError":true}}}\n' "$SID"
              printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"PERM_DENIED"}}}}\n' "$SID"
              ;;
          esac
          printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
          ;;
        *)
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Plan step "}}}}\n' "$SID"
          sleep 0.05
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"one."}}}}\n' "$SID"
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"tool_call","toolCallId":"tc-1","name":"read_file","title":"Read README","status":"in_progress"}}}\n' "$SID"
          sleep 0.05
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"tool_call_update","toolCallId":"tc-1","status":"completed","isError":false}}}\n' "$SID"
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hello "}}}}\n' "$SID"
          sleep 0.05
          printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"%s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"from ACP!"}}}}\n' "$SID"
          printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn","usage":{"inputTokens":12,"outputTokens":8}}}\n' "$id"
          ;;
      esac
      ;;
  esac
done
`
	if err := os.WriteFile(fakeBin, []byte(script), 0o755); err != nil {
		t.Fatalf("write fakeBin: %v", err)
	}
	return fakeBin, logFile
}

func dialTestWS(t *testing.T, ts *httptest.Server) (net.Conn, *bufio.Reader) {
	t.Helper()
	u, err := url.Parse(ts.URL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	conn, err := net.DialTimeout("tcp", u.Host, 2*time.Second)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	var keyBytes [16]byte
	_, _ = rand.Read(keyBytes[:])
	wsKey := base64.StdEncoding.EncodeToString(keyBytes[:])
	_, _ = conn.Write([]byte("GET /connect-websocket HTTP/1.1\r\nHost: " + u.Host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + wsKey + "\r\nSec-WebSocket-Version: 13\r\n\r\n"))
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != 101 {
		_ = conn.Close()
		t.Fatalf("ws upgrade failed: resp=%v err=%v", resp, err)
	}
	return conn, br
}

func TestACPPersistentReuseLiveStreamingAndCleanClose(t *testing.T) {
	fakeBin, logFile := writeFakeACPBin(t, t.TempDir())
	const token = "66666666666666666666666666666666"
	ts, _, dataDir, acpMgr := newTestServerWithACP(t, token, LLMConfig{
		AgyAppDataDir: "TestProfile",
		AgyBin:        fakeBin,
		ACPLean:       true,
	})

	// Invalid mode must be rejected fail-closed with invalid_argument.
	r := postUnary(t, ts, "StartCascade", token, `{}`)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	var sc struct {
		CascadeID string `json:"cascadeId"`
	}
	if err := json.Unmarshal(b, &sc); err != nil || sc.CascadeID == "" {
		t.Fatalf("StartCascade failed status=%d body=%s err=%v", r.StatusCode, b, err)
	}
	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","mode":"bogus","items":[{"text":"nope"}]}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusBadRequest || !strings.Contains(string(b), "invalid_argument") {
		t.Fatalf("expected invalid_argument for bogus mode, got %d %s", r.StatusCode, b)
	}

	// Subscribe to StreamAgentStateUpdates over /connect-websocket BEFORE Turn 1.
	conn, br := dialTestWS(t, ts)
	defer conn.Close()
	subMsg, _ := json.Marshal(map[string]any{
		"streamId":  "acp_state",
		"type":      "start",
		"procedure": LanguageServerServicePrefix + "StreamAgentStateUpdates",
		"stream":    true,
		"headers":   map[string][]string{CSRFHeader: {token}},
		"payload":   map[string]any{"conversationId": sc.CascadeID},
	})
	writeMaskedWSClientText(t, conn, subMsg)

	// Drain initial snapshot frame.
	_, _ = readWSServerFrame(t, br)

	type turnResp struct {
		Provider          string `json:"provider"`
		Model             string `json:"model"`
		Mode              string `json:"mode"`
		AgyConversationID string `json:"agyConversationId"`
		ACPSessionID      string `json:"acpSessionId"`
		ACPPid            int    `json:"acpPid"`
	}
	t1Ch := make(chan turnResp, 1)
	t1ErrCh := make(chan string, 1)
	go func() {
		resp := postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","modelId":"gemini-2.5-flash","mode":"plan","items":[{"text":"First ACP turn"}]}`)
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t1ErrCh <- string(body)
			return
		}
		var tr turnResp
		if err := json.Unmarshal(body, &tr); err != nil {
			t1ErrCh <- err.Error()
			return
		}
		t1Ch <- tr
	}()

	var sawThought, sawToolStart, sawToolDone, sawTextChunk bool
	for !sawThought || !sawToolStart || !sawToolDone || !sawTextChunk {
		_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		op, p := readWSServerFrame(t, br)
		if op != wsOpText {
			continue
		}
		s := string(p)
		if strings.Contains(s, "Plan step ") {
			sawThought = true
		}
		if strings.Contains(s, `"toolCallId":"tc-1"`) && strings.Contains(s, `"status":"in_progress"`) {
			sawToolStart = true
		}
		if strings.Contains(s, `"toolCallId":"tc-1"`) && strings.Contains(s, `"status":"completed"`) {
			sawToolDone = true
		}
		if strings.Contains(s, "Hello ") {
			sawTextChunk = true
		}
	}

	var t1 turnResp
	select {
	case errStr := <-t1ErrCh:
		t.Fatalf("turn 1 failed: %s", errStr)
	case tr := <-t1Ch:
		t1 = tr
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for turn 1 HTTP response")
	}

	if t1.Provider != "agy-acp" || t1.Model != "gemini-helium-low" || t1.Mode != "plan" || t1.ACPSessionID == "" || t1.ACPPid <= 0 {
		t.Fatalf("unexpected turn 1 response: %+v", t1)
	}
	if t1.AgyConversationID != t1.ACPSessionID {
		t.Fatalf("expected agyConversationId == acpSessionId, got %q vs %q", t1.AgyConversationID, t1.ACPSessionID)
	}

	// Verify state.json persisted AgyConversationID.
	reopened, err := OpenStore(dataDir)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	rec, err := reopened.GetTrajectory(sc.CascadeID)
	if err != nil || rec.AgyConversationID != t1.ACPSessionID {
		t.Fatalf("persisted AgyConversationID mismatch: %+v err=%v", rec, err)
	}
	if len(rec.Trajectory.Steps) != 2 || rec.Trajectory.Steps[1].PlannerResponse.Thinking != "Plan step one." ||
		rec.Trajectory.Steps[1].PlannerResponse.Response != "Hello from ACP!" ||
		len(rec.Trajectory.Steps[1].ToolCalls) != 1 || rec.Trajectory.Steps[1].ToolCalls[0].Status != "completed" {
		t.Fatalf("unexpected persisted turn 1 step: %+v", rec.Trajectory.Steps)
	}

	// Turn 2: MUST reuse EXACT SAME persistent child PID & sessionId!
	r = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","modelId":"gemini-2.5-pro","mode":"accept-edits","items":[{"text":"Second ACP turn"}]}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if r.StatusCode != http.StatusOK {
		t.Fatalf("turn 2 failed status=%d body=%s", r.StatusCode, b)
	}
	var t2 turnResp
	if err := json.Unmarshal(b, &t2); err != nil {
		t.Fatalf("decode turn 2: %v", err)
	}
	if t2.ACPPid != t1.ACPPid || t2.ACPSessionID != t1.ACPSessionID {
		t.Fatalf("persistent reuse failed: t1=(pid=%d,sid=%s) t2=(pid=%d,sid=%s)", t1.ACPPid, t1.ACPSessionID, t2.ACPPid, t2.ACPSessionID)
	}
	if t2.Model != "gemini-4-neon-high" || t2.Mode != "accept-edits" {
		t.Fatalf("turn 2 model/mode mismatch: %+v", t2)
	}

	// Check spawn flags (--sandbox default ON, --include-default-customizations=false because ACPLean=true, ENV_FORCE=1).
	logData, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatalf("read acp log: %v", err)
	}
	logStr := string(logData)
	if !strings.Contains(logStr, "ENV_FORCE=1 ARGS=acp --stdio --sandbox --include-default-customizations=false --app_data_dir TestProfile") {
		t.Fatalf("unexpected spawn args/env in log:\n%s", logStr)
	}
	if strings.Count(logStr, "PID=") != 1 {
		t.Fatalf("expected exactly 1 spawned child process, got:\n%s", logStr)
	}

	// Verify GetServerConfiguration reports cancel & sandbox honestly.
	r = postUnary(t, ts, "GetServerConfiguration", token, `{}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if !strings.Contains(string(b), `"supportsRemoteSessionCancelRunningTurn":true`) || !strings.Contains(string(b), `"sandboxAvailable":true`) {
		t.Fatalf("unexpected server configuration: %s", b)
	}

	// Verify Close() terminates and reaps the child process completely (ESRCH).
	acpMgr.Close()
	if err := syscall.Kill(t1.ACPPid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Fatalf("expected child PID %d to be reaped (ESRCH), got err=%v", t1.ACPPid, err)
	}
}

func TestACPPermissionInteractiveAllowAndFailClosedTimeout(t *testing.T) {
	fakeBin, logFile := writeFakeACPBin(t, t.TempDir())
	const token = "77777777777777777777777777777777"
	ts, _, _, _ := newTestServerWithACP(t, token, LLMConfig{
		AgyAppDataDir:          "TestProfile",
		AgyBin:                 fakeBin,
		ACPPermissionTimeoutMs: 400,
	})

	r := postUnary(t, ts, "StartCascade", token, `{}`)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	var sc struct {
		CascadeID string `json:"cascadeId"`
	}
	_ = json.Unmarshal(b, &sc)

	// 1) Interactive explicit ALLOW via GetPendingInteractions + HandleCascadeUserInteraction.
	allowDone := make(chan string, 1)
	go func() {
		resp := postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"ASK_PERM"}]}`)
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		allowDone <- string(body)
	}()

	var interID string
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		resp := postUnary(t, ts, "GetPendingInteractions", token, `{"cascadeId":"`+sc.CascadeID+`"}`)
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		var pi struct {
			Interactions []PendingInteraction `json:"interactions"`
		}
		if json.Unmarshal(body, &pi) == nil && len(pi.Interactions) == 1 {
			interID = pi.Interactions[0].ID
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if interID == "" {
		t.Fatalf("did not observe pending permission interaction")
	}

	resp := postUnary(t, ts, "HandleCascadeUserInteraction", token, `{"interactionId":"`+interID+`","cascadeId":"`+sc.CascadeID+`","decision":"allow"}`)
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"optionId":"opt_allow_once"`) {
		t.Fatalf("HandleCascadeUserInteraction allow failed status=%d body=%s", resp.StatusCode, body)
	}
	<-allowDone

	r = postUnary(t, ts, "GetCascadeTrajectory", token, `{"cascadeId":"`+sc.CascadeID+`"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if !strings.Contains(string(b), "PERM_ALLOWED") {
		t.Fatalf("expected PERM_ALLOWED after explicit allow, got: %s", b)
	}

	// 2) Fail-closed timeout (no approval sent, default policy != allow).
	resp = postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"ASK_PERM"}]}`)
	b, _ = io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("timeout turn expected completed turn with denied tool, got %d %s", resp.StatusCode, b)
	}
	r = postUnary(t, ts, "GetCascadeTrajectory", token, `{"cascadeId":"`+sc.CascadeID+`"}`)
	b, _ = io.ReadAll(r.Body)
	_ = r.Body.Close()
	if !strings.Contains(string(b), "PERM_DENIED") {
		t.Fatalf("expected PERM_DENIED on fail-closed timeout, got: %s", b)
	}
	logData, _ := os.ReadFile(logFile)
	if !strings.Contains(string(logData), "opt_reject_once") {
		t.Fatalf("expected reject outcome logged on timeout, got:\n%s", string(logData))
	}
}

func TestACPCancelCascadeInvocation(t *testing.T) {
	fakeBin, logFile := writeFakeACPBin(t, t.TempDir())
	const token = "88888888888888888888888888888888"
	ts, store, _, _ := newTestServerWithACP(t, token, LLMConfig{
		AgyAppDataDir: "TestProfile",
		AgyBin:        fakeBin,
	})

	r := postUnary(t, ts, "StartCascade", token, `{}`)
	b, _ := io.ReadAll(r.Body)
	_ = r.Body.Close()
	var sc struct {
		CascadeID string `json:"cascadeId"`
	}
	_ = json.Unmarshal(b, &sc)

	turnDone := make(chan int, 1)
	turnBody := make(chan string, 1)
	go func() {
		resp := postUnary(t, ts, "SendUserCascadeMessage", token, `{"cascadeId":"`+sc.CascadeID+`","items":[{"text":"CANCEL_ME"}]}`)
		body, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		turnDone <- resp.StatusCode
		turnBody <- string(body)
	}()

	// Wait until streaming partial chunk appears in store.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		rec, err := store.GetTrajectory(sc.CascadeID)
		if err == nil && len(rec.Trajectory.Steps) == 2 && rec.Trajectory.Steps[1].PlannerResponse != nil &&
			strings.Contains(rec.Trajectory.Steps[1].PlannerResponse.Response, "partial-") {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	cResp := postUnary(t, ts, "CancelCascadeInvocation", token, `{"cascadeId":"`+sc.CascadeID+`"}`)
	cb, _ := io.ReadAll(cResp.Body)
	_ = cResp.Body.Close()
	if cResp.StatusCode != http.StatusOK || !strings.Contains(string(cb), `"canceled":true`) {
		t.Fatalf("CancelCascadeInvocation failed status=%d body=%s", cResp.StatusCode, cb)
	}

	status := <-turnDone
	body := <-turnBody
	if status == http.StatusOK || !strings.Contains(body, "canceled") {
		t.Fatalf("expected canceled turn response, got status=%d body=%s", status, body)
	}

	rec, err := store.GetTrajectory(sc.CascadeID)
	if err != nil {
		t.Fatalf("GetTrajectory: %v", err)
	}
	if rec.Summary.Status != "CASCADE_RUN_STATUS_IDLE" || rec.Summary.NotFullyIdle {
		t.Fatalf("expected IDLE after cancel, got %+v", rec.Summary)
	}
	if rec.Trajectory.Steps[1].Status != "CORTEX_STEP_STATUS_CANCELED" {
		t.Fatalf("expected CANCELED step status, got %s", rec.Trajectory.Steps[1].Status)
	}

	logData, _ := os.ReadFile(logFile)
	if !strings.Contains(string(logData), `"method":"session/cancel"`) {
		t.Fatalf("expected session/cancel notification logged, got:\n%s", string(logData))
	}
}
