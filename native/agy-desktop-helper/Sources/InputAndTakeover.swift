// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Input, Held-Key Safety Controller & Takeover Tap Subsystem:
//   - HeldKeyController (dual os_unfair_lock fast-path + NSLock slow-path + watchdog/monitor timers)
//   - ActiveMouseHold / ActiveTypingShiftHold / HeldKeyEntry / HeldKeyDriftInfo
//   - PressAXState / PressAXDelta / PressBatchFailureAction / TypedKeyStep
//   - CursorActor / CursorLayout / CursorMorphKind / CursorSession
//   - Takeover event tap & Escape fallback signatures

import AppKit
import CoreGraphics
import Foundation
import os

// MARK: - Held-Key Safety Types

struct HeldKeyEntry {
    let canon: String
    let keyCode: UInt16
    let modFlag: CGEventFlags?
    let requiresShift: Bool
    var deadlineUptime: Double
}

struct HeldKeyDriftInfo {
    let ownerPid: Int32
    let ownerActorTag: String
    let actualPid: Int32?
    let actualName: String
    let actualBundleId: String
    let reason: String
}

struct HeldKeyRecordedEvent {
    let keyCode: UInt16
    let isFlagsChanged: Bool
    let isDown: Bool
    let flags: CGEventFlags
}

struct HeldKeysSnapshot {
    let entries: [HeldKeyEntry]
    let ownerPid: Int32?
    let ownerActorTag: String
    let generation: UInt64
    var holdEpoch: UInt64
}

enum HeldKeyBoundaryRelease: Equatable {
    case actor(String?)
    case none
    case all
}

struct ActiveMouseHold: Equatable {
    let token: UInt64
    let spec: DragButtonSpec
    var point: CGPoint
    let explicitFlags: CGEventFlags
    let clickState: Int64?
    let actorTag: String

    static func == (lhs: ActiveMouseHold, rhs: ActiveMouseHold) -> Bool {
        lhs.token == rhs.token &&
        lhs.point == rhs.point &&
        lhs.explicitFlags == rhs.explicitFlags &&
        lhs.clickState == rhs.clickState &&
        lhs.actorTag == rhs.actorTag &&
        lhs.spec.name == rhs.spec.name
    }
}

enum ActiveMouseDownResult: Equatable {
    case posted(UInt64)
    case notPosted
    case aborted
    case generationMismatch
}

struct ActiveTypingShiftHold: Equatable {
    let token: UInt64
    let actorTag: String
}

enum ActiveTypingShiftResult: Equatable {
    case posted(UInt64)
    case notPosted
    case aborted
}

struct PreparedKeyDown {
    let parsed: ParsedHoldKey
    let gateCombos: [String]
    let resolved: KeyResolution?
    let heldSnapshot: HeldKeysSnapshot
    let targetPid: Int32
}

struct TypedKeyStep: Equatable {
    let units: [UInt16]
    let keyCode: UInt16
    let flags: CGEventFlags
    let isMappedKey: Bool
}

// MARK: - HeldKeyController

final class HeldKeyController {
    let fastLock: UnsafeMutablePointer<os_unfair_lock_s>
    var fastModMaskRaw: UInt64 = 0
    var fastHasHeld: Bool = false
    var fastHasDriftLatch: Bool = false
    var fastHoldEpoch: UInt64 = 0
    var fastDraining: Bool = false

    let lock: NSLock = NSLock()
    var entries: [HeldKeyEntry] = []
    var currentOwnerPid: Int32?
    var currentOwnerActorTag: String = ""
    var generation: UInt64 = 0
    var holdEpoch: UInt64 = 0
    var closed: Bool = false

    var activeMouse: ActiveMouseHold?
    var nextMouseToken: UInt64 = 1
    var activeTypingShift: ActiveTypingShiftHold?
    var nextTypingShiftToken: UInt64 = 1

    var watchdogToken: UInt64 = 0
    var watchdogTimer: DispatchSourceTimer?
    var monitorTimer: DispatchSourceTimer?

    var driftLatch: HeldKeyDriftInfo?
    var lastReleaseReasonValue: String = ""
    var lastMouseReleaseReasonValue: String = ""
    var lastTypingShiftReleaseReasonValue: String = ""

    let postQ: DispatchQueue
    let postQKey: DispatchSpecificKey<Bool>
    let monitorQ: DispatchQueue?
    let maxHoldMs: Int
    let postEvent: (HeldKeyRecordedEvent, Bool) -> Bool
    let postMouseUp: (ActiveMouseHold, CGEventFlags, Bool) -> Bool
    let isAbortedFn: () -> Bool
    let isScreenLockedFn: () -> Bool
    let onMonitorTick: ((HeldKeyController) -> Void)?
    let shouldLog: Bool

    init(
        label: String,
        maxHoldMs: Int,
        shouldLog: Bool,
        isAbortedFn: @escaping () -> Bool,
        isScreenLockedFn: @escaping () -> Bool,
        onMonitorTick: ((HeldKeyController) -> Void)?,
        postMouseUp: @escaping (ActiveMouseHold, CGEventFlags, Bool) -> Bool,
        postEvent: @escaping (HeldKeyRecordedEvent, Bool) -> Bool
    ) {
        self.fastLock = UnsafeMutablePointer<os_unfair_lock_s>.allocate(capacity: 1)
        self.fastLock.initialize(to: os_unfair_lock_s())
        self.postQ = DispatchQueue(label: label)
        self.postQKey = DispatchSpecificKey<Bool>()
        self.postQ.setSpecific(key: self.postQKey, value: true)
        self.monitorQ = onMonitorTick == nil ? nil : DispatchQueue(label: "\(label).monitor")
        self.maxHoldMs = maxHoldMs
        self.postEvent = postEvent
        self.postMouseUp = postMouseUp
        self.isAbortedFn = isAbortedFn
        self.isScreenLockedFn = isScreenLockedFn
        self.onMonitorTick = onMonitorTick
        self.shouldLog = shouldLog
    }

    deinit {
        fastLock.deinitialize(count: 1)
        fastLock.deallocate()
    }

    func beginActiveMouseDown(
        spec: DragButtonSpec,
        at point: CGPoint,
        explicitFlags: CGEventFlags,
        clickState: Int64?,
        actorTag: String,
        expectedHeldGeneration: UInt64?,
        postDown: (CGEventFlags) -> Bool
    ) -> ActiveMouseDownResult {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.beginActiveMouseDown")
    }

    func beginActiveTypingShift(actorTag: String) -> ActiveTypingShiftResult {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.beginActiveTypingShift")
    }

    func clearDriftLatch(actorTag: String?) {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.clearDriftLatch")
    }

    func closeForShutdown() -> CGEventFlags {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.closeForShutdown")
    }

    func consumeDriftLatch(actorTag: String?) -> HeldKeyDriftInfo? {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.consumeDriftLatch")
    }

    func endActiveMouseDown(token: UInt64, at point: CGPoint?, stampInjectEnd: Bool) -> Bool {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.endActiveMouseDown")
    }

    func endActiveTypingShift(token: UInt64) -> Bool {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.endActiveTypingShift")
    }

    func fenceDrain() {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.fenceDrain")
    }

    func hasDriftLatchFast() -> Bool {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.hasDriftLatchFast")
    }

    func hasHeldFast() -> Bool {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.hasHeldFast")
    }

    func holdEpochFast() -> UInt64 {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.holdEpochFast")
    }

    func isActiveMouse(token: UInt64) -> Bool {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.isActiveMouse")
    }

    func isActiveTypingShift(token: UInt64) -> Bool {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.isActiveTypingShift")
    }

    func isDrainingFast() -> Bool {
        fatalError("Unreconstructed binary implementation: main.HeldKeyController.isDrainingFast")
    }
}

// MARK: - Press Observation Types

struct PressAXState {
    let selfSig: String
    let childSigs: [String]
    let childrenComplete: Bool
    let parentSig: String?
    let siblingSigs: [String]
    let siblingsComplete: Bool
    let containerSig: String?
    let focusSig: String?
    let windowSig: String?
    let windowIds: Set<UInt32>
    let partialReadFailed: Bool
}

enum PressAXDelta: Equatable {
    case changed
    case unchanged
    case unreadable
}

enum PressBatchFailureAction: Equatable {
    case resolved(sig: String, transientErr: Bool)
    case retrySingle
    case fetchNames
}

// MARK: - Cursor Model Types

struct CursorActor {
    let id: String
    let label: String
    let colorIndex: Int?
}

struct CursorLayout {
    let frame: CGRect
    let tip: CGPoint
    let morphCenter: CGPoint
    let pill: CGRect
    let flipped: Bool
}

enum CursorMorphKind: Equatable {
    case arrow
    case typing
    case thinking
    case scroll
}

enum CursorOccluderOwnerKind: Equatable {
    case normal
    case unowned
    case recorder
    case systemOverlay
}

struct CursorSession {
    let token: String
    let actorTag: String
    var lastOp: Double
}

// MARK: - Takeover Tap & Escape Fallback Signatures

func disarmTakeoverImmediate() {
    fatalError("Unreconstructed binary implementation: main.disarmTakeoverImmediate()")
}

func ensureTakeoverEscFallbackIfNeeded() {
    fatalError("Unreconstructed binary implementation: main.ensureTakeoverEscFallbackIfNeeded()")
}

func ensureTakeoverMonitor() -> Bool {
    fatalError("Unreconstructed binary implementation: main.ensureTakeoverMonitor()")
}

func escTakeoverAction(
    armed: Bool,
    frontLocked: Bool,
    targetsHub: Bool,
    missionControlActive: Bool
) -> String {
    fatalError("Unreconstructed binary implementation: main.escTakeoverAction")
}

func appLockClearForTakeover() {
    fatalError("Unreconstructed binary implementation: main.appLockClearForTakeover()")
}

func appLockSyncTakeoverNeedOnMain(appliedGen: UInt64) {
    fatalError("Unreconstructed binary implementation: main.appLockSyncTakeoverNeedOnMain")
}

func appLockTakeOver(_ spec: AppLockSpec, reason: String) {
    fatalError("Unreconstructed binary implementation: main.appLockTakeOver")
}

func appLockTakeOverActors(actorIds: [String], bundleId: String, reason: String) {
    fatalError("Unreconstructed binary implementation: main.appLockTakeOverActors")
}

func appLockTakeOverFront(reason: String) {
    fatalError("Unreconstructed binary implementation: main.appLockTakeOverFront")
}
