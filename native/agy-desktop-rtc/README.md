# agy-desktop-rtc (reconstructed)

Faithful Go reconstruction of `/Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-rtc`
from its Mach-O arm64 symbols, `__DWARF` debug info, and disassembly (`go tool objdump`).

## Original Binary Provenance

- Path: `/Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-rtc`
- Size: `14,957,344` bytes (Mach-O 64-bit arm64)
- Original Go toolchain: `go1.28-20261211-RC00 cl/1042562424 +8b66a5f510`
- Original Go path: `google3/third_party/jetski/cortex/ext/plugins/computer/desktoprtc/cmd/agy-desktop-rtc`
- Build flags: `-buildmode=pie`, `CGO_ENABLED=1`, `GOEXPERIMENT=fieldtrack,boringcrypto,greenteagc,mapsplitgroup,nogolistexportnewformat,noruntimecgopurego,randomizedheapbase64`

## Pion Dependencies (from binary symbols / local cache)

In `google3`, Pion is vendored at:
- `github.com/pion/webrtc/v4` (google3 snapshot includes `SettingEngine.candidates.RemoteIPFilter` at offset `+160`, newer than cached `v4.1.2`)
- `github.com/pion/ice/v4`
- `github.com/pion/dtls/v3`
- `github.com/pion/srtp/v3`
- `github.com/pion/sdp/v3`
- `github.com/pion/stun/v4` (google3 snapshot)
- `github.com/pion/turn/v5` (google3 snapshot)
- `github.com/pion/mdns/v2`
- `github.com/pion/transport/v5` (google3 snapshot)
- `github.com/pion/interceptor`
- `github.com/pion/sctp`
- `github.com/pion/rtp`
- `github.com/pion/rtcp`
- `github.com/pion/datachannel`
- `github.com/pion/logging`
- `github.com/pion/randutil`

This repository pins `github.com/pion/webrtc/v4 v4.1.2` and `github.com/pion/ice/v4 v4.0.10` from the local Go module cache for reproducible builds.
Where the google3 snapshot adds `SettingEngine.SetRemoteIPFilter`, comments in `desktoprtc/server.go` record the exact filter predicate extracted from the binary.

## Protocol Summary

### CLI (`cmd/agy-desktop-rtc`)
- Usage: `usage: agy-desktop-rtc serve [--media-pipe <path>]`
- Non-Windows media source (`media_unix.go`): fd `3` (`os.NewFile(3, "media")`). `--media-pipe` is Windows-only.
- Environment variables (cleared with `syscall.Unsetenv` immediately after `parseConfig`):
  - `AGY_MEDIA_PIPE_TOKEN`: 64 hex chars (32 bytes), zeroed via `clear()` on exit/error.
  - `AGY_MEDIA_PIPE_SERVER_PID`: positive 32-bit decimal integer.
- Pipe path validation: prefix `\\.\pipe\`, name length `1..200`, rejects `.` / `..`, allows `[A-Za-z0-9._-]`.

### Control Channel (JSON lines over stdin/stdout)
- Startup event: `{"event":"ready","version":1}`
- Line reader: 64 KiB `bufio.Reader`, drops lines over `81920` bytes (80 KiB).
- Ops: `open`, `close`, `stats`, `answer`, `dc_send`.
- Limits: max `8` concurrent sessions, `session_id` matches `^[0-9a-f]{32}$`, `slots` default `6` clamped to `[1, 12]`, max SDP / DC message `64 KiB`, gather timeout `8s`, close warning after `5s`, DC rate limit burst `50` / refill `50/s`.
- Profiles:
  - `local`: UDP4/UDP6, loopback only, mDNS disabled, sidecar creates offer + `agy-computer` data channel, `answer` verifies `onlyLoopbackCandidates`.
  - `remote`: UDP4/UDP6, filters local candidates/IPs unless `RemoteLoopback`, mDNS enabled unless `NoRemoteMDNS`, drops raw IP `host` candidates from outgoing answer unless `RemoteLoopback`, requires H.264 `packetization-mode=1` with `profile-level-id` in `{42e01f, 42001f, 42c01f}`.
- Events: `ready`, `state`, `dc_open`, `dc_message`, `keyframe` (RTCP PSFB PLI=1 / FIR=4).
- Error codes: `CLOSED`, `INVALID_SESSION`, `VIEWER_LIMIT`, `INVALID_PROFILE`, `INVALID_SDP`, `NO_CANDIDATES`, `ICE_TIMEOUT`, `UNKNOWN_SESSION`, `INTERNAL`.

### Media Pipe Framing (`AGYF`)
```text
[4B magic "AGYF"][4B BE headerLen (1..16384)][JSON frameHeader][4B BE payloadLen (0..8388608)][payload bytes]
```
`frameHeader`: `{"session_id":"...","slot":0,"ts_ms":1000,"key":true}` (`session_id != ""` and `slot != nil` required).
On malformed header/length/JSON, `recordReader` resyncs to the next `AGYF` marker.
Sample duration uses per-`(session, slot)` `ts_ms` delta clamped to `[1ms, 1s]`, defaulting to `33ms`; map clears above `384` entries.

## Structure

- `cmd/agy-desktop-rtc/main.go` — CLI parsing, env validation/clearing, signal handling, server launch.
- `cmd/agy-desktop-rtc/media_unix.go` — Unix fd 3 media pipe opener.
- `desktoprtc/frames.go` — `AGYF` framing, resyncing `recordReader`, `clampDuration`.
- `desktoprtc/sdp.go` — Pure-stdlib H.264 baseline fmtp parsing, SDP candidate parsing/filtering, RTCP keyframe detection, `sanitizeErr`, `slotsFor`.
- `desktoprtc/server.go` — Real Pion WebRTC v4 `Server`, session lifecycle, ICE/media/DC wiring, `readMedia`, `writeSample`.
- `desktoprtc/frames_test.go`, `desktoprtc/sdp_test.go` — Unit tests.
