# `agy-desktop-script` (Antigravity 2.43.1)

Reconstructed Swift host and verbatim extracted JavaScript bootstrap for `/Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-script` (Mach-O 64-bit arm64 executable, 212,944 bytes).

## Verbatim `bootstrap.js` Extraction

- **Source binary**: `/Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-script`
- **File offset**: `0x5d20` .. `0x1cb74` (null-terminated inside `__TEXT,__cstring`)
- **Size**: **93,780 UTF-8 bytes** (`0x16e54`, exact match to `main.kBootstrapJS` Swift string header at `0x20000`), **93,778 UTF-16 code units**, **2,366 lines**
- **SHA-256**: `288cebfdf81802a3ea853fcf7f4ff59031c69bf155a6bc95aa8ebe656250cb4e`
- **Syntax check**: `node --check bootstrap.js` passed (`rc=0`)

## Swift Host Architecture

1. **FD hygiene (`closeInheritedFds`)**: Scans `/dev/fd` (up to 1,024 entries), closes all fds `>= 3` (except the `opendir` fd), then closes `3..<min(getdtablesize(), 65536)`, and records any remaining open fds in `3..<64`.
2. **Environment scrubbing (`scrubEnvironment`)**: Calls `unsetenv` on all inherited environment entries, then sets `JSC_useJIT=0`, `JSC_useBBQJIT=0`, `JSC_useDFGJIT=0`, `JSC_useFTLJIT=0`.
3. **Bootstrap loading & `Runner`**:
   - In the original binary, `kBootstrapJS` is compiled in as a static string literal.
   - In this reconstruction, `loadBootstrapSource()` reads `--bootstrap <path>` (or a path argument) if provided, otherwise loads `bootstrap.js` from the executable's directory (no fallback stubs; exits `2` if missing or invalid).
   - Creates `JSVirtualMachine` + `JSContext`, attaches pre-init `exceptionHandler`, evaluates `bootstrap.js` with `(write, finish)` callbacks, binds frozen `{ onLine, checkStalled, violation }`, and switches `exceptionHandler` to capture `weak self` (`failed = true`).
4. **Hardening**:
   - Ignores `SIGXFSZ` and `SIGPIPE`.
   - Enters Seatbelt profile `"(version 1)(deny default)"` via `sandbox_init`.
   - Sets `rlimit` `{0, 0}` for `RLIMIT_FSIZE`, `RLIMIT_NPROC`, and `RLIMIT_NOFILE`.
5. **NDJSON framing (`readStdin` / `deliver` / `writeOut`)**:
   - `DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)` reads 65,536-byte chunks.
   - Splits on `\n` (`0x0a`), decodes UTF-8 repairing invalid bytes, skips empty lines, calls `onLine([line])` then `checkStalled([])`, and dies with exit code `5` if a JS exception sets `failed`.
   - If buffered incomplete line exceeds `kMaxInputLine` (`16 MiB`), calls `violation(["a line from the host is over 16 MiB"])` and exits `0`.
6. **Selftest mode (`agy-desktop-script selftest`)**:
   - Runs 12 OS probes (file read/write, inet/unix socket, `posix_spawn`, `fork`, `execve`, `shm_open`, `sem_open`, `kill`, `sysctlbyname`, 5 `bootstrap_look_up` Mach services), 17 `sandbox_check` operation probes, and a JSC integrity snippet (`Intl.Collator`, Unicode regex, `Date`, frozen `Object.prototype`/`globalThis`, `WebAssembly` absence, strict-mode write throw).
   - Writes sorted-key JSON report to stdout and exits `0`.

## Exit Codes

| Code | Meaning |
|---|---|
| `0` | Normal exit (selftest report or `> 16 MiB` violation callback) |
| `1` | `sandbox_init` or `setrlimit` failed |
| `2` | `JavaScriptCore` / `bootstrap.js` init failed, or selftest report failed |
| `3` | `stdin` EOF |
| `4` | `stdin` read error (non-`EINTR`/non-`EAGAIN`) |
| `5` | Unhandled JS exception inside `onLine` / `checkStalled` |
| `7` | `stdout` write error (non-`EINTR`) |

## Build

```sh
make
```
