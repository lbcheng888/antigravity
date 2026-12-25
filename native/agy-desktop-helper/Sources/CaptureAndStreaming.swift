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
import Darwin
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
let kFramePipeMaxHeaderLen: Int = 16 << 10 // 16 KiB, matches desktoprtc/frames.go
let kFramePipeMaxPayloadLen: Int = 8 << 20 // 8 MiB, matches desktoprtc/frames.go

/// Wire header matching `desktoprtc/frames.go` `frameHeader`.
/// Packet layout: [4B "AGYF"][4B BE hdrLen (1..16384)][JSON header][4B BE payloadLen (0..8388608)][payload]
struct FrameHeader: Codable, Equatable {
    let session_id: String
    let slot: Int
    let ts_ms: Int64
    let key: Bool

    init(sessionID: String, slot: Int, tsMs: Int64, key: Bool) {
        self.session_id = sessionID
        self.slot = slot
        self.ts_ms = tsMs
        self.key = key
    }
}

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

    static func encodeHeader(_ header: FrameHeader) -> Data? {
        guard !header.session_id.isEmpty else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(header),
              !data.isEmpty,
              data.count <= kFramePipeMaxHeaderLen else {
            return nil
        }
        return data
    }

    static func framePacket(header: Data, payload: Data) -> Data? {
        guard !header.isEmpty,
              header.count <= kFramePipeMaxHeaderLen,
              payload.count <= kFramePipeMaxPayloadLen,
              let obj = (try? JSONSerialization.jsonObject(with: header)) as? [String: Any],
              let sessionID = obj["session_id"] as? String,
              !sessionID.isEmpty,
              let slotNum = obj["slot"] as? NSNumber,
              CFGetTypeID(slotNum) != CFBooleanGetTypeID(),
              slotNum.doubleValue.isFinite,
              slotNum.doubleValue == floor(slotNum.doubleValue),
              slotNum.doubleValue >= Double(Int.min),
              slotNum.doubleValue <= Double(Int.max) else {
            return nil
        }
        var packet = Data(capacity: kFramePipeMagic.count + 4 + header.count + 4 + payload.count)
        packet.append(contentsOf: kFramePipeMagic)
        var beHdrLen = UInt32(header.count).bigEndian
        withUnsafeBytes(of: &beHdrLen) { packet.append(contentsOf: $0) }
        packet.append(header)
        var bePayloadLen = UInt32(payload.count).bigEndian
        withUnsafeBytes(of: &bePayloadLen) { packet.append(contentsOf: $0) }
        packet.append(payload)
        return packet
    }

    static func framePacket(_ payload: Data, header: FrameHeader) -> Data? {
        guard let headerData = encodeHeader(header) else { return nil }
        return framePacket(header: headerData, payload: payload)
    }

    static func framePacket(_ payload: Data, sessionID: String, slot: Int, tsMs: Int64, key: Bool) -> Data? {
        return framePacket(payload, header: FrameHeader(sessionID: sessionID, slot: slot, tsMs: tsMs, key: key))
    }

    static func isPipeOpen() -> Bool {
        return fcntl(kFramePipeFD, F_GETFD) >= 0
    }

    func forget(_ stream: String) {
        lock.lock()
        waiting.remove(stream)
        lock.unlock()
    }

    func send(_ data: Data, header: FrameHeader, stream: String) -> Bool {
        guard let packet = Self.framePacket(data, header: header) else {
            let msg = "preview: invalid AGYF frame header or payload bounds\n"
            FileHandle.standardError.write(Data(msg.utf8))
            return false
        }
        return sendPacket(packet, stream: stream)
    }

    func send(_ data: Data, header: Data, stream: String) -> Bool {
        guard let packet = Self.framePacket(header: header, payload: data) else {
            let msg = "preview: invalid AGYF frame header or payload bounds\n"
            FileHandle.standardError.write(Data(msg.utf8))
            return false
        }
        return sendPacket(packet, stream: stream)
    }

    func send(_ data: Data, sessionID: String, slot: Int, tsMs: Int64, key: Bool, stream: String) -> Bool {
        return send(data, header: FrameHeader(sessionID: sessionID, slot: slot, tsMs: tsMs, key: key), stream: stream)
    }

    private func sendPacket(_ packet: Data, stream: String) -> Bool {
        lock.lock()
        if broken {
            lock.unlock()
            return false
        }
        if !prepared {
            if !Self.isPipeOpen() {
                broken = true
                lock.unlock()
                let msg = "no frame pipe: preview frames go on fd 3, which this helper doesn't have\n"
                FileHandle.standardError.write(Data(msg.utf8))
                return false
            }
            signal(SIGPIPE, SIG_IGN)
            prepared = true
        }
        waiting.insert(stream)
        lock.unlock()

        let ok: Bool = q.sync {
            return packet.withUnsafeBytes { rawBuf -> Bool in
                guard let base = rawBuf.baseAddress else { return false }
                var written = 0
                let total = rawBuf.count
                while written < total {
                    let rc = Darwin.write(kFramePipeFD, base.advanced(by: written), total - written)
                    if rc > 0 {
                        written += rc
                    } else if rc < 0 && errno == EINTR {
                        continue
                    } else if rc < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) {
                        usleep(1000)
                        continue
                    } else {
                        return false
                    }
                }
                return true
            }
        }

        lock.lock()
        waiting.remove(stream)
        if !ok {
            broken = true
            let msg = "preview: the frame pipe (fd 3) closed; previews stop sending\n"
            FileHandle.standardError.write(Data(msg.utf8))
        }
        lock.unlock()
        return ok
    }
}

// MARK: - VideoToolbox H.264 Encoder

private final class H264EncodeContext {
    let encoder: H264Encoder
    let header: [String: Any]

    init(encoder: H264Encoder, header: [String: Any]) {
        self.encoder = encoder
        self.header = header
    }
}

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

    private func setProp(_ session: VTCompressionSession, _ key: CFString, _ value: CFTypeRef, label: String) {
        let status = VTSessionSetProperty(session, key: key, value: value)
        if status != noErr {
            if loggedFailedProps.insert(label).inserted {
                let msg = "preview: encoder property \(label) failed (\(status))\n"
                FileHandle.standardError.write(Data(msg.utf8))
            }
        }
    }

    private func ensureSessionLocked(width w: Int, height h: Int) -> VTCompressionSession? {
        guard w > 0 && h > 0 else {
            let msg = "preview: invalid encoder dimensions \(w)x\(h)\n"
            FileHandle.standardError.write(Data(msg.utf8))
            return nil
        }
        if let existing = session, self.width == w && self.height == h {
            return existing
        }
        if let existing = session {
            VTCompressionSessionInvalidate(existing)
            session = nil
        }

        let callback: VTCompressionOutputCallback = { _, sourceFrameRefCon, status, infoFlags, sampleBuffer in
            guard let refCon = sourceFrameRefCon else { return }
            let ctx = Unmanaged<H264EncodeContext>.fromOpaque(refCon).takeRetainedValue()
            guard status == noErr,
                  !infoFlags.contains(.frameDropped),
                  let sb = sampleBuffer,
                  let encoded = H264Encoder.extractAnnexB(from: sb) else {
                return
            }
            ctx.encoder.onFrame(encoded.data, encoded.isKeyframe, ctx.header)
        }

        var created: VTCompressionSession?
        let status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            width: Int32(w),
            height: Int32(h),
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: nil,
            imageBufferAttributes: nil,
            compressedDataAllocator: nil,
            outputCallback: callback,
            refcon: nil,
            compressionSessionOut: &created
        )
        guard status == noErr, let s = created else {
            let msg = "preview: VTCompressionSessionCreate failed (\(status))\n"
            FileHandle.standardError.write(Data(msg.utf8))
            return nil
        }

        setProp(s, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue, label: "RealTime")
        setProp(s, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse, label: "AllowFrameReordering")
        setProp(s, kVTCompressionPropertyKey_ExpectedFrameRate, NSNumber(value: max(1, fps)), label: "ExpectedFrameRate")
        setProp(s, kVTCompressionPropertyKey_MaxKeyFrameInterval, NSNumber(value: max(1, fps * 2)), label: "MaxKeyFrameInterval")
        setProp(s, kVTCompressionPropertyKey_AverageBitRate, NSNumber(value: max(100_000, maxBitrateBps)), label: "AverageBitRate")
        setProp(s, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_Main_AutoLevel, label: "ProfileLevel")
        VTCompressionSessionPrepareToEncodeFrames(s)

        self.session = s
        self.width = w
        self.height = h
        return s
    }

    private static func extractAnnexB(from sampleBuffer: CMSampleBuffer) -> (data: Data, isKeyframe: Bool)? {
        guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return nil }
        let startCode: [UInt8] = [0x00, 0x00, 0x00, 0x01]
        var isKeyframe = true
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
           let first = attachments.first,
           let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool {
            isKeyframe = !notSync
        }

        var out = Data()
        if isKeyframe, let fmt = CMSampleBufferGetFormatDescription(sampleBuffer) {
            var count = 0
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
            for idx in 0..<count {
                var ptr: UnsafePointer<UInt8>?
                var size = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: idx, parameterSetPointerOut: &ptr, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   let p = ptr, size > 0 {
                    out.append(contentsOf: startCode)
                    out.append(p, count: size)
                }
            }
        }

        var totalLen = 0
        var dataPtr: UnsafeMutablePointer<Int8>?
        guard CMBlockBufferGetDataPointer(blockBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLen, dataPointerOut: &dataPtr) == noErr,
              let base = dataPtr else {
            return nil
        }

        var offset = 0
        while offset + 4 <= totalLen {
            var nalLenBE: UInt32 = 0
            memcpy(&nalLenBE, base.advanced(by: offset), 4)
            let nalLen = Int(UInt32(bigEndian: nalLenBE))
            offset += 4
            guard nalLen > 0 && offset + nalLen <= totalLen else { break }
            out.append(contentsOf: startCode)
            out.append(UnsafeRawPointer(base.advanced(by: offset)).assumingMemoryBound(to: UInt8.self), count: nalLen)
            offset += nalLen
        }
        return (out, isKeyframe)
    }

    func encode(_ buffer: CVPixelBuffer, pts: CMTime, header: [String: Any]) {
        let w = CVPixelBufferGetWidth(buffer)
        let h = CVPixelBufferGetHeight(buffer)
        lock.lock()
        guard let s = ensureSessionLocked(width: w, height: h) else {
            lock.unlock()
            return
        }
        var frameProps: [CFString: Any] = [:]
        if forceKey {
            frameProps[kVTEncodeFrameOptionKey_ForceKeyFrame] = kCFBooleanTrue
            forceKey = false
        }
        lock.unlock()

        let ctx = H264EncodeContext(encoder: self, header: header)
        let refCon = Unmanaged.passRetained(ctx).toOpaque()
        let status = VTCompressionSessionEncodeFrame(
            s,
            imageBuffer: buffer,
            presentationTimeStamp: pts,
            duration: .invalid,
            frameProperties: frameProps.isEmpty ? nil : (frameProps as CFDictionary),
            sourceFrameRefcon: refCon,
            infoFlagsOut: nil
        )
        if status != noErr {
            Unmanaged<H264EncodeContext>.fromOpaque(refCon).release()
            let msg = "preview: encode failed (\(status))\n"
            FileHandle.standardError.write(Data(msg.utf8))
        }
    }

    func invalidate() {
        lock.lock()
        defer { lock.unlock() }
        if let s = session {
            VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(s)
            session = nil
        }
        width = 0
        height = 0
    }

    func requestKeyframe() {
        lock.lock()
        forceKey = true
        lock.unlock()
    }

    func setFrameRate(_ fps: Int) {
        let clamped = max(1, min(fps, 120))
        lock.lock()
        self.fps = clamped
        if let s = session {
            setProp(s, kVTCompressionPropertyKey_ExpectedFrameRate, NSNumber(value: clamped), label: "ExpectedFrameRate")
            setProp(s, kVTCompressionPropertyKey_MaxKeyFrameInterval, NSNumber(value: clamped * 2), label: "MaxKeyFrameInterval")
        }
        lock.unlock()
    }

    func setMaxBitrate(_ bps: Int) {
        let clamped = max(100_000, bps)
        lock.lock()
        self.maxBitrateBps = clamped
        if let s = session {
            setProp(s, kVTCompressionPropertyKey_AverageBitRate, NSNumber(value: clamped), label: "AverageBitRate")
        }
        lock.unlock()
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
    var frameRecordSender: ((Data, FrameHeader, String) -> Bool)?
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

// MARK: - Preview Stream Registry

final class PreviewRegistry {
    static let shared = PreviewRegistry()
    let lock = NSLock()
    let framePipe = FramePipe()
    var streams: [String: PreviewStream] = [:]

    func summary() -> [[String: Any]] {
        lock.lock()
        defer { lock.unlock() }
        return streams.values.map { s in
            [
                "id": s.id,
                "pid": Int(s.pid),
                "window_id": Int(s.windowId),
                "bundle_id": s.bundleId,
                "fps": s.fps,
                "max_bitrate_bps": s.maxBitrateBps,
                "state": s.state,
                "capturing": s.capturing,
            ]
        }
    }
}

@available(macOS 12.3, *)
func screenCaptureKitAvailable() -> Bool {
    return true
}
