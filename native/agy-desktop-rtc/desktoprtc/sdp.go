package desktoprtc

import (
	"encoding/binary"
	"net"
	"strings"
	"unicode"
)

const (
	defaultSlots = 6
	minSlots     = 1
	maxSlots     = 12
)

var h264Fmtps = []string{
	"level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
	"level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f",
	"level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42c01f",
}

type section struct {
	rtpmap map[string]string
	fmtp   map[string]string
}

func sendsBaselineH264(sdp string, mids []string) bool {
	sections := make(map[string]*section)
	var cur *section
	for _, raw := range sdpLines(sdp) {
		line := strings.TrimSpace(raw)
		if strings.HasPrefix(line, "m=") {
			cur = &section{
				rtpmap: make(map[string]string),
				fmtp:   make(map[string]string),
			}
			continue
		}
		if cur == nil {
			continue
		}
		if strings.HasPrefix(line, "a=mid:") {
			sections[strings.TrimPrefix(line, "a=mid:")] = cur
			continue
		}
		if strings.HasPrefix(line, "a=rtpmap:") {
			if pt, val, ok := strings.Cut(strings.TrimPrefix(line, "a=rtpmap:"), " "); ok {
				cur.rtpmap[pt] = val
			}
			continue
		}
		if strings.HasPrefix(line, "a=fmtp:") {
			if pt, val, ok := strings.Cut(strings.TrimPrefix(line, "a=fmtp:"), " "); ok {
				cur.fmtp[pt] = val
			}
		}
	}

	for _, mid := range mids {
		sec := sections[mid]
		if sec == nil {
			return false
		}
		found := false
		for pt, enc := range sec.rtpmap {
			if strings.EqualFold(enc, "H264/90000") && baselineFmtp(sec.fmtp[pt]) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func baselineFmtp(fmtp string) bool {
	params := fmtpParams(fmtp)
	if params["packetization-mode"] != "1" {
		return false
	}
	got := params["profile-level-id"]
	for _, candidate := range h264Fmtps {
		if got == fmtpParams(candidate)["profile-level-id"] {
			return true
		}
	}
	return false
}

func fmtpParams(fmtp string) map[string]string {
	out := make(map[string]string)
	for _, part := range strings.Split(fmtp, ";") {
		k, v, _ := strings.Cut(part, "=")
		out[strings.ToLower(strings.TrimSpace(k))] = strings.ToLower(strings.TrimSpace(v))
	}
	return out
}

func sdpLines(sdp string) []string {
	return strings.Split(strings.ReplaceAll(sdp, "\r\n", "\n"), "\n")
}

func parseCandidate(line string) (addr, typ string, cand, ok bool) {
	trimmed := strings.TrimSpace(line)
	lower := strings.ToLower(trimmed)
	if !strings.HasPrefix(lower, "a=candidate") {
		return "", "", false, false
	}
	if !strings.HasPrefix(trimmed, "a=candidate:") {
		return "", "", true, false
	}
	rest := trimmed[len("a=candidate:"):]
	if strings.ContainsRune(rest, '%') {
		return "", "", true, false
	}
	for _, r := range rest {
		if r != ' ' && (unicode.IsSpace(r) || !unicode.IsPrint(r)) {
			return "", "", true, false
		}
	}
	fields := strings.Split(rest, " ")
	if len(fields) < 8 {
		return "", "", true, false
	}
	for _, f := range fields {
		if f == "" {
			return "", "", true, false
		}
	}
	if fields[6] != "typ" {
		return "", "", true, false
	}
	return fields[4], fields[7], true, true
}

func filterCandidates(sdp string, keep func(addr, typ string) bool) string {
	lines := sdpLines(sdp)
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		addr, typ, cand, ok := parseCandidate(line)
		if cand && (!ok || !keep(addr, typ)) {
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\r\n")
}

func dropLocalCandidates(sdp string) string {
	return filterCandidates(sdp, func(addr, _ string) bool {
		return !isLocalAddr(addr)
	})
}

func dropRawHostCandidates(sdp string) string {
	return filterCandidates(sdp, func(addr, typ string) bool {
		return typ != "host" || net.ParseIP(addr) == nil
	})
}

func onlyLoopbackCandidates(sdp string) bool {
	for _, line := range sdpLines(sdp) {
		addr, _, cand, ok := parseCandidate(line)
		if !cand {
			continue
		}
		if !ok || !net.ParseIP(addr).IsLoopback() {
			return false
		}
	}
	return true
}

func isLocalAddr(addr string) bool {
	if strings.EqualFold(addr, "localhost") {
		return true
	}
	ip := net.ParseIP(addr)
	if ip == nil {
		return false
	}
	return isLocalIP(ip, false)
}

func isLocalIP(ip net.IP, allowLoopback bool) bool {
	if ip.IsLinkLocalUnicast() || ip.IsUnspecified() || ip.IsMulticast() {
		return true
	}
	if allowLoopback {
		return false
	}
	return ip.IsLoopback()
}

func isLoopback(addr string) bool {
	ip := net.ParseIP(addr)
	if ip == nil {
		return false
	}
	return ip.IsLoopback()
}

func wantsKeyframe(pkt []byte) bool {
	for len(pkt) >= 4 {
		if pkt[0]>>6 != 2 {
			break
		}
		l := (int(binary.BigEndian.Uint16(pkt[2:4])) + 1) * 4
		if l > len(pkt) {
			break
		}
		if pkt[1] == 206 { // RTCP PSFB
			fmtType := pkt[0] & 0x1f
			if fmtType == 1 || fmtType == 4 { // PLI or FIR
				return true
			}
		}
		pkt = pkt[l:]
	}
	return false
}

func sanitizeErr(err error) string {
	first, _, _ := strings.Cut(err.Error(), "\n")
	if len(first) > 200 {
		return first[:200]
	}
	return first
}

func slotsFor(n int) int {
	if n == 0 {
		return defaultSlots
	}
	if n < minSlots {
		return minSlots
	}
	if n > maxSlots {
		return maxSlots
	}
	return n
}
