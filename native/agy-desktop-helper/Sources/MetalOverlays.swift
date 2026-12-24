// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Metal Overlays & UI Subsystem:
//   - EnergyGlowUniforms (exact layout matching Shaders/EnergyGlow.metal, offset 0x7ce450, 8811 B)
//   - EnergyGlowStyle / EnergyGlowMetal / EnergyGlowView (with nested Params)
//   - AgentCursorPanel / AgentCursorView / AgentCursorRipplePanel / AgentCursorDragTracker
//   - AppLockSpec / AppLockRole / AppLockWin / AppLockPanel / AppLockPillPanel / AppLockButton / AppLockCursorView
//   - AppLockMissionControlStep / AppLockFastSyncMCStep
//   - FgIndicatorSpec / FgIndicatorGlowPanel / FgIndicatorHudPanel

import AppKit
import CoreGraphics
import Foundation
import Metal
import QuartzCore

// MARK: - EnergyGlow Metal Pipeline (matches Shaders/EnergyGlow.metal)

/// Verbatim MSL source extracted to `Shaders/EnergyGlow.metal`
/// Binary offset: 8184912 (0x7ce450), length: 8811 bytes
/// SHA-256: 41de015d5d5370e92205755ade1b54948a65329f593c8bcf493b3704dcb8d250
struct EnergyGlowUniforms {
    var dims: SIMD2<Float>
    var shape: SIMD2<Float>
    var mid: SIMD4<Float>
    var end: SIMD4<Float>
    var time: Float
    var intensity: Float
    var level: Float
    var glowRef: Float
    var noiseRef: Float
    var strokeLength: Float
    var opacity: Float
    var radius: Float
}

struct EnergyGlowStyle {
    var mid: UInt32
    var end: UInt32
    var cornerRadius: CGFloat
    var glowRef: CGFloat
    var strokeLength: Float
    var opacity: Float
    var intensity: Float
}

final class EnergyGlowMetal {
    let device: any MTLDevice
    let queue: any MTLCommandQueue
    let pipeline: any MTLRenderPipelineState

    init(
        device: any MTLDevice,
        queue: any MTLCommandQueue,
        pipeline: any MTLRenderPipelineState
    ) {
        self.device = device
        self.queue = queue
        self.pipeline = pipeline
    }

    func draw(into texture: any MTLTexture, uniforms: EnergyGlowUniforms) -> (any MTLCommandBuffer)? {
        fatalError("Unreconstructed binary implementation: main.EnergyGlowMetal.draw(into:uniforms:)")
    }
}

final class EnergyGlowView: NSView {
    private struct Params {
        var pixelSize: CGSize
        var scale: CGFloat
        var style: EnergyGlowStyle
        var running: Bool
        var frames: Int
    }

    let lock: NSLock = NSLock()
    private var params: Params
    let renderQueue: DispatchQueue
    var timer: DispatchSourceTimer?
    let startTime: Double
    var metalLayer: CAMetalLayer?
    let pipeline: () -> EnergyGlowMetal?
    let reduceMotion: Bool
    let renderScale: CGFloat

    init(
        frame: CGRect,
        style: EnergyGlowStyle,
        metalAvailable: Bool,
        pipeline: @escaping () -> EnergyGlowMetal?
    ) {
        self.params = Params(pixelSize: frame.size, scale: 1.0, style: style, running: false, frames: 0)
        self.renderQueue = DispatchQueue(label: "com.google.antigravity.desktop-helper.energy-glow")
        self.startTime = CACurrentMediaTime()
        self.pipeline = pipeline
        self.reduceMotion = false
        self.renderScale = 1.0
        super.init(frame: frame)
    }

    override convenience init(frame frameRect: NSRect) {
        fatalError("Unreconstructed binary implementation: main.EnergyGlowView.init(frame:)")
    }

    required init?(coder: NSCoder) {
        fatalError("Unreconstructed binary implementation: main.EnergyGlowView.init(coder:)")
    }

    func layoutGlow() {
        fatalError("Unreconstructed binary implementation: main.EnergyGlowView.layoutGlow()")
    }

    override func setFrameSize(_ newSize: NSSize) {
        fatalError("Unreconstructed binary implementation: main.EnergyGlowView.setFrameSize(_:)")
    }

    func setRunning(_ running: Bool) {
        fatalError("Unreconstructed binary implementation: main.EnergyGlowView.setRunning(_:)")
    }
}

// MARK: - Agent Cursor Overlays

final class AgentCursorPanel: NSPanel {
    var color: UInt32 = 0
    var targetWindowId: Int?
    var lastAvoidRect: CGRect?
}

final class AgentCursorRipplePanel: NSPanel {}

final class AgentCursorView: NSView {
    let shadowFar: CAShapeLayer
    let arrow: CAShapeLayer
    let kbdBody: CALayer
    var kbdKeys: [CALayer]
    var thinkingDots: [CALayer]
    let scrollGroup: CALayer
    let scrollChevKey: CAShapeLayer
    let scrollChev: CAShapeLayer
    let scrollBody: CALayer
    let scrollWheel: CALayer
    let pillLayer: CALayer
    let text: NSTextField
    var isIdle: Bool
    var isTyping: Bool
    var isScrolling: Bool
    var scrollDirection: String
    var pillText: String
    var label: String
    var color: UInt32

    override init(frame frameRect: NSRect) {
        self.shadowFar = CAShapeLayer()
        self.arrow = CAShapeLayer()
        self.kbdBody = CALayer()
        self.kbdKeys = []
        self.thinkingDots = []
        self.scrollGroup = CALayer()
        self.scrollChevKey = CAShapeLayer()
        self.scrollChev = CAShapeLayer()
        self.scrollBody = CALayer()
        self.scrollWheel = CALayer()
        self.pillLayer = CALayer()
        self.text = NSTextField(labelWithString: "")
        self.isIdle = true
        self.isTyping = false
        self.isScrolling = false
        self.scrollDirection = ""
        self.pillText = ""
        self.label = ""
        self.color = 0
        super.init(frame: frameRect)
    }

    required init?(coder: NSCoder) {
        fatalError("Unreconstructed binary implementation: main.AgentCursorView.init(coder:)")
    }
}

final class AgentCursorDragTracker {
    let actor: CursorActor
    let tag: String
    let color: UInt32
    let mode: String
    let appId: String
    let targetWinId: Int?
    let windowBounds: CGRect?
    let targetOnScreen: Bool
    let startEvent: [String: Any]?
    let emitFn: ([String: Any]) -> Void
    var startCompleted: Bool = false
    var finished: Bool = false
    var lastMacStepAt: Double = 0
    var lastLiveStepAt: Double = 0
    var lastLivePoint: CGPoint = .zero
    var lastPoint: CGPoint = .zero

    init(
        actor: CursorActor,
        tag: String,
        color: UInt32,
        mode: String,
        appId: String,
        targetWinId: Int?,
        windowBounds: CGRect?,
        targetOnScreen: Bool,
        startEvent: [String: Any]?,
        emitFn: @escaping ([String: Any]) -> Void
    ) {
        self.actor = actor
        self.tag = tag
        self.color = color
        self.mode = mode
        self.appId = appId
        self.targetWinId = targetWinId
        self.windowBounds = windowBounds
        self.targetOnScreen = targetOnScreen
        self.startEvent = startEvent
        self.emitFn = emitFn
    }
}

// MARK: - App Lock Overlay Panels

struct AppLockSpec: Equatable {
    let bundleId: String
    let actorIds: [String]
    let label: String
    let foreground: Bool
}

struct AppLockRole: Equatable {
    let number: Int
    let pill: Bool
}

struct AppLockWin: Equatable {
    let number: Int
    let pid: Int32
    let layer: Int
    let alpha: Double
    let bounds: CGRect
    var name: String?
}

struct AppLockMissionControlStep: Equatable {
    let paused: Bool
    let skipOverlaySync: Bool
    let forceResync: Bool
}

struct AppLockFastSyncMCStep: Equatable {
    let paused: Bool
    let newlyEntered: Bool
    let nextProbeAt: Double
}

final class AppLockButton: NSButton {
    var onClick: (() -> Void)?
    var restyle: ((AppLockButton, Bool) -> Void)?
    var isHovered: Bool = false
}

final class AppLockCursorView: NSView {
    var defaultCursor: NSCursor = .arrow
    var cursorForPoint: ((CGPoint) -> NSCursor)?
    var onHover: ((CGPoint?) -> Void)?
    var cursorTracking: NSTrackingArea?
    var hovered: Bool = false
    var trackingEnabled: Bool = false
}

final class AppLockPanel: NSPanel {
    var spec: AppLockSpec = AppLockSpec(bundleId: "", actorIds: [], label: "", foreground: false)
    var bgPassthrough: Bool = false
}

final class AppLockPillPanel: NSPanel {
    var spec: AppLockSpec = AppLockSpec(bundleId: "", actorIds: [], label: "", foreground: false)
    var shownAt: Date?
    var pill: NSView?
    var button: AppLockButton?
    var label: NSTextField?
    var mainWindowNumber: Int = 0
    var anchorWindowNumber: Int = 0
    var pillLayoutCount: Int = 0

    override init(
        contentRect: NSRect,
        styleMask style: NSWindow.StyleMask,
        backing backingStoreType: NSWindow.BackingStoreType,
        defer flag: Bool
    ) {
        super.init(contentRect: contentRect, styleMask: style, backing: backingStoreType, defer: flag)
    }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        fatalError("Unreconstructed binary implementation: main.AppLockPillPanel.constrainFrameRect")
    }

    func layoutPill() {
        fatalError("Unreconstructed binary implementation: main.AppLockPillPanel.layoutPill()")
    }

    func updatePillFrame(_ rect: CGRect) {
        fatalError("Unreconstructed binary implementation: main.AppLockPillPanel.updatePillFrame(_:)")
    }
}

// MARK: - Foreground Indicator Glow & HUD Panels

struct FgIndicatorSpec {
    let enabled: Bool
    let active: Bool
    let appName: String
    let bundleId: String
    let actorIds: [String]
}

final class FgIndicatorGlowPanel: NSPanel {
    var glowView: EnergyGlowView?
    var laidOutSize: CGSize = .zero

    override init(
        contentRect: NSRect,
        styleMask style: NSWindow.StyleMask,
        backing backingStoreType: NSWindow.BackingStoreType,
        defer flag: Bool
    ) {
        super.init(contentRect: contentRect, styleMask: style, backing: backingStoreType, defer: flag)
    }

    func buildGlowLayers() {
        fatalError("Unreconstructed binary implementation: main.FgIndicatorGlowPanel.buildGlowLayers()")
    }

    func layoutGlowLayers() {
        fatalError("Unreconstructed binary implementation: main.FgIndicatorGlowPanel.layoutGlowLayers()")
    }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        fatalError("Unreconstructed binary implementation: main.FgIndicatorGlowPanel.constrainFrameRect")
    }
}

final class FgIndicatorHudPanel: NSPanel {
    var shownAt: Date?
    var cardView: NSVisualEffectView?
    var scrimView: NSView?
    var iconView: NSView?
    var titleField: NSTextField?
    var subtitleField: NSTextField?
    var takeOverButton: AppLockButton?

    override init(
        contentRect: NSRect,
        styleMask style: NSWindow.StyleMask,
        backing backingStoreType: NSWindow.BackingStoreType,
        defer flag: Bool
    ) {
        super.init(contentRect: contentRect, styleMask: style, backing: backingStoreType, defer: flag)
    }

    func layoutHud() {
        fatalError("Unreconstructed binary implementation: main.FgIndicatorHudPanel.layoutHud()")
    }

    func setTitle(_ title: String) {
        fatalError("Unreconstructed binary implementation: main.FgIndicatorHudPanel.setTitle(_:)")
    }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        fatalError("Unreconstructed binary implementation: main.FgIndicatorHudPanel.constrainFrameRect")
    }
}
