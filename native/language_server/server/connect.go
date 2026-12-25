package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	LanguageServerServicePrefix = "/exa.language_server_pb.LanguageServerService/"
	CSRFHeader                  = "x-codeium-csrf-token"

	connectFlagCompressed byte = 0x01
	connectFlagEndStream  byte = 0x02
	grpcWebFlagTrailer    byte = 0x80

	maxEnvelopeBytes = 16 << 20 // 16 MiB safety cap
)

// ConnectError represents an explicit ConnectRPC error code and message.
type ConnectError struct {
	Code    string
	Message string
}

func (e *ConnectError) Error() string {
	return e.Code + ": " + e.Message
}

func NewConnectError(code, msg string) *ConnectError {
	return &ConnectError{Code: code, Message: msg}
}

func connectHTTPStatus(code string) int {
	switch code {
	case "canceled":
		return 499
	case "invalid_argument":
		return http.StatusBadRequest
	case "deadline_exceeded":
		return http.StatusGatewayTimeout
	case "not_found":
		return http.StatusNotFound
	case "already_exists":
		return http.StatusConflict
	case "permission_denied":
		return http.StatusForbidden
	case "resource_exhausted":
		return http.StatusTooManyRequests
	case "failed_precondition":
		return http.StatusBadRequest
	case "aborted":
		return http.StatusConflict
	case "out_of_range":
		return http.StatusBadRequest
	case "unimplemented":
		return http.StatusNotFound
	case "internal":
		return http.StatusInternalServerError
	case "unavailable":
		return http.StatusServiceUnavailable
	case "data_loss":
		return http.StatusInternalServerError
	case "unauthenticated":
		return http.StatusUnauthorized
	default:
		return http.StatusInternalServerError
	}
}

func grpcStatusCode(code string) string {
	switch code {
	case "canceled":
		return "1"
	case "invalid_argument":
		return "3"
	case "deadline_exceeded":
		return "4"
	case "not_found":
		return "5"
	case "already_exists":
		return "6"
	case "permission_denied":
		return "7"
	case "resource_exhausted":
		return "8"
	case "failed_precondition":
		return "9"
	case "aborted":
		return "10"
	case "out_of_range":
		return "11"
	case "unimplemented":
		return "12"
	case "internal":
		return "13"
	case "unavailable":
		return "14"
	case "data_loss":
		return "15"
	case "unauthenticated":
		return "16"
	default:
		return "2"
	}
}

type UnaryHandler func(ctx context.Context, reqJSON []byte) (any, error)

type StreamEmitter func(msg any) error

type StreamHandler func(ctx context.Context, reqJSON []byte, emit StreamEmitter) error

type ConnectRouter struct {
	csrfToken string
	logger    *log.Logger
	unary     map[string]UnaryHandler
	stream    map[string]StreamHandler
}

func NewConnectRouter(csrfToken string, logger *log.Logger) *ConnectRouter {
	if logger == nil {
		logger = log.Default()
	}
	return &ConnectRouter{
		csrfToken: csrfToken,
		logger:    logger,
		unary:     make(map[string]UnaryHandler),
		stream:    make(map[string]StreamHandler),
	}
}

func (cr *ConnectRouter) HandleUnary(method string, h UnaryHandler) {
	cr.unary[method] = h
}

func (cr *ConnectRouter) HandleStream(method string, h StreamHandler) {
	cr.stream[method] = h
}

func (cr *ConnectRouter) Methods() []string {
	seen := make(map[string]struct{}, len(cr.unary)+len(cr.stream))
	for k := range cr.unary {
		seen[k] = struct{}{}
	}
	for k := range cr.stream {
		seen[k] = struct{}{}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sortStrings(out)
	return out
}

func (cr *ConnectRouter) Matches(urlPath string) bool {
	return strings.HasPrefix(urlPath, LanguageServerServicePrefix) ||
		(strings.HasPrefix(urlPath, "/exa.") && strings.Contains(urlPath[5:], "/"))
}

func (cr *ConnectRouter) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	rpcPath := r.URL.Path
	ct := baseMediaType(r.Header.Get("Content-Type"))

	if r.Method != http.MethodPost {
		cr.logger.Printf("[rpc] %s %s proto=%s status=%d dur=%s (method not allowed)", r.Method, rpcPath, ct, http.StatusMethodNotAllowed, time.Since(start))
		writeConnectJSONError(w, NewConnectError("unimplemented", "ConnectRPC endpoints require POST"))
		return
	}

	if !cr.verifyCSRF(r.Header.Get(CSRFHeader)) {
		err := NewConnectError("unauthenticated", "missing or invalid x-codeium-csrf-token")
		cr.logger.Printf("[rpc] %s proto=%s status=%d code=%s dur=%s", rpcPath, ct, http.StatusUnauthorized, err.Code, time.Since(start))
		if ct == "application/grpc-web+json" {
			writeGRPCWebError(w, err)
			return
		}
		writeConnectJSONError(w, err)
		return
	}

	if !strings.HasPrefix(rpcPath, LanguageServerServicePrefix) {
		err := NewConnectError("unimplemented", fmt.Sprintf("unknown service path %s", rpcPath))
		cr.logger.Printf("[rpc] %s proto=%s status=%d code=%s dur=%s", rpcPath, ct, http.StatusNotFound, err.Code, time.Since(start))
		if ct == "application/grpc-web+json" {
			writeGRPCWebError(w, err)
			return
		}
		writeConnectJSONError(w, err)
		return
	}

	method := strings.TrimPrefix(rpcPath, LanguageServerServicePrefix)
	if method == "" || strings.Contains(method, "/") {
		err := NewConnectError("unimplemented", fmt.Sprintf("invalid RPC method path %s", rpcPath))
		cr.logger.Printf("[rpc] %s proto=%s status=%d code=%s dur=%s", rpcPath, ct, http.StatusNotFound, err.Code, time.Since(start))
		writeConnectJSONError(w, err)
		return
	}

	switch ct {
	case "application/json", "":
		cr.serveUnaryJSON(w, r, rpcPath, method, start)
	case "application/connect+json":
		cr.serveConnectStreamJSON(w, r, rpcPath, method, start)
	case "application/grpc-web+json":
		cr.serveGRPCWebJSON(w, r, rpcPath, method, start)
	case "application/proto", "application/connect+proto", "application/grpc-web+proto":
		err := NewConnectError("invalid_argument", fmt.Sprintf("unsupported binary content-type %q; use JSON wire format", ct))
		cr.logger.Printf("[rpc] %s proto=%s status=%d dur=%s", rpcPath, ct, http.StatusUnsupportedMediaType, time.Since(start))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusUnsupportedMediaType)
		_ = json.NewEncoder(w).Encode(map[string]string{"code": err.Code, "message": err.Message})
	default:
		err := NewConnectError("invalid_argument", fmt.Sprintf("unsupported content-type %q", ct))
		cr.logger.Printf("[rpc] %s proto=%s status=%d dur=%s", rpcPath, ct, http.StatusUnsupportedMediaType, time.Since(start))
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusUnsupportedMediaType)
		_ = json.NewEncoder(w).Encode(map[string]string{"code": err.Code, "message": err.Message})
	}
}

func (cr *ConnectRouter) verifyCSRF(got string) bool {
	if cr.csrfToken == "" || got == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(cr.csrfToken)) == 1
}

func (cr *ConnectRouter) serveUnaryJSON(w http.ResponseWriter, r *http.Request, rpcPath, method string, start time.Time) {
	h, ok := cr.unary[method]
	if !ok {
		err := NewConnectError("unimplemented", fmt.Sprintf("RPC method %s is not implemented", rpcPath))
		cr.logger.Printf("[rpc] UNIMPL %s proto=connect-json status=%d dur=%s", rpcPath, http.StatusNotFound, time.Since(start))
		writeConnectJSONError(w, err)
		return
	}

	reqBody, err := io.ReadAll(io.LimitReader(r.Body, maxEnvelopeBytes+1))
	if err != nil {
		ce := NewConnectError("invalid_argument", fmt.Sprintf("read request body: %v", err))
		writeConnectJSONError(w, ce)
		return
	}
	if len(reqBody) > maxEnvelopeBytes {
		writeConnectJSONError(w, NewConnectError("resource_exhausted", "request payload too large"))
		return
	}
	if len(bytes.TrimSpace(reqBody)) == 0 {
		reqBody = []byte("{}")
	}

	ctx, cancel := contextWithTimeoutHeader(r.Context(), r.Header.Get("Connect-Timeout-Ms"), 0)
	defer cancel()

	resp, callErr := h(ctx, reqBody)
	if callErr != nil {
		ce := asConnectError(callErr)
		cr.logger.Printf("[rpc] %s proto=connect-json status=%d code=%s dur=%s", rpcPath, connectHTTPStatus(ce.Code), ce.Code, time.Since(start))
		writeConnectJSONError(w, ce)
		return
	}
	if resp == nil {
		resp = map[string]any{}
	}
	data, err := json.Marshal(resp)
	if err != nil {
		ce := NewConnectError("internal", fmt.Sprintf("marshal response: %v", err))
		cr.logger.Printf("[rpc] %s proto=connect-json status=500 err=%v dur=%s", rpcPath, err, time.Since(start))
		writeConnectJSONError(w, ce)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Connect-Protocol-Version", "1")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
	cr.logger.Printf("[rpc] %s proto=connect-json status=200 bytes=%d dur=%s", rpcPath, len(data), time.Since(start))
}

func (cr *ConnectRouter) serveConnectStreamJSON(w http.ResponseWriter, r *http.Request, rpcPath, method string, start time.Time) {
	sh, ok := cr.stream[method]
	if !ok {
		err := NewConnectError("unimplemented", fmt.Sprintf("streaming RPC method %s is not implemented", rpcPath))
		cr.logger.Printf("[rpc] UNIMPL %s proto=connect+json status=404 dur=%s", rpcPath, time.Since(start))
		writeConnectJSONError(w, err)
		return
	}

	flags, payload, err := ReadEnvelopeFrame(r.Body)
	if err != nil {
		ce := NewConnectError("invalid_argument", fmt.Sprintf("invalid connect envelope frame: %v", err))
		writeConnectJSONError(w, ce)
		return
	}
	if flags&connectFlagCompressed != 0 {
		writeConnectJSONError(w, NewConnectError("unimplemented", "compressed request frames are not supported"))
		return
	}
	if len(bytes.TrimSpace(payload)) == 0 {
		payload = []byte("{}")
	}

	flusher, _ := w.(http.Flusher)
	w.Header().Set("Content-Type", "application/connect+json")
	w.Header().Set("Connect-Protocol-Version", "1")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)

	ctx, cancel := contextWithTimeoutHeader(r.Context(), r.Header.Get("Connect-Timeout-Ms"), 40*time.Millisecond)
	defer cancel()

	framesSent := 0
	callErr := sh(ctx, payload, func(msg any) error {
		b, err := json.Marshal(msg)
		if err != nil {
			return err
		}
		if err := WriteEnvelopeFrame(w, 0x00, b); err != nil {
			return err
		}
		framesSent++
		if flusher != nil {
			flusher.Flush()
		}
		return nil
	})

	endPayload := map[string]any{}
	if callErr != nil && !errors.Is(callErr, context.DeadlineExceeded) && !errors.Is(callErr, context.Canceled) {
		ce := asConnectError(callErr)
		endPayload["error"] = map[string]any{
			"code":    ce.Code,
			"message": ce.Message,
		}
		cr.logger.Printf("[rpc] %s proto=connect+json stream-err=%s frames=%d dur=%s", rpcPath, ce.Code, framesSent, time.Since(start))
	} else {
		cr.logger.Printf("[rpc] %s proto=connect+json status=200 frames=%d dur=%s", rpcPath, framesSent, time.Since(start))
	}

	endBytes, _ := json.Marshal(endPayload)
	_ = WriteEnvelopeFrame(w, connectFlagEndStream, endBytes)
	if flusher != nil {
		flusher.Flush()
	}
}

func (cr *ConnectRouter) serveGRPCWebJSON(w http.ResponseWriter, r *http.Request, rpcPath, method string, start time.Time) {
	flags, payload, err := ReadEnvelopeFrame(r.Body)
	if err != nil {
		writeGRPCWebError(w, NewConnectError("invalid_argument", fmt.Sprintf("invalid grpc-web frame: %v", err)))
		return
	}
	if flags&connectFlagCompressed != 0 {
		writeGRPCWebError(w, NewConnectError("unimplemented", "compressed grpc-web frames are not supported"))
		return
	}
	if len(bytes.TrimSpace(payload)) == 0 {
		payload = []byte("{}")
	}

	flusher, _ := w.(http.Flusher)

	// Unary method over gRPC-Web JSON (used by main.js I0e transport when ?useWebSocket=false).
	if uh, ok := cr.unary[method]; ok {
		ctx, cancel := contextWithTimeoutHeader(r.Context(), grpcTimeoutToMs(r.Header.Get("Grpc-Timeout")), 0)
		defer cancel()
		resp, callErr := uh(ctx, payload)
		if callErr != nil {
			ce := asConnectError(callErr)
			cr.logger.Printf("[rpc] %s proto=grpc-web+json code=%s dur=%s", rpcPath, ce.Code, time.Since(start))
			writeGRPCWebError(w, ce)
			return
		}
		if resp == nil {
			resp = map[string]any{}
		}
		data, err := json.Marshal(resp)
		if err != nil {
			writeGRPCWebError(w, NewConnectError("internal", fmt.Sprintf("marshal response: %v", err)))
			return
		}
		w.Header().Set("Content-Type", "application/grpc-web+json")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		_ = WriteEnvelopeFrame(w, 0x00, data)
		_ = WriteEnvelopeFrame(w, grpcWebFlagTrailer, []byte("grpc-status: 0\r\n"))
		if flusher != nil {
			flusher.Flush()
		}
		cr.logger.Printf("[rpc] %s proto=grpc-web+json status=200 bytes=%d dur=%s", rpcPath, len(data), time.Since(start))
		return
	}

	// Server-streaming method over gRPC-Web JSON.
	if sh, ok := cr.stream[method]; ok {
		w.Header().Set("Content-Type", "application/grpc-web+json")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)

		ctx, cancel := contextWithTimeoutHeader(r.Context(), grpcTimeoutToMs(r.Header.Get("Grpc-Timeout")), 40*time.Millisecond)
		defer cancel()

		framesSent := 0
		callErr := sh(ctx, payload, func(msg any) error {
			b, err := json.Marshal(msg)
			if err != nil {
				return err
			}
			if err := WriteEnvelopeFrame(w, 0x00, b); err != nil {
				return err
			}
			framesSent++
			if flusher != nil {
				flusher.Flush()
			}
			return nil
		})
		if callErr != nil && !errors.Is(callErr, context.DeadlineExceeded) && !errors.Is(callErr, context.Canceled) {
			ce := asConnectError(callErr)
			trailer := fmt.Sprintf("grpc-status: %s\r\ngrpc-message: %s\r\n", grpcStatusCode(ce.Code), url.QueryEscape(ce.Message))
			_ = WriteEnvelopeFrame(w, grpcWebFlagTrailer, []byte(trailer))
			cr.logger.Printf("[rpc] %s proto=grpc-web+json stream-err=%s frames=%d dur=%s", rpcPath, ce.Code, framesSent, time.Since(start))
		} else {
			_ = WriteEnvelopeFrame(w, grpcWebFlagTrailer, []byte("grpc-status: 0\r\n"))
			cr.logger.Printf("[rpc] %s proto=grpc-web+json status=200 frames=%d dur=%s", rpcPath, framesSent, time.Since(start))
		}
		if flusher != nil {
			flusher.Flush()
		}
		return
	}

	ce := NewConnectError("unimplemented", fmt.Sprintf("RPC method %s is not implemented", rpcPath))
	cr.logger.Printf("[rpc] UNIMPL %s proto=grpc-web+json status=404 dur=%s", rpcPath, time.Since(start))
	writeGRPCWebError(w, ce)
}

func ReadEnvelopeFrame(r io.Reader) (byte, []byte, error) {
	var hdr [5]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	length := binary.BigEndian.Uint32(hdr[1:5])
	if length > maxEnvelopeBytes {
		return 0, nil, fmt.Errorf("frame length %d exceeds limit %d", length, maxEnvelopeBytes)
	}
	payload := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return 0, nil, err
		}
	}
	return hdr[0], payload, nil
}

func WriteEnvelopeFrame(w io.Writer, flags byte, payload []byte) error {
	var hdr [5]byte
	hdr[0] = flags
	binary.BigEndian.PutUint32(hdr[1:5], uint32(len(payload)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	if len(payload) > 0 {
		if _, err := w.Write(payload); err != nil {
			return err
		}
	}
	return nil
}

func writeConnectJSONError(w http.ResponseWriter, ce *ConnectError) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Connect-Protocol-Version", "1")
	w.WriteHeader(connectHTTPStatus(ce.Code))
	_ = json.NewEncoder(w).Encode(map[string]string{
		"code":    ce.Code,
		"message": ce.Message,
	})
}

func writeGRPCWebError(w http.ResponseWriter, ce *ConnectError) {
	w.Header().Set("Content-Type", "application/grpc-web+json")
	w.Header().Set("Grpc-Status", grpcStatusCode(ce.Code))
	w.Header().Set("Grpc-Message", url.QueryEscape(ce.Message))
	w.WriteHeader(connectHTTPStatus(ce.Code))
}

func asConnectError(err error) *ConnectError {
	var ce *ConnectError
	if errors.As(err, &ce) {
		return ce
	}
	if errors.Is(err, ErrTrajectoryNotFound) || errors.Is(err, ErrProjectNotFound) || errors.Is(err, ErrItemNotFound) {
		return NewConnectError("not_found", err.Error())
	}
	if errors.Is(err, ErrInvalidArgument) {
		return NewConnectError("invalid_argument", err.Error())
	}
	return NewConnectError("internal", err.Error())
}

func baseMediaType(ct string) string {
	ct = strings.TrimSpace(strings.ToLower(ct))
	if idx := strings.IndexByte(ct, ';'); idx >= 0 {
		ct = strings.TrimSpace(ct[:idx])
	}
	return ct
}

func contextWithTimeoutHeader(parent context.Context, timeoutMs string, grace time.Duration) (context.Context, context.CancelFunc) {
	timeoutMs = strings.TrimSpace(timeoutMs)
	if timeoutMs == "" {
		return context.WithCancel(parent)
	}
	ms, err := strconv.ParseInt(timeoutMs, 10, 64)
	if err != nil || ms <= 0 {
		return context.WithCancel(parent)
	}
	d := time.Duration(ms) * time.Millisecond
	if grace > 0 && d > grace*2 {
		d -= grace
	}
	return context.WithTimeout(parent, d)
}

func grpcTimeoutToMs(val string) string {
	val = strings.TrimSpace(val)
	if len(val) < 2 {
		return ""
	}
	unit := val[len(val)-1]
	num, err := strconv.ParseInt(val[:len(val)-1], 10, 64)
	if err != nil || num <= 0 {
		return ""
	}
	switch unit {
	case 'm':
		return strconv.FormatInt(num, 10)
	case 'S':
		return strconv.FormatInt(num*1000, 10)
	case 'M':
		return strconv.FormatInt(num*60*1000, 10)
	case 'H':
		return strconv.FormatInt(num*60*60*1000, 10)
	default:
		return ""
	}
}

func sortStrings(ss []string) {
	for i := 1; i < len(ss); i++ {
		key := ss[i]
		j := i - 1
		for j >= 0 && ss[j] > key {
			ss[j+1] = ss[j]
			j--
		}
		ss[j+1] = key
	}
}
