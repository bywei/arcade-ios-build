import MetalKit
import CoreVideo

/// 视频输出：把 libretro 的 BGRA 帧上传为纹理并等比铺满（保持整数/非整数缩放可选）。
/// 硬件渲染核心（PSP）给的是 `CVPixelBuffer`：走 `CVMetalTextureCache` 直接映射成纹理，
/// 不做像素搬运，本地画面与投屏编码共用同一块 IOSurface。
final class MetalScreen: MTKView {
    private var commandQueue: MTLCommandQueue?
    private var pipeline: MTLRenderPipelineState?
    private var texture: MTLTexture?
    private var pendingFrame: VideoFrame?
    private var pendingBuffer: CVPixelBuffer?
    private var textureCache: CVMetalTextureCache?
    private var retained: [CVMetalTexture] = []
    private let lock = NSLock()

    var integerScale = false

    init() {
        let device = MTLCreateSystemDefaultDevice()
        super.init(frame: .zero, device: device)
        self.commandQueue = device?.makeCommandQueue()
        self.framebufferOnly = false
        self.colorPixelFormat = .bgra8Unorm
        self.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        self.isPaused = false
        self.enableSetNeedsDisplay = false
        self.preferredFramesPerSecond = 60
        self.delegate = self
        buildPipeline()
    }

    required init(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func present(_ frame: VideoFrame) {
        lock.lock()
        pendingFrame?.freeBuffer()
        pendingFrame = frame
        lock.unlock()
    }

    /// 硬件渲染帧：只保留引用，真正转纹理在绘制线程做。
    func present(_ buffer: CVPixelBuffer) {
        lock.lock()
        pendingBuffer = buffer
        lock.unlock()
    }

    func clear() {
        lock.lock()
        pendingFrame?.freeBuffer()
        pendingFrame = nil
        pendingBuffer = nil
        retained.removeAll()
        texture = nil
        lock.unlock()
    }

    private func buildPipeline() {
        guard let device else { return }
        let source = """
        #include <metal_stdlib>
        using namespace metal;
        struct VertexOut { float4 position [[position]]; float2 uv; };
        vertex VertexOut vertex_main(uint vid [[vertex_id]]) {
            float2 positions[4] = { float2(-1, -1), float2(1, -1), float2(-1, 1), float2(1, 1) };
            float2 uvs[4] = { float2(0, 1), float2(1, 1), float2(0, 0), float2(1, 0) };
            VertexOut out;
            out.position = float4(positions[vid], 0, 1);
            out.uv = uvs[vid];
            return out;
        }
        fragment float4 fragment_main(VertexOut in [[stage_in]], texture2d<float> tex [[texture(0)]]) {
            constexpr sampler s(filter::nearest, address::clamp_to_edge);
            return tex.sample(s, in.uv);
        }
        """
        guard let library = try? device.makeLibrary(source: source, options: nil) else { return }
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "vertex_main")
        descriptor.fragmentFunction = library.makeFunction(name: "fragment_main")
        descriptor.colorAttachments[0].pixelFormat = colorPixelFormat
        pipeline = try? device.makeRenderPipelineState(descriptor: descriptor)
    }

    private func upload(_ frame: VideoFrame) {
        guard let device else { return }
        if texture == nil || texture?.width != frame.width || texture?.height != frame.height {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(
                pixelFormat: .bgra8Unorm,
                width: frame.width,
                height: frame.height,
                mipmapped: false
            )
            descriptor.usage = [.shaderRead]
            texture = device.makeTexture(descriptor: descriptor)
        }
        texture?.replace(
            region: MTLRegionMake2D(0, 0, frame.width, frame.height),
            mipmapLevel: 0,
            withBytes: frame.pixels,
            bytesPerRow: frame.bytesPerRow
        )
    }

    private func upload(_ buffer: CVPixelBuffer) {
        guard let device else { return }
        if textureCache == nil {
            CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &textureCache)
        }
        guard let cache = textureCache else { return }
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        var mapped: CVMetalTexture?
        guard CVMetalTextureCacheCreateTextureFromImage(
            kCFAllocatorDefault, cache, buffer, nil, .bgra8Unorm, width, height, 0, &mapped) == kCVReturnSuccess,
            let mapped, let metal = CVMetalTextureGetTexture(mapped) else { return }
        // 纹理背后是 IOSurface，保活最近几帧避免编码器/GPU 还在读就被回收。
        retained.append(mapped)
        if retained.count > 4 { retained.removeFirst() }
        texture = metal
    }
}

extension MetalScreen: MTKViewDelegate {
    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        lock.lock()
        let frame = pendingFrame
        pendingFrame = nil
        let buffer = pendingBuffer
        pendingBuffer = nil
        lock.unlock()
        if let frame {
            upload(frame)
            frame.freeBuffer()
        }
        if let buffer {
            upload(buffer)
        }
        guard let pipeline,
              let drawable = currentDrawable,
              let descriptor = currentRenderPassDescriptor,
              let buffer = commandQueue?.makeCommandBuffer(),
              let encoder = buffer.makeRenderCommandEncoder(descriptor: descriptor) else { return }
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentTexture(texture, index: 0)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        encoder.endEncoding()
        buffer.present(drawable)
        buffer.commit()
    }
}
