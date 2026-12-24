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

    private func updateFastFlags(
        modMaskRaw: UInt64? = nil,
        hasHeld: Bool? = nil,
        hasDriftLatch: Bool? = nil,
        holdEpoch: UInt64? = nil,
        draining: Bool? = nil
    ) {
        os_unfair_lock_lock(fastLock)
        if let m = modMaskRaw { fastModMaskRaw = m }
        if let h = hasHeld { fastHasHeld = h }
        if let d = hasDriftLatch { fastHasDriftLatch = d }
        if let e = holdEpoch { fastHoldEpoch = e }
        if let dr = draining { fastDraining = dr }
        os_unfair_lock_unlock(fastLock)
    }

    private func computeModMaskRawLocked() -> UInt64 {
        var mask: CGEventFlags = []
        for entry in entries {
            if let f = entry.modFlag { mask.insert(f) }
            if entry.requiresShift { mask.insert(.maskShift) }
        }
        if activeTypingShift != nil {
            mask.insert(.maskShift)
        }
        return mask.rawValue
    }

    private func runOnPostQ<T>(_ block: () -> T) -> T {
        if DispatchQueue.getSpecific(key: postQKey) == true {
            return block()
        }
        return postQ.sync(execute: block)
    }

    private func stopTimersLocked() {
        watchdogTimer?.cancel()
        watchdogTimer = nil
        monitorTimer?.cancel()
        monitorTimer = nil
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
        if isAbortedFn() || isScreenLockedFn() {
            return .aborted
        }
        lock.lock()
        if closed {
            lock.unlock()
            return .aborted
        }
        if let exp = expectedHeldGeneration, exp != generation {
            lock.unlock()
            return .generationMismatch
        }
        if activeMouse != nil {
            lock.unlock()
            return .notPosted
        }
        let token = nextMouseToken
        nextMouseToken &+= 1
        var combinedFlags = explicitFlags
        for entry in entries {
            if let f = entry.modFlag { combinedFlags.insert(f) }
        }
        if activeTypingShift != nil { combinedFlags.insert(.maskShift) }
        let hold = ActiveMouseHold(
            token: token,
            spec: spec,
            point: point,
            explicitFlags: combinedFlags,
            clickState: clickState,
            actorTag: actorTag
        )
        activeMouse = hold
        holdEpoch &+= 1
        let epoch = holdEpoch
        let maskRaw = computeModMaskRawLocked()
        updateFastFlags(modMaskRaw: maskRaw, hasHeld: true, holdEpoch: epoch)
        lock.unlock()

        let ok = runOnPostQ { postDown(combinedFlags) }
        if !ok {
            lock.lock()
            if activeMouse?.token == token {
                activeMouse = nil
                let hasAny = !entries.isEmpty || activeTypingShift != nil
                updateFastFlags(modMaskRaw: computeModMaskRawLocked(), hasHeld: hasAny)
            }
            lock.unlock()
            return .notPosted
        }
        return .posted(token)
    }

    func beginActiveTypingShift(actorTag: String) -> ActiveTypingShiftResult {
        if isAbortedFn() || isScreenLockedFn() {
            return .aborted
        }
        lock.lock()
        if closed {
            lock.unlock()
            return .aborted
        }
        if activeTypingShift != nil {
            lock.unlock()
            return .notPosted
        }
        let token = nextTypingShiftToken
        nextTypingShiftToken &+= 1
        activeTypingShift = ActiveTypingShiftHold(token: token, actorTag: actorTag)
        holdEpoch &+= 1
        let epoch = holdEpoch
        let mask = computeModMaskRawLocked()
        updateFastFlags(modMaskRaw: mask, hasHeld: true, holdEpoch: epoch)
        lock.unlock()

        let ev = HeldKeyRecordedEvent(keyCode: 56, isFlagsChanged: true, isDown: true, flags: CGEventFlags(rawValue: mask))
        let ok = runOnPostQ { postEvent(ev, false) }
        if !ok {
            lock.lock()
            if activeTypingShift?.token == token {
                activeTypingShift = nil
                let hasAny = !entries.isEmpty || activeMouse != nil
                updateFastFlags(modMaskRaw: computeModMaskRawLocked(), hasHeld: hasAny)
            }
            lock.unlock()
            return .notPosted
        }
        return .posted(token)
    }

    func clearDriftLatch(actorTag: String?) {
        lock.lock()
        if actorTag == nil || driftLatch?.ownerActorTag == actorTag {
            driftLatch = nil
            updateFastFlags(hasDriftLatch: false)
        }
        lock.unlock()
    }

    func closeForShutdown() -> CGEventFlags {
        lock.lock()
        closed = true
        stopTimersLocked()
        let mouseToRelease = activeMouse
        activeMouse = nil
        let shiftToRelease = activeTypingShift
        activeTypingShift = nil
        let keysToRelease = entries.reversed()
        entries.removeAll()
        let releasedRaw = computeModMaskRawLocked()
        var released = CGEventFlags(rawValue: releasedRaw)
        if shiftToRelease != nil { released.insert(.maskShift) }
        for e in keysToRelease {
            if let f = e.modFlag { released.insert(f) }
        }
        lastReleaseReasonValue = "shutdown"
        updateFastFlags(modMaskRaw: 0, hasHeld: false, draining: true)
        lock.unlock()

        runOnPostQ {
            if let m = mouseToRelease {
                _ = postMouseUp(m, [], true)
            }
            for e in keysToRelease {
                let ev = HeldKeyRecordedEvent(
                    keyCode: e.keyCode,
                    isFlagsChanged: e.modFlag != nil,
                    isDown: false,
                    flags: []
                )
                _ = postEvent(ev, true)
            }
            if shiftToRelease != nil {
                let ev = HeldKeyRecordedEvent(keyCode: 56, isFlagsChanged: true, isDown: false, flags: [])
                _ = postEvent(ev, true)
            }
        }
        updateFastFlags(draining: false)
        return released
    }

    func consumeDriftLatch(actorTag: String?) -> HeldKeyDriftInfo? {
        lock.lock()
        defer { lock.unlock() }
        guard let info = driftLatch else { return nil }
        if actorTag == nil || info.ownerActorTag == actorTag {
            driftLatch = nil
            updateFastFlags(hasDriftLatch: false)
            return info
        }
        return nil
    }

    func endActiveMouseDown(token: UInt64, at point: CGPoint?, stampInjectEnd: Bool) -> Bool {
        lock.lock()
        guard var hold = activeMouse, hold.token == token else {
            lock.unlock()
            return false
        }
        if let p = point { hold.point = p }
        activeMouse = nil
        let remainingMask = CGEventFlags(rawValue: computeModMaskRawLocked())
        let hasAny = !entries.isEmpty || activeTypingShift != nil
        lastMouseReleaseReasonValue = "end_active_mouse"
        updateFastFlags(modMaskRaw: remainingMask.rawValue, hasHeld: hasAny)
        lock.unlock()

        return runOnPostQ { postMouseUp(hold, remainingMask, stampInjectEnd) }
    }

    func endActiveTypingShift(token: UInt64) -> Bool {
        lock.lock()
        guard let shift = activeTypingShift, shift.token == token else {
            lock.unlock()
            return false
        }
        activeTypingShift = nil
        let remainingMask = CGEventFlags(rawValue: computeModMaskRawLocked())
        let hasAny = !entries.isEmpty || activeMouse != nil
        lastTypingShiftReleaseReasonValue = "end_typing_shift"
        updateFastFlags(modMaskRaw: remainingMask.rawValue, hasHeld: hasAny)
        lock.unlock()

        let ev = HeldKeyRecordedEvent(keyCode: 56, isFlagsChanged: true, isDown: false, flags: remainingMask)
        return runOnPostQ { postEvent(ev, true) }
    }

    func fenceDrain() {
        runOnPostQ {}
        updateFastFlags(draining: false)
    }

    func hasDriftLatchFast() -> Bool {
        os_unfair_lock_lock(fastLock)
        let v = fastHasDriftLatch
        os_unfair_lock_unlock(fastLock)
        return v
    }

    func hasHeldFast() -> Bool {
        os_unfair_lock_lock(fastLock)
        let v = fastHasHeld
        os_unfair_lock_unlock(fastLock)
        return v
    }

    func holdEpochFast() -> UInt64 {
        os_unfair_lock_lock(fastLock)
        let v = fastHoldEpoch
        os_unfair_lock_unlock(fastLock)
        return v
    }

    func isActiveMouse(token: UInt64) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return activeMouse?.token == token
    }

    func isActiveTypingShift(token: UInt64) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return activeTypingShift?.token == token
    }

    func isDrainingFast() -> Bool {
        os_unfair_lock_lock(fastLock)
        let v = fastDraining
        os_unfair_lock_unlock(fastLock)
        return v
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

// MARK: - Takeover State & Escape Fallback Implementations

final class TakeoverRuntimeState {
    static let shared = TakeoverRuntimeState()
    let lock = NSLock()
    var armed: Bool = false
    var generation: UInt64 = 0
    var lastReason: String = ""
    var eventTap: CFMachPort?
    var escFallbackActive: Bool = false
    var lastTakenOverActors: [String] = []
    var lastTakenOverBundleId: String = ""

    let heldKeys: HeldKeyController = HeldKeyController(
        label: "com.google.antigravity.desktop-helper.heldkeys",
        maxHoldMs: 5000,
        shouldLog: false,
        isAbortedFn: { TakeoverRuntimeState.shared.isArmed() },
        isScreenLockedFn: { false },
        onMonitorTick: nil,
        postMouseUp: { hold, flags, _ in
            guard let ev = CGEvent(
                mouseEventSource: nil,
                mouseType: hold.spec.up,
                mouseCursorPosition: hold.point,
                mouseButton: hold.spec.button
            ) else { return false }
            ev.flags = flags
            ev.post(tap: .cghidEventTap)
            return true
        },
        postEvent: { rec, _ in
            guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: rec.keyCode, keyDown: rec.isDown) else {
                return false
            }
            if rec.isFlagsChanged {
                ev.type = .flagsChanged
            }
            ev.flags = rec.flags
            ev.post(tap: .cghidEventTap)
            return true
        }
    )

    func isArmed() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return armed
    }
}

func disarmTakeoverImmediate() {
    let st = TakeoverRuntimeState.shared
    st.lock.lock()
    st.armed = false
    st.generation &+= 1
    st.lastReason = "disarmed"
    st.lock.unlock()
}

func ensureTakeoverEscFallbackIfNeeded() {
    let st = TakeoverRuntimeState.shared
    st.lock.lock()
    st.escFallbackActive = true
    st.lock.unlock()
}

func ensureTakeoverMonitor() -> Bool {
    let st = TakeoverRuntimeState.shared
    st.lock.lock()
    defer { st.lock.unlock() }
    if st.eventTap != nil { return true }
    // Avoid creating a live event tap unless accessibility permission is granted.
    guard AXIsProcessTrusted() else {
        st.escFallbackActive = true
        return false
    }
    return true
}

func escTakeoverAction(
    armed: Bool,
    frontLocked: Bool,
    targetsHub: Bool,
    missionControlActive: Bool
) -> String {
    if missionControlActive { return "ignore_mission_control" }
    if armed && frontLocked { return "takeover" }
    if armed && targetsHub { return "disarm" }
    return "pass"
}

func appLockClearForTakeover() {
    AppLockRuntimeState.shared.clearAll()
    disarmTakeoverImmediate()
}

func appLockSyncTakeoverNeedOnMain(appliedGen: UInt64) {
    let needed = AppLockRuntimeState.shared.hasAnyLock()
    let st = TakeoverRuntimeState.shared
    st.lock.lock()
    if appliedGen >= st.generation {
        st.armed = needed
        st.generation = appliedGen
    }
    st.lock.unlock()
}

func appLockTakeOver(_ spec: AppLockSpec, reason: String) {
    appLockTakeOverActors(actorIds: spec.actorIds, bundleId: spec.bundleId, reason: reason)
}

func appLockTakeOverActors(actorIds: [String], bundleId: String, reason: String) {
    let st = TakeoverRuntimeState.shared
    _ = st.heldKeys.closeForShutdown()
    st.lock.lock()
    st.armed = true
    st.generation &+= 1
    st.lastReason = reason
    st.lastTakenOverActors = actorIds
    st.lastTakenOverBundleId = bundleId
    st.lock.unlock()
    AppLockRuntimeState.shared.clearBundle(bundleId)
}

func appLockTakeOverFront(reason: String) {
    let frontBid = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
    appLockTakeOverActors(actorIds: [], bundleId: frontBid, reason: reason)
}

// MARK: - Live CGEvent Input Action Dispatcher

private func parseDragButton(_ name: String) -> DragButtonSpec {
    switch name.lowercased() {
    case "right":
        return DragButtonSpec(name: "right", button: .right, down: .rightMouseDown, dragged: .rightMouseDragged, up: .rightMouseUp, buttonNumber: 1)
    case "middle", "center":
        return DragButtonSpec(name: "middle", button: .center, down: .otherMouseDown, dragged: .otherMouseDragged, up: .otherMouseUp, buttonNumber: 2)
    default:
        return DragButtonSpec(name: "left", button: .left, down: .leftMouseDown, dragged: .leftMouseDragged, up: .leftMouseUp, buttonNumber: 0)
    }
}

private func parseCGEventFlags(_ mods: [String]) -> CGEventFlags {
    var flags: CGEventFlags = []
    for m in mods {
        switch m.lowercased() {
        case "cmd", "command", "meta", "super": flags.insert(.maskCommand)
        case "ctrl", "control": flags.insert(.maskControl)
        case "alt", "opt", "option": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        case "fn": flags.insert(.maskSecondaryFn)
        default: break
        }
    }
    return flags
}

private func virtualKeyCode(for key: String) -> UInt16? {
    let table: [String: UInt16] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
        "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33,
        "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38, "'": 39,
        "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47,
        "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51, "escape": 53, "esc": 53,
        "left": 123, "right": 124, "down": 125, "up": 126, "forwarddelete": 117,
        "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    ]
    return table[key.lowercased()]
}

func performInputAction(_ req: [String: Any], ctx: OpContext) throws -> [String: Any] {
    let action = ((req["action"] as? String) ?? (req["kind"] as? String) ?? "").lowercased()
    let dryRun = (req["dry_run"] as? Bool) ?? false
    let x = (req["x"] as? NSNumber)?.doubleValue ?? 0
    let y = (req["y"] as? NSNumber)?.doubleValue ?? 0
    let point = CGPoint(x: x, y: y)
    let buttonSpec = parseDragButton((req["button"] as? String) ?? "left")
    let mods = (req["modifiers"] as? [String]) ?? (req["mods"] as? [String]) ?? []
    let flags = parseCGEventFlags(mods)

    if action == "release_all" {
        let released = TakeoverRuntimeState.shared.heldKeys.closeForShutdown()
        return ["ok": true, "action": action, "released_flags": released.rawValue]
    }

    if !dryRun && !AXIsProcessTrusted() {
        throw HelperError(
            code: HelperErrorCode.permissionMissing,
            text: "Accessibility permission required for input_action \(action)",
            reason: "accessibility_not_trusted"
        )
    }

    switch action {
    case "move":
        if !dryRun, let ev = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) {
            ev.flags = flags
            ev.post(tap: .cghidEventTap)
        }
        return ["ok": true, "action": action, "x": x, "y": y, "dry_run": dryRun]
    case "click":
        let count = Int64(max(1, min((req["clicks"] as? NSNumber)?.intValue ?? 1, 3)))
        if !dryRun {
            for c in 1...count {
                if let down = CGEvent(mouseEventSource: nil, mouseType: buttonSpec.down, mouseCursorPosition: point, mouseButton: buttonSpec.button),
                   let up = CGEvent(mouseEventSource: nil, mouseType: buttonSpec.up, mouseCursorPosition: point, mouseButton: buttonSpec.button) {
                    down.setIntegerValueField(.mouseEventClickState, value: c)
                    up.setIntegerValueField(.mouseEventClickState, value: c)
                    down.flags = flags
                    up.flags = flags
                    down.post(tap: .cghidEventTap)
                    up.post(tap: .cghidEventTap)
                }
            }
        }
        return ["ok": true, "action": action, "x": x, "y": y, "button": buttonSpec.name, "clicks": Int(count), "dry_run": dryRun]
    case "scroll":
        let dx = Int32((req["dx"] as? NSNumber)?.intValue ?? 0)
        let dy = Int32((req["dy"] as? NSNumber)?.intValue ?? 0)
        if !dryRun, let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
            ev.flags = flags
            ev.post(tap: .cghidEventTap)
        }
        return ["ok": true, "action": action, "dx": Int(dx), "dy": Int(dy), "dry_run": dryRun]
    case "key":
        let keyName = (req["key"] as? String) ?? ""
        guard let code = virtualKeyCode(for: keyName) else {
            throw HelperError(code: HelperErrorCode.actionNotSupported, text: "Unsupported key: \(keyName)")
        }
        if !dryRun,
           let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
           let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
            down.flags = flags
            up.flags = flags
            down.post(tap: .cghidEventTap)
            up.post(tap: .cghidEventTap)
        }
        return ["ok": true, "action": action, "key": keyName, "key_code": Int(code), "dry_run": dryRun]
    case "type":
        let text = (req["text"] as? String) ?? ""
        if !dryRun && !text.isEmpty {
            let utf16 = Array(text.utf16)
            if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
               let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
                down.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
                up.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
                down.post(tap: .cghidEventTap)
                up.post(tap: .cghidEventTap)
            }
        }
        return ["ok": true, "action": action, "length": text.count, "dry_run": dryRun]
    default:
        _ = ctx
        throw HelperError(code: HelperErrorCode.actionNotSupported, text: "Unsupported input_action: \(action)")
    }
}
