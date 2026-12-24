// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
// Architecture: arm64 Mach-O (Apple Swift 6.4.4 / macOS Computer Use native agent)
//
// Exact nominal types, field mutabilities, types, CLI flags, environment variables,
// error codes, and top-level IPC handler signatures recovered from Swift 5 reflection
// metadata (__swift5_types / __swift5_fieldmd / __swift5_proto) and nm/swift-demangle.
// Unreconstructed function bodies fail loudly via fatalError rather than returning stubs.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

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
    var blockedHost: String
    var bundleId: String
    var reason: String
    var unsupported: [String: Any]
    var foregroundStep: [String: Any]
    var attemptedRoutes: [String]
    var targetPid: Int32?
    var selfHubBounce: String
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
        fatalError("Unreconstructed binary implementation: main.PermGuideTile.init(coder:)")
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
        fatalError("Unreconstructed binary implementation: main.PermGuideController.actions")
    }()

    init(args: PermGuideArgs, started: Date = Date()) {
        self.args = args
        self.started = started
        self.state = args.state
        super.init()
    }
}

// MARK: - Top-Level Entry & IPC Dispatch Signatures (all 10 main.handle* symbols)

func probeInfo(checkTCC: Bool, checkBgInput: Bool) -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.probeInfo(checkTCC:checkBgInput:)")
}

func serve() {
    fatalError("Unreconstructed binary implementation: main.serve()")
}

func runPermGuide(_ args: [String]) -> Never {
    fatalError("Unreconstructed binary implementation: main.runPermGuide(_:)")
}

func opActor(_ req: [String: Any]) -> OpActor? {
    fatalError("Unreconstructed binary implementation: main.opActor(_:)")
}

func mainDisplayAX() -> CGRect {
    fatalError("Unreconstructed binary implementation: main.mainDisplayAX()")
}

func mainDisplayGeometry() -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.mainDisplayGeometry()")
}

func mainVisibleAX() -> CGRect {
    fatalError("Unreconstructed binary implementation: main.mainVisibleAX()")
}

func handle(_ req: [String: Any], fgRestoreStageEnqueueEpoch: UInt64?) throws -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handle(_:fgRestoreStageEnqueueEpoch:)")
}

func handleAgentColors(_ req: [String: Any]) -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handleAgentColors(_:)")
}

func handleAppLockSet(_ req: [String: Any]) -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handleAppLockSet(_:)")
}

func handleBackground(_ op: String, _ req: [String: Any], _ ctx: OpContext) throws -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handleBackground(_:_:_:)")
}

func handleHeldKeyAppActivation(_ app: NSRunningApplication?) {
    fatalError("Unreconstructed binary implementation: main.handleHeldKeyAppActivation(_:)")
}

func handlePairingOp(_ op: String, _ req: [String: Any]) throws -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handlePairingOp(_:_:)")
}

func handlePermGuideOp(_ op: String, _ req: [String: Any]) throws -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handlePermGuideOp(_:_:)")
}

func handlePreviewOp(_ op: String, _ req: [String: Any]) throws -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handlePreviewOp(_:_:)")
}

func handleTakeoverTapEvent(type: CGEventType, event: CGEvent, tapGen: UInt64?) -> Unmanaged<CGEvent>? {
    fatalError("Unreconstructed binary implementation: main.handleTakeoverTapEvent(type:event:tapGen:)")
}

func handleTakeoverTapSelftest(_ req: [String: Any]) throws -> [String: Any] {
    fatalError("Unreconstructed binary implementation: main.handleTakeoverTapSelftest(_:)")
}

// MARK: - Pairing & PermGuide Pure Helper Signatures

func pairingAcceptsClick(
    sourcePid: Int64,
    sourceStateID: Int64,
    userData: Int64,
    selfPid: Int32,
    ourStateID: Int64,
    shownFor: Double
) -> Bool {
    fatalError("Unreconstructed binary implementation: main.pairingAcceptsClick")
}

func pairingDeviceName(_ raw: String) -> String {
    fatalError("Unreconstructed binary implementation: main.pairingDeviceName(_:)")
}

func pairingFingerprint(_ raw: String) -> String? {
    fatalError("Unreconstructed binary implementation: main.pairingFingerprint(_:)")
}

func pairingRefusal(
    showing: Bool,
    lastForDevice: Date?,
    now: Date,
    armed: Bool,
    sinceInject: Double
) -> String? {
    fatalError("Unreconstructed binary implementation: main.pairingRefusal")
}

func permGuideParseArgs(
    _ args: [String],
    fileKind: (String) -> String?
) -> Result<PermGuideArgs, HelperError> {
    fatalError("Unreconstructed binary implementation: main.permGuideParseArgs")
}

func permGuideParseCommand(_ line: String) -> PermGuideCommand {
    fatalError("Unreconstructed binary implementation: main.permGuideParseCommand")
}

func permGuideCloseReason(_ tick: PermGuideTick) -> String? {
    fatalError("Unreconstructed binary implementation: main.permGuideCloseReason")
}

func permGuideDropSwitches(accepted: Bool, dropPoint: CGPoint, settings: CGRect?) -> Bool {
    fatalError("Unreconstructed binary implementation: main.permGuideDropSwitches")
}

func permGuideShowsStaleHint(pane: String, state: String, secondsInState: Double, trusted: Bool) -> Bool {
    fatalError("Unreconstructed binary implementation: main.permGuideShowsStaleHint")
}
