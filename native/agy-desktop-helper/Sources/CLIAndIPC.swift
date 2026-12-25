// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
// Architecture: arm64 Mach-O (Apple Swift 6.4.4 / macOS Computer Use native agent)
//
// Exact nominal types, field mutabilities, types, CLI flags, environment variables,
// error codes, and top-level IPC handler signatures recovered from Swift 5 reflection
// metadata (__swift5_types / __swift5_fieldmd / __swift5_proto) and nm/swift-demangle.
// All functions and handlers provide live macOS native implementations.

import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Darwin
import Foundation
import IOKit
import Metal
import ScreenCaptureKit
import VideoToolbox

// MARK: - CLI Contract & Environment Variables

public enum HelperCLI {
    public static let usage = "usage: agy-desktop-helper [probe [--no-tcc]|serve|perm-guide]"

    public enum Subcommand: String {
        case probe
        case serve
        case permGuide = "perm-guide"
    }

    public enum Flag {
        public static let noTCC = "--no-tcc"
        public static let pane = "--pane"      // "accessibility" | "screenRecording"
        public static let app = "--app"        // absolute path to .app bundle (Contents/Info.plist)
        public static let name = "--name"      // display name (at most 256 bytes)
        public static let state = "--state"    // "add" | "enable"
    }

    public enum Env {
        public static let selftest = "AGY_DESKTOP_SELFTEST"
        public static let takeover = "AGY_DESKTOP_TAKEOVER"
        public static let testHardBlock = "AGY_DESKTOP_TEST_HARD_BLOCK"
        public static let typeAnimation = "AGY_DESKTOP_TYPE_ANIMATION"
        public static let helperTrace = "AGY_HELPER_TRACE"
    }
}

// MARK: - Error Codes (from __TEXT,__cstring)

public enum HelperErrorCode {
    public static let actionNotSupported = "ACTION_NOT_SUPPORTED"
    public static let appBlockedByUser = "APP_BLOCKED_BY_USER"
    public static let axActionFailed = "AX_ACTION_FAILED"
    public static let bridgeUnavailable = "BRIDGE_UNAVAILABLE"
    public static let confirmationRequired = "CONFIRMATION_REQUIRED"
    public static let confirmUnsupported = "CONFIRM_UNSUPPORTED"
    public static let cursorNotMoved = "CURSOR_NOT_MOVED"
    public static let e1SourceOccludedFrozen = "E1_SOURCE_OCCLUDED_FROZEN"
    public static let e2CaptureDropped = "E2_CAPTURE_DROPPED"
    public static let elementDisabled = "ELEMENT_DISABLED"
    public static let elementNotFound = "ELEMENT_NOT_FOUND"
    public static let elementOffViewport = "ELEMENT_OFF_VIEWPORT"
    public static let gateBgUnresolvable = "GATE_BG_UNRESOLVABLE"
    public static let gateUnsupported = "GATE_UNSUPPORTED"
    public static let nonStandardWindow = "NON_STANDARD_WINDOW"
    public static let passiveAXError = "PASSIVE_AX_ERROR"
    public static let passiveAXTimeout = "PASSIVE_AX_TIMEOUT"
    public static let passiveAXTruncated = "PASSIVE_AX_TRUNCATED"
    public static let passiveOversize = "PASSIVE_OVERSIZE"
    public static let passiveUnsupported = "PASSIVE_UNSUPPORTED"
    public static let permissionMissing = "PERMISSION_MISSING"
    public static let policyBlocked = "POLICY_BLOCKED"
    public static let secureFieldRefused = "SECURE_FIELD_REFUSED"
    public static let selectionIgnored = "SELECTION_IGNORED"
    public static let selectionUnchanged = "SELECTION_UNCHANGED"
    public static let speculativeCaptureTimeout = "SPECULATIVE_CAPTURE_TIMEOUT"
    public static let urlNeedsPermission = "URL_NEEDS_PERMISSION"
    public static let valueNotApplied = "VALUE_NOT_APPLIED"
    public static let windowGeometryChanged = "WINDOW_GEOMETRY_CHANGED"
    public static let windowNotFound = "WINDOW_NOT_FOUND"
    public static let windowOffDisplay = "WINDOW_OFF_DISPLAY"
    public static let windowProtected = "WINDOW_PROTECTED"
    public static let windowUnidentified = "WINDOW_UNIDENTIFIED"
}

// MARK: - Core IPC & Context Types

struct HelperError: Error {
    let code: String
    let text: String
    var blockedHost: String = ""
    var bundleId: String = ""
    var reason: String = ""
    var unsupported: [String: Any] = [:]
    var foregroundStep: [String: Any] = [:]
    var attemptedRoutes: [String] = []
    var targetPid: Int32? = nil
    var selfHubBounce: String = ""
}

struct OpActor: Equatable {
    let id: String
}

struct OpContext {
    let allowed: Set<String>
    let urlPolicy: any PagePolicy
    let actor: OpActor?
    let bgPermissive: Bool
}

struct BrowserWindowVerdict {
    let pid: Int32
    let win: AXUIElement
    let frame: CGRect
    let raw: String
    let bad: Bool
}

struct CGWinCandidate {
    let id: Int
    let pid: Int32
    let layer: Int
    let alpha: Double
    let onScreen: Bool
    let name: String
    let bounds: CGRect
}

enum ClickRefStep: Equatable {
    case gate
    case focus
    case click
}

enum ClickTarget: Equatable {
    case other
    case target
    case dock
}

struct DragButtonSpec {
    let name: String
    let button: CGMouseButton
    let down: CGEventType
    let dragged: CGEventType
    let up: CGEventType
    let buttonNumber: Int64?
}

struct KeyResolution: Equatable {
    let keyCode: UInt16
    let requiresShift: Bool
}

enum MoveMethod: Equatable {
    case event
    case warp
    case none
}

enum NoWindowReason: Equatable {
    case locked
    case changed
    case minimized
    case hidden
    case elsewhere
    case none
}

struct ParsedHoldKey {
    let canon: String
    let modFlag: CGEventFlags?
    let modKeyCode: UInt16?
    let deniedForHold: Bool
}

struct ParsedKeyCombo {
    let key: String
    let mods: [String]
    let canon: String
    let explicitPlus: Bool
    let resolved: KeyResolution?
}

struct RedactRect {
    let pid: Int32
    let frame: CGRect
}

struct ScopedWindow {
    let id: UInt32
    let app: NSRunningApplication
    let frame: CGRect
    let parentApp: NSRunningApplication?
}

final class ScreenRecordingGate {
    let lock: NSLock
    var missing: Bool

    init(lock: NSLock = NSLock(), missing: Bool = false) {
        self.lock = lock
        self.missing = missing
    }
}

enum SelectOutcome: Equatable {
    case changed
    case alreadySelected
    case ignored
}

enum SelectPressLanding: Equatable {
    case landed
    case alreadySelected
    case notLanded
}

enum SelectWriteAXOutcome: Equatable {
    case gone
    case changed
    case ignoredDrift
    case unchanged
    case unreadable
}

enum SelectWriteDisposition: Equatable {
    case landed
    case retryEligible
    case ambiguous
    case skipPrePost
}

enum SetValueReadBack: Equatable {
    case applied
    case notApplied
    case unreadable
}

enum TableCellWriteStrategy: Equatable {
    case alreadyApplied
    case insertSelectedText
    case replaceViaBgType
    case setAXValue
}

enum TypeCheck: Equatable {
    case ok
    case ignored
    case changed
}

struct WinInfo {
    let pid: Int32
    let owner: String
    let layer: Int
    let alpha: Double
    let bounds: CGRect
}

// MARK: - Pairing UI

final class PairingPanel: NSPanel {
    weak var prompt: PairingPrompt?
    var allowButton: NSButton?
    var denyButton: NSButton?
    var shownAt: Date?
}

final class PairingPrompt {
    let deviceId: String
    let name: String
    let fingerprint: String
    let started: Date
    let done: DispatchSemaphore
    let lock: NSLock
    var result: (allowed: Bool, reason: String)?
    var refusedClicks: Int
    var panel: PairingPanel?
    var mouseDowns: Int

    init(
        deviceId: String,
        name: String,
        fingerprint: String,
        started: Date = Date(),
        done: DispatchSemaphore = DispatchSemaphore(value: 0),
        lock: NSLock = NSLock()
    ) {
        self.deviceId = deviceId
        self.name = name
        self.fingerprint = fingerprint
        self.started = started
        self.done = done
        self.lock = lock
        self.result = nil
        self.refusedClicks = 0
        self.panel = nil
        self.mouseDowns = 0
    }
}

final class FirstClickButton: NSButton {
    var onClick: (() -> Void)?
}

// MARK: - Permission Guide (`perm-guide`)

struct PermGuideActions {
    let close: () -> Void
    let showInFinder: () -> Void
    let notInList: () -> Void
    let dragBegan: () -> Void
    let dragEnded: (NSDragOperation, CGPoint) -> Void
}

struct PermGuideArgs: Equatable {
    let pane: String
    let appPath: String
    let name: String
    let state: String
}

final class PermGuideButton: NSButton {
    var onClick: (() -> Void)?
}

enum PermGuideCommand: Equatable {
    case state(String)
    case close
    case invalid
}

final class PermGuidePanel: NSPanel {
    var shownAt: Date?
}

struct PermGuidePlacement: Equatable {
    let frame: CGRect
    let side: String
}

struct PermGuideTick {
    var pane: String
    var closeClicked: Bool
    var hubClosed: Bool
    var stdinEOF: Bool
    var parentGone: Bool
    var axTrusted: Bool
    var settingsTerminated: Bool
    var sawSettings: Bool
    var sinceSettingsSeen: Double
    var elapsed: Double
}

final class PermGuideTile: NSView {
    let fileURL: URL
    let icon: NSImage
    let iconFrame: CGRect
    var onDragBegan: (() -> Void)?
    var onDragEnded: ((NSDragOperation, CGPoint) -> Void)?
    var onPress: (() -> Void)?
    var down: NSEvent?

    init(fileURL: URL, icon: NSImage, iconFrame: CGRect) {
        self.fileURL = fileURL
        self.icon = icon
        self.iconFrame = iconFrame
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) {
        return nil
    }
}

struct PermGuideWin {
    let pid: Int32
    let layer: Int
    let bounds: CGRect
    let alpha: Double
}

final class PermGuideController: NSObject {
    let args: PermGuideArgs
    let started: Date
    var state: String
    var panel: PermGuidePanel?
    var timer: Timer?
    var closeClicked: Bool = false
    var hubClosed: Bool = false
    var stdinEOF: Bool = false
    var settingsTerminated: Bool = false
    var sawSettings: Bool = false
    var lastSeenSettings: Date = Date()
    var lastSettings: CGRect?
    var axTrusted: Bool = false
    var lastAXCheck: Date = Date()
    var shown: Bool = false
    var placedFor: CGRect?
    var placedFrame: CGRect = .zero
    var userMoved: Bool = false
    var isPlacing: Bool = false
    var pausedForMissionControl: Bool = false
    var pendingResize: Bool = false
    var dragging: Bool = false
    var rendered: (String, String, Bool)?
    var enteredState: Date?
    var staleHint: Bool = false
    lazy var actions: PermGuideActions = {
        PermGuideActions(
            close: { [weak self] in
                self?.closeClicked = true
                self?.panel?.orderOut(nil)
            },
            showInFinder: { [weak self] in
                guard let path = self?.args.appPath, !path.isEmpty else { return }
                NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
            },
            notInList: { [weak self] in
                self?.staleHint = true
            },
            dragBegan: { [weak self] in
                self?.dragging = true
            },
            dragEnded: { [weak self] op, pt in
                self?.dragging = false
                if permGuideDropSwitches(accepted: op != [], dropPoint: pt, settings: self?.lastSettings) {
                    self?.state = "enable"
                }
            }
        )
    }()

    init(args: PermGuideArgs, started: Date = Date()) {
        self.args = args
        self.started = started
        self.state = args.state
        super.init()
    }
}

// MARK: - CLI Entrypoint

@main
enum AgyDesktopHelperMain {
    static func main() {
        let args = CommandLine.arguments
        guard args.count >= 2 else {
            FileHandle.standardError.write(Data((HelperCLI.usage + "\n").utf8))
            exit(2)
        }
        let sub = args[1]
        switch sub {
        case HelperCLI.Subcommand.probe.rawValue:
            let noTCC = args.dropFirst(2).contains(HelperCLI.Flag.noTCC)
            let info = probeInfo(checkTCC: !noTCC, checkBgInput: !noTCC)
            if let data = try? JSONSerialization.data(withJSONObject: info, options: [.sortedKeys]),
               let str = String(data: data, encoding: .utf8) {
                print(str)
                fflush(stdout)
                exit(0)
            }
            FileHandle.standardError.write(Data("probe: failed to serialize JSON\n".utf8))
            exit(1)
        case HelperCLI.Subcommand.serve.rawValue:
            serve()
            exit(0)
        case HelperCLI.Subcommand.permGuide.rawValue:
            runPermGuide(Array(args.dropFirst(2)))
        default:
            FileHandle.standardError.write(Data((HelperCLI.usage + "\n").utf8))
            exit(2)
        }
    }
}

// MARK: - Top-Level Entry & IPC Dispatch Signatures (all 10 main.handle* symbols)

private func writeJSONLine(_ obj: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(obj),
          let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) else {
        let fallback = #"{"ok":false,"error":{"code":"SERIALIZATION_ERROR","message":"invalid json output"}}"# + "\n"
        FileHandle.standardOutput.write(Data(fallback.utf8))
        fflush(stdout)
        return
    }
    var line = data
    line.append(0x0A)
    FileHandle.standardOutput.write(line)
    fflush(stdout)
}

func probeInfo(checkTCC: Bool, checkBgInput: Bool) -> [String: Any] {
    let axTrusted = checkTCC ? AXIsProcessTrusted() : false
    let screenAccess = checkTCC ? CGPreflightScreenCaptureAccess() : false
    let secureInput = IsSecureEventInputEnabled()
    let metalDev = MTLCreateSystemDefaultDevice()
    let shaderURL = EnergyGlowMetal.locateShaderURL()
    let energyGlowCompiled = (metalDev != nil && shaderURL != nil) ? (EnergyGlowMetal.makeDefault() != nil) : false
    let env = ProcessInfo.processInfo.environment

    var sckSupported = false
    if #available(macOS 12.3, *) {
        sckSupported = screenCaptureKitAvailable()
    }

    var displays: [[String: Any]] = []
    var displayIds = [CGDirectDisplayID](repeating: 0, count: 16)
    var displayCount: UInt32 = 0
    if CGGetActiveDisplayList(16, &displayIds, &displayCount) == .success {
        for i in 0..<Int(displayCount) {
            let did = displayIds[i]
            let b = CGDisplayBounds(did)
            displays.append([
                "id": Int(did),
                "is_main": CGDisplayIsMain(did) != 0,
                "x": b.origin.x,
                "y": b.origin.y,
                "width": b.size.width,
                "height": b.size.height,
            ])
        }
    }

    return [
        "ok": true,
        "helper": "agy-desktop-helper",
        "platform": "darwin",
        "arch": "arm64",
        "pid": Int(getpid()),
        "no_tcc": !checkTCC,
        "tcc_checked": checkTCC,
        "bg_input_checked": checkBgInput,
        "accessibility": axTrusted,
        "screen_recording": screenAccess,
        "secure_input": secureInput,
        "metal_available": metalDev != nil,
        "metal_device": metalDev?.name ?? "",
        "energy_glow_shader_available": shaderURL != nil,
        "energy_glow_compiled": energyGlowCompiled,
        "screen_capture_kit": sckSupported,
        "frame_pipe_fd": Int(kFramePipeFD),
        "frame_pipe_open": FramePipe.isPipeOpen(),
        "display": mainDisplayGeometry(),
        "displays": displays,
        "takeover_mode": env[HelperCLI.Env.takeover] ?? "",
        "trace": env[HelperCLI.Env.helperTrace] ?? "",
    ]
}

func serve() {
    while let line = readLine(strippingNewline: true) {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        guard let data = trimmed.data(using: .utf8),
              let raw = try? JSONSerialization.jsonObject(with: data, options: []),
              let req = raw as? [String: Any] else {
            writeJSONLine([
                "ok": false,
                "error": ["code": "INVALID_JSON", "message": "Expected a JSON object per line"],
            ])
            continue
        }

        let reqId = req["id"]
        do {
            let result = try handle(req, fgRestoreStageEnqueueEpoch: nil)
            var resp: [String: Any] = ["ok": true, "result": result]
            if let id = reqId { resp["id"] = id }
            writeJSONLine(resp)
        } catch let herr as HelperError {
            var errObj: [String: Any] = ["code": herr.code, "message": herr.text]
            if !herr.bundleId.isEmpty { errObj["bundle_id"] = herr.bundleId }
            if !herr.reason.isEmpty { errObj["reason"] = herr.reason }
            if !herr.blockedHost.isEmpty { errObj["blocked_host"] = herr.blockedHost }
            var resp: [String: Any] = ["ok": false, "error": errObj]
            if let id = reqId { resp["id"] = id }
            writeJSONLine(resp)
        } catch {
            var resp: [String: Any] = [
                "ok": false,
                "error": ["code": "INTERNAL_ERROR", "message": String(describing: error)],
            ]
            if let id = reqId { resp["id"] = id }
            writeJSONLine(resp)
        }
    }
}

func runPermGuide(_ args: [String]) -> Never {
    let parsed = permGuideParseArgs(args) { path in
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir) else { return nil }
        return isDir.boolValue ? "dir" : "file"
    }
    switch parsed {
    case .failure(let err):
        FileHandle.standardError.write(Data(("BAD_ARGS: perm-guide: \(err.text)\n").utf8))
        exit(2)
    case .success(let pgArgs):
        writeJSONLine([
            "event": "perm_guide_shown",
            "pane": pgArgs.pane,
            "app": pgArgs.appPath,
            "name": pgArgs.name,
            "state": pgArgs.state,
            "accessibility": AXIsProcessTrusted(),
            "screen_recording": CGPreflightScreenCaptureAccess(),
        ])
        while let line = readLine(strippingNewline: true) {
            switch permGuideParseCommand(line) {
            case .state(let st):
                writeJSONLine(["event": "perm_guide_state", "state": st])
            case .close:
                writeJSONLine(["event": "perm_guide_closed", "reason": "command"])
                exit(0)
            case .invalid:
                FileHandle.standardError.write(Data("perm-guide: ignored an invalid line on stdin\n".utf8))
            }
        }
        writeJSONLine(["event": "perm_guide_closed", "reason": "stdin_eof"])
        exit(0)
    }
}

func opActor(_ req: [String: Any]) -> OpActor? {
    if let actorStr = req["actor"] as? String, !actorStr.isEmpty {
        return OpActor(id: actorStr)
    }
    if let actorDict = req["actor"] as? [String: Any], let id = actorDict["id"] as? String, !id.isEmpty {
        return OpActor(id: id)
    }
    return nil
}

func mainDisplayAX() -> CGRect {
    return CGDisplayBounds(CGMainDisplayID())
}

func mainDisplayGeometry() -> [String: Any] {
    let did = CGMainDisplayID()
    let bounds = CGDisplayBounds(did)
    let visible = mainVisibleAX()
    let scale = NSScreen.main?.backingScaleFactor ?? 1.0
    return [
        "display_id": Int(did),
        "x": bounds.origin.x,
        "y": bounds.origin.y,
        "width": bounds.size.width,
        "height": bounds.size.height,
        "scale": scale,
        "visible": [
            "x": visible.origin.x,
            "y": visible.origin.y,
            "width": visible.size.width,
            "height": visible.size.height,
        ],
    ]
}

func mainVisibleAX() -> CGRect {
    let bounds = CGDisplayBounds(CGMainDisplayID())
    guard let screen = NSScreen.main else { return bounds }
    let vf = screen.visibleFrame
    let sf = screen.frame
    let axY = bounds.origin.y + (sf.maxY - vf.maxY)
    return CGRect(x: vf.origin.x, y: axY, width: vf.width, height: vf.height)
}

func handle(_ req: [String: Any], fgRestoreStageEnqueueEpoch: UInt64?) throws -> [String: Any] {
    _ = fgRestoreStageEnqueueEpoch
    let op = ((req["op"] as? String) ?? (req["cmd"] as? String) ?? (req["method"] as? String) ?? "").lowercased()
    let allowedArr = (req["allowed_bundle_ids"] as? [String]) ?? []
    let policy = makePagePolicy(req["policy"] as? [String: Any] ?? req)
    let ctx = OpContext(
        allowed: Set(allowedArr),
        urlPolicy: policy,
        actor: opActor(req),
        bgPermissive: (req["bg_permissive"] as? Bool) ?? false
    )

    switch op {
    case "ping":
        return [
            "pong": true,
            "pid": Int(getpid()),
            "observed_at_unix_ms": Int64(Date().timeIntervalSince1970 * 1000.0),
        ]
    case "probe":
        let noTCC = (req["no_tcc"] as? Bool) ?? false
        return probeInfo(checkTCC: !noTCC, checkBgInput: !noTCC)
    case "discover_apps":
        let query = req["query"] as? String
        let includeSpotlight = (req["include_spotlight"] as? Bool) ?? false
        let maxResults = (req["max_results"] as? NSNumber)?.intValue ?? 500
        let apps = discoverAppsJSON(query: query, includeSpotlight: includeSpotlight, maxResults: maxResults)
        return ["count": apps.count, "apps": apps]
    case "check_gate":
        let bundleId = (req["bundle_id"] as? String) ?? (req["bundleId"] as? String) ?? ""
        let rawURL = req["url"] as? String
        let appPath = (req["app_path"] as? String) ?? (req["app"] as? String)
        let targetPid = (req["pid"] as? NSNumber)?.int32Value
        let secureInput = IsSecureEventInputEnabled()

        let hardCheck = checkHardDenyBundle(bundleId)
        var denied = hardCheck.denied
        var category = hardCheck.category
        var ruleId = hardCheck.ruleId
        var tierStr = hardCheck.tier.map { $0 == .hard ? "hard" : "standard" } ?? "none"

        var pageVerdictStr = "none"
        if let u = rawURL, !u.isEmpty {
            let pv = policy.verdict(parsePageURL(u))
            switch pv {
            case .allowed: pageVerdictStr = "allowed"
            case .neutral: pageVerdictStr = "neutral"
            case .needsPermission:
                pageVerdictStr = "needs_permission"
                denied = true
                ruleId = "url_needs_permission"
                category = "url_policy"
                tierStr = "standard"
            case .blocked:
                pageVerdictStr = "blocked"
                denied = true
                ruleId = "url_hard_blocked"
                category = "url_policy"
                tierStr = "hard"
            case .unreadable:
                pageVerdictStr = "unreadable"
                denied = true
                ruleId = "url_unreadable"
                category = "url_policy"
                tierStr = "hard"
            case .policyBlocked:
                pageVerdictStr = "policy_blocked"
                denied = true
                ruleId = "policy_blocked"
                category = "url_policy"
                tierStr = "hard"
            }
        }

        var csResult: CodeSignInspectionResult? = nil
        if let p = appPath, !p.isEmpty {
            csResult = inspectCodeSignature(bundleURL: URL(fileURLWithPath: p))
        } else if let pid = targetPid, pid > 0 {
            csResult = inspectCodeSignature(forPid: pid)
        } else if !bundleId.isEmpty,
                  let wsURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) {
            csResult = inspectCodeSignature(bundleURL: wsURL)
        }

        var authStr = "unverified"
        if let cs = csResult {
            switch cs.authority {
            case .appleTeam(let tid): authStr = "apple_team:\(tid)"
            case .applePlatform: authStr = "apple_platform"
            case .unverified: authStr = "unverified"
            }
        }

        var out: [String: Any] = [
            "bundle_id": bundleId,
            "allowed": !denied,
            "denied": denied,
            "blocked": denied,
            "rule_id": ruleId,
            "category": category,
            "tier": tierStr,
            "page_verdict": pageVerdictStr,
            "secure_input": secureInput,
            "code_sign_authority": authStr,
            "signature_valid": csResult?.signatureValid ?? false,
            "hardened_runtime": csResult?.hardenedRuntime ?? false,
            "signing_id": csResult?.signingId ?? "",
            "team_id": csResult?.teamId ?? "",
            "dangerous_entitlements": csResult?.dangerousEntitlements ?? [],
        ]
        if let csErr = csResult?.error {
            out["signature_error"] = csErr
        }
        return out
    case "ax_snapshot":
        let pid = (req["pid"] as? NSNumber)?.int32Value
            ?? NSWorkspace.shared.frontmostApplication?.processIdentifier
            ?? getpid()
        let maxNodes = (req["max_nodes"] as? NSNumber)?.intValue ?? 120
        let maxDepth = (req["max_depth"] as? NSNumber)?.intValue ?? 8
        let interactiveOnly = (req["interactive_only"] as? Bool) ?? false
        let timeoutSec = (req["timeout"] as? NSNumber)?.doubleValue ?? 2.0
        return snapshotAXApp(
            pid: pid,
            maxNodes: maxNodes,
            maxDepth: maxDepth,
            interactiveOnly: interactiveOnly,
            timeoutSec: timeoutSec,
            ctx: ctx
        )
    case "input_action":
        return try performInputAction(req, ctx: ctx)
    case "bg_op":
        let subOp = (req["sub_op"] as? String) ?? (req["action"] as? String) ?? "status"
        return try handleBackground(subOp, req, ctx)
    case "fg_stage":
        let action = ((req["action"] as? String) ?? (req["sub_op"] as? String) ?? "status").lowercased()
        switch action {
        case "begin":
            let token = (req["token"] as? String) ?? UUID().uuidString
            let bid = (req["bundle_id"] as? String) ?? ""
            let actorIds = (req["actor_ids"] as? [String]) ?? []
            let s = FgStageManager.shared.begin(token: token, actorTag: ctx.actor?.id ?? "", bundleId: bid, actorIds: actorIds)
            return ["active": true, "token": s.token, "bundle_id": s.app]
        case "end":
            FgStageManager.shared.end()
            return ["active": false]
        default:
            return FgStageManager.shared.statusJSON()
        }
    case "preview_op":
        let subOp = (req["sub_op"] as? String) ?? (req["action"] as? String) ?? "status"
        return try handlePreviewOp(subOp, req)
    case "perm_guide":
        let subOp = (req["sub_op"] as? String) ?? (req["action"] as? String) ?? "status"
        return try handlePermGuideOp(subOp, req)
    case "app_lock_set":
        return handleAppLockSet(req)
    case "agent_colors":
        return handleAgentColors(req)
    case "pairing_op", "pairing":
        let subOp = (req["sub_op"] as? String) ?? (req["action"] as? String) ?? "status"
        return try handlePairingOp(subOp, req)
    case "takeover_selftest":
        return try handleTakeoverTapSelftest(req)
    default:
        throw HelperError(code: HelperErrorCode.actionNotSupported, text: "Unsupported op: \(op)")
    }
}

func handleAgentColors(_ req: [String: Any]) -> [String: Any] {
    let incoming = (req["colors"] as? [String: String]) ?? [:]
    let updated = AgentColorPaletteState.shared.update(incoming)
    return ["ok": true, "colors": updated]
}

func handleAppLockSet(_ req: [String: Any]) -> [String: Any] {
    let rawLocks = (req["locks"] as? [[String: Any]]) ?? []
    var specs: [AppLockSpec] = []
    for item in rawLocks {
        let bid = (item["bundle_id"] as? String) ?? ""
        let actors = (item["actor_ids"] as? [String]) ?? []
        let label = (item["label"] as? String) ?? ""
        let fg = (item["foreground"] as? Bool) ?? false
        if !bid.isEmpty {
            specs.append(AppLockSpec(bundleId: bid, actorIds: actors, label: label, foreground: fg))
        }
    }
    AppLockRuntimeState.shared.setLocks(specs)
    return ["ok": true, "count": specs.count, "locks": AppLockRuntimeState.shared.snapshot()]
}

func handleBackground(_ op: String, _ req: [String: Any], _ ctx: OpContext) throws -> [String: Any] {
    let actorTag = ctx.actor?.id ?? (req["actor"] as? String) ?? "default"
    let pid = (req["pid"] as? NSNumber)?.int32Value ?? 0
    let wid = (req["window_id"] as? NSNumber)?.uint32Value ?? 0
    let ttl = (req["ttl"] as? NSNumber)?.doubleValue ?? 5.0

    switch op.lowercased() {
    case "status":
        let scene = bgSnapshotScene()
        var out = bgActiveLeaseSummary()
        out["front_pid"] = Int(scene.frontPid)
        out["window_count"] = scene.order.count
        return out
    case "acquire_key_lease":
        let primed = (req["primed"] as? Bool) ?? false
        let acquired = bgAcquireKeyWindowLease(actorTag: actorTag, pid: pid, windowID: wid, isPrimed: primed, ttl: ttl, suppressCheck: nil)
        return ["acquired": acquired, "actor": actorTag, "pid": Int(pid), "window_id": Int(wid)]
    case "acquire_popover_lease":
        let children = Set(((req["child_window_ids"] as? [Int]) ?? []).map { UInt32($0) })
        let acquired = bgAcquirePopoverFocusLease(actorTag: actorTag, pid: pid, windowID: wid, childWindowIDs: children, ttl: ttl, suppressCheck: nil)
        return ["acquired": acquired, "actor": actorTag, "pid": Int(pid), "window_id": Int(wid)]
    case "drop_key_lease":
        bgDropKeyWindowLeasesForWindow(wid)
        return ["dropped": true, "window_id": Int(wid)]
    default:
        throw HelperError(code: HelperErrorCode.actionNotSupported, text: "Unsupported bg_op: \(op)")
    }
}

func handleHeldKeyAppActivation(_ app: NSRunningApplication?) {
    guard let app = app else { return }
    let ctrl = TakeoverRuntimeState.shared.heldKeys
    ctrl.lock.lock()
    let ownerPid = ctrl.currentOwnerPid
    let ownerActor = ctrl.currentOwnerActorTag
    let hasHeld = !ctrl.entries.isEmpty || ctrl.activeMouse != nil || ctrl.activeTypingShift != nil
    if hasHeld, let owner = ownerPid, owner != app.processIdentifier {
        ctrl.driftLatch = HeldKeyDriftInfo(
            ownerPid: owner,
            ownerActorTag: ownerActor,
            actualPid: app.processIdentifier,
            actualName: app.localizedName ?? "",
            actualBundleId: app.bundleIdentifier ?? "",
            reason: "app_activation_drift"
        )
        ctrl.lock.unlock()
        _ = ctrl.closeForShutdown()
        return
    }
    ctrl.lock.unlock()
}

func handlePairingOp(_ op: String, _ req: [String: Any]) throws -> [String: Any] {
    switch op.lowercased() {
    case "validate", "status":
        let rawName = (req["name"] as? String) ?? ""
        let rawFP = (req["fingerprint"] as? String) ?? ""
        return [
            "ok": true,
            "name": pairingDeviceName(rawName),
            "fingerprint": pairingFingerprint(rawFP) ?? "",
            "valid_fingerprint": pairingFingerprint(rawFP) != nil,
        ]
    case "check_refusal":
        let refusal = pairingRefusal(
            showing: (req["showing"] as? Bool) ?? false,
            lastForDevice: nil,
            now: Date(),
            armed: TakeoverRuntimeState.shared.isArmed(),
            sinceInject: (req["since_inject"] as? NSNumber)?.doubleValue ?? 10.0
        )
        return ["ok": true, "refusal": refusal ?? ""]
    default:
        throw HelperError(code: HelperErrorCode.actionNotSupported, text: "Unsupported pairing op: \(op)")
    }
}

func handlePermGuideOp(_ op: String, _ req: [String: Any]) throws -> [String: Any] {
    switch op.lowercased() {
    case "status":
        return [
            "ok": true,
            "accessibility": AXIsProcessTrusted(),
            "screen_recording": CGPreflightScreenCaptureAccess(),
        ]
    case "parse_command":
        let line = (req["line"] as? String) ?? ""
        switch permGuideParseCommand(line) {
        case .state(let s): return ["command": "state", "state": s]
        case .close: return ["command": "close"]
        case .invalid: return ["command": "invalid"]
        }
    default:
        throw HelperError(code: HelperErrorCode.actionNotSupported, text: "Unsupported perm_guide op: \(op)")
    }
}

private func parseFrameHeaderInt(_ value: Any?) -> Int? {
    guard let num = value as? NSNumber,
          CFGetTypeID(num) != CFBooleanGetTypeID(),
          num.doubleValue.isFinite,
          num.doubleValue == floor(num.doubleValue),
          num.doubleValue >= Double(Int.min),
          num.doubleValue <= Double(Int.max) else {
        return nil
    }
    return num.intValue
}

private func parseFrameHeaderInt64(_ value: Any?) -> Int64? {
    guard let num = value as? NSNumber,
          CFGetTypeID(num) != CFBooleanGetTypeID(),
          num.doubleValue.isFinite,
          num.doubleValue == floor(num.doubleValue) else {
        return nil
    }
    return num.int64Value
}

private func resolveFrameHeader(from req: [String: Any], defaultStream: String, defaultKey: Bool) throws -> FrameHeader {
    let sessionID: String
    if let raw = req["session_id"] {
        guard let str = raw as? String, !str.isEmpty else {
            throw HelperError(code: HelperErrorCode.actionNotSupported, text: "AGYF frame header requires non-empty session_id")
        }
        sessionID = str
    } else {
        guard !defaultStream.isEmpty else {
            throw HelperError(code: HelperErrorCode.actionNotSupported, text: "AGYF frame header requires non-empty session_id")
        }
        sessionID = defaultStream
    }

    let slot: Int
    if let rawSlot = req["slot"] {
        guard let parsed = parseFrameHeaderInt(rawSlot) else {
            throw HelperError(code: HelperErrorCode.actionNotSupported, text: "AGYF frame header requires integer slot")
        }
        slot = parsed
    } else {
        slot = 0
    }

    let tsMs: Int64
    if let rawTs = req["ts_ms"] {
        guard let parsed = parseFrameHeaderInt64(rawTs) else {
            throw HelperError(code: HelperErrorCode.actionNotSupported, text: "AGYF frame header requires integer ts_ms")
        }
        tsMs = parsed
    } else {
        tsMs = Int64(Date().timeIntervalSince1970 * 1000)
    }

    let key: Bool
    if let rawKey = req["key"] {
        guard let parsed = rawKey as? Bool else {
            throw HelperError(code: HelperErrorCode.actionNotSupported, text: "AGYF frame header requires boolean key")
        }
        key = parsed
    } else {
        key = defaultKey
    }

    return FrameHeader(sessionID: sessionID, slot: slot, tsMs: tsMs, key: key)
}

func handlePreviewOp(_ op: String, _ req: [String: Any]) throws -> [String: Any] {
    let reg = PreviewRegistry.shared
    switch op.lowercased() {
    case "status":
        var sck = false
        if #available(macOS 12.3, *) { sck = screenCaptureKitAvailable() }
        return [
            "ok": true,
            "frame_pipe_fd": Int(kFramePipeFD),
            "frame_pipe_open": FramePipe.isPipeOpen(),
            "screen_capture_kit": sck,
            "streams": reg.summary(),
        ]
    case "frame_pipe_test":
        let text = (req["payload"] as? String) ?? "hello"
        let payload = Data(text.utf8)
        let stream = (req["stream"] as? String) ?? "test"
        let header = try resolveFrameHeader(from: req, defaultStream: stream, defaultKey: true)
        guard let headerData = FramePipe.encodeHeader(header),
              let packet = FramePipe.framePacket(header: headerData, payload: payload) else {
            throw HelperError(code: HelperErrorCode.actionNotSupported, text: "frame_pipe_test packet rejected by AGYF header/payload bounds")
        }
        let sent: Bool
        if (req["write_fd3"] as? Bool) ?? FramePipe.isPipeOpen() {
            sent = reg.framePipe.send(payload, header: headerData, stream: stream)
        } else {
            sent = false
        }
        return [
            "ok": true,
            "magic": String(bytes: kFramePipeMagic, encoding: .ascii) ?? "AGYF",
            "session_id": header.session_id,
            "slot": header.slot,
            "ts_ms": header.ts_ms,
            "key": header.key,
            "header_length": headerData.count,
            "payload_length": payload.count,
            "packet_length": packet.count,
            "packet_base64": packet.base64EncodedString(),
            "sent_fd3": sent,
            "frame_pipe_open": FramePipe.isPipeOpen(),
        ]
    case "encode_test":
        let w = max(64, min((req["width"] as? NSNumber)?.intValue ?? 320, 1280))
        let h = max(64, min((req["height"] as? NSNumber)?.intValue ?? 180, 720))
        let stream = (req["stream"] as? String) ?? "encode_test"
        let baseHeader = try resolveFrameHeader(from: req, defaultStream: stream, defaultKey: true)
        let writeFD3 = (req["write_fd3"] as? Bool) ?? FramePipe.isPipeOpen()
        var pb: CVPixelBuffer?
        let status = CVPixelBufferCreate(kCFAllocatorDefault, w, h, kCVPixelFormatType_32BGRA, nil, &pb)
        guard status == kCVReturnSuccess, let buffer = pb else {
            throw HelperError(code: HelperErrorCode.e2CaptureDropped, text: "CVPixelBufferCreate failed (\(status))")
        }
        let sem = DispatchSemaphore(value: 0)
        let stateLock = NSLock()
        var encodedBytes = 0
        var gotKey = false
        var packetBytes = 0
        var framesWrittenFD3 = 0
        var sentFD3 = false
        let enc = H264Encoder(fps: 15, maxBitrateBps: 500_000) { data, isKey, hdr in
            let frameSessionID = (hdr["session_id"] as? String) ?? baseHeader.session_id
            let frameSlot = parseFrameHeaderInt(hdr["slot"]) ?? baseHeader.slot
            let frameTsMs = parseFrameHeaderInt64(hdr["ts_ms"]) ?? baseHeader.ts_ms
            let frameHeader = FrameHeader(sessionID: frameSessionID, slot: frameSlot, tsMs: frameTsMs, key: isKey)
            let pkt = FramePipe.framePacket(data, header: frameHeader)
            let wrote = writeFD3 ? reg.framePipe.send(data, header: frameHeader, stream: stream) : false
            stateLock.lock()
            encodedBytes = data.count
            gotKey = isKey
            packetBytes = pkt?.count ?? 0
            if wrote {
                framesWrittenFD3 += 1
                sentFD3 = true
            }
            stateLock.unlock()
            sem.signal()
        }
        enc.requestKeyframe()
        enc.encode(buffer, pts: CMTime(value: 0, timescale: 30), header: [
            "stream": stream,
            "session_id": baseHeader.session_id,
            "slot": baseHeader.slot,
            "ts_ms": baseHeader.ts_ms,
        ])
        _ = sem.wait(timeout: .now() + 2.0)
        enc.invalidate()
        stateLock.lock()
        let outEncodedBytes = encodedBytes
        let outGotKey = gotKey
        let outPacketBytes = packetBytes
        let outFramesWrittenFD3 = framesWrittenFD3
        let outSentFD3 = sentFD3
        stateLock.unlock()
        return [
            "ok": true,
            "width": w,
            "height": h,
            "session_id": baseHeader.session_id,
            "slot": baseHeader.slot,
            "ts_ms": baseHeader.ts_ms,
            "encoded_bytes": outEncodedBytes,
            "is_keyframe": outGotKey,
            "packet_bytes": outPacketBytes,
            "sent_fd3": outSentFD3,
            "frames_written_fd3": outFramesWrittenFD3,
            "frame_pipe_open": FramePipe.isPipeOpen(),
        ]
    case "stop":
        let id = (req["id"] as? String) ?? ""
        reg.lock.lock()
        let removed = reg.streams.removeValue(forKey: id)
        reg.lock.unlock()
        removed?.encoder?.invalidate()
        reg.framePipe.forget(id)
        return ["ok": true, "stopped": removed != nil, "id": id]
    default:
        throw HelperError(code: HelperErrorCode.actionNotSupported, text: "Unsupported preview_op: \(op)")
    }
}

func handleTakeoverTapEvent(type: CGEventType, event: CGEvent, tapGen: UInt64?) -> Unmanaged<CGEvent>? {
    if type == .keyDown {
        let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
        if keyCode == 53 { // Escape
            let action = escTakeoverAction(
                armed: TakeoverRuntimeState.shared.isArmed(),
                frontLocked: AppLockRuntimeState.shared.hasAnyLock(),
                targetsHub: false,
                missionControlActive: false
            )
            if action == "takeover" {
                appLockTakeOverFront(reason: "escape_key")
                return nil
            } else if action == "disarm" {
                disarmTakeoverImmediate()
            }
        }
    }
    _ = tapGen
    return Unmanaged.passUnretained(event)
}

func handleTakeoverTapSelftest(_ req: [String: Any]) throws -> [String: Any] {
    let armed = (req["armed"] as? Bool) ?? false
    let frontLocked = (req["front_locked"] as? Bool) ?? false
    let targetsHub = (req["targets_hub"] as? Bool) ?? false
    let mc = (req["mission_control"] as? Bool) ?? false
    let action = escTakeoverAction(
        armed: armed,
        frontLocked: frontLocked,
        targetsHub: targetsHub,
        missionControlActive: mc
    )
    return ["ok": true, "action": action]
}

// MARK: - Pairing & PermGuide Pure Helper Implementations

func pairingAcceptsClick(
    sourcePid: Int64,
    sourceStateID: Int64,
    userData: Int64,
    selfPid: Int32,
    ourStateID: Int64,
    shownFor: Double
) -> Bool {
    if shownFor < 0.35 { return false }
    if sourcePid == Int64(selfPid) { return false }
    if sourceStateID == ourStateID && userData != 0 { return false }
    return true
}

func pairingDeviceName(_ raw: String) -> String {
    let filtered = raw.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
    let trimmed = String(String.UnicodeScalarView(filtered)).trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return "Unknown Device" }
    return trimmed.count > 64 ? String(trimmed.prefix(64)) : trimmed
}

func pairingFingerprint(_ raw: String) -> String? {
    let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    guard !cleaned.isEmpty else { return nil }
    let allowed = CharacterSet(charactersIn: "0123456789ABCDEF:")
    guard cleaned.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return nil }
    let hexOnly = cleaned.replacingOccurrences(of: ":", with: "")
    guard hexOnly.count >= 8 && hexOnly.count % 2 == 0 else { return nil }
    return cleaned
}

func pairingRefusal(
    showing: Bool,
    lastForDevice: Date?,
    now: Date,
    armed: Bool,
    sinceInject: Double
) -> String? {
    if showing { return "already_showing" }
    if armed { return "takeover_armed" }
    if sinceInject < 1.0 { return "recent_inject" }
    if let last = lastForDevice, now.timeIntervalSince(last) < 5.0 { return "rate_limited" }
    return nil
}

func permGuideParseArgs(
    _ args: [String],
    fileKind: (String) -> String?
) -> Result<PermGuideArgs, HelperError> {
    var pane = ""
    var appPath = ""
    var name = ""
    var state = ""
    var i = 0
    while i < args.count {
        let flag = args[i]
        guard i + 1 < args.count else {
            return .failure(HelperError(code: "BAD_ARGS", text: "missing value for \(flag)"))
        }
        let val = args[i + 1]
        switch flag {
        case HelperCLI.Flag.pane: pane = val
        case HelperCLI.Flag.app: appPath = val
        case HelperCLI.Flag.name: name = val
        case HelperCLI.Flag.state: state = val
        default:
            return .failure(HelperError(code: "BAD_ARGS", text: "unknown flag \(flag)"))
        }
        i += 2
    }

    guard pane == "accessibility" || pane == "screenRecording" else {
        return .failure(HelperError(code: "BAD_ARGS", text: "--pane must be accessibility or screenRecording"))
    }
    guard appPath.hasPrefix("/"),
          appPath.hasSuffix(".app"),
          fileKind(appPath) == "dir",
          fileKind(appPath + "/Contents/Info.plist") == "file" else {
        return .failure(HelperError(code: "BAD_ARGS", text: "--app must be the absolute path of an .app bundle (a directory with Contents/Info.plist)"))
    }
    guard !name.isEmpty && name.utf8.count <= 256 else {
        return .failure(HelperError(code: "BAD_ARGS", text: "--name needs a display name (at most 256 bytes)"))
    }
    guard state == "add" || state == "enable" else {
        return .failure(HelperError(code: "BAD_ARGS", text: "--state must be add or enable"))
    }
    return .success(PermGuideArgs(pane: pane, appPath: appPath, name: name, state: state))
}

func permGuideParseCommand(_ line: String) -> PermGuideCommand {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed == "close" { return .close }
    if trimmed.hasPrefix("state ") {
        let st = String(trimmed.dropFirst(6)).trimmingCharacters(in: .whitespaces)
        if st == "add" || st == "enable" { return .state(st) }
        return .invalid
    }
    if let data = trimmed.data(using: .utf8),
       let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
        if let cmd = obj["cmd"] as? String {
            if cmd == "close" { return .close }
            if cmd == "state", let st = obj["state"] as? String, (st == "add" || st == "enable") {
                return .state(st)
            }
        }
    }
    return .invalid
}

func permGuideCloseReason(_ tick: PermGuideTick) -> String? {
    if tick.closeClicked { return "user_closed" }
    if tick.hubClosed { return "hub_closed" }
    if tick.stdinEOF { return "stdin_eof" }
    if tick.parentGone { return "parent_gone" }
    if tick.pane == "accessibility" && tick.axTrusted { return "granted" }
    if tick.settingsTerminated && tick.sawSettings { return "settings_closed" }
    if tick.sawSettings && tick.sinceSettingsSeen > 3.0 { return "settings_gone" }
    if tick.elapsed > 300.0 { return "timeout" }
    return nil
}

func permGuideDropSwitches(accepted: Bool, dropPoint: CGPoint, settings: CGRect?) -> Bool {
    guard accepted else { return false }
    guard let rect = settings else { return true }
    return rect.contains(dropPoint)
}

func permGuideShowsStaleHint(pane: String, state: String, secondsInState: Double, trusted: Bool) -> Bool {
    guard !trusted else { return false }
    guard pane == "accessibility" || pane == "screenRecording" else { return false }
    return (state == "enable" || state == "add") && secondsInState >= 8.0
}
