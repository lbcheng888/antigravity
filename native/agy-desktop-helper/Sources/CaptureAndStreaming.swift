// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// ScreenCaptureKit + VideoToolbox H264Encoder + FramePipe Subsystem:
//   - FramePipe (fd 3 binary pipe, magic bytes "AGYF" at binary offset 0x7bb6c0)
//   - H264Encoder (VTCompressionSession low-latency H.264 encoder)
//   - PreviewStream, PreviewStreamConfig, PreviewJudgeState, PreviewStreamHealthTracker
//   - PreviewOversizeDropState (with nested Action struct)
//   - OverlayCaptureCooldownCache, WindowCaptureAttachmentPolicy, ToolkitSRGB8

import ApplicationServices
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit
import VideoToolbox

// MARK: - FramePipe (`AGYF` / fd 3)

/// Binary magic header located in __TEXT,__const at file offset 0x7bb6c0 (8107712).
/// Diagnostic strings:
///   - "no frame pipe: preview frames go on fd 3, which this helper doesn't have"
///   - "preview: the frame pipe (fd 3) closed; previews stop sending"
let kFramePipeFD: Int32 = 3
let kFramePipeMagic: [UInt8] = [0x41, 0x47, 0x59, 0x46] // "AGYF"

final class FramePipe {
    let q: DispatchQueue
    let lock: NSLock
    var waiting: Set<String>
    var broken: Bool
    var prepared: Bool

    init() {
        self.q = DispatchQueue(label: "com.google.antigravity.desktop-helper.framepipe")
        self.lock = NSLock()
        self.waiting = []
        self.broken = false
        self.prepared = false
    }

    func forget(_ stream: String) {
        fatalError("Unreconstructed binary implementation: main.FramePipe.forget(_:)")
    }

    func send(_ data: Data, stream: String) -> Bool {
        fatalError("Unreconstructed binary implementation: main.FramePipe.send(_:stream:)")
    }
}

// MARK: - VideoToolbox H.264 Encoder

final class H264Encoder {
    var session: VTCompressionSession?
    var width: Int
    var height: Int
    var fps: Int
    var maxBitrateBps: Int
    var loggedLowLatencyFallback: Bool = false
    var loggedFailedProps: Set<String> = []
    let lock: NSLock = NSLock()
    var forceKey: Bool = false
    let onFrame: (Data, Bool, [String: Any]) -> Void

    init(
        fps: Int,
        maxBitrateBps: Int,
        onFrame: @escaping (Data, Bool, [String: Any]) -> Void
    ) {
        self.session = nil
        self.width = 0
        self.height = 0
        self.fps = fps
        self.maxBitrateBps = maxBitrateBps
        self.onFrame = onFrame
    }

    func encode(_ buffer: CVPixelBuffer, pts: CMTime, header: [String: Any]) {
        fatalError("Unreconstructed binary implementation: main.H264Encoder.encode(_:pts:header:)")
    }

    func invalidate() {
        fatalError("Unreconstructed binary implementation: main.H264Encoder.invalidate()")
    }

    func requestKeyframe() {
        fatalError("Unreconstructed binary implementation: main.H264Encoder.requestKeyframe()")
    }

    func setFrameRate(_ fps: Int) {
        fatalError("Unreconstructed binary implementation: main.H264Encoder.setFrameRate(_:)")
    }

    func setMaxBitrate(_ bps: Int) {
        fatalError("Unreconstructed binary implementation: main.H264Encoder.setMaxBitrate(_:)")
    }
}

// MARK: - Capture Utility Types

struct ToolkitSRGB8: Equatable {
    let r: UInt8
    let g: UInt8
    let b: UInt8
}

struct WindowCaptureAttachmentPolicy {
    let useAttachmentPlan: Bool
    let tryEagerUnion: Bool
    let directChildWindows: Bool
    let allowLetterboxUnionRecovery: Bool
}

struct OverlayCaptureCooldownKey: Hashable, Equatable {
    let pid: Int32
    let launch: Date?
    let wid: UInt32
    let x: Int
    let y: Int
    let w: Int
    let h: Int
}

final class OverlayCaptureCooldownCache {
    let lock: NSLock
    let cooldownSeconds: Double
    let maxEntries: Int
    var entries: [OverlayCaptureCooldownKey: Double]

    init(cooldownSeconds: Double, maxEntries: Int) {
        self.lock = NSLock()
        self.cooldownSeconds = cooldownSeconds
        self.maxEntries = maxEntries
        self.entries = [:]
    }
}

// MARK: - Preview Stream State & Health Models

struct PreviewStreamConfig {
    var width: Int
    var height: Int
    var fps: Int
    var captureBest: Bool
}

struct PreviewStartOutcome {
    let stream: SCStream?
    let config: PreviewStreamConfig
    let filterCache: (windowId: UInt32, pid: Int32, bounds: CGRect, filter: SCContentFilter)?
    let failure: String?
}

final class PreviewFailureBox {
    let lock: NSLock = NSLock()
    var text: String?
}

struct PreviewGate {
    var lastLive: Bool
    var lastPageOK: Bool
    var freshLiveVerified: Bool
    var sawNonLive: Bool
    var liveSince: Double?
}

enum PreviewVerdict: Equatable {
    case ended(String)
    case live
    case redacted
    case minimized
}

enum PreviewWindowCheck: Equatable {
    case present
    case settling
    case gone
}

enum PreviewAsyncJudgeAction: Equatable {
    case useSnapshot
    case holdPostOpFence
    case failClosedRedacted
    case evaluateSync
}

enum PreviewDynamicSurfaceKind: Equatable {
    case none
    case webDynamicCandidate
    case canvasOrGameApp
}

struct PreviewDynamicSurfaceProbeResult {
    let kind: PreviewDynamicSurfaceKind
    let needsHydrationRetry: Bool
}

enum PreviewHostRuntimeKind: Equatable {
    case nativeStandard
    case webHost
    case gameEngineHost
}

struct PreviewActiveOccludedFreeze {
    let firstLatchedMono: Double
    let reason: String
    let realChangeFps: Double
    let passiveThrottle: Bool
}

struct PreviewOcclusionWindow {
    let id: UInt32
    let pid: Int32
    let layer: Int
    let bounds: CGRect
    let alpha: Double
}

struct PreviewWindowCandidate {
    let windowId: Int
    let subrole: String
    let hasStandardChrome: Bool
    let isModal: Bool
    let isMain: Bool
    let minimized: Bool
    let onScreen: Bool
    let layer: Int
    let bounds: CGRect
}

struct PreviewWindowJudgeSnapshot {
    let gen: UInt64
    let startedSeq: UInt64
    let pid: Int32
    let windowId: UInt32
    let policySignature: String
    let wsOnScreen: Bool
    let windowTitle: String
    let gone: Bool
    let settling: Bool
    let minimized: Bool
    let effectiveBrowser: Bool
    let pageAllowed: Bool
    let evaluatedAtMono: Double
    let scanDuration: Double
}

struct PreviewJudgeState {
    var snapshot: PreviewWindowJudgeSnapshot?
    var probeGen: UInt64
    var nextToken: UInt64
    var activeToken: UInt64
    var requiredAfterSeq: UInt64
    var completedSeq: UInt64
    var fenceUntilSeq: UInt64
    var fenceArmedAtMono: Double
    var reprobePending: Bool
    var lastUncommittedMetaNilAtMono: Double
    var deniedWindowId: UInt32
    var deniedAnyWindow: Bool
    var deniedPolicySig: String
    var deniedAtSeq: UInt64
}

struct PreviewOversizeDropState {
    struct Action: Equatable {
        let consecutiveDrops: Int
        let steppedDown: Bool
        let nextLongEdge: Int
        let nextBitrateBps: Int
        let requestKeyframe: Bool
        let atFloor: Bool
        let newlyPinnedAtFloor: Bool
    }

    var consecutiveDrops: Int
    var capLongEdge: Int
    var capBitrateBps: Int
    var triggeredRequestedEdge: Int
    var triggeredRequestedBitrateBps: Int
    var pinnedAtFloorLogged: Bool
}

struct PreviewStreamHealthObservation {
    let shouldEncode: Bool
    let contentChanged: Bool
    let healthEvent: [String: Any]?
}

struct PreviewStreamHealthTracker {
    var lastContentHash: UInt64
    var lastContentChangeMono: Double
    var lastContentChangeEpochMs: Int64
    var activeCode: String
    var activeE1Reason: String
    var lastOccPct: Int
    var dynamicSurface: PreviewDynamicSurfaceKind
    var peakAutonomousChangeFps: Double
    var seededSinceMono: Double?
    var changeTimesMono: [Double]
    var autonomousChangeTimesMono: [Double]
    var occludedLowFpsSinceMono: Double?
    var unoccludedIdleSinceMono: Double?
    var lastActionE1Mono: Double
    var lastWriteAttributionStartMono: Double
    var lastWriteAttributionUntilMono: Double
    var staticSinceMono: Double?
    var lastEncodedMono: Double
    var pendingWriteOpMono: Double?
    var pendingWriteBaselineHash: UInt64
    var pendingWriteOpCount: Int
    var pendingWriteOpSemanticChanged: Bool
    var consecutiveSilentOccludedOps: Int
    var lastSilentOccludedOpMono: Double
    var lastE1EmitMono: Double
    var writeCorrelatedRepaintStreak: Int
    var lastWriteCreditedChangeMono: Double
    var pendingRetargetRecovery: Bool
}

// MARK: - PreviewStream

final class PreviewStream: NSObject {
    let id: String
    let display: Bool
    let pid: Int32
    let isAccessoryApp: Bool
    var isNonStandardAccessoryPopover: Bool = false
    var windowId: UInt32
    let bundleId: String
    let ctx: OpContext
    var axWindow: AXUIElement?
    let browser: Bool
    var fps: Int
    var maxLongEdge: Int
    var maxBitrateBps: Int
    var maxH264Level: Int
    var requestedMaxLongEdge: Int
    var requestedMaxBitrateBps: Int

    let oversizeLock: NSLock = NSLock()
    var oversizeState: PreviewOversizeDropState
    var oversizeReqEdge: Int
    var oversizeReqBitrateBps: Int

    let q: DispatchQueue
    var encoder: H264Encoder?
    var stream: SCStream?
    var capturing: Bool = false
    var lastStart: Date = .distantPast
    let startLock: NSLock = NSLock()
    var startGen: Int = 0
    var starting: Bool = false
    var timer: DispatchSourceTimer?
    var timerFires: Int = 0
    var refreshFilterCache: (windowId: UInt32, pid: Int32, bounds: CGRect, filter: SCContentFilter)?

    let userControlLock: NSLock = NSLock()
    var userControlOn: Bool = false
    var state: String = "pending"
    var lastRedactReason: String = ""
    var ended: Bool = false
    var paused: Bool = false
    var geometry: [String: Any] = [:]
    var size: (width: Int, height: Int) = (0, 0)
    var captureBest: Bool = false
    var streamConfig: PreviewStreamConfig
    var lastSCKHeartbeatAt: Date = .distantPast

    let liveFrameCacheLock: NSLock = NSLock()
    var liveFrameCache: Any? // private PreviewCachedLiveFrame in _762EEFAD0C64F2A4E462567734A30284
    var liveFrameCapturing: Bool = false
    var liveFrameState: String = ""
    var liveFrameLocked: Bool = false
    var liveFrameLastOpHostSec: Double = 0
    var streamConfigGeneration: UInt64 = 0
    var appliedStreamConfigGeneration: UInt64 = 0
    var liveFrameCachedConfigGen: UInt64 = 0
    var liveFrameRequiredConfigGen: UInt64 = 0
    var configuringStream: Bool = false
    var lastStreamConfigErrAt: Date = .distantPast
    var lastGeometryTuple: (windowId: UInt32, bounds: CGRect, scale: Double)?
    var lastGeometryAt: Date = .distantPast
    var lastSampleContentRect: CGRect?
    var lastSampleScale: Double?
    var lastLiveFrameSize: (width: Int, height: Int)?
    var lastCompositeProbeAt: Date = .distantPast

    var cropPool: (width: Int, height: Int, pool: CVPixelBufferPool)?
    var mattePool: (width: Int, height: Int, pool: CVPixelBufferPool)?
    var lastEncodedMatte: ToolkitSRGB8?
    var black: CVPixelBuffer?

    var gate: PreviewGate
    var judgedLocked: Bool = false
    var tickLocked: Bool = false
    var lastLockedAt: Double?
    var lastEffectiveBrowser: Bool = false
    var lastJudgeHeldForPostOp: Bool = false
    let isStaticBrowser: Bool
    var confirmedBrowserLatched: Bool = false
    var strictBrowserLatched: Bool = false
    var strictBrowserScanTimedOut: Bool = false
    var appBrowserProbedAtMono: Double = 0
    var appBrowserProbeInFlight: Bool = false
    var addressBarProbedWindowId: UInt32 = 0
    var addressBarProbedAtMono: Double = 0

    let judgeQueue: DispatchQueue
    let judgeLock: NSLock = NSLock()
    var judgeState: PreviewJudgeState
    var judgeTargetWindow: AXUIElement?
    var judgeTargetWindowId: UInt32 = 0
    var stateEventObserver: (([String: Any]) -> Void)?
    var frameRecordSender: ((Data, String) -> Bool)?
    var judgeEvalOverride: ((PreviewStream) -> (gone: Bool, settling: Bool, minimized: Bool, effectiveBrowser: Bool, pageAllowed: Bool))?
    var judgeMetaOverride: ((UInt32) -> (pid: Int32, onScreen: Bool, title: String)?)?

    var paintRing: [[CGRect]] = []
    var lastPaintSize: (width: Int, height: Int) = (0, 0)
    var accepted: Bool = false
    var postStartStateFlushed: Bool = false
    var deferredInitialState: (verdict: PreviewVerdict, reason: String)?
    var deferredEndReason: String?
    var lastEncodeAt: Date = .distantPast
    var interruptStreak: Int = 0
    var lastInterruptAt: Date = .distantPast
    var scheduledRestartGen: UInt64 = 0
    var pendingRestartGen: UInt64?
    var awaitingRecoveryFrame: Bool = false
    var silentStallStreak: Int = 0
    var recoveryAdoptedAt: Date = .distantPast
    var healthTracker: PreviewStreamHealthTracker
    var forceNextEncode: Bool = false
    var writeHealthCheckGen: UInt64 = 0
    var surfaceProbeGen: UInt64 = 0
    var surfaceProbeInFlight: Bool = false
    var surfaceProbedWindowId: UInt32 = 0
    var lastSurfaceProbeMono: Double = 0
    var surfaceReprobeNeeded: Bool = false
    var surfaceInitialNoneRetries: Int = 0
    var lastRestartFailLogAt: Date = .distantPast
    var suppressedRestartFailures: Int = 0
    var lastMutatingOpAt: Date = .distantPast
    var postOpFlushGen: UInt64 = 0

    var starter: ((PreviewStream, @escaping (PreviewStartOutcome) -> Void) -> Void)?
    var stillCapturer: (() throws -> CGImage)?
    var grantChecker: (() -> Bool)?

    let cfgLock: NSLock = NSLock()
    var cfgFps: Int
    var cfgEdge: Int
    var cfgBitrateBps: Int
    var cfgH264Level: Int
    var cfgContent: (width: Double, height: Double, scale: Double) = (0, 0, 1)
    var cfgWindowId: UInt32
    var cfgPendingWindowId: UInt32?
    var cfgPendingRetargetGen: UInt64 = 0
    var cfgGeometry: [String: Any] = [:]
    var cfgEnded: Bool = false

    init(
        id: String,
        display: Bool,
        pid: Int32,
        isAccessoryApp: Bool,
        windowId: UInt32,
        bundleId: String,
        ctx: OpContext,
        browser: Bool,
        fps: Int,
        maxLongEdge: Int,
        maxBitrateBps: Int,
        maxH264Level: Int,
        isStaticBrowser: Bool,
        oversizeState: PreviewOversizeDropState,
        streamConfig: PreviewStreamConfig,
        gate: PreviewGate,
        judgeState: PreviewJudgeState,
        healthTracker: PreviewStreamHealthTracker
    ) {
        self.id = id
        self.display = display
        self.pid = pid
        self.isAccessoryApp = isAccessoryApp
        self.windowId = windowId
        self.bundleId = bundleId
        self.ctx = ctx
        self.browser = browser
        self.fps = fps
        self.maxLongEdge = maxLongEdge
        self.maxBitrateBps = maxBitrateBps
        self.maxH264Level = maxH264Level
        self.requestedMaxLongEdge = maxLongEdge
        self.requestedMaxBitrateBps = maxBitrateBps
        self.oversizeState = oversizeState
        self.oversizeReqEdge = maxLongEdge
        self.oversizeReqBitrateBps = maxBitrateBps
        self.q = DispatchQueue(label: "com.google.antigravity.desktop-helper.preview.\(id)")
        self.streamConfig = streamConfig
        self.gate = gate
        self.isStaticBrowser = isStaticBrowser
        self.judgeQueue = DispatchQueue(label: "com.google.antigravity.desktop-helper.preview-judge.\(id)")
        self.judgeState = judgeState
        self.healthTracker = healthTracker
        self.cfgFps = fps
        self.cfgEdge = maxLongEdge
        self.cfgBitrateBps = maxBitrateBps
        self.cfgH264Level = maxH264Level
        self.cfgWindowId = windowId
        super.init()
    }
}
