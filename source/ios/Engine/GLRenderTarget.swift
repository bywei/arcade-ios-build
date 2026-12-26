import Foundation
import UIKit
import OpenGLES
import CoreVideo

/// GLES 核心（PSP 走 `ppsspp`，需要 `SET_HW_RENDER`）的硬件渲染目标。
///
/// 核心把画面画进挂在共享 IOSurface 上的 FBO；同一块 `CVPixelBuffer` 随后交给 Metal 呈现
/// 或 VideoToolbox 编码，全程不做 CPU 读回——PSP 这类 480×272、最高 60 fps 的画面如果每帧
/// 走像素搬运，单帧就要几毫秒，投屏时会先卡在采集上。
final class GLRenderTarget {
    /// 与 libretro `retro_hw_context_type` 对齐：2 = GLES2，4 = GLES3，5 = GLES 任意版本。
    enum Kind: Int32 {
        case gles2 = 2
        case gles3 = 4
        case glesVersion = 5
    }

    private struct Slot {
        let buffer: CVPixelBuffer
        let texture: CVOpenGLESTexture
        let name: GLuint
    }

    private(set) var width: Int
    private(set) var height: Int
    private let kind: Kind
    private let context: EAGLContext
    private var textureCache: CVOpenGLESTextureCache?
    private var framebuffer: GLuint = 0
    private var depthRenderbuffer: GLuint = 0
    private var slots: [Slot] = []
    private var attached = 0
    private var released = false

    /// 核心通过 `get_current_framebuffer` 拿到这个句柄。
    var framebufferHandle: UInt32 { framebuffer }
    var kindValue: Int32 { kind.rawValue }
    var slotCount: Int { slots.count }

    init?(kind: Kind, width: Int, height: Int) {
        guard width > 0, height > 0, width <= 4096, height <= 4096 else { return nil }
        let api: EAGLRenderingAPI = kind == .gles2 ? .openGLES2 : .openGLES3
        guard let context = EAGLContext(api: api) else { return nil }
        self.kind = kind
        self.width = width
        self.height = height
        self.context = context
        EAGLContext.setCurrent(context)
        var cache: CVOpenGLESTextureCache?
        guard CVOpenGLESTextureCacheCreate(kCFAllocatorDefault, nil, context, nil, &cache) == kCVReturnSuccess,
              let cache else { return nil }
        textureCache = cache
        glGenFramebuffers(1, &framebuffer)
        guard framebuffer != 0 else { return nil }
        glBindFramebuffer(GLenum(GL_FRAMEBUFFER), framebuffer)
        glGenRenderbuffers(1, &depthRenderbuffer)
        if depthRenderbuffer != 0 {
            // PSP 的深度缓冲自带 stencil，安卓端同样用 GL_DEPTH_STENCIL(0x88F0) 建 renderbuffer。
            glBindRenderbuffer(GLenum(GL_RENDERBUFFER), depthRenderbuffer)
            glRenderbufferStorage(GLenum(GL_RENDERBUFFER), GLenum(0x88F0), GLsizei(width), GLsizei(height))
            glFramebufferRenderbuffer(GLenum(GL_FRAMEBUFFER), GLenum(GL_DEPTH_ATTACHMENT), GLenum(GL_RENDERBUFFER), depthRenderbuffer)
            glFramebufferRenderbuffer(GLenum(GL_FRAMEBUFFER), GLenum(GL_STENCIL_ATTACHMENT), GLenum(GL_RENDERBUFFER), depthRenderbuffer)
        }
        guard makeSlots(3), bind(slot: 0) else { return nil }
        guard glCheckFramebufferStatus(GLenum(GL_FRAMEBUFFER)) == GLenum(GL_FRAMEBUFFER_COMPLETE) else { return nil }
    }

    deinit { destroy() }

    func matches(width: Int, height: Int) -> Bool { self.width == width && self.height == height }

    func makeCurrent() {
        if EAGLContext.current() !== context { EAGLContext.setCurrent(context) }
    }

    /// 一帧结束：把当前槽位交出去，并把 FBO 切到下一个槽位，让核心下一帧写另一块缓冲。
    func presentFrame() -> CVPixelBuffer? {
        guard !released, slots.indices.contains(attached) else { return nil }
        makeCurrent()
        glBindFramebuffer(GLenum(GL_FRAMEBUFFER), framebuffer)
        glFinish()
        let buffer = slots[attached].buffer
        let next = (attached + 1) % slots.count
        _ = bind(slot: next)
        return buffer
    }

    /// 上下文重建或尺寸变化后重新挂载（核心视角是同一个 FBO 句柄）。
    func rebind() -> Bool {
        guard !released else { return false }
        return bind(slot: attached)
    }

    func destroy() {
        guard !released else { return }
        released = true
        EAGLContext.setCurrent(context)
        if depthRenderbuffer != 0 {
            var name = depthRenderbuffer
            glDeleteRenderbuffers(1, &name)
            depthRenderbuffer = 0
        }
        if framebuffer != 0 {
            var name = framebuffer
            glDeleteFramebuffers(1, &name)
            framebuffer = 0
        }
        slots.removeAll()
        if let textureCache {
            CVOpenGLESTextureCacheFlush(textureCache, 0)
            self.textureCache = nil
        }
    }

    // MARK: - 内部

    @discardableResult
    private func bind(slot index: Int) -> Bool {
        guard slots.indices.contains(index) else { return false }
        makeCurrent()
        glBindFramebuffer(GLenum(GL_FRAMEBUFFER), framebuffer)
        glFramebufferTexture2D(GLenum(GL_FRAMEBUFFER), GLenum(GL_COLOR_ATTACHMENT0), GLenum(GL_TEXTURE_2D), slots[index].name, 0)
        glViewport(0, 0, GLsizei(width), GLsizei(height))
        attached = index
        return true
    }

    private func makeSlots(_ count: Int) -> Bool {
        guard let textureCache else { return false }
        slots.removeAll()
        let attributes: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: width,
            kCVPixelBufferHeightKey: height,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
            kCVPixelBufferMetalCompatibilityKey: true
        ]
        for _ in 0..<count {
            var buffer: CVPixelBuffer?
            guard CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA,
                                      attributes as CFDictionary, &buffer) == kCVReturnSuccess,
                  let buffer else { return false }
            var texture: CVOpenGLESTexture?
            guard CVOpenGLESTextureCacheCreateTextureFromImage(
                kCFAllocatorDefault, textureCache, buffer, nil,
                GLenum(GL_TEXTURE_2D), GL_RGBA, GLsizei(width), GLsizei(height),
                GLenum(GL_BGRA), GLenum(GL_UNSIGNED_BYTE), 0, &texture) == kCVReturnSuccess,
                let texture else { return false }
            let name = CVOpenGLESTextureGetName(texture)
            glBindTexture(GLenum(GL_TEXTURE_2D), name)
            glTexParameteri(GLenum(GL_TEXTURE_2D), GLenum(GL_TEXTURE_MIN_FILTER), GLint(GL_LINEAR))
            glTexParameteri(GLenum(GL_TEXTURE_2D), GLenum(GL_TEXTURE_MAG_FILTER), GLint(GL_LINEAR))
            glTexParameteri(GLenum(GL_TEXTURE_2D), GLenum(GL_TEXTURE_WRAP_S), GLint(GL_CLAMP_TO_EDGE))
            glTexParameteri(GLenum(GL_TEXTURE_2D), GLenum(GL_TEXTURE_WRAP_T), GLint(GL_CLAMP_TO_EDGE))
            slots.append(Slot(buffer: buffer, texture: texture, name: name))
        }
        return true
    }

    // MARK: - 给核心的入口

    /// `retro_hw_get_proc_address`：GLES 符号在进程内可直接解析。
    static func procAddress(_ name: String) -> UnsafeMutableRawPointer? {
        if let fast = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) { return fast }
        guard let handle = dlopen("/System/Library/Frameworks/OpenGLES.framework/OpenGLES", RTLD_LAZY) else { return nil }
        return dlsym(handle, name)
    }
}
