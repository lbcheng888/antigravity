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

    static func locateShaderURL(explicitPath: String? = nil) -> URL? {
        let fm = FileManager.default
        var candidates: [String] = []
        if let p = explicitPath, !p.isEmpty { candidates.append(p) }
        candidates.append("Shaders/EnergyGlow.metal")
        candidates.append(fm.currentDirectoryPath + "/Shaders/EnergyGlow.metal")
        if let exeURL = Bundle.main.executableURL {
            let dir = exeURL.deletingLastPathComponent()
            candidates.append(dir.appendingPathComponent("Shaders/EnergyGlow.metal").path)
            candidates.append(dir.appendingPathComponent("../Shaders/EnergyGlow.metal").path)
        }
        candidates.append("/Users/mac/antigravity/native/agy-desktop-helper/Shaders/EnergyGlow.metal")
        for c in candidates {
            if fm.fileExists(atPath: c) {
                return URL(fileURLWithPath: c)
            }
        }
        return nil
    }

    static func makeDefault(shaderPath: String? = nil) -> EnergyGlowMetal? {
        guard let device = MTLCreateSystemDefaultDevice(),
              let queue = device.makeCommandQueue(),
              let url = locateShaderURL(explicitPath: shaderPath),
              let source = try? String(contentsOf: url, encoding: .utf8),
              let library = try? device.makeLibrary(source: source, options: nil),
              let vfn = library.makeFunction(name: "energy_vertex"),
              let ffn = library.makeFunction(name: "energy_fragment") else {
            return nil
        }
        let desc = MTLRenderPipelineDescriptor()
        desc.vertexFunction = vfn
        desc.fragmentFunction = ffn
        desc.colorAttachments[0].pixelFormat = .bgra8Unorm
        desc.colorAttachments[0].isBlendingEnabled = true
        desc.colorAttachments[0].sourceRGBBlendFactor = .one
        desc.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
        desc.colorAttachments[0].sourceAlphaBlendFactor = .one
        desc.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
        guard let pipeline = try? device.makeRenderPipelineState(descriptor: desc) else {
            return nil
        }
        return EnergyGlowMetal(device: device, queue: queue, pipeline: pipeline)
    }

    func draw(into texture: any MTLTexture, uniforms: EnergyGlowUniforms) -> (any MTLCommandBuffer)? {
        guard let cmd = queue.makeCommandBuffer() else { return nil }
        let rpd = MTLRenderPassDescriptor()
        rpd.colorAttachments[0].texture = texture
        rpd.colorAttachments[0].loadAction = .clear
        rpd.colorAttachments[0].storeAction = .store
        rpd.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        guard let enc = cmd.makeRenderCommandEncoder(descriptor: rpd) else { return nil }
        enc.setRenderPipelineState(pipeline)
        var u = uniforms
        enc.setFragmentBytes(&u, length: MemoryLayout<EnergyGlowUniforms>.stride, index: 0)
        enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        enc.endEncoding()
        cmd.commit()
        return cmd
    }
}

private func argbToSIMD4(_ hex: UInt32) -> SIMD4<Float> {
    let a = Float((hex >> 24) & 0xff) / 255.0
    let r = Float((hex >> 16) & 0xff) / 255.0
    let g = Float((hex >> 8) & 0xff) / 255.0
    let b = Float(hex & 0xff) / 255.0
    return SIMD4<Float>(r, g, b, a > 0 ? a : 1.0)
}

func energyGlowUniforms(
    pixelSize: CGSize,
    scale: CGFloat,
    style: EnergyGlowStyle,
    time: Double,
    level: Float
) -> EnergyGlowUniforms {
    let w = max(Float(pixelSize.width), 1.0)
    let h = max(Float(pixelSize.height), 1.0)
    let s = max(Float(scale), 1.0)
    return EnergyGlowUniforms(
        dims: SIMD2<Float>(w, h),
        shape: SIMD2<Float>(w, h),
        mid: argbToSIMD4(style.mid),
        end: argbToSIMD4(style.end),
        time: Float(time),
        intensity: style.intensity,
        level: level,
        glowRef: max(Float(style.glowRef) * s, 1.0),
        noiseRef: max(Float(style.glowRef) * s * 1.5, 1.0),
        strokeLength: style.strokeLength,
        opacity: style.opacity,
        radius: Float(style.cornerRadius) * s
    )
}

func energyGlowRenderBGRA(
    pixelSize: CGSize,
    scale: CGFloat,
    style: EnergyGlowStyle,
    time: Double,
    level: Float
) -> [UInt8]? {
    let w = max(1, Int(pixelSize.width))
    let h = max(1, Int(pixelSize.height))
    guard let glow = EnergyGlowMetal.makeDefault() else { return nil }
    let tdesc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: w, height: h, mipmapped: false)
    tdesc.usage = [.renderTarget, .shaderRead]
    tdesc.storageMode = .shared
    guard let tex = glow.device.makeTexture(descriptor: tdesc) else { return nil }
    let uniforms = energyGlowUniforms(pixelSize: CGSize(width: w, height: h), scale: scale, style: style, time: time, level: level)
    guard let cmd = glow.draw(into: tex, uniforms: uniforms) else { return nil }
    cmd.waitUntilCompleted()
    var bytes = [UInt8](repeating: 0, count: w * h * 4)
    tex.getBytes(&bytes, bytesPerRow: w * 4, from: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0)
    return bytes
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
        self.reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        self.renderScale = 1.0
        super.init(frame: frame)
        if metalAvailable {
            self.wantsLayer = true
            let ml = CAMetalLayer()
            ml.device = MTLCreateSystemDefaultDevice()
            ml.pixelFormat = .bgra8Unorm
            ml.isOpaque = false
            ml.framebufferOnly = true
            self.metalLayer = ml
            self.layer = ml
            layoutGlow()
        }
    }

    override convenience init(frame frameRect: NSRect) {
        let defaultStyle = EnergyGlowStyle(
            mid: 0xFF4285F4,
            end: 0xFFA142F4,
            cornerRadius: 16,
            glowRef: 48,
            strokeLength: 0.45,
            opacity: 0.85,
            intensity: 0.75
        )
        self.init(
            frame: frameRect,
            style: defaultStyle,
            metalAvailable: MTLCreateSystemDefaultDevice() != nil,
            pipeline: { EnergyGlowMetal.makeDefault() }
        )
    }

    required init?(coder: NSCoder) {
        return nil
    }

    func layoutGlow() {
        let scale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
        let px = CGSize(width: max(1, bounds.width * scale * renderScale), height: max(1, bounds.height * scale * renderScale))
        metalLayer?.frame = bounds
        metalLayer?.contentsScale = scale * renderScale
        metalLayer?.drawableSize = px
        lock.lock()
        params.pixelSize = px
        params.scale = scale * renderScale
        lock.unlock()
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        layoutGlow()
    }

    func setRunning(_ running: Bool) {
        lock.lock()
        params.running = running
        if !running {
            timer?.cancel()
            timer = nil
            lock.unlock()
            return
        }
        if timer != nil {
            lock.unlock()
            return
        }
        let t = DispatchSource.makeTimerSource(queue: renderQueue)
        let intervalMs = reduceMotion ? 500 : 33
        t.schedule(deadline: .now(), repeating: .milliseconds(intervalMs))
        t.setEventHandler { [weak self] in
            guard let self = self else { return }
            self.renderOnce()
        }
        timer = t
        lock.unlock()
        t.resume()
    }

    private func renderOnce() {
        guard let ml = metalLayer,
              let glow = pipeline(),
              let drawable = ml.nextDrawable() else { return }
        lock.lock()
        let p = params
        params.frames += 1
        lock.unlock()
        let elapsed = CACurrentMediaTime() - startTime
        let u = energyGlowUniforms(pixelSize: p.pixelSize, scale: p.scale, style: p.style, time: elapsed, level: 0.7)
        if let cmd = glow.draw(into: drawable.texture, uniforms: u) {
            cmd.present(drawable)
        }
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
        return nil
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
        return frameRect
    }

    func layoutPill() {
        pillLayoutCount += 1
        let bounds = contentView?.bounds ?? frame
        pill?.frame = bounds
        let pad: CGFloat = 10
        let btnW: CGFloat = 78
        if let lbl = label {
            lbl.frame = NSRect(x: pad, y: (bounds.height - 20) * 0.5, width: max(20, bounds.width - btnW - pad * 3), height: 20)
        }
        if let btn = button {
            btn.frame = NSRect(x: bounds.width - btnW - pad, y: (bounds.height - 24) * 0.5, width: btnW, height: 24)
        }
    }

    func updatePillFrame(_ rect: CGRect) {
        setFrame(rect, display: true)
        layoutPill()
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
        guard glowView == nil else { return }
        let gv = EnergyGlowView(frame: contentView?.bounds ?? .zero)
        gv.autoresizingMask = [.width, .height]
        contentView?.addSubview(gv)
        glowView = gv
        layoutGlowLayers()
    }

    func layoutGlowLayers() {
        let size = contentView?.bounds.size ?? frame.size
        guard size != laidOutSize else { return }
        laidOutSize = size
        glowView?.frame = NSRect(origin: .zero, size: size)
        glowView?.layoutGlow()
    }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        return frameRect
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
        let bounds = contentView?.bounds ?? frame
        cardView?.frame = bounds
        scrimView?.frame = bounds
        let pad: CGFloat = 12
        iconView?.frame = NSRect(x: pad, y: (bounds.height - 24) * 0.5, width: 24, height: 24)
        let btnW: CGFloat = 88
        takeOverButton?.frame = NSRect(x: bounds.width - btnW - pad, y: (bounds.height - 26) * 0.5, width: btnW, height: 26)
        let textX = pad + 32
        let textW = max(40, bounds.width - textX - btnW - pad * 2)
        titleField?.frame = NSRect(x: textX, y: bounds.height * 0.5, width: textW, height: 18)
        subtitleField?.frame = NSRect(x: textX, y: bounds.height * 0.5 - 16, width: textW, height: 16)
    }

    func setTitle(_ title: String) {
        titleField?.stringValue = title
        layoutHud()
    }

    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        return frameRect
    }
}

// MARK: - Runtime State Stores for App Lock & Agent Colors

final class AppLockRuntimeState {
    static let shared = AppLockRuntimeState()
    let lock = NSLock()
    var specsByBundle: [String: AppLockSpec] = [:]

    func setLocks(_ specs: [AppLockSpec]) {
        lock.lock()
        specsByBundle.removeAll()
        for s in specs where !s.bundleId.isEmpty {
            specsByBundle[s.bundleId] = s
        }
        lock.unlock()
    }

    func clearAll() {
        lock.lock()
        specsByBundle.removeAll()
        lock.unlock()
    }

    func clearBundle(_ bundleId: String) {
        lock.lock()
        specsByBundle.removeValue(forKey: bundleId)
        lock.unlock()
    }

    func hasAnyLock() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return !specsByBundle.isEmpty
    }

    func snapshot() -> [[String: Any]] {
        lock.lock()
        defer { lock.unlock() }
        return specsByBundle.values.map { s in
            ["bundle_id": s.bundleId, "actor_ids": s.actorIds, "label": s.label, "foreground": s.foreground]
        }
    }
}

final class AgentColorPaletteState {
    static let shared = AgentColorPaletteState()
    let lock = NSLock()
    var colors: [String: String] = [
        "default": "#4285F4",
    ]

    func update(_ incoming: [String: String]) -> [String: String] {
        lock.lock()
        defer { lock.unlock() }
        for (k, v) in incoming {
            colors[k] = v
        }
        return colors
    }
}
