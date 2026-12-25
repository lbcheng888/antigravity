package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	ConnectWebSocketPath = "/connect-websocket"
	wsGUID               = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

	wsOpContinuation byte = 0x0
	wsOpText         byte = 0x1
	wsOpBinary       byte = 0x2
	wsOpClose        byte = 0x8
	wsOpPing         byte = 0x9
	wsOpPong         byte = 0xA
)

type wsClientFrame struct {
	StreamID  string              `json:"streamId"`
	Type      string              `json:"type"`
	Procedure string              `json:"procedure"`
	Stream    bool                `json:"stream"`
	Headers   map[string][]string `json:"headers"`
	Payload   json.RawMessage     `json:"payload"`
}

type wsServerFrame struct {
	StreamID   string         `json:"streamId"`
	Type       string         `json:"type"`
	Payload    any            `json:"payload,omitempty"`
	StatusCode int            `json:"statusCode,omitempty"`
	Error      map[string]any `json:"error,omitempty"`
}

type wsConn struct {
	rwc     net.Conn
	br      *bufio.Reader
	writeMu sync.Mutex
}

func upgradeWebSocket(w http.ResponseWriter, r *http.Request) (*wsConn, error) {
	if !headerContainsToken(r.Header.Get("Connection"), "upgrade") ||
		!strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket") {
		http.Error(w, "expected websocket upgrade", http.StatusBadRequest)
		return nil, errors.New("missing websocket upgrade headers")
	}
	if strings.TrimSpace(r.Header.Get("Sec-WebSocket-Version")) != "13" {
		http.Error(w, "unsupported websocket version", http.StatusUpgradeRequired)
		return nil, errors.New("unsupported sec-websocket-version")
	}
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	if key == "" {
		http.Error(w, "missing Sec-WebSocket-Key", http.StatusBadRequest)
		return nil, errors.New("missing sec-websocket-key")
	}

	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "server does not support hijacking", http.StatusInternalServerError)
		return nil, errors.New("response writer is not a hijacker")
	}
	conn, brw, err := hj.Hijack()
	if err != nil {
		return nil, fmt.Errorf("hijack connection: %w", err)
	}

	sum := sha1.Sum([]byte(key + wsGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])

	var resp strings.Builder
	resp.WriteString("HTTP/1.1 101 Switching Protocols\r\n")
	resp.WriteString("Upgrade: websocket\r\n")
	resp.WriteString("Connection: Upgrade\r\n")
	resp.WriteString("Sec-WebSocket-Accept: ")
	resp.WriteString(accept)
	resp.WriteString("\r\n\r\n")

	if _, err := conn.Write([]byte(resp.String())); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("write upgrade response: %w", err)
	}
	return &wsConn{rwc: conn, br: brw.Reader}, nil
}

func (c *wsConn) Close() error {
	return c.rwc.Close()
}

func (c *wsConn) writeFrame(opcode byte, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	var hdr [10]byte
	hdr[0] = 0x80 | (opcode & 0x0f)
	n := len(payload)
	var hdrLen int
	switch {
	case n < 126:
		hdr[1] = byte(n)
		hdrLen = 2
	case n <= 65535:
		hdr[1] = 126
		binary.BigEndian.PutUint16(hdr[2:4], uint16(n))
		hdrLen = 4
	default:
		hdr[1] = 127
		binary.BigEndian.PutUint64(hdr[2:10], uint64(n))
		hdrLen = 10
	}
	if _, err := c.rwc.Write(hdr[:hdrLen]); err != nil {
		return err
	}
	if n > 0 {
		if _, err := c.rwc.Write(payload); err != nil {
			return err
		}
	}
	return nil
}

func (c *wsConn) writeJSON(frame wsServerFrame) error {
	data, err := json.Marshal(frame)
	if err != nil {
		return err
	}
	return c.writeFrame(wsOpText, data)
}

func (c *wsConn) readMessage() (byte, []byte, error) {
	var msgOp byte
	var buf bytes.Buffer
	inFrag := false

	for {
		var h [2]byte
		if _, err := io.ReadFull(c.br, h[:]); err != nil {
			return 0, nil, err
		}
		fin := (h[0] & 0x80) != 0
		rsv := h[0] & 0x70
		if rsv != 0 {
			return 0, nil, errors.New("unsupported websocket RSV bits")
		}
		opcode := h[0] & 0x0f
		masked := (h[1] & 0x80) != 0
		payloadLen := uint64(h[1] & 0x7f)

		switch payloadLen {
		case 126:
			var ext [2]byte
			if _, err := io.ReadFull(c.br, ext[:]); err != nil {
				return 0, nil, err
			}
			payloadLen = uint64(binary.BigEndian.Uint16(ext[:]))
		case 127:
			var ext [8]byte
			if _, err := io.ReadFull(c.br, ext[:]); err != nil {
				return 0, nil, err
			}
			payloadLen = binary.BigEndian.Uint64(ext[:])
		}
		if payloadLen > maxEnvelopeBytes || uint64(buf.Len())+payloadLen > maxEnvelopeBytes {
			return 0, nil, fmt.Errorf("websocket message exceeds %d bytes", maxEnvelopeBytes)
		}

		var maskKey [4]byte
		if masked {
			if _, err := io.ReadFull(c.br, maskKey[:]); err != nil {
				return 0, nil, err
			}
		}
		payload := make([]byte, payloadLen)
		if payloadLen > 0 {
			if _, err := io.ReadFull(c.br, payload); err != nil {
				return 0, nil, err
			}
			if masked {
				for i := range payload {
					payload[i] ^= maskKey[i&3]
				}
			}
		}

		// Control frames may be interleaved with fragmented messages.
		if opcode >= 0x8 {
			return opcode, payload, nil
		}

		if opcode == wsOpContinuation {
			if !inFrag {
				return 0, nil, errors.New("unexpected continuation frame")
			}
		} else {
			if inFrag {
				return 0, nil, errors.New("expected continuation frame")
			}
			msgOp = opcode
			inFrag = !fin
		}
		buf.Write(payload)
		if fin {
			return msgOp, buf.Bytes(), nil
		}
	}
}

func (cr *ConnectRouter) ServeWebSocket(w http.ResponseWriter, r *http.Request) {
	ws, err := upgradeWebSocket(w, r)
	if err != nil {
		cr.logger.Printf("[ws] upgrade failed: %v", err)
		return
	}
	defer ws.Close()
	cr.logger.Printf("[ws] connected %s", r.RemoteAddr)

	connCtx, connCancel := context.WithCancel(r.Context())
	defer connCancel()

	var (
		activeMu sync.Mutex
		active   = make(map[string]context.CancelFunc)
		wg       sync.WaitGroup
	)
	defer func() {
		activeMu.Lock()
		for id, cancel := range active {
			cancel()
			delete(active, id)
		}
		activeMu.Unlock()
		wg.Wait()
		cr.logger.Printf("[ws] disconnected %s", r.RemoteAddr)
	}()

	for {
		opcode, data, err := ws.readMessage()
		if err != nil {
			return
		}
		switch opcode {
		case wsOpPing:
			_ = ws.writeFrame(wsOpPong, data)
			continue
		case wsOpPong:
			continue
		case wsOpClose:
			_ = ws.writeFrame(wsOpClose, nil)
			return
		case wsOpText, wsOpBinary:
		default:
			continue
		}

		var frame wsClientFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			cr.logger.Printf("[ws] malformed frame: %v", err)
			continue
		}

		switch frame.Type {
		case "cancel":
			activeMu.Lock()
			if cancel, ok := active[frame.StreamID]; ok {
				cancel()
				delete(active, frame.StreamID)
			}
			activeMu.Unlock()

		case "start":
			if frame.StreamID == "" {
				continue
			}
			timeoutMs := wsHeaderFirst(frame.Headers, "connect-timeout-ms")
			reqCtx, reqCancel := contextWithTimeoutHeader(connCtx, timeoutMs, 40*time.Millisecond)
			activeMu.Lock()
			if prev, ok := active[frame.StreamID]; ok {
				prev()
			}
			active[frame.StreamID] = reqCancel
			activeMu.Unlock()

			wg.Add(1)
			go func(f wsClientFrame, ctx context.Context, cancel context.CancelFunc) {
				defer wg.Done()
				defer func() {
					cancel()
					activeMu.Lock()
					delete(active, f.StreamID)
					activeMu.Unlock()
				}()
				cr.dispatchWSRPC(ctx, ws, f)
			}(frame, reqCtx, reqCancel)
		}
	}
}

func (cr *ConnectRouter) dispatchWSRPC(ctx context.Context, ws *wsConn, f wsClientFrame) {
	start := time.Now()
	rpcPath := f.Procedure

	sendEnd := func(status int, ce *ConnectError) {
		end := wsServerFrame{
			StreamID:   f.StreamID,
			Type:       "end",
			StatusCode: status,
		}
		if ce != nil {
			end.Error = map[string]any{
				"code":    ce.Code,
				"message": ce.Message,
			}
		}
		_ = ws.writeJSON(end)
	}

	csrf := wsHeaderFirst(f.Headers, CSRFHeader)
	if !cr.verifyCSRF(csrf) {
		ce := NewConnectError("unauthenticated", "missing or invalid x-codeium-csrf-token")
		cr.logger.Printf("[rpc] %s proto=ws status=401 code=%s dur=%s", rpcPath, ce.Code, time.Since(start))
		sendEnd(http.StatusUnauthorized, ce)
		return
	}

	if !strings.HasPrefix(rpcPath, LanguageServerServicePrefix) {
		ce := NewConnectError("unimplemented", fmt.Sprintf("unknown service path %s", rpcPath))
		cr.logger.Printf("[rpc] UNIMPL %s proto=ws status=404 dur=%s", rpcPath, time.Since(start))
		sendEnd(http.StatusNotFound, ce)
		return
	}

	method := strings.TrimPrefix(rpcPath, LanguageServerServicePrefix)
	if method == "" || strings.Contains(method, "/") {
		ce := NewConnectError("unimplemented", fmt.Sprintf("invalid RPC method path %s", rpcPath))
		sendEnd(http.StatusNotFound, ce)
		return
	}

	payload := bytes.TrimSpace(f.Payload)
	if len(payload) == 0 || bytes.Equal(payload, []byte("null")) {
		payload = []byte("{}")
	}

	if f.Stream {
		sh, ok := cr.stream[method]
		if !ok {
			ce := NewConnectError("unimplemented", fmt.Sprintf("streaming RPC method %s is not implemented", rpcPath))
			cr.logger.Printf("[rpc] UNIMPL %s proto=ws-stream status=404 dur=%s", rpcPath, time.Since(start))
			sendEnd(http.StatusNotFound, ce)
			return
		}
		framesSent := 0
		callErr := sh(ctx, payload, func(msg any) error {
			if msg == nil {
				msg = map[string]any{}
			}
			if err := ws.writeJSON(wsServerFrame{
				StreamID: f.StreamID,
				Type:     "data",
				Payload:  msg,
			}); err != nil {
				return err
			}
			framesSent++
			return nil
		})
		if callErr != nil && !errors.Is(callErr, context.DeadlineExceeded) && !errors.Is(callErr, context.Canceled) {
			ce := asConnectError(callErr)
			cr.logger.Printf("[rpc] %s proto=ws-stream code=%s frames=%d dur=%s", rpcPath, ce.Code, framesSent, time.Since(start))
			sendEnd(connectHTTPStatus(ce.Code), ce)
			return
		}
		cr.logger.Printf("[rpc] %s proto=ws-stream status=200 frames=%d dur=%s", rpcPath, framesSent, time.Since(start))
		sendEnd(http.StatusOK, nil)
		return
	}

	uh, ok := cr.unary[method]
	if !ok {
		ce := NewConnectError("unimplemented", fmt.Sprintf("RPC method %s is not implemented", rpcPath))
		cr.logger.Printf("[rpc] UNIMPL %s proto=ws-unary status=404 dur=%s", rpcPath, time.Since(start))
		sendEnd(http.StatusNotFound, ce)
		return
	}
	resp, callErr := uh(ctx, payload)
	if callErr != nil {
		ce := asConnectError(callErr)
		cr.logger.Printf("[rpc] %s proto=ws-unary status=%d code=%s dur=%s", rpcPath, connectHTTPStatus(ce.Code), ce.Code, time.Since(start))
		sendEnd(connectHTTPStatus(ce.Code), ce)
		return
	}
	if resp == nil {
		resp = map[string]any{}
	}
	if err := ws.writeJSON(wsServerFrame{
		StreamID: f.StreamID,
		Type:     "data",
		Payload:  resp,
	}); err != nil {
		return
	}
	cr.logger.Printf("[rpc] %s proto=ws-unary status=200 dur=%s", rpcPath, time.Since(start))
	sendEnd(http.StatusOK, nil)
}

func wsHeaderFirst(headers map[string][]string, name string) string {
	for k, vals := range headers {
		if strings.EqualFold(k, name) && len(vals) > 0 {
			return vals[0]
		}
	}
	return ""
}

func headerContainsToken(header, token string) bool {
	for _, part := range strings.Split(header, ",") {
		if strings.EqualFold(strings.TrimSpace(part), token) {
			return true
		}
	}
	return false
}
