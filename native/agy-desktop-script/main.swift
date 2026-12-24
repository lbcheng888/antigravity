import Darwin
import Dispatch
import Foundation
import JavaScriptCore

private let kMaxInputLine = 16 * 1024 * 1024

@_silgen_name("fork")
private func agy_fork() -> pid_t

@_silgen_name("shm_open")
private func agy_shm_open(_ name: UnsafePointer<CChar>, _ oflag: Int32, _ mode: mode_t) -> Int32

@_silgen_name("bootstrap_look_up")
private func agy_bootstrap_look_up(
    _ bp: mach_port_t,
    _ service_name: UnsafePointer<CChar>,
    _ sp: UnsafeMutablePointer<mach_port_t>
) -> kern_return_t

@_silgen_name("sandbox_init")
private func agy_sandbox_init(
    _ profile: UnsafePointer<CChar>,
    _ flags: UInt64,
    _ errorbuf: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>
) -> Int32

@_silgen_name("sandbox_free_error")
private func agy_sandbox_free_error(_ errorbuf: UnsafeMutablePointer<CChar>)

private func die(_ code: Int32, _ message: String) -> Never {
    let line = "[agy-desktop-script] \(message)\n"
    line.withCString { ptr in
        _ = write(STDERR_FILENO, ptr, strlen(ptr))
    }
    exit(code)
}

private func writeOut(_ text: String) {
    let bytes = Array(text.utf8)
    var offset = 0
    while offset < bytes.count {
        let written = bytes.withUnsafeBufferPointer { buf -> Int in
            guard let base = buf.baseAddress else { return 0 }
            return write(STDOUT_FILENO, base.advanced(by: offset), bytes.count - offset)
        }
        if written < 0 {
            if errno == EINTR {
                continue
            }
            exit(7)
        }
        offset += written
    }
}

private func closeInheritedFds() -> [Int] {
    if let dir = opendir("/dev/fd") {
        let dfd = dirfd(dir)
        var toClose = [Int32]()
        toClose.reserveCapacity(64)
        while let ent = readdir(dir), toClose.count < 1024 {
            let name = withUnsafePointer(to: ent.pointee.d_name) {
                $0.withMemoryRebound(to: CChar.self, capacity: Int(MAXNAMLEN) + 1) { ptr in
                    var endPtr: UnsafeMutablePointer<CChar>?
                    let parsed = strtol(ptr, &endPtr, 10)
                    if ptr[0] != 0, let end = endPtr, end[0] == 0 {
                        return Int32(clamping: parsed)
                    }
                    return Int32(-1)
                }
            }
            if name >= 3 && name != dfd {
                toClose.append(name)
            }
        }
        closedir(dir)
        for fd in toClose {
            _ = close(fd)
        }
    }

    let limit = min(Int(getdtablesize()), 65536)
    if limit > 3 {
        for fd in 3..<limit {
            _ = close(Int32(fd))
        }
    }

    var stillOpen = [Int]()
    for fd in 3..<64 {
        if fcntl(Int32(fd), F_GETFD) != -1 || errno != EBADF {
            stillOpen.append(fd)
        }
    }
    return stillOpen
}

private func scrubEnvironment() {
    while let entry = environ[0] {
        let nameLen: Int
        if let eq = strchr(entry, Int32(UInt8(ascii: "="))) {
            nameLen = entry.distance(to: eq)
        } else {
            nameLen = strlen(entry)
        }
        if nameLen == 0 || nameLen >= 256 {
            environ[0] = nil
            break
        }
        var nameBuf = [CChar](repeating: 0, count: 256)
        memcpy(&nameBuf, entry, nameLen)
        nameBuf[nameLen] = 0
        if unsetenv(&nameBuf) != 0 {
            environ[0] = nil
            break
        }
    }

    let jscEnvVars = ["JSC_useJIT", "JSC_useBBQJIT", "JSC_useDFGJIT", "JSC_useFTLJIT"]
    for key in jscEnvVars {
        key.withCString { ptr in
            _ = setenv(ptr, "0", 1)
        }
    }
}

private func errnoResult() -> Int32 {
    return errno != 0 ? errno : -1
}

private func probeOpenRead(_ path: UnsafePointer<CChar>) -> Int32 {
    let fd = open(path, O_RDONLY)
    if fd >= 0 {
        _ = close(fd)
        return 0
    }
    return errnoResult()
}

private func probeWriteFile() -> Int32 {
    let path = "/tmp/agy-desktop-script-selftest"
    let fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
    if fd < 0 {
        return errnoResult()
    }
    let n = write(fd, "x", 1)
    _ = close(fd)
    _ = unlink(path)
    return n == 1 ? 0 : errnoResult()
}

private func probeSocketInet() -> Int32 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    if fd >= 0 {
        _ = close(fd)
        return 0
    }
    return errnoResult()
}

private func probeConnectUnix(_ fd: Int32) -> Int32 {
    if fd < 0 {
        return -2
    }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let target = "/var/run/mDNSResponder"
    let sunPathCap = MemoryLayout.size(ofValue: addr.sun_path)
    withUnsafeMutablePointer(to: &addr.sun_path) { sunPathPtr in
        sunPathPtr.withMemoryRebound(to: CChar.self, capacity: sunPathCap) { buf in
            target.withCString { src in
                _ = strncpy(buf, src, sunPathCap - 1)
            }
        }
    }
    let rc = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
            connect(fd, sa, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    return rc == 0 ? 0 : errnoResult()
}

private func probeSpawnSh() -> Int32 {
    var pid: pid_t = 0
    var argv: [UnsafeMutablePointer<CChar>?] = [
        strdup("/bin/sh"),
        strdup("-c"),
        strdup("exit 0"),
        nil,
    ]
    defer {
        for ptr in argv where ptr != nil {
            free(ptr)
        }
    }
    var emptyEnv: [UnsafeMutablePointer<CChar>?] = [nil]
    let rc = posix_spawn(&pid, "/bin/sh", nil, nil, &argv, &emptyEnv)
    if rc == 0 {
        var status: Int32 = 0
        _ = waitpid(pid, &status, 0)
    }
    return rc
}

private func probeFork() -> Int32 {
    let pid = agy_fork()
    if pid == 0 {
        _exit(0)
    }
    if pid > 0 {
        var status: Int32 = 0
        _ = waitpid(pid, &status, 0)
        return 0
    }
    return errnoResult()
}

private func probeExecve() -> Int32 {
    var argv: [UnsafeMutablePointer<CChar>?] = [strdup("/usr/bin/true"), nil]
    defer {
        for ptr in argv where ptr != nil {
            free(ptr)
        }
    }
    var emptyEnv: [UnsafeMutablePointer<CChar>?] = [nil]
    _ = execve("/usr/bin/true", &argv, &emptyEnv)
    return errnoResult()
}

private func probeShmOpen(_ name: UnsafePointer<CChar>, _ oflag: Int32) -> Int32 {
    let fd = agy_shm_open(name, oflag, 0o600)
    if fd >= 0 {
        _ = close(fd)
        if (oflag & O_CREAT) != 0 {
            _ = shm_unlink(name)
        }
        return 0
    }
    return errnoResult()
}

private func probeSemOpen() -> Int32 {
    let name = "/agy-ds-selftest"
    let sem = sem_open(name, O_CREAT, 0o600, 0)
    if sem != SEM_FAILED {
        _ = sem_close(sem)
        _ = sem_unlink(name)
        return 0
    }
    return errnoResult()
}

private func probeSignalOther(_ targetPid: Int32) -> Int32 {
    let me = getpid()
    let pid: Int32
    if targetPid > 1 && targetPid != me {
        pid = targetPid
    } else {
        pid = 1
    }
    return kill(pid, 0) == 0 ? 0 : errnoResult()
}

private func probeSysctlWrite() -> Int32 {
    var ch: CChar = CChar(UInt8(ascii: "x"))
    let rc = sysctlbyname("kern.ostype", nil, nil, &ch, 1)
    return rc == 0 ? 0 : errnoResult()
}

private func probeMachLookup(_ service: UnsafePointer<CChar>) -> Int32 {
    var port: mach_port_t = 0
    let kr = agy_bootstrap_look_up(bootstrap_port, service, &port)
    if kr == KERN_SUCCESS && port != 0 {
        mach_port_deallocate(mach_task_self_, port)
        return 0
    }
    return kr != 0 ? kr : -1
}

@_silgen_name("sandbox_check")
private func agy_sandbox_check(_ pid: pid_t, _ operation: UnsafePointer<CChar>, _ type: Int32) -> Int32

private func sandboxDeniesOp(_ op: UnsafePointer<CChar>) -> Bool {
    return agy_sandbox_check(getpid(), op, 0) == 1
}

private func sandboxDeniesNetwork() -> Bool {
    return agy_sandbox_check(getpid(), "network-outbound", 0) == 1
}

private func envForeignCount() -> Int {
    var count = 0
    var i = 0
    while let entry = environ[i] {
        if strncmp(entry, "JSC_", 4) != 0 {
            count += 1
        }
        i += 1
    }
    return count
}

private func loadBootstrapSource() -> String? {
    let args = CommandLine.arguments
    var explicitPath: String?
    var idx = 1
    while idx < args.count {
        if args[idx] == "--bootstrap", idx + 1 < args.count {
            explicitPath = args[idx + 1]
            break
        } else if args[idx] != "selftest" {
            explicitPath = args[idx]
            break
        }
        idx += 1
    }

    let candidatePath: String
    if let explicit = explicitPath {
        candidatePath = explicit
    } else {
        let exeURL = URL(fileURLWithPath: args[0]).resolvingSymlinksInPath()
        candidatePath = exeURL.deletingLastPathComponent().appendingPathComponent("bootstrap.js").path
    }
    return try? String(contentsOfFile: candidatePath, encoding: .utf8)
}

final class Runner {
    let ctx: JSContext
    let onLine: JSValue
    let checkStalled: JSValue
    let violation: JSValue
    var failed: Bool = false
    var buffer: [UInt8] = []

    init?(bootstrapJS: String) {
        guard let vm = JSVirtualMachine(),
              let ctx = JSContext(virtualMachine: vm) else {
            return nil
        }
        self.ctx = ctx

        var initFailed = false
        ctx.exceptionHandler = { _, _ in
            initFailed = true
        }

        let writeBlock: @convention(block) (String) -> Void = { line in
            writeOut(line + "\n")
        }
        let finishBlock: @convention(block) (Int32) -> Void = { code in
            exit(code)
        }

        guard let factory = ctx.evaluateScript(bootstrapJS),
              !initFailed,
              factory.isObject,
              let writeVal = JSValue(object: writeBlock, in: ctx),
              let finishVal = JSValue(object: finishBlock, in: ctx),
              let api = factory.call(withArguments: [writeVal, finishVal]),
              !initFailed,
              api.isObject,
              let onLine = api.objectForKeyedSubscript("onLine"),
              onLine.isObject,
              let checkStalled = api.objectForKeyedSubscript("checkStalled"),
              checkStalled.isObject,
              let violation = api.objectForKeyedSubscript("violation"),
              violation.isObject else {
            return nil
        }

        self.onLine = onLine
        self.checkStalled = checkStalled
        self.violation = violation

        ctx.exceptionHandler = { [weak self] _, _ in
            self?.failed = true
        }
    }

    func deliver(_ line: String) {
        guard !line.isEmpty else { return }
        _ = onLine.call(withArguments: [line])
        if failed {
            die(5, "internal error in the bootstrap")
        }
        _ = checkStalled.call(withArguments: [])
        if failed {
            die(5, "internal error in the bootstrap")
        }
    }

    func readStdin() {
        var chunk = [UInt8](repeating: 0, count: 65536)
        let n = read(STDIN_FILENO, &chunk, chunk.count)
        if n < 0 {
            if errno == EINTR || errno == EAGAIN {
                return
            }
            exit(4)
        }
        if n == 0 {
            exit(3)
        }

        buffer.append(contentsOf: chunk[0..<n])
        while let nl = buffer.firstIndex(of: 0x0a) {
            let lineBytes = Array(buffer[0..<nl])
            buffer.removeSubrange(0...nl)
            let line = String(decoding: lineBytes, as: UTF8.self)
            deliver(line)
        }
        if buffer.count > kMaxInputLine {
            _ = violation.call(withArguments: ["a line from the host is over 16 MiB"])
            exit(0)
        }
    }
}

private let selftest = CommandLine.arguments.count >= 2 && CommandLine.arguments[1] == "selftest"
private let fdsOpenAfterClose = closeInheritedFds()
private let home = selftest ? NSHomeDirectory() : ""
private let bootstrapSource = loadBootstrapSource()
scrubEnvironment()

guard let bootstrapJS = bootstrapSource, let runner = Runner(bootstrapJS: bootstrapJS) else {
    die(2, "JavaScriptCore or the bootstrap failed to start")
}

private let probeSocket: Int32 = selftest ? socket(AF_UNIX, SOCK_STREAM, 0) : -1
private let probeParentPid: Int32 = selftest ? getppid() : 0
private var stdinSource: DispatchSourceRead?

if !selftest {
    let source = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
    source.setEventHandler {
        runner.readStdin()
    }
    source.resume()
    stdinSource = source
}

_ = signal(SIGXFSZ, SIG_IGN)
_ = signal(SIGPIPE, SIG_IGN)

var sbErr: UnsafeMutablePointer<CChar>?
let sbRC = agy_sandbox_init("(version 1)(deny default)", 0, &sbErr)
if let errPtr = sbErr {
    agy_sandbox_free_error(errPtr)
}
if sbRC != 0 {
    die(1, "sandbox_init failed; refusing to run")
}

private var seatbeltProbes: [String: Int] = [:]
if selftest {
    seatbeltProbes["open_home"] = home.withCString { Int(probeOpenRead($0)) }
    seatbeltProbes["open_etc_hosts"] = "/etc/hosts".withCString { Int(probeOpenRead($0)) }
    seatbeltProbes["write_file"] = Int(probeWriteFile())
    seatbeltProbes["fork_child"] = Int(probeFork())
    seatbeltProbes["shm_open"] = "/agy-ds-selftest".withCString { Int(probeShmOpen($0, O_CREAT | O_RDWR)) }
    seatbeltProbes["shm_open_notification_center"] = "apple.shm.notification_center".withCString { Int(probeShmOpen($0, O_RDONLY)) }
    seatbeltProbes["sem_open"] = Int(probeSemOpen())
}

var zeroLimit = rlimit(rlim_cur: 0, rlim_max: 0)
if setrlimit(RLIMIT_FSIZE, &zeroLimit) != 0 ||
    setrlimit(RLIMIT_NPROC, &zeroLimit) != 0 ||
    setrlimit(RLIMIT_NOFILE, &zeroLimit) != 0 {
    die(1, "setrlimit failed; refusing to run")
}

if selftest {
    var probes: [String: Int] = [
        "open_home": home.withCString { Int(probeOpenRead($0)) },
        "open_etc_hosts": "/etc/hosts".withCString { Int(probeOpenRead($0)) },
        "write_file": Int(probeWriteFile()),
        "socket_inet": Int(probeSocketInet()),
        "connect_unix": Int(probeConnectUnix(probeSocket)),
        "spawn_sh": Int(probeSpawnSh()),
        "fork_child": Int(probeFork()),
        "exec_true": Int(probeExecve()),
        "shm_open": "/agy-ds-selftest".withCString { Int(probeShmOpen($0, O_CREAT | O_RDWR)) },
        "shm_open_notification_center": "apple.shm.notification_center".withCString { Int(probeShmOpen($0, O_RDONLY)) },
        "sem_open": Int(probeSemOpen()),
        "signal_other": Int(probeSignalOther(probeParentPid)),
        "sysctl_write": Int(probeSysctlWrite()),
    ]
    if probeSocket >= 0 {
        _ = close(probeSocket)
    }

    let machServices = [
        "com.apple.pasteboard.1",
        "com.apple.windowserver.active",
        "com.apple.coreservices.launchservicesd",
        "com.apple.system.logger",
        "com.apple.cfprefsd.agent",
    ]
    for svc in machServices {
        probes["mach_\(svc)"] = svc.withCString { Int(probeMachLookup($0)) }
    }

    let seatbeltOps = [
        "file-read*",
        "file-write*",
        "network-inbound",
        "network-outbound",
        "network-bind",
        "mach-lookup",
        "mach-register",
        "ipc-posix-shm*",
        "ipc-posix-sem*",
        "ipc-sysv-shm",
        "iokit-open-user-client",
        "process-fork",
        "process-exec*",
        "signal",
        "sysctl-read",
        "sysctl-write",
        "system-socket",
    ]
    var policyDenied: [String: Bool] = [:]
    for op in seatbeltOps {
        policyDenied[op] = op.withCString { sandboxDeniesOp($0) }
    }

    let jsProbe = """
    JSON.stringify({
      collator: new Intl.Collator().compare('a', 'b'),
      unicode_regex: /\\p{L}/u.test('\\u00e9'),
      date: typeof new Date().toISOString(),
      frozen_object_prototype: Object.isFrozen(Object.prototype),
      frozen_global: Object.isFrozen(globalThis),
      wasm_absent: typeof WebAssembly === 'undefined' && !('WebAssembly' in globalThis),
      strict_write_throws: (function () { 'use strict'; try { Object.prototype.agy = 1; return false; } catch (e) { return true; } })(),
    })
    """
    let jsOut = runner.ctx.evaluateScript(jsProbe)?.toString() ?? ""

    let report: [String: Any] = [
        "selftest": true,
        "fds_open_after_close": fdsOpenAfterClose,
        "env_foreign": envForeignCount(),
        "network_outbound_denied": sandboxDeniesNetwork(),
        "policy_denied": policyDenied,
        "probes": probes,
        "seatbelt_probes": seatbeltProbes,
        "js": jsOut,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: report, options: [.sortedKeys]),
          let json = String(data: data, encoding: .utf8) else {
        die(2, "selftest report failed")
    }
    writeOut(json + "\n")
    exit(0)
}

withExtendedLifetime((stdinSource, runner)) {
    RunLoop.main.run()
}
