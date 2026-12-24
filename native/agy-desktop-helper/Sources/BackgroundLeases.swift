// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Background Input, Z-Order Protection & Focus Lease Subsystem:
//   - BgZOrderState / BgZOrderViolation / BgLayer0Win / BgScene / BgZ
//   - BgKeyWindowLease / BgKeyLeaseDecision
//   - BgPopoverFocusLease / BgPopoverLeaseAction
//   - BgOp / BgWindowSessionState / BgSideEffectState / BgPreTuckEffectBox
//   - BgSameAppOverlayFacts / BgTargetIdentity / BgTargetCrop / BgAXWindowSubtreeHit

import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

// MARK: - Z-Order Snapshot & Restoration State

struct BgZ: Equatable {
    let id: UInt32
    let pid: Int32
}

struct BgScene: Equatable {
    let frontPid: Int32
    let order: [BgZ]
}

struct BgLayer0Win: Equatable {
    let id: UInt32
    let pid: Int32
    let bounds: CGRect
}

struct BgZOrderViolation: Equatable {
    let reason: String
    let targetWinId: UInt32
    let activeFrontPid: Int32
    let activeFrontWindowId: UInt32
    let windowsToRaise: [BgLayer0Win]
}

final class BgPreTuckEffectBox {
    let lock: NSLock = NSLock()
    var code: String?
    var remediatedFlag: Bool = false
    var fromPrimeOnlyFlag: Bool = false
    var latestRaisedAt: Double = 0
    var maxRemediatedSec: Double = 0
}

struct BgSideEffectState {
    let before: BgScene
    let startedAt: Date
    let actedBefore: Int
    let unexplainedBefore: Int
    let consentedBefore: Int
    var secondaryPid: Int32
    var secondaryActedBefore: Int
    var secondaryUnexplainedBefore: Int
    var secondaryConsentedBefore: Int
    let preTuck: BgPreTuckEffectBox
}

final class BgZOrderState {
    var targetPid: Int32
    let bundleId: String
    let actorTag: String
    let startedAt: Date
    let consentedBefore: Int
    let fgSessionGenAtStart: UInt64
    var beforeFrontPid: Int32
    var beforeFrontWindowId: UInt32
    var beforeWindows: [BgLayer0Win]
    var sideEffectState: BgSideEffectState?
    var boundOpEpoch: UInt64?

    init(
        targetPid: Int32,
        bundleId: String,
        actorTag: String,
        startedAt: Date,
        consentedBefore: Int,
        fgSessionGenAtStart: UInt64,
        beforeFrontPid: Int32,
        beforeFrontWindowId: UInt32,
        beforeWindows: [BgLayer0Win]
    ) {
        self.targetPid = targetPid
        self.bundleId = bundleId
        self.actorTag = actorTag
        self.startedAt = startedAt
        self.consentedBefore = consentedBefore
        self.fgSessionGenAtStart = fgSessionGenAtStart
        self.beforeFrontPid = beforeFrontPid
        self.beforeFrontWindowId = beforeFrontWindowId
        self.beforeWindows = beforeWindows
        self.sideEffectState = nil
        self.boundOpEpoch = nil
    }
}

// MARK: - Key Window & Popover Focus Leases

enum BgKeyLeaseDecision: Hashable, Equatable {
    case none
    case reuseHeldFocus
    case upgradeWithPrime
    case releaseAndDefocus
    case dropWithoutDefocus
}

struct BgKeyWindowLease: Equatable {
    let id: UInt64
    let actorTag: String
    let pid: Int32
    let windowID: UInt32
    var isPrimed: Bool
    var expiresAt: Date
    var acquiredOnScreen: Bool
}

enum BgPopoverLeaseAction: Hashable, Equatable {
    case none
    case keepHeld
    case reuseHeldFocus
    case releaseAndDefocus
    case dropWithoutDefocus
}

struct BgPopoverFocusLease: Equatable {
    let id: UInt64
    let actorTag: String
    let pid: Int32
    let windowID: UInt32
    let childWindowIDs: Set<UInt32>
    let expiresAt: Date
}

// MARK: - Background Operation & Geometry Models

struct BgAncestor: Equatable {
    let frame: CGRect?
    let appWindow: Bool
    let role: String
    let subrole: String
    var windowId: UInt32
}

struct BgSibling {
    let role: String
    let subrole: String
    let frame: CGRect?
}

struct BgWin {
    let id: UInt32
    let pid: Int32
    let bounds: CGRect
    let alpha: Double
    let passThrough: Bool
    let layer: Int
}

struct BgAXWindowSubtreeHit {
    let element: AXUIElement?
    let crossPid: Int32
    let crossElement: AXUIElement?
    let crossCoversStart: Bool
    let hasMultipleCrossPids: Bool
    let hasSecureAtPoint: Bool
    let truncated: Bool
}

enum BgElementEnabledState: Hashable, Equatable {
    case enabled
    case disabled
    case invalidElement
}

enum BgExactOwnerWindowID: Equatable {
    case matched(UInt32)
    case unavailable
    case mismatch
}

enum BgFocusMode: Hashable, Equatable {
    case none
    case keyOnly
    case primedWindowFocus
}

enum BgFocusSecureDecision: Int, Hashable, Equatable {
    case proceed
    case skipFocus
    case refuseSecureField
}

struct BgHostedCanvasCandidate: Equatable {
    let id: UInt32
    let pid: Int32
    let bundleId: String
    let layer: Int
    let alpha: Double
    let bounds: CGRect
    let verifiedPlatform: Bool
}

struct BgHostedCanvasMatch: Equatable {
    let id: UInt32
    let pid: Int32
    let bundleId: String
    let bounds: CGRect
}

enum BgKeyTranslateResult: Equatable {
    case char(String)
    case deadKey
    case nonPrintable
    case unavailable
}

struct BgModifierTransition: Equatable {
    let keyCode: UInt16
    let flags: CGEventFlags
    let isDown: Bool
}

enum BgPointerTapDisposition: Equatable {
    case pass
    case dropMouseMoved
    case passAndYield
}

enum BgPressPath: Equatable {
    case ax
    case axFallback
    case bgClick
    case unsupported
}

struct BgSameAppOverlayFacts {
    let coverId: UInt32
    let targetId: UInt32
    let coverBounds: CGRect
    let targetBounds: CGRect
    let coverLayer: Int
    let coverName: String
    let focusedWindowId: UInt32
    let inAXWindows: Bool
    let axRole: String
    let axSubrole: String
    let axTitle: String
    let axModal: Bool
    let axMain: Bool
    let axFocused: Bool
    let hasWindowOrDialogButtons: Bool
    let hasDefaultOrCancelButton: Bool
    let hasInteractiveOrForeignContent: Bool
    let containsFocusedElement: Bool
    let hasOpenMenuAtCover: Bool
    let isInlineCompletionPopup: Bool
    let isTinyIndicator: Bool
}

enum BgSecureFieldScanResult: Equatable {
    case none
    case found
    case truncated
}

struct BgSecureInputCachedBundle {
    let bundleId: String?
    let displayName: String?
    var skippedNonPromptFree: Bool
}

enum BgSecureScanResult: Equatable {
    case clear
    case secureField
    case unverifiedBudget
}

struct BgSelectApprovedCandidate {
    let el: AXUIElement
    let ruleId: String?
}

enum BgSetValueFallbackFailure: Equatable {
    case valueNotApplied
    case writeUnsupported
}

struct BgTargetCrop {
    let windowId: UInt32
    let pid: Int32
    let filter: SCContentFilter
    let before: CGImage
    let windowFrame: CGRect
    let targetFrame: CGRect
    let localRect: CGRect
}

struct BgTargetIdentity {
    let pid: Int32
    let role: String
    let subrole: String
    let identifier: String
    let label: String
    let isSecure: Bool
    let isRecyclableRowOrCell: Bool
}

struct BgTrackedCursor {
    let pid: Int32
    let global: CGPoint
    let local: CGPoint
}

enum BgTypeFallbackPostVerdict: Equatable {
    case applied
    case unverified
    case notApplied
}

enum BgTypeStep: Equatable {
    case text([UInt16])
    case returnKey
    case tabKey
}

enum BgViewportTargetCheck: Equatable {
    case inViewport(windowId: UInt32, windowBounds: CGRect, viewportRect: CGRect)
    case offViewport(windowId: UInt32, windowBounds: CGRect, viewportRect: CGRect)
    case notStandardOrUnidentified(reason: String)
}

final class BgOp {
    let pid: Int32
    let hostPid: Int32
    let windowID: UInt32
    let ctx: OpContext
    let allowFrontmostCheck: () -> Bool
    let maxEvents: Int
    var posted: Int = 0
    var focusSent: Bool = false
    var didPrimeWindow: Bool = false
    var didYieldToUser: Bool = false
    var didYieldBeforeMouseDown: Bool = false
    var focusSkippedFrontmost: Bool = false
    var psn: ProcessSerialNumber = ProcessSerialNumber()
    let source: CGEventSource?
    var recheck: (() throws -> Void)?
    var typeChunksSent: Int = 0

    init(
        pid: Int32,
        hostPid: Int32,
        windowID: UInt32,
        ctx: OpContext,
        allowFrontmostCheck: @escaping () -> Bool,
        maxEvents: Int,
        source: CGEventSource?
    ) {
        self.pid = pid
        self.hostPid = hostPid
        self.windowID = windowID
        self.ctx = ctx
        self.allowFrontmostCheck = allowFrontmostCheck
        self.maxEvents = maxEvents
        self.source = source
    }
}

final class BgWindowSessionState {
    let maxEntries: Int
    let lock: NSLock = NSLock()
    var primedWindowPID: [UInt32: Int32] = [:]
    var primedOrder: [UInt32] = []
    var lastCursor: [UInt32: BgTrackedCursor] = [:]
    var cursorOrder: [UInt32] = []
    var lastWindowForPID: [Int32: UInt32] = [:]
    var pidOrder: [Int32] = []

    init(maxEntries: Int) {
        self.maxEntries = maxEntries
    }
}

// MARK: - Background Lease Store & Function Implementations

final class BgLeaseStore {
    static let shared = BgLeaseStore()
    let lock = NSLock()
    var nextId: UInt64 = 1
    var keyLeases: [String: BgKeyWindowLease] = [:]
    var popoverLeases: [String: BgPopoverFocusLease] = [:]

    func key(_ actorTag: String, _ pid: Int32, _ windowID: UInt32) -> String {
        "\(actorTag)|\(pid)|\(windowID)"
    }
}

func bgAcquireKeyWindowLease(
    actorTag: String,
    pid: Int32,
    windowID: UInt32,
    isPrimed: Bool,
    ttl: Double,
    suppressCheck: ((Int32, UInt32) -> Bool)?
) -> Bool {
    if let suppress = suppressCheck, suppress(pid, windowID) {
        return false
    }
    let store = BgLeaseStore.shared
    store.lock.lock()
    defer { store.lock.unlock() }
    let now = Date()
    let k = store.key(actorTag, pid, windowID)
    store.keyLeases = store.keyLeases.filter { $0.value.expiresAt > now }
    let leaseId = store.nextId
    store.nextId += 1
    store.keyLeases[k] = BgKeyWindowLease(
        id: leaseId,
        actorTag: actorTag,
        pid: pid,
        windowID: windowID,
        isPrimed: isPrimed,
        expiresAt: now.addingTimeInterval(max(0.1, ttl)),
        acquiredOnScreen: true
    )
    return true
}

func bgAcquireKeyWindowLeaseOrDefocus(
    actorTag: String,
    pid: Int32,
    windowID: UInt32,
    isPrimed: Bool,
    defocusWindowID: UInt32?,
    ttl: Double
) -> Bool {
    if let defocus = defocusWindowID, defocus != windowID {
        bgDropKeyWindowLeasesForWindow(defocus)
    }
    return bgAcquireKeyWindowLease(
        actorTag: actorTag,
        pid: pid,
        windowID: windowID,
        isPrimed: isPrimed,
        ttl: ttl,
        suppressCheck: nil
    )
}

func bgAcquirePopoverFocusLease(
    actorTag: String,
    pid: Int32,
    windowID: UInt32,
    childWindowIDs: Set<UInt32>,
    ttl: Double,
    suppressCheck: ((Int32, UInt32) -> Bool)?
) -> Bool {
    if let suppress = suppressCheck, suppress(pid, windowID) {
        return false
    }
    let store = BgLeaseStore.shared
    store.lock.lock()
    defer { store.lock.unlock() }
    let now = Date()
    let k = store.key(actorTag, pid, windowID)
    store.popoverLeases = store.popoverLeases.filter { $0.value.expiresAt > now }
    let leaseId = store.nextId
    store.nextId += 1
    store.popoverLeases[k] = BgPopoverFocusLease(
        id: leaseId,
        actorTag: actorTag,
        pid: pid,
        windowID: windowID,
        childWindowIDs: childWindowIDs,
        expiresAt: now.addingTimeInterval(max(0.1, ttl))
    )
    return true
}

func bgDropKeyWindowLeasesForWindow(_ windowID: UInt32) {
    let store = BgLeaseStore.shared
    store.lock.lock()
    defer { store.lock.unlock() }
    store.keyLeases = store.keyLeases.filter { $0.value.windowID != windowID }
}

func bgEvaluateKeyWindowLease(
    _ lease: BgKeyWindowLease,
    now: Date,
    frontPid: Int32?,
    windowStillLive: Bool,
    targetPid: Int32,
    targetWindowID: UInt32,
    needsPrime: Bool,
    forceDefocus: Bool,
    preserveParentForChild: Bool,
    liveWindowIsKey: Bool
) -> BgKeyLeaseDecision {
    if forceDefocus {
        return windowStillLive ? .releaseAndDefocus : .dropWithoutDefocus
    }
    if lease.expiresAt <= now || !windowStillLive {
        return windowStillLive ? .releaseAndDefocus : .dropWithoutDefocus
    }
    if frontPid == lease.pid {
        return .dropWithoutDefocus
    }
    if lease.pid == targetPid && lease.windowID == targetWindowID {
        if needsPrime && !lease.isPrimed {
            return .upgradeWithPrime
        }
        return liveWindowIsKey ? .reuseHeldFocus : .upgradeWithPrime
    }
    if preserveParentForChild && lease.pid == targetPid {
        return .reuseHeldFocus
    }
    return .releaseAndDefocus
}

func bgEvaluatePopoverFocusLease(
    _ lease: BgPopoverFocusLease,
    now: Date,
    frontPid: Int32?,
    livePidWindows: Set<UInt32>,
    targetPid: Int32,
    targetWindowID: UInt32,
    opKind: String,
    childSurface: Bool
) -> BgPopoverLeaseAction {
    if lease.expiresAt <= now {
        return livePidWindows.contains(lease.windowID) ? .releaseAndDefocus : .dropWithoutDefocus
    }
    if frontPid == lease.pid {
        return .dropWithoutDefocus
    }
    if !livePidWindows.contains(lease.windowID) {
        return .dropWithoutDefocus
    }
    if lease.pid == targetPid && (lease.windowID == targetWindowID || lease.childWindowIDs.contains(targetWindowID)) {
        return childSurface ? .keepHeld : .reuseHeldFocus
    }
    if opKind == "read" || opKind == "snapshot" {
        return .keepHeld
    }
    return .releaseAndDefocus
}

func bgFinishReusedKeyWindowLease(
    actorTag: String,
    pid: Int32,
    windowID: UInt32,
    completed: Bool,
    isPrimed: Bool,
    leaseEligible: Bool,
    reusedPopover: Bool,
    yielded: Bool,
    aborted: Bool?,
    isFrontmost: ((Int32) -> Bool)?,
    suppressCheck: ((Int32, UInt32) -> Bool)?,
    postDefocus: ((Int32, UInt32) -> Void)?
) {
    let front = isFrontmost?(pid) ?? false
    let suppressed = suppressCheck?(pid, windowID) ?? false
    let shouldDrop = yielded || (aborted ?? false) || !completed || !leaseEligible || front || suppressed
    if shouldDrop {
        bgDropKeyWindowLeasesForWindow(windowID)
        if !front && !reusedPopover {
            postDefocus?(pid, windowID)
        }
        return
    }
    _ = bgAcquireKeyWindowLease(
        actorTag: actorTag,
        pid: pid,
        windowID: windowID,
        isPrimed: isPrimed,
        ttl: 5.0,
        suppressCheck: suppressCheck
    )
}

func bgFinishSideEffectWatch(
    pid: Int32,
    windowID: UInt32,
    state: BgSideEffectState,
    actorTag: String,
    bundleId: String,
    settle: Bool,
    childSurface: Bool,
    primed: Bool,
    hostedCanvas: Bool,
    zState: BgZOrderState?,
    reusedLease: Bool
) -> String? {
    state.preTuck.lock.lock()
    defer { state.preTuck.lock.unlock() }
    if let existing = state.preTuck.code {
        return existing
    }
    if let zs = zState, zs.beforeFrontPid > 0, zs.beforeFrontPid != pid {
        let currentFront = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        if let top = currentFront.first(where: { (($0[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0) == 0 }),
           let topPid = (top[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
           topPid == pid && !reusedLease && !childSurface {
            state.preTuck.code = "z_order_stolen"
            return "z_order_stolen"
        }
    }
    _ = (actorTag, bundleId, settle, primed, hostedCanvas, windowID)
    return nil
}

func bgHasKeyWindowLease(actorTag: String, pid: Int32, windowID: UInt32) -> Bool {
    let store = BgLeaseStore.shared
    store.lock.lock()
    defer { store.lock.unlock() }
    guard let lease = store.keyLeases[store.key(actorTag, pid, windowID)] else { return false }
    return lease.expiresAt > Date()
}

func bgHasPopoverFocusLease(actorTag: String, pid: Int32, windowID: UInt32) -> Bool {
    let store = BgLeaseStore.shared
    store.lock.lock()
    defer { store.lock.unlock() }
    guard let lease = store.popoverLeases[store.key(actorTag, pid, windowID)] else { return false }
    return lease.expiresAt > Date()
}

func bgIsHeldKeyWindowLeasePrimed(actorTag: String, pid: Int32, windowID: UInt32) -> Bool {
    let store = BgLeaseStore.shared
    store.lock.lock()
    defer { store.lock.unlock() }
    guard let lease = store.keyLeases[store.key(actorTag, pid, windowID)], lease.expiresAt > Date() else { return false }
    return lease.isPrimed
}

func bgIsKeyLeaseSuperseded(
    _ lease: BgKeyWindowLease,
    activeKeyLeases: [BgKeyWindowLease],
    activePopoverLeases: [BgPopoverFocusLease]
) -> Bool {
    if activeKeyLeases.contains(where: { $0.id > lease.id && $0.pid == lease.pid }) {
        return true
    }
    return activePopoverLeases.contains(where: { $0.id > lease.id && $0.pid == lease.pid })
}

func bgIsPopoverLeaseSuperseded(
    _ lease: BgPopoverFocusLease,
    activePopoverLeases: [BgPopoverFocusLease],
    activeKeyLeases: [BgKeyWindowLease]
) -> Bool {
    if activePopoverLeases.contains(where: { $0.id > lease.id && $0.pid == lease.pid }) {
        return true
    }
    return activeKeyLeases.contains(where: { $0.id > lease.id && $0.pid == lease.pid })
}

func bgSnapshotScene() -> BgScene {
    let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    var order: [BgZ] = []
    var frontPid: Int32 = 0
    for info in infos {
        let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
        guard layer == 0,
              let wid = (info[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
              let pid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value else { continue }
        if frontPid == 0 { frontPid = pid }
        order.append(BgZ(id: wid, pid: pid))
    }
    return BgScene(frontPid: frontPid, order: order)
}

func bgActiveLeaseSummary() -> [String: Any] {
    let store = BgLeaseStore.shared
    store.lock.lock()
    defer { store.lock.unlock() }
    let now = Date()
    let keys = store.keyLeases.values.filter { $0.expiresAt > now }.map { l -> [String: Any] in
        ["id": l.id, "actor": l.actorTag, "pid": Int(l.pid), "window_id": Int(l.windowID), "primed": l.isPrimed]
    }
    let pops = store.popoverLeases.values.filter { $0.expiresAt > now }.map { l -> [String: Any] in
        ["id": l.id, "actor": l.actorTag, "pid": Int(l.pid), "window_id": Int(l.windowID), "children": l.childWindowIDs.map { Int($0) }]
    }
    return ["key_leases": keys, "popover_leases": pops]
}
