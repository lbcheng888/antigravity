// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Foreground Staging & Session Subsystem:
//   - FgSession / FgSessionObservedSnapshot / FgOverlayInvariantSnapshot
//   - FgStageSpec / FgStageBackdropPanel / FgStageWindowPlan / FgStageWindowFacts
//   - FgStageDisplaySnapshot / FgStageColocationCheck / FgStageDynamicFlexPlan
//   - FgStageUserPointerSnapshot / FgStageVerifiedRestoreResult / FgStageWedgeWaitStep

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// MARK: - Foreground Session & Overlay Invariants

struct FgSession {
    let token: String
    var actorTag: String
    let previous: NSRunningApplication?
    var previousWindowId: Int
    let pointerStart: CGPoint?
    var app: String
    var activated: Bool
    var pointerMoved: Bool
    let since: Date
}

struct FgSessionObservedSnapshot {
    let app: String
    let actorTag: String
    let since: Date
}

struct FgOverlayInvariantSnapshot: Equatable {
    let fgIndicatorEnabled: Bool
    let fgIndicatorActive: Bool
    let fgGlobalGlow: Bool
    let fgGlobalPill: Bool
    let fgPausedForMissionControl: Bool
    let fgHudSuspended: Bool
    let fgBackdrop: Bool
    let backdropIgnoresMouse: Bool
    let backdropSafeZOrder: Bool
    let stageCoTiled: Bool
    let keysBlocked: Bool
    let takeoverArmed: Bool
    let aborted: Bool
    let allFgActorsAborted: Bool
}

enum FgTypeAction: Equatable {
    case key(TypedKeyStep)
    case returnKey
    case tabKey
}

// MARK: - Foreground Staging Panels & Specs

final class FgStageBackdropPanel: NSPanel {
    var effectView: NSVisualEffectView?
    var scrimView: NSView?
}

struct FgStageSpec: Equatable {
    let enabled: Bool
    let active: Bool
    let bundleId: String
    let actorIds: [String]
    let hubFullscreen: Bool
    let hubRight: CGFloat?
    let hubWorkArea: CGRect?
    let hubDisplayId: UInt32?
    let hubWindowId: Int?
    let carryPinned: Bool
}

struct FgStageClosedOverlay {
    let pid: Int32
    let frame: CGRect
    let closedAt: Date
}

struct FgStageColocationCheck: Equatable {
    let sameDisplay: Bool
    let sameSpace: Bool
    let hubSpaceIds: [UInt64]
    let targetSpaceIds: [UInt64]
    let activeSpaceId: UInt64
    let activeSpaceIsFullscreen: Bool
    let hubDisplayId: UInt32
    let targetDisplayId: UInt32
    let hubOnScreen: Bool
    let targetOnScreen: Bool
    let needsHubColocate: Bool
}

struct FgStageDialogPlacement: Equatable {
    let frame: CGRect
    let shouldResize: Bool
    let shouldMove: Bool
}

struct FgStageDisplaySnapshot: Equatable {
    let displayId: UInt32
    let bounds: CGRect
    let workArea: CGRect
    let screenIndex: Int
}

struct FgStageDynamicFlexPlan: Equatable {
    let requiredTargetWidth: CGFloat
    let desiredHubRight: CGFloat
    let targetArea: CGRect
}

enum FgStageManagedRole: Equatable {
    case anchorMain
    case childDialog
    case standaloneDialog
    case overhangShift
}

enum FgStagePreCommitShrinkFloorOutcome: Equatable {
    case proceed(targetArea: CGRect, flexedWidth: CGFloat, declinedWidth: CGFloat)
    case skipped(emitReason: String?, skipArrangeEpoch: UInt64)
    case cancelled
}

struct FgStageResolvedDisplay: Equatable {
    let displayId: UInt32
    let bounds: CGRect
    let workArea: CGRect
    let screenIndex: Int
}

struct FgStageResolvedRestoreTarget: Equatable {
    let targetFrame: CGRect
    let workArea: CGRect?
    let displayId: UInt32
    let displayDisconnected: Bool
}

struct FgStageSequencedTileResult: Equatable {
    let settledFrame: CGRect
    let effectiveTargetArea: CGRect
    let overflowsWorkArea: Bool
    let skipReason: String?
}

enum FgStageTargetBoundsVerdict: Equatable {
    case suppressed(String)
    case withinTolerance
    case reClampChildDialog
    case targetUserDisrupted
}

struct FgStageUserPointerPress {
    var pressAt: Date
    var lastEventAt: Date
    var pressLocation: CGPoint?
}

struct FgStageUserPointerSnapshot {
    var eventSeq: UInt64
    var isButtonDown: Bool
    var activePressPid: Int32?
    var activePressAt: Date
    var activeLastEventAt: Date
    var activePressLocation: CGPoint?
    var lastByPid: [Int32: FgStageUserPointerPress]
    var lastUnknownPid: FgStageUserPointerPress?
}

struct FgStageVerifiedRestoreResult: Equatable {
    let converged: Bool
    let clampedInScreen: Bool
    let actualFrame: CGRect
    let lastPosError: Int32
    let lastSizeError: Int32
    let attempts: Int
}

struct FgStageWedgeResolvedTarget: Equatable {
    let comparisonWindowId: Int
    let bundleId: String
}

enum FgStageWedgeWaitStep: Equatable {
    case keepPolling
    case repaired
    case abortWait
}

struct FgStageWindowFacts {
    let windowId: Int
    let pid: Int32
    let role: String
    let subrole: String
    let layer: Int
    let frame: CGRect
    let minSize: CGSize?
    let maxSize: CGSize?
    let isResizable: Bool
    let isMovable: Bool
    let isModal: Bool
    let isMinimized: Bool
    let isFullScreen: Bool
    let isFocused: Bool
    let isMain: Bool
    let isInBundleChild: Bool
    let hasEnabledMinimizeButton: Bool?
    let hasEnabledFullScreenButton: Bool?
    let hasDocument: Bool
    let hasDialogActionButton: Bool
    let zIndex: Int
    let parentWindowId: Int
}

struct FgStageWindowFrameIO {
    let readAX: () -> CGRect?
    let readCG: () -> CGRect?
    let setPosition: (CGPoint) -> AXError
    let setSize: (CGSize) -> AXError
    let now: () -> Double
    let sleepUs: (UInt32) -> Void
    let isCancelled: () -> Bool
}

struct FgStageWindowPlan {
    let anchor: FgStageWindowFacts?
    let childDialogs: [FgStageWindowFacts]
    let standaloneDialog: FgStageWindowFacts?
    let peerWindowIds: Set<Int>
}

// MARK: - Foreground Stage Manager

final class FgStageManager {
    static let shared = FgStageManager()
    let lock = NSLock()
    var session: FgSession?
    var spec: FgStageSpec = FgStageSpec(
        enabled: false,
        active: false,
        bundleId: "",
        actorIds: [],
        hubFullscreen: false,
        hubRight: nil,
        hubWorkArea: nil,
        hubDisplayId: nil,
        hubWindowId: nil,
        carryPinned: false
    )

    func begin(token: String, actorTag: String, bundleId: String, actorIds: [String]) -> FgSession {
        lock.lock()
        defer { lock.unlock() }
        let front = NSWorkspace.shared.frontmostApplication
        let ptr = CGEvent(source: nil)?.location
        let s = FgSession(
            token: token,
            actorTag: actorTag,
            previous: front,
            previousWindowId: 0,
            pointerStart: ptr,
            app: bundleId,
            activated: false,
            pointerMoved: false,
            since: Date()
        )
        session = s
        spec = FgStageSpec(
            enabled: true,
            active: true,
            bundleId: bundleId,
            actorIds: actorIds,
            hubFullscreen: false,
            hubRight: nil,
            hubWorkArea: NSScreen.main?.visibleFrame,
            hubDisplayId: CGMainDisplayID(),
            hubWindowId: nil,
            carryPinned: false
        )
        return s
    }

    func end() {
        lock.lock()
        defer { lock.unlock() }
        session = nil
        spec = FgStageSpec(
            enabled: false,
            active: false,
            bundleId: "",
            actorIds: [],
            hubFullscreen: false,
            hubRight: nil,
            hubWorkArea: nil,
            hubDisplayId: nil,
            hubWindowId: nil,
            carryPinned: false
        )
    }

    func invariants() -> FgOverlayInvariantSnapshot {
        lock.lock()
        defer { lock.unlock() }
        let active = (session != nil && spec.active)
        return FgOverlayInvariantSnapshot(
            fgIndicatorEnabled: spec.enabled,
            fgIndicatorActive: active,
            fgGlobalGlow: active,
            fgGlobalPill: active,
            fgPausedForMissionControl: false,
            fgHudSuspended: false,
            fgBackdrop: active,
            backdropIgnoresMouse: true,
            backdropSafeZOrder: true,
            stageCoTiled: false,
            keysBlocked: false,
            takeoverArmed: active,
            aborted: false,
            allFgActorsAborted: false
        )
    }

    func statusJSON() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        let inv = FgOverlayInvariantSnapshot(
            fgIndicatorEnabled: spec.enabled,
            fgIndicatorActive: session != nil && spec.active,
            fgGlobalGlow: session != nil && spec.active,
            fgGlobalPill: session != nil && spec.active,
            fgPausedForMissionControl: false,
            fgHudSuspended: false,
            fgBackdrop: session != nil && spec.active,
            backdropIgnoresMouse: true,
            backdropSafeZOrder: true,
            stageCoTiled: false,
            keysBlocked: false,
            takeoverArmed: session != nil && spec.active,
            aborted: false,
            allFgActorsAborted: false
        )
        return [
            "enabled": spec.enabled,
            "active": inv.fgIndicatorActive,
            "bundle_id": spec.bundleId,
            "actor_ids": spec.actorIds,
            "session_token": session?.token ?? "",
            "backdrop_ignores_mouse": inv.backdropIgnoresMouse,
            "backdrop_safe_z_order": inv.backdropSafeZOrder,
            "display_id": Int(spec.hubDisplayId ?? CGMainDisplayID()),
        ]
    }
}
