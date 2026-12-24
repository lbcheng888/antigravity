package desktoprtc

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

const (
	protocolVersion = 1
	maxSessions     = 8
	maxControlLine  = 80 << 10 // 81920 bytes
	controlBufSize  = 64 << 10
	outBufSize      = 4 << 10
	maxSDPBytes     = 64 << 10
	maxDCBytes      = 64 << 10
	rtcpBufSize     = 1500
	dataChannelName = "agy-computer"
	dcBurstTokens   = 50.0
	dcRefillPerSec  = 50.0
	closeWarnAfter  = 5 * time.Second
	defaultGatherTO = 8 * time.Second
)

var sessionIDRE = regexp.MustCompile(`^[0-9a-f]{32}$`)

type Options struct {
	GatherTimeout  time.Duration
	NoRemoteMDNS   bool
	RemoteLoopback bool
	Logf           func(string, ...any)
}

type ICEServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

type request struct {
	ID         *int64      `json:"id"`
	Op         string      `json:"op"`
	SessionID  string      `json:"session_id"`
	Profile    string      `json:"profile"`
	OfferSDP   string      `json:"offer_sdp"`
	SDP        string      `json:"sdp"`
	ICEServers []ICEServer `json:"ice_servers"`
	Data       string      `json:"data"`
	Slots      int         `json:"slots"`
}

type built struct {
	pc     *webrtc.PeerConnection
	tracks []*webrtc.TrackLocalStaticSample
}

type session struct {
	id        string
	mu        sync.Mutex
	ready     bool
	pc        *webrtc.PeerConnection
	tracks    []*webrtc.TrackLocalStaticSample
	dc        *webrtc.DataChannel
	bytesSent uint64
	dcTokens  float64
	dcRefill  time.Time
}

func (s *session) published() (*webrtc.PeerConnection, []*webrtc.TrackLocalStaticSample) {
	if s == nil {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.ready {
		return nil, nil
	}
	return s.pc, s.tracks
}

func (s *session) admitMessage(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.dcRefill.IsZero() {
		s.dcTokens = dcBurstTokens
		s.dcRefill = now
	}
	elapsed := now.Sub(s.dcRefill)
	s.dcTokens = min(s.dcTokens+elapsed.Seconds()*dcRefillPerSec, dcBurstTokens)
	s.dcRefill = now
	if s.dcTokens < 1 {
		return false
	}
	s.dcTokens--
	return true
}

type Server struct {
	opts          Options
	now           func() time.Time
	outMu         sync.Mutex
	out           *bufio.Writer
	mu            sync.Mutex
	sessions      map[string]*session
	closed        bool
	draining      bool
	bg            sync.WaitGroup
	beforePublish func(string)
	beforeClosePC func()
	live          map[*webrtc.PeerConnection]bool
}

func New(out io.Writer, opts Options) *Server {
	if opts.GatherTimeout <= 0 {
		opts.GatherTimeout = defaultGatherTO
	}
	if opts.Logf == nil {
		opts.Logf = func(string, ...any) {}
	}
	bw, ok := out.(*bufio.Writer)
	if !ok || bw.Size() < outBufSize {
		bw = bufio.NewWriterSize(out, outBufSize)
	}
	return &Server{
		opts:     opts,
		now:      time.Now,
		out:      bw,
		sessions: make(map[string]*session),
		live:     make(map[*webrtc.PeerConnection]bool),
	}
}

func (s *Server) Serve(ctx context.Context, in io.Reader, media io.Reader) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer s.closeAll()
	defer s.drain()

	s.emit(map[string]any{
		"event":   "ready",
		"version": protocolVersion,
	})

	if media != nil {
		go s.readMedia(ctx, media)
	}

	lines := make(chan []byte)
	errs := make(chan error, 1)
	go func() {
		errs <- readLines(ctx, in, lines, s.opts.Logf)
	}()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-errs:
			return err
		case line := <-lines:
			s.handleLine(ctx, cancel, line)
		}
	}
}

func (s *Server) goTracked(fn func()) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.draining {
		return false
	}
	s.bg.Add(1)
	go func() {
		defer s.bg.Done()
		fn()
	}()
	return true
}

func (s *Server) drain() {
	s.mu.Lock()
	s.draining = true
	s.mu.Unlock()
	s.bg.Wait()
}

func readLines(ctx context.Context, r io.Reader, lines chan<- []byte, logf func(string, ...any)) error {
	br, ok := r.(*bufio.Reader)
	if !ok || br.Size() < controlBufSize {
		br = bufio.NewReaderSize(r, controlBufSize)
	}
	for {
		var buf []byte
		tooLong := false
		for {
			chunk, isPrefix, err := br.ReadLine()
			if errors.Is(err, io.EOF) {
				return nil
			}
			if err != nil {
				return err
			}
			if !tooLong {
				if len(buf)+len(chunk) > maxControlLine {
					buf = nil
					tooLong = true
				} else {
					buf = append(buf, chunk...)
				}
			}
			if !isPrefix {
				break
			}
		}
		if tooLong {
			logf("desktoprtc: dropping a control line over %d bytes", maxControlLine)
			continue
		}
		select {
		case lines <- buf:
		case <-ctx.Done():
			return nil
		}
	}
}

func (s *Server) handleLine(ctx context.Context, _ context.CancelFunc, line []byte) {
	var req request
	if err := json.Unmarshal(line, &req); err != nil {
		s.opts.Logf("desktoprtc: dropping a malformed control line (%d bytes)", len(line))
		return
	}
	switch req.Op {
	case "open":
		if !s.goTracked(func() {
			res, err := s.open(ctx, req)
			s.reply(req.ID, res, err)
		}) {
			s.reply(req.ID, nil, errors.New("CLOSED: the sidecar is shutting down"))
		}
	case "close":
		pc := s.detachSession(req.SessionID)
		s.reply(req.ID, map[string]any{}, nil)
		s.closePCAsync(pc)
	case "stats":
		s.reply(req.ID, map[string]any{"sessions": s.stats()}, nil)
	case "answer":
		res, err := s.answer(req)
		s.reply(req.ID, res, err)
	case "dc_send":
		s.dcSend(req.SessionID, req.Data)
	default:
		s.reply(req.ID, nil, fmt.Errorf("unknown op %q", req.Op))
	}
}

func (s *Server) reply(id *int64, res map[string]any, err error) {
	if id == nil {
		return
	}
	msg := map[string]any{"id": *id}
	if err != nil {
		msg["ok"] = false
		msg["error"] = err.Error()
	} else {
		for k, v := range res {
			msg[k] = v
		}
		msg["ok"] = true
	}
	s.emit(msg)
}

func (s *Server) emit(msg map[string]any) {
	b, err := json.Marshal(msg)
	if err != nil {
		return
	}
	b = append(b, '\n')
	s.outMu.Lock()
	defer s.outMu.Unlock()
	_, _ = s.out.Write(b)
	_ = s.out.Flush()
}

func (s *Server) event(name, sessionID string, extra map[string]any) {
	msg := map[string]any{
		"event":      name,
		"session_id": sessionID,
	}
	for k, v := range extra {
		msg[k] = v
	}
	s.emit(msg)
}

func (s *Server) open(ctx context.Context, req request) (map[string]any, error) {
	if !sessionIDRE.MatchString(req.SessionID) {
		return nil, errors.New("INVALID_SESSION: session_id must be 32 lowercase hex characters")
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, errors.New("CLOSED: the sidecar is shutting down")
	}
	if s.sessions[req.SessionID] != nil {
		s.mu.Unlock()
		return nil, errors.New("INVALID_SESSION: the session is already open")
	}
	if len(s.sessions) >= maxSessions {
		s.mu.Unlock()
		return nil, errors.New("VIEWER_LIMIT: too many sessions")
	}
	sess := &session{id: req.SessionID}
	s.sessions[req.SessionID] = sess
	s.mu.Unlock()

	slots := slotsFor(req.Slots)
	var (
		b   built
		res map[string]any
		err error
	)
	switch req.Profile {
	case "local":
		b, res, err = s.openLocal(ctx, sess, slots)
	case "remote":
		b, res, err = s.openRemote(ctx, sess, req, slots)
	default:
		err = fmt.Errorf("INVALID_PROFILE: profile must be local or remote, not %q", req.Profile)
	}

	if s.beforePublish != nil {
		s.beforePublish(req.SessionID)
	}

	s.mu.Lock()
	cur := s.sessions[req.SessionID]
	if err != nil {
		if cur == sess {
			delete(s.sessions, req.SessionID)
		}
		s.mu.Unlock()
		s.closePC(b.pc)
		return nil, err
	}
	if cur != sess {
		s.mu.Unlock()
		s.closePC(b.pc)
		return nil, errors.New("CLOSED: the session was closed while it opened")
	}
	sess.mu.Lock()
	sess.pc = b.pc
	sess.tracks = b.tracks
	sess.ready = true
	sess.mu.Unlock()
	s.mu.Unlock()
	return res, nil
}

func (s *Server) closePC(pc *webrtc.PeerConnection) {
	if pc == nil {
		return
	}
	if s.beforeClosePC != nil {
		s.beforeClosePC()
	}
	_ = pc.Close()
	s.mu.Lock()
	delete(s.live, pc)
	s.mu.Unlock()
}

func (s *Server) closePCAsync(pc *webrtc.PeerConnection) {
	if pc == nil {
		return
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.closePC(pc)
	}()
	s.goTracked(func() {
		t := time.NewTimer(closeWarnAfter)
		defer t.Stop()
		select {
		case <-done:
		case <-t.C:
			s.opts.Logf("desktoprtc: a peer connection is still closing after %v", closeWarnAfter)
		}
	})
}

func mediaEngine() (*webrtc.MediaEngine, error) {
	m := &webrtc.MediaEngine{}
	for i, fmtp := range h264Fmtps {
		err := m.RegisterCodec(webrtc.RTPCodecParameters{
			RTPCodecCapability: webrtc.RTPCodecCapability{
				MimeType:    webrtc.MimeTypeH264,
				ClockRate:   90000,
				SDPFmtpLine: fmtp,
				RTCPFeedback: []webrtc.RTCPFeedback{
					{Type: "nack", Parameter: "pli"},
					{Type: "ccm", Parameter: "fir"},
				},
			},
			PayloadType: webrtc.PayloadType(96 + i),
		}, webrtc.RTPCodecTypeVideo)
		if err != nil {
			return nil, err
		}
	}
	return m, nil
}

func (s *Server) peerConnection(profile string, iceServers []ICEServer) (*webrtc.PeerConnection, error) {
	m, err := mediaEngine()
	if err != nil {
		return nil, err
	}
	var se webrtc.SettingEngine
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4, webrtc.NetworkTypeUDP6})

	var cfg webrtc.Configuration
	switch profile {
	case "local":
		se.SetIncludeLoopbackCandidate(true)
		se.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
		// Note: the google3 Pion v4 snapshot also sets se.SetRemoteIPFilter(func(ip net.IP) bool { return ip.IsLoopback() }).
		se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	case "remote":
		se.SetIncludeLoopbackCandidate(s.opts.RemoteLoopback)
		// Note: the google3 Pion v4 snapshot sets se.SetRemoteIPFilter(func(ip net.IP) bool { return !isLocalIP(ip, s.opts.RemoteLoopback) }).
		se.SetIPFilter(func(ip net.IP) bool { return !isLocalIP(ip, s.opts.RemoteLoopback) })
		if s.opts.NoRemoteMDNS {
			se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
		} else {
			se.SetICEMulticastDNSMode(ice.MulticastDNSModeQueryAndGather)
		}
		for _, srv := range iceServers {
			cfg.ICEServers = append(cfg.ICEServers, webrtc.ICEServer{
				URLs:       srv.URLs,
				Username:   srv.Username,
				Credential: srv.Credential,
			})
		}
	default:
		return nil, fmt.Errorf("unknown profile %q", profile)
	}

	api := webrtc.NewAPI(webrtc.WithMediaEngine(m), webrtc.WithSettingEngine(se))
	pc, err := api.NewPeerConnection(cfg)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.live[pc] = true
	s.mu.Unlock()
	return pc, nil
}

func (s *Server) openLocal(ctx context.Context, sess *session, slots int) (built, map[string]any, error) {
	pc, err := s.peerConnection("local", nil)
	if err != nil {
		return built{}, nil, fmt.Errorf("INTERNAL: %v", err)
	}
	var tracks []*webrtc.TrackLocalStaticSample
	for i := 0; i < slots; i++ {
		track, err := newTrack(i)
		if err != nil {
			return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INTERNAL: %v", err)
		}
		tr, err := pc.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{
			Direction: webrtc.RTPTransceiverDirectionSendonly,
		})
		if err != nil {
			return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INTERNAL: %v", err)
		}
		if err := tr.SetMid(fmt.Sprintf("v%d", i)); err != nil {
			return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INTERNAL: %v", err)
		}
		tracks = append(tracks, track)
		go s.readRTCP(sess.id, i, tr.Sender())
	}

	dc, err := pc.CreateDataChannel(dataChannelName, nil)
	if err != nil {
		return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INTERNAL: %v", err)
	}
	s.watch(sess, pc)
	s.bindDataChannel(sess, dc)

	offer, err := pc.CreateOffer(nil)
	if err != nil {
		return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INTERNAL: %v", err)
	}
	sdp, err := s.gather(ctx, pc, offer)
	if err != nil {
		return built{pc: pc, tracks: tracks}, nil, err
	}
	return built{pc: pc, tracks: tracks}, map[string]any{
		"type":  "offer",
		"sdp":   sdp,
		"slots": slots,
	}, nil
}

func (s *Server) answer(req request) (map[string]any, error) {
	pc, _ := s.session(req.SessionID).published()
	if pc == nil {
		return nil, errors.New("UNKNOWN_SESSION")
	}
	if len(req.SDP) == 0 || len(req.SDP) > maxSDPBytes {
		return nil, errors.New("INVALID_SDP: the answer is empty or too long")
	}
	if !onlyLoopbackCandidates(req.SDP) {
		return nil, errors.New("INVALID_SDP: a local answer may carry only loopback candidates")
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeAnswer,
		SDP:  req.SDP,
	}); err != nil {
		return nil, fmt.Errorf("INVALID_SDP: %v", sanitizeErr(err))
	}
	return map[string]any{}, nil
}

func (s *Server) openRemote(ctx context.Context, sess *session, req request, slots int) (built, map[string]any, error) {
	if len(req.OfferSDP) == 0 || len(req.OfferSDP) > maxSDPBytes {
		return built{}, nil, errors.New("INVALID_SDP: the offer is empty or too long")
	}
	offerSDP := req.OfferSDP
	if !s.opts.RemoteLoopback {
		offerSDP = dropLocalCandidates(offerSDP)
	}

	pc, err := s.peerConnection("remote", req.ICEServers)
	if err != nil {
		return built{}, nil, fmt.Errorf("INTERNAL: %v", err)
	}
	s.watch(sess, pc)
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		if dc.Label() != dataChannelName {
			_ = dc.Close()
			return
		}
		s.bindDataChannel(sess, dc)
	})

	if err := pc.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeOffer,
		SDP:  offerSDP,
	}); err != nil {
		return built{pc: pc}, nil, fmt.Errorf("INVALID_SDP: %v", sanitizeErr(err))
	}

	var recv []*webrtc.RTPTransceiver
	for _, tr := range pc.GetTransceivers() {
		if tr.Kind() != webrtc.RTPCodecTypeVideo {
			continue
		}
		if tr.Direction() != webrtc.RTPTransceiverDirectionSendonly {
			continue
		}
		if tr.Sender() != nil {
			continue
		}
		if tr.Mid() == "" {
			continue
		}
		if len(recv) < slots {
			recv = append(recv, tr)
			continue
		}
		if err := tr.Stop(); err != nil {
			return built{pc: pc}, nil, fmt.Errorf("INTERNAL: %v", sanitizeErr(err))
		}
	}
	if len(recv) == 0 {
		return built{pc: pc}, nil, errors.New("INVALID_SDP: the offer has no recvonly video m-line the sidecar can send H.264 on")
	}

	var (
		tracks []*webrtc.TrackLocalStaticSample
		mids   []string
	)
	for i, tr := range recv {
		track, err := newTrack(i)
		if err != nil {
			return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INTERNAL: %v", err)
		}
		sender, err := pc.AddTrack(track)
		if err != nil {
			return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INVALID_SDP: %v", sanitizeErr(err))
		}
		if sender != tr.Sender() || tr.Direction() != webrtc.RTPTransceiverDirectionSendonly {
			return built{pc: pc, tracks: tracks}, nil, errors.New("INVALID_SDP: only recvonly video m-lines may carry the sidecar's video")
		}
		tracks = append(tracks, track)
		mids = append(mids, tr.Mid())
		go s.readRTCP(sess.id, i, sender)
	}

	ans, err := pc.CreateAnswer(nil)
	if err != nil {
		return built{pc: pc, tracks: tracks}, nil, fmt.Errorf("INVALID_SDP: %v", sanitizeErr(err))
	}
	if !sendsBaselineH264(ans.SDP, mids) {
		return built{pc: pc, tracks: tracks}, nil, errors.New("INVALID_SDP: the offer has no H.264 packetization-mode=1 constrained baseline codec")
	}

	sdp, err := s.gather(ctx, pc, ans)
	if err != nil {
		return built{pc: pc, tracks: tracks}, nil, err
	}
	if !s.opts.RemoteLoopback {
		sdp = dropRawHostCandidates(sdp)
	}
	if !strings.Contains(sdp, "a=candidate:") {
		return built{pc: pc, tracks: tracks}, nil, errors.New("NO_CANDIDATES: no ICE candidate without a raw host address was gathered (mDNS unavailable?)")
	}

	return built{pc: pc, tracks: tracks}, map[string]any{
		"type":  "answer",
		"sdp":   sdp,
		"mids":  mids,
		"slots": slots,
	}, nil
}

func newTrack(slot int) (*webrtc.TrackLocalStaticSample, error) {
	id := fmt.Sprintf("v%d", slot)
	streamID := fmt.Sprintf("agy-v%d", slot)
	cap := webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   90000,
		SDPFmtpLine: h264Fmtps[0],
	}
	return webrtc.NewTrackLocalStaticSample(cap, id, streamID)
}

func (s *Server) gather(ctx context.Context, pc *webrtc.PeerConnection, desc webrtc.SessionDescription) (string, error) {
	gatherComplete := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(desc); err != nil {
		return "", fmt.Errorf("INTERNAL: %v", sanitizeErr(err))
	}
	t := time.NewTimer(s.opts.GatherTimeout)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case <-t.C:
		return "", errors.New("ICE_TIMEOUT: ICE gathering did not complete")
	case <-gatherComplete:
	}
	local := pc.LocalDescription()
	if local == nil || !strings.Contains(local.SDP, "a=candidate:") {
		return "", errors.New("NO_CANDIDATES: no ICE candidate was gathered")
	}
	return local.SDP, nil
}

func (s *Server) watch(sess *session, pc *webrtc.PeerConnection) {
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		terminal := state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed
		s.mu.Lock()
		cur := s.sessions[sess.id]
		if cur == sess && terminal {
			delete(s.sessions, sess.id)
		}
		sess.mu.Lock()
		ready := sess.ready
		sess.mu.Unlock()
		s.mu.Unlock()

		if !ready || cur != sess {
			return
		}
		s.event("state", sess.id, map[string]any{"state": state.String()})
		if state == webrtc.PeerConnectionStateFailed {
			s.closePCAsync(pc)
		}
	})
}

func (s *Server) bindDataChannel(sess *session, dc *webrtc.DataChannel) {
	sess.mu.Lock()
	if sess.dc != nil && sess.dc != dc {
		sess.mu.Unlock()
		_ = dc.Close()
		return
	}
	sess.dc = dc
	sess.mu.Unlock()

	dc.OnOpen(func() {
		s.event("dc_open", sess.id, nil)
	})
	dc.OnMessage(func(msg webrtc.DataChannelMessage) {
		if !msg.IsString || len(msg.Data) > maxDCBytes {
			return
		}
		if !sess.admitMessage(s.now()) {
			return
		}
		s.event("dc_message", sess.id, map[string]any{"data": string(msg.Data)})
	})
}

func (s *Server) dcSend(sessionID, data string) {
	sess := s.session(sessionID)
	if sess == nil || len(data) > maxDCBytes {
		return
	}
	sess.mu.Lock()
	dc := sess.dc
	sess.mu.Unlock()
	if dc == nil || dc.ReadyState() != webrtc.DataChannelStateOpen {
		return
	}
	_ = dc.SendText(data)
}

func (s *Server) readRTCP(sessionID string, slot int, sender *webrtc.RTPSender) {
	buf := make([]byte, rtcpBufSize)
	for {
		n, _, err := sender.Read(buf)
		if err != nil {
			return
		}
		if wantsKeyframe(buf[:n]) {
			s.event("keyframe", sessionID, map[string]any{"slot": slot})
		}
	}
}

func (s *Server) session(id string) *session {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[id]
}

func (s *Server) detachSession(id string) *webrtc.PeerConnection {
	s.mu.Lock()
	sess := s.sessions[id]
	delete(s.sessions, id)
	s.mu.Unlock()
	pc, _ := sess.published()
	return pc
}

func (s *Server) closeAll() {
	s.mu.Lock()
	s.closed = true
	list := make([]*session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		list = append(list, sess)
	}
	clear(s.sessions)
	s.mu.Unlock()

	for _, sess := range list {
		pc, _ := sess.published()
		s.closePC(pc)
	}
}

func (s *Server) stats() []map[string]any {
	s.mu.Lock()
	list := make([]*session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		list = append(list, sess)
	}
	s.mu.Unlock()

	out := make([]map[string]any, 0, len(list))
	for _, sess := range list {
		pc, _ := sess.published()
		if pc == nil {
			continue
		}
		sess.mu.Lock()
		sent := sess.bytesSent
		sess.mu.Unlock()
		out = append(out, map[string]any{
			"session_id": sess.id,
			"state":      pc.ConnectionState().String(),
			"pair":       pairKind(pc),
			"bytes_sent": sent,
		})
	}
	return out
}

func pairKind(pc *webrtc.PeerConnection) string {
	sctp := pc.SCTP()
	if sctp == nil || sctp.Transport() == nil {
		return "none"
	}
	iceT := sctp.Transport().ICETransport()
	if iceT == nil {
		return "none"
	}
	pair, err := iceT.GetSelectedCandidatePair()
	if err != nil || pair == nil || pair.Local == nil || pair.Remote == nil {
		return "none"
	}
	if pair.Local.Typ == webrtc.ICECandidateTypeRelay || pair.Remote.Typ == webrtc.ICECandidateTypeRelay {
		return "relay"
	}
	if isLoopback(pair.Local.Address) && isLoopback(pair.Remote.Address) {
		return "loopback"
	}
	return "non_loopback"
}

func (s *Server) readMedia(ctx context.Context, r io.Reader) {
	rr := newRecordReader(r)
	lastTs := make(map[trackKey]int64)
	for ctx.Err() == nil {
		rec, err := rr.next()
		if err != nil {
			if !errors.Is(err, io.EOF) {
				s.opts.Logf("desktoprtc: media pipe: %v", err)
			}
			return
		}
		if len(rec.payload) == 0 {
			continue
		}
		key := trackKey{session: rec.hdr.SessionID, slot: *rec.hdr.Slot}
		dur := defaultSampleDur
		if prev, ok := lastTs[key]; ok {
			dur = clampDuration(time.Duration(rec.hdr.TsMs-prev) * time.Millisecond)
		}
		lastTs[key] = rec.hdr.TsMs
		if len(lastTs) > maxTrackKeys {
			clear(lastTs)
		}
		s.writeSample(rec.hdr.SessionID, *rec.hdr.Slot, rec.payload, dur, rec.hdr.Key)
	}
}

func (s *Server) writeSample(sessionID string, slot int, payload []byte, dur time.Duration, key bool) {
	sess := s.session(sessionID)
	_, tracks := sess.published()
	if slot < 0 || slot >= len(tracks) {
		return
	}
	_ = key
	if err := tracks[slot].WriteSample(media.Sample{
		Data:     payload,
		Duration: dur,
	}); err != nil {
		return
	}
	sess.mu.Lock()
	sess.bytesSent += uint64(len(payload))
	sess.mu.Unlock()
}
