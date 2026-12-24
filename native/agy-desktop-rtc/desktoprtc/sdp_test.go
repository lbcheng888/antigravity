package desktoprtc

import (
	"encoding/binary"
	"strings"
	"testing"
)

func TestCandidateFiltering(t *testing.T) {
	sdp := strings.Join([]string{
		"v=0",
		"m=video 9 UDP/TLS/RTP/SAVPF 96",
		"a=candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host",
		"a=candidate:2 1 udp 2122260222 ::1 50001 typ host",
		"a=candidate:3 1 udp 2122260221 169.254.1.10 50002 typ host",
		"a=candidate:4 1 udp 2122260220 192.168.1.5 50003 typ host",
		"a=candidate:5 1 udp 2122260219 abcdef.local 50004 typ host",
		"a=candidate:6 1 udp 1686052607 203.0.113.10 50005 typ srflx raddr 0.0.0.0 rport 0",
		"a=candidate:7 1 udp 41885439 198.51.100.2 3478 typ relay raddr 203.0.113.10 rport 50005",
		"a=candidate:8 1 udp 2122260218 fe80::1%en0 50006 typ host",
		"A=CANDIDATE:9 1 udp 2122260217 203.0.113.20 50007 typ srflx",
		"a=candidate:10 1 udp 2122260216 203.0.113.30 50008 badtyp host",
		"a=candidate:11 1 udp 2122260215 localhost 50009 typ host",
	}, "\r\n")

	noLocal := dropLocalCandidates(sdp)
	for _, banned := range []string{"127.0.0.1", "::1", "169.254.1.10", "fe80::1%en0", "A=CANDIDATE:9", "badtyp", "localhost"} {
		if strings.Contains(noLocal, banned) {
			t.Errorf("dropLocalCandidates kept %q:\n%s", banned, noLocal)
		}
	}
	for _, kept := range []string{"192.168.1.5", "abcdef.local", "203.0.113.10", "198.51.100.2"} {
		if !strings.Contains(noLocal, kept) {
			t.Errorf("dropLocalCandidates dropped %q:\n%s", kept, noLocal)
		}
	}

	noRawHost := dropRawHostCandidates(sdp)
	for _, banned := range []string{"127.0.0.1", "::1", "169.254.1.10", "192.168.1.5", "fe80::1%en0", "A=CANDIDATE:9", "badtyp"} {
		if strings.Contains(noRawHost, banned) {
			t.Errorf("dropRawHostCandidates kept %q:\n%s", banned, noRawHost)
		}
	}
	for _, kept := range []string{"abcdef.local", "203.0.113.10", "198.51.100.2", "localhost"} {
		if !strings.Contains(noRawHost, kept) {
			t.Errorf("dropRawHostCandidates dropped %q:\n%s", kept, noRawHost)
		}
	}

	loopOnly := strings.Join([]string{
		"v=0",
		"a=candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host",
		"a=candidate:2 1 udp 2122260222 ::1 50001 typ host",
	}, "\r\n")
	if !onlyLoopbackCandidates(loopOnly) {
		t.Errorf("expected loopback-only SDP to pass")
	}
	if onlyLoopbackCandidates(loopOnly + "\r\na=candidate:3 1 udp 2122260221 192.168.1.5 50002 typ host") {
		t.Errorf("expected LAN candidate to fail onlyLoopbackCandidates")
	}
	if onlyLoopbackCandidates("a=candidate:1 1 udp 2122260223 abc.local 50000 typ host") {
		t.Errorf("expected mDNS candidate to fail onlyLoopbackCandidates")
	}
	if onlyLoopbackCandidates("A=CANDIDATE:1 1 udp 2122260223 127.0.0.1 50000 typ host") {
		t.Errorf("expected non-lowercase candidate prefix to fail onlyLoopbackCandidates")
	}
}

func TestBaselineFmtpAndSendsBaselineH264(t *testing.T) {
	cases := []struct {
		fmtp string
		want bool
	}{
		{"level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f", true},
		{"LEVEL-ASYMMETRY-ALLOWED=1; PACKETIZATION-MODE=1; PROFILE-LEVEL-ID=42E01F", true},
		{"packetization-mode=1;profile-level-id=42001f", true},
		{"packetization-mode=1;profile-level-id=42c01f", true},
		{"packetization-mode=0;profile-level-id=42e01f", false},
		{"profile-level-id=42e01f", false},
		{"packetization-mode=1;profile-level-id=64001f", false},
	}
	for _, tc := range cases {
		if got := baselineFmtp(tc.fmtp); got != tc.want {
			t.Errorf("baselineFmtp(%q) = %v, want %v", tc.fmtp, got, tc.want)
		}
	}

	sdp := strings.Join([]string{
		"v=0",
		"m=video 9 UDP/TLS/RTP/SAVPF 96 97",
		"a=mid:v0",
		"a=rtpmap:96 h264/90000",
		"a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
		"a=rtpmap:97 VP8/90000",
		"m=video 9 UDP/TLS/RTP/SAVPF 98",
		"a=mid:v1",
		"a=rtpmap:98 H264/90000",
		"a=fmtp:98 packetization-mode=1;profile-level-id=64001f",
	}, "\r\n")

	if !sendsBaselineH264(sdp, []string{"v0"}) {
		t.Errorf("expected v0 to satisfy baseline H.264")
	}
	if sendsBaselineH264(sdp, []string{"v0", "v1"}) {
		t.Errorf("expected v1 (high profile 64001f) to fail baseline H.264")
	}
	if sendsBaselineH264(sdp, []string{"missing"}) {
		t.Errorf("expected missing mid to fail baseline H.264")
	}
}

func TestWantsKeyframe(t *testing.T) {
	makePSFB := func(fmtType byte) []byte {
		pkt := make([]byte, 12)
		pkt[0] = (2 << 6) | fmtType
		pkt[1] = 206
		binary.BigEndian.PutUint16(pkt[2:4], 2) // (2+1)*4 = 12 bytes
		return pkt
	}
	if !wantsKeyframe(makePSFB(1)) { // PLI
		t.Errorf("expected PLI to request keyframe")
	}
	if !wantsKeyframe(makePSFB(4)) { // FIR
		t.Errorf("expected FIR to request keyframe")
	}
	if wantsKeyframe(makePSFB(15)) { // AFB
		t.Errorf("expected AFB not to request keyframe")
	}
	// Compound packet: RR (pt=201, len=4 bytes) + PLI (12 bytes)
	rr := []byte{2 << 6, 201, 0, 0}
	if !wantsKeyframe(append(rr, makePSFB(1)...)) {
		t.Errorf("expected compound RR+PLI to request keyframe")
	}
}
