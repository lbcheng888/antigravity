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
        deadlineHit = true
        truncated = true
    }

    func plan() -> (order: [Int], plan: [SnapPlanNode], rows: [SnapRow]) {
        var order: [Int] = []
        var planNodes: [SnapPlanNode] = Array(
            repeating: SnapPlanNode(parent: -1, indent: 0, bytes: 0, refs: 0, chrome: true, group: 0, overlayGroup: -1),
            count: tree.count
        )
        var rows: [SnapRow] = []
        var groupCounter = 0

        func dfs(_ idx: Int, indent: Int, parentGroup: Int) {
            guard idx >= 0 && idx < tree.count else { return }
            let node = tree[idx]
            let isChrome = !node.inContent
            let myGroup = node.inContent && parentGroup == 0 ? { groupCounter += 1; return groupCounter }() : parentGroup
            let lineBytes = node.text.utf8.count + node.boundsSuffix.utf8.count + node.role.utf8.count + indent * 2 + 4
            let refCount = (node.actionable || !node.pseudos.isEmpty) ? 1 : 0
            planNodes[idx] = SnapPlanNode(
                parent: node.parent,
                indent: indent,
                bytes: lineBytes,
                refs: refCount,
                chrome: isChrome,
                group: myGroup,
                overlayGroup: node.inOverlay ? idx : -1
            )
            order.append(idx)
            if node.shown {
                rows.append(.node(idx))
            }
            if node.hiddenRows > 0 {
                rows.append(.omitted(count: node.hiddenRows, indent: indent + 1))
            }
            for kid in node.kids {
                dfs(kid, indent: node.shown ? indent + 1 : indent, parentGroup: myGroup)
            }
        }

        for r in roots {
            dfs(r, indent: 0, parentGroup: 0)
        }
        if truncated {
            rows.append(.summary(visited))
        }
        return (order, planNodes, rows)
    }

    mutating func readAll() throws {
        while visited < maxNodes {
            if CFAbsoluteTimeGetCurrent() >= deadlineMono {
                noteDeadlineTruncation()
                break
            }
            let nextIdx: Int?
            if queue.nextChrome < queue.chrome.count {
                nextIdx = queue.chrome[queue.nextChrome]
                queue.nextChrome += 1
            } else if queue.nextOverlay < queue.overlay.count {
                nextIdx = queue.overlay[queue.nextOverlay]
                queue.nextOverlay += 1
            } else if queue.nextTailProbe < queue.tailProbes.count {
                nextIdx = queue.tailProbes[queue.nextTailProbe]
                queue.nextTailProbe += 1
            } else if queue.nextContent < queue.content.count {
                nextIdx = queue.content[queue.nextContent]
                queue.nextContent += 1
            } else if queue.nextDeferred < queue.deferredContent.count {
                nextIdx = queue.deferredContent[queue.nextDeferred]
                queue.nextDeferred += 1
            } else {
                nextIdx = nil
            }
            guard let idx = nextIdx else { break }
            try visit(idx)
        }

        let remaining =
            (queue.chrome.count - queue.nextChrome) +
            (queue.overlay.count - queue.nextOverlay) +
            (queue.tailProbes.count - queue.nextTailProbe) +
            (queue.content.count - queue.nextContent) +
            (queue.deferredContent.count - queue.nextDeferred)
        if remaining > 0 {
            truncated = true
        }

        let (_, planNodes, rows) = plan()
        lines.removeAll(keepingCapacity: true)
        elements.removeAll(keepingCapacity: true)
        actions.removeAll(keepingCapacity: true)
        capabilities.removeAll(keepingCapacity: true)

        for row in rows {
            switch row {
            case .node(let idx):
                guard idx >= 0 && idx < tree.count else { continue }
                let node = tree[idx]
                let indent = String(repeating: "  ", count: min(planNodes[idx].indent, 24))
                let refIdx = elements.count
                let ref = "\(prefix)\(epoch):\(refIdx)"
                elements.append(node.el)
                actions.append(node.pseudos.first)
                capabilities.append(node.caps)
                var parts = [indent + "[\(ref)]", node.role]
                if !node.subrole.isEmpty {
                    parts.append("(\(node.subrole))")
                }
                if !node.text.isEmpty {
                    parts.append("\"\(node.text)\"")
                }
                if node.disabled { parts.append("[disabled]") }
                if node.focused { parts.append("[focused]") }
                if node.secure { parts.append("[secure]") }
                if !node.boundsSuffix.isEmpty { parts.append(node.boundsSuffix) }
                lines.append(parts.joined(separator: " "))
            case .omitted(let count, let indentLevel):
                let indent = String(repeating: "  ", count: min(indentLevel, 24))
                lines.append("\(indent)... (\(count) omitted)")
            case .summary(let count):
                lines.append("... (truncated at \(count) nodes)")
            }
        }
    }

    mutating func readDetached(_ indices: [Int], extraBudget: Int) throws {
        var used = 0
        for idx in indices {
            if used >= extraBudget || visited >= maxNodes {
                truncated = true
                break
            }
            if CFAbsoluteTimeGetCurrent() >= deadlineMono {
                noteDeadlineTruncation()
                break
            }
            try visit(idx)
            used += 1
        }
    }

    private static func copyString(_ el: AXUIElement, _ attr: String) -> String {
        var value: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, attr as CFString, &value)
        guard err == .success, let str = value as? String else { return "" }
        return str
    }

    private static func copyBool(_ el: AXUIElement, _ attr: String) -> Bool? {
        var value: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, attr as CFString, &value)
        guard err == .success else { return nil }
        if let b = value as? Bool { return b }
        if let n = value as? NSNumber { return n.boolValue }
        return nil
    }

    private static func copyFrame(_ el: AXUIElement) -> CGRect? {
        var posVal: CFTypeRef?
        var sizeVal: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posVal) == .success,
              AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeVal) == .success,
              let pv = posVal, let sv = sizeVal,
              CFGetTypeID(pv) == AXValueGetTypeID(),
              CFGetTypeID(sv) == AXValueGetTypeID() else {
            return nil
        }
        var pt = CGPoint.zero
        var sz = CGSize.zero
        guard AXValueGetValue(pv as! AXValue, .cgPoint, &pt),
              AXValueGetValue(sv as! AXValue, .cgSize, &sz) else {
            return nil
        }
        return CGRect(origin: pt, size: sz)
    }

    mutating func visit(_ index: Int) throws {
        guard index >= 0 && index < tree.count else { return }
        if CFAbsoluteTimeGetCurrent() >= deadlineMono {
            noteDeadlineTruncation()
            return
        }
        let el = tree[index].el
        let h = UInt(CFHash(el))
        if let existing = visitedByHash[h], existing.contains(where: { CFEqual($0, el) }) {
            return
        }
        visitedByHash[h, default: []].append(el)
        visited += 1
        queue.calls += 1

        let role = Self.copyString(el, kAXRoleAttribute)
        let subrole = Self.copyString(el, kAXSubroleAttribute)
        let title = Self.copyString(el, kAXTitleAttribute)
        let desc = Self.copyString(el, kAXDescriptionAttribute)
        let isSecure = (subrole == "AXSecureTextField")
        let enabled = Self.copyBool(el, kAXEnabledAttribute) ?? true
        let focused = Self.copyBool(el, kAXFocusedAttribute) ?? false
        let frame = Self.copyFrame(el)

        var label = title.isEmpty ? desc : title
        if label.isEmpty && !isSecure {
            let val = Self.copyString(el, kAXValueAttribute)
            if !val.isEmpty {
                label = val.count > 120 ? String(val.prefix(120)) + "…" : val
            }
        }
        label = label.replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        var actionNames: [String]? = nil
        var actionsCF: CFArray?
        if AXUIElementCopyActionNames(el, &actionsCF) == .success, let arr = actionsCF as? [String] {
            actionNames = arr
        }
        var valueSettable: DarwinBoolean = false
        let hasValueSet = AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &valueSettable) == .success
        var selectedSettable: DarwinBoolean = false
        let hasSelectedSet = AXUIElementIsAttributeSettable(el, kAXSelectedAttribute as CFString, &selectedSettable) == .success

        let interactiveRoles: Set<String> = [
            "AXButton", "AXTextField", "AXTextArea", "AXCheckBox", "AXRadioButton",
            "AXPopUpButton", "AXComboBox", "AXMenuItem", "AXMenuButton", "AXLink",
            "AXSlider", "AXTab", "AXIncrementor", "AXDisclosureTriangle",
        ]
        let actionable = interactiveRoles.contains(role) || (actionNames?.contains("AXPress") == true)
        if role == "AXWebArea" {
            sawWebArea = true
        }

        tree[index].role = role
        tree[index].subrole = subrole
        tree[index].frame = frame
        tree[index].focused = focused
        tree[index].disabled = !enabled
        tree[index].secure = isSecure
        tree[index].actionable = actionable
        tree[index].text = isSecure ? "" : label
        tree[index].caps = AXElementCaps(
            actionNames: actionNames,
            valueSettable: hasValueSet ? valueSettable.boolValue : nil,
            selectedSettable: hasSelectedSet ? selectedSettable.boolValue : nil
        )
        if let f = frame, f.width > 0 && f.height > 0 {
            tree[index].boundsSuffix = "@(\(Int(f.origin.x)),\(Int(f.origin.y)),\(Int(f.size.width))x\(Int(f.size.height)))"
        }
        tree[index].shown = !interactiveOnly || actionable || focused || !label.isEmpty || role == "AXWindow" || role == "AXWebArea"

        if let names = actionNames {
            var pseudos: [AXPseudo] = []
            if names.contains("AXIncrement") { pseudos.append(.increment) }
            if names.contains("AXDecrement") { pseudos.append(.decrement) }
            tree[index].pseudos = pseudos
        }

        let depth = tree[index].depth
        guard depth < maxDepth && visited < maxNodes else {
            return
        }
        if queue.calls >= queue.budget {
            truncated = true
            return
        }

        var childrenCF: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &childrenCF) == .success,
              let children = childrenCF as? [AXUIElement] else {
            return
        }

        let childInContent = tree[index].inContent || role == "AXWebArea" || role == "AXScrollArea" || role == "AXGroup"
        let childInMenuBar = tree[index].inMenuBar || role == "AXMenuBar"
        let maxChildren = min(children.count, 128)
        if children.count > maxChildren {
            tree[index].hiddenRows = children.count - maxChildren
        }
        for i in 0..<maxChildren {
            let childEl = children[i]
            let newIdx = tree.count
            let node = WalkNode(
                el: childEl,
                parent: index,
                depth: depth + 1,
                menu: childInMenuBar,
                inContent: childInContent,
                tableHeader: false,
                inMenuBar: childInMenuBar,
                inOverlay: false,
                suppressOverlay: false,
                tailProbeDepth: 0,
                deferredContent: false,
                tableHeaderIdx: nil,
                extras: false,
                detached: false,
                rowsFiltered: false,
                hiddenRows: 0,
                kids: [],
                role: "",
                subrole: "",
                frame: nil,
                shown: false,
                focused: false,
                disabled: false,
                secure: false,
                offscreen: false,
                clipRect: nil,
                actionable: false,
                text: "",
                boundsSuffix: "",
                pseudos: [],
                caps: AXElementCaps()
            )
            tree.append(node)
            tree[index].kids.append(newIdx)
            if childInMenuBar || role == "AXToolbar" || role == "AXWindow" {
                queue.chrome.append(newIdx)
            } else if childInContent {
                queue.content.append(newIdx)
            } else {
                queue.deferredContent.append(newIdx)
            }
        }
    }
}

func makeEmptyWalkNode(el: AXUIElement, depth: Int = 0) -> WalkNode {
    WalkNode(
        el: el,
        parent: -1,
        depth: depth,
        menu: false,
        inContent: false,
        tableHeader: false,
        inMenuBar: false,
        inOverlay: false,
        suppressOverlay: false,
        tailProbeDepth: 0,
        deferredContent: false,
        tableHeaderIdx: nil,
        extras: false,
        detached: false,
        rowsFiltered: false,
        hiddenRows: 0,
        kids: [],
        role: "",
        subrole: "",
        frame: nil,
        shown: true,
        focused: false,
        disabled: false,
        secure: false,
        offscreen: false,
        clipRect: nil,
        actionable: false,
        text: "",
        boundsSuffix: "",
        pseudos: [],
        caps: AXElementCaps()
    )
}

func snapshotAXApp(
    pid: Int32,
    maxNodes: Int = 120,
    maxDepth: Int = 8,
    interactiveOnly: Bool = false,
    timeoutSec: Double = 2.0,
    ctx: OpContext
) -> [String: Any] {
    guard AXIsProcessTrusted() else {
        return [
            "ok": false,
            "error": HelperErrorCode.permissionMissing,
            "message": "Accessibility permission (AXIsProcessTrusted) not granted",
            "pid": Int(pid),
        ]
    }
    let appEl = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(appEl, Float(min(max(timeoutSec, 0.2), 10.0)))

    let queue = WalkQueue(
        budget: max(maxNodes * 2, 100),
        overlayBudget: 64,
        contentBytes: 0,
        calls: 0,
        overlayCalls: 0,
        tailProbeCalls: 0,
        bytes: 0,
        overlayBytes: 0,
        tailProbeBytes: 0,
        chrome: [0],
        overlay: [],
        tailProbes: [],
        content: [],
        deferredContent: [],
        nextChrome: 0,
        nextOverlay: 0,
        nextTailProbe: 0,
        nextContent: 0,
        nextDeferred: 0
    )

    var walk = AXWalk(
        epoch: 1,
        prefix: "e",
        ctx: ctx,
        maxNodes: max(1, min(maxNodes, 1000)),
        maxDepth: max(1, min(maxDepth, 32)),
        interactiveOnly: interactiveOnly,
        browser: false,
        deadlineMono: CFAbsoluteTimeGetCurrent() + max(0.2, min(timeoutSec, 15.0)),
        windowFrame: nil,
        tree: [makeEmptyWalkNode(el: appEl, depth: 0)],
        roots: [0],
        queue: queue,
        visitedByHash: [:],
        lines: [],
        elements: [],
        actions: [],
        capabilities: [],
        truncated: false,
        deadlineHit: false,
        visited: 0,
        sawWebArea: false
    )
    do {
        try walk.readAll()
    } catch {
        return [
            "ok": false,
            "error": HelperErrorCode.passiveAXError,
            "message": String(describing: error),
            "pid": Int(pid),
        ]
    }
    return [
        "ok": true,
        "pid": Int(pid),
        "visited": walk.visited,
        "truncated": walk.truncated,
        "deadline_hit": walk.deadlineHit,
        "saw_web_area": walk.sawWebArea,
        "element_count": walk.elements.count,
        "lines": walk.lines,
    ]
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
        lock.lock()
        defer { lock.unlock() }
        guard let entry = byPid[pid] else { return false }
        let now = CFAbsoluteTimeGetCurrent()
        if maxAge > 0 && now - entry.seenAt > maxAge {
            byPid.removeValue(forKey: pid)
            return false
        }
        if let l1 = entry.launch, let l2 = launch, abs(l1.timeIntervalSince(l2)) > 1.0 {
            byPid.removeValue(forKey: pid)
            return false
        }
        return true
    }

    func record(pid: Int32, launch: Date?, now: Double) {
        lock.lock()
        defer { lock.unlock() }
        if maxAge > 0 {
            byPid = byPid.filter { now - $0.value.seenAt <= maxAge }
        }
        while byPid.count >= maxEntries && maxEntries > 0 {
            if let oldest = byPid.min(by: { $0.value.seenAt < $1.value.seenAt })?.key {
                byPid.removeValue(forKey: oldest)
            } else {
                break
            }
        }
        byPid[pid] = Entry(launch: launch, seenAt: now)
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
        if force { return true }
        if !isWebBrowser && !isActive && frontmostPid != pid {
            return true
        }
        lock.lock()
        defer { lock.unlock() }
        guard let last = lastFlushByPid[pid] else { return true }
        return (now - last) >= minInterval
    }

    func counters() -> (flushes: Int, invalidations: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (recordedFlushTotal, invalidationTotal)
    }

    func invalidate(pid: Int32) {
        lock.lock()
        defer { lock.unlock() }
        if lastFlushByPid.removeValue(forKey: pid) != nil {
            invalidationTotal += 1
        }
    }

    func recordFlush(pid: Int32, now: Double) {
        lock.lock()
        defer { lock.unlock() }
        while lastFlushByPid.count >= maxEntries && maxEntries > 0 && lastFlushByPid[pid] == nil {
            if let oldest = lastFlushByPid.min(by: { $0.value < $1.value })?.key {
                lastFlushByPid.removeValue(forKey: oldest)
            } else {
                break
            }
        }
        lastFlushByPid[pid] = now
        recordedFlushTotal += 1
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
