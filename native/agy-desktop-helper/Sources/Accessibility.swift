// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Accessibility Subsystem:
//   - AXWalk BFS/priority snapshot walker (chrome, overlay, tailProbes, content, deferredContent)
//   - AXRendererWebAreaTracker (bounded PID -> web-area cache)
//   - AXRendererFlushLimiter (rate-limiter for renderer AX tree flushes)
//   - AXTarget, AXPinnedBaseline, AXSnapshotRecord, SnapPlanNode, SnapRow
//   - Open-file Finder validation & popover ancestor types

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// MARK: - AX Primitives & Snapshot Records

struct AXElementCaps: Equatable {
    var actionNames: [String]?
    var valueSettable: Bool?
    var selectedSettable: Bool?
}

struct AXHit {
    let app: NSRunningApplication
    let window: AXUIElement?
}

enum AXHitResult {
    case hit(AXHit)
    case noElement
    case failClosed
}

struct AXNode {
    var role: String
    var subrole: String
    var label: String
    var value: AnyObject?
    var placeholder: String
    var disabled: Bool
    var focused: Bool
    var selected: Bool
    var hidden: Bool
    var frame: CGRect?
    var menuMark: String
    var children: [AXUIElement]
    var offscreen: Bool
}

struct AXNormalizedBounds: Equatable {
    let x: Int
    let y: Int
    let w: Int
    let h: Int
}

struct AXRefKey: Hashable, Equatable {
    let epoch: Int
    let n: Int
}

enum AXPseudo: Equatable {
    case custom(String)
    case increment
    case decrement
    case closePopover
}

struct AXPinnedItem {
    let el: AXUIElement?
    let action: AXPseudo?
    let childDialog: InBundleChildWindow?
    var capabilities: AXElementCaps?
}

struct AXPinnedBaseline {
    let pid: Int32
    let tag: String
    let epoch: Int
    let stamp: UInt64
    var refs: [AXRefKey: AXPinnedItem]
}

struct AXSnapshotRecord {
    let epoch: Int
    let pid: Int32
    let tag: String
    let elements: [AXUIElement]
    let actions: [AXPseudo?]
    var childDialogs: [Int: InBundleChildWindow]
    var capabilities: [AXElementCaps]
}

struct AXTarget {
    let el: AXUIElement
    let role: String
    let app: NSRunningApplication
    let ref: String
    let ctx: OpContext
    let frame: CGRect?
    var pseudo: AXPseudo?
    var caps: AXElementCaps?
    var usesSnapshotCaps: Bool
}

// MARK: - AX Walk Queue, Nodes & Snapshot Planning

struct WalkNode {
    let el: AXUIElement
    let parent: Int
    let depth: Int
    let menu: Bool
    let inContent: Bool
    var tableHeader: Bool
    var inMenuBar: Bool
    var inOverlay: Bool
    var suppressOverlay: Bool
    var tailProbeDepth: Int
    var deferredContent: Bool
    var tableHeaderIdx: Int?
    var extras: Bool
    var detached: Bool
    var rowsFiltered: Bool
    var hiddenRows: Int
    var kids: [Int]
    var role: String
    var subrole: String
    var frame: CGRect?
    var shown: Bool
    var focused: Bool
    var disabled: Bool
    var secure: Bool
    var offscreen: Bool
    var clipRect: CGRect?
    var actionable: Bool
    var text: String
    var boundsSuffix: String
    var pseudos: [AXPseudo]
    var caps: AXElementCaps
}

struct WalkQueue {
    var budget: Int
    var overlayBudget: Int
    var contentBytes: Int
    var calls: Int
    var overlayCalls: Int
    var tailProbeCalls: Int
    var bytes: Int
    var overlayBytes: Int
    var tailProbeBytes: Int
    var chrome: [Int]
    var overlay: [Int]
    var tailProbes: [Int]
    var content: [Int]
    var deferredContent: [Int]
    var nextChrome: Int
    var nextOverlay: Int
    var nextTailProbe: Int
    var nextContent: Int
    var nextDeferred: Int
}

struct WalkShape {
    var kids: [Int]
    var role: String
    var shown: Bool
    var focused: Bool
    var tableHeader: Bool
    var textBytes: Int
    var pseudoBytes: [Int]
    var subrole: String
    var inMenuBar: Bool
    var suppressOverlay: Bool
}

struct SnapPlanNode {
    var parent: Int
    var indent: Int
    var bytes: Int
    var refs: Int
    var chrome: Bool
    var group: Int
    var overlayGroup: Int
}

enum SnapRow: Equatable {
    case node(Int)
    case omitted(count: Int, indent: Int)
    case summary(Int)
}

struct AXWalk {
    let epoch: Int
    let prefix: String
    let ctx: OpContext
    let maxNodes: Int
    let maxDepth: Int
    let interactiveOnly: Bool
    let browser: Bool
    let deadlineMono: Double
    var windowFrame: CGRect?
    var tree: [WalkNode]
    var roots: [Int]
    var queue: WalkQueue
    var visitedByHash: [UInt: [AXUIElement]]
    var lines: [String]
    var elements: [AXUIElement]
    var actions: [AXPseudo?]
    var capabilities: [AXElementCaps]
    var truncated: Bool
    var deadlineHit: Bool
    var visited: Int
    var sawWebArea: Bool

    mutating func noteDeadlineTruncation() {
        fatalError("Unreconstructed binary implementation: main.AXWalk.noteDeadlineTruncation()")
    }

    func plan() -> (order: [Int], plan: [SnapPlanNode], rows: [SnapRow]) {
        fatalError("Unreconstructed binary implementation: main.AXWalk.plan()")
    }

    mutating func readAll() throws {
        fatalError("Unreconstructed binary implementation: main.AXWalk.readAll()")
    }

    mutating func readDetached(_ indices: [Int], extraBudget: Int) throws {
        fatalError("Unreconstructed binary implementation: main.AXWalk.readDetached(_:extraBudget:)")
    }

    mutating func visit(_ index: Int) throws {
        fatalError("Unreconstructed binary implementation: main.AXWalk.visit(_:)")
    }
}

// MARK: - WebArea Tracking & Renderer Flush Rate Limiter

final class AXRendererWebAreaTracker {
    private struct Entry {
        let launch: Date?
        let seenAt: Double
    }

    let lock: NSLock
    private var byPid: [Int32: Entry]
    let maxEntries: Int
    let maxAge: Double

    init(maxEntries: Int, maxAge: Double) {
        self.lock = NSLock()
        self.byPid = [:]
        self.maxEntries = maxEntries
        self.maxAge = maxAge
    }

    func contains(pid: Int32, launch: Date?) -> Bool {
        fatalError("Unreconstructed binary implementation: main.AXRendererWebAreaTracker.contains(pid:launch:)")
    }

    func record(pid: Int32, launch: Date?, now: Double) {
        fatalError("Unreconstructed binary implementation: main.AXRendererWebAreaTracker.record(pid:launch:now:)")
    }
}

final class AXRendererFlushLimiter {
    let lock: NSLock
    var lastFlushByPid: [Int32: Double]
    var recordedFlushTotal: Int
    var invalidationTotal: Int
    let minInterval: Double
    let maxEntries: Int

    init(minInterval: Double, maxEntries: Int) {
        self.lock = NSLock()
        self.lastFlushByPid = [:]
        self.recordedFlushTotal = 0
        self.invalidationTotal = 0
        self.minInterval = minInterval
        self.maxEntries = maxEntries
    }

    func canFlush(
        pid: Int32,
        frontmostPid: Int32?,
        isActive: Bool,
        isWebBrowser: Bool,
        force: Bool,
        now: Double
    ) -> Bool {
        fatalError("Unreconstructed binary implementation: main.AXRendererFlushLimiter.canFlush")
    }

    func counters() -> (flushes: Int, invalidations: Int) {
        fatalError("Unreconstructed binary implementation: main.AXRendererFlushLimiter.counters()")
    }

    func invalidate(pid: Int32) {
        fatalError("Unreconstructed binary implementation: main.AXRendererFlushLimiter.invalidate(pid:)")
    }

    func recordFlush(pid: Int32, now: Double) {
        fatalError("Unreconstructed binary implementation: main.AXRendererFlushLimiter.recordFlush(pid:now:)")
    }
}

struct WebAreaCacheEntry {
    let isWeb: Bool
    let isUnlistedBrowser: Bool
    let checkedAddressBar: Bool
    let at: Date
    let active: Bool
    let focused: AXUIElement?
    var probedTargets: [AXUIElement]
    let launch: Date?
}

// MARK: - Open-File Finder Validation & Popovers

struct OpenFileFinderAXNodeInfo {
    let role: String
    let subrole: String
    let identifier: String
    let description: String
    let columnCount: Int
    let fileURL: URL?
    let hasNonFileURL: Bool
    let filename: String?
    let title: String?
    let value: String?
}

struct OpenFileValidatedTarget {
    let url: URL
    let isFinderDirectory: Bool
}

struct DetachedPopoverAncestor {
    let role: String
    let subrole: String
    let windowId: Int
    let frame: CGRect?
    let isParentWindow: Bool
    let alreadyWalked: Bool
}

struct PopoverWindowCandidate {
    let id: UInt32
    let bounds: CGRect
    let layer: Int
    let alpha: Double
    let passThrough: Bool
    let onScreen: Bool
    let axSubrole: String?
    let allowConsentedSystemFloating: Bool
}
