import Foundation
import CoreGraphics
import CoreVideo
import Darwin

/// libretro C API 的最小 Swift 声明。核心以静态库链接，符号通过 dlsym(RTLD_DEFAULT) 解析。
struct RetroGameGeometry {
    var baseWidth: UInt32 = 0
    var baseHeight: UInt32 = 0
    var maxWidth: UInt32 = 0
    var maxHeight: UInt32 = 0
    var aspectRatio: Float = 0
}

struct RetroSystemTiming {
    var fps: Double = 60
    var sampleRate: Double = 44100
}

struct RetroSystemAVInfo {
    var geometry = RetroGameGeometry()
    var timing = RetroSystemTiming()
}

struct RetroGameInfo {
    var path: UnsafePointer<CChar>? = nil
    var data: UnsafeMutableRawPointer? = nil
    var size: Int = 0
    var meta: UnsafePointer<CChar>? = nil
}

enum RetroPixelFormat: Int32 {
    case rgb1555 = 0
    case xrgb8888 = 1
    case rgb565 = 2
}

/// 一帧视频：BGRA8888，供 Metal 直接上传。
struct VideoFrame {
    let width: Int
    let height: Int
    let bytesPerRow: Int
    let pixels: UnsafeMutableRawPointer

    func freeBuffer() { free(pixels) }
}

/// libretro `retro_hw_render_callback` 的内存布局（64 位，与 C 头文件逐字段对齐）。
/// PSP（`ppsspp`）等 GLES 核心靠它把渲染目标交给宿主：核心只画到我们给的 FBO，
/// 宿主再把纹理交给 Metal 或编码器。
struct RetroHWRenderCallback {
    var contextType: Int32 = 0
    var contextReset: (@convention(c) () -> Void)?
    var getCurrentFramebuffer: (@convention(c) () -> UInt)?
    var getProcAddress: (@convention(c) (UnsafePointer<CChar>?) -> UnsafeMutableRawPointer?)?
    var depth: Bool = false
    var stencil: Bool = false
    var bottomLeftOrigin: Bool = false
    var versionMajor: UInt32 = 0
    var versionMinor: UInt32 = 0
    var cacheContext: Bool = false
    var contextDestroy: (@convention(c) () -> Void)?
    var debugContext: Bool = false
}

struct RetroInputState {
    var buttons: [UInt32: UInt16] = [:]
    /// 左摇杆：串流时电视虚拟摇杆的坐标会写到这里（PSP 需要模拟量）。
    var axes: [UInt32: (x: Int16, y: Int16)] = [:]

    func pressed(port: UInt32, id: UInt32) -> Bool {
        let mask = buttons[port] ?? 0
        return mask & (UInt16(1) << UInt16(id)) != 0
    }

    mutating func set(port: UInt32, button: UInt32, down: Bool) {
        var mask = buttons[port] ?? 0
        if down { mask |= (UInt16(1) << UInt16(button)) } else { mask &= ~(UInt16(1) << UInt16(button)) }
        buttons[port] = mask
    }

    mutating func setAxis(port: UInt32, x: Int16, y: Int16) {
        axes[port] = (x, y)
    }

    /// id：0 = X，1 = Y（RETRO_DEVICE_ID_ANALOG_*）。
    func axis(port: UInt32, id: UInt32) -> Int16 {
        guard let value = axes[port] else { return 0 }
        if id == 0 { return value.x }
        if id == 1 { return value.y }
        return 0
    }
}

typealias RetroEnvironmentFn = @convention(c) (UInt32, UnsafeMutableRawPointer?) -> Bool
typealias RetroVideoFn = @convention(c) (UnsafeRawPointer?, UInt32, UInt32, Int) -> Void
typealias RetroAudioFn = @convention(c) (Int16, Int16) -> Void
typealias RetroAudioBatchFn = @convention(c) (UnsafePointer<Int16>?, Int) -> Int
typealias RetroInputPollFn = @convention(c) () -> Void
typealias RetroInputStateFn = @convention(c) (UInt32, UInt32, UInt32, UInt32) -> Int16

/// 单个核心实例。生命周期：start → loadGame → run 循环 → unload。
final class LibretroCore {
    static weak var active: LibretroCore?

    private var retired = false
    private var prefix = ""
    private let systemDirectory: String

    private var retroInit: (@convention(c) () -> Void)?
    private var retroDeinit: (@convention(c) () -> Void)?
    private var retroSetEnvironment: (@convention(c) (RetroEnvironmentFn) -> Void)?
    private var retroSetVideoRefresh: (@convention(c) (RetroVideoFn) -> Void)?
    private var retroSetAudioSample: (@convention(c) (RetroAudioFn) -> Void)?
    private var retroSetAudioSampleBatch: (@convention(c) (RetroAudioBatchFn) -> Void)?
    private var retroSetInputPoll: (@convention(c) (RetroInputPollFn) -> Void)?
    private var retroSetInputState: (@convention(c) (RetroInputStateFn) -> Void)?
    private var retroGetSystemAVInfo: (@convention(c) (UnsafeMutableRawPointer) -> Void)?
    private var retroLoadGame: (@convention(c) (UnsafeMutableRawPointer) -> Bool)?
    private var retroUnloadGame: (@convention(c) () -> Void)?
    private var retroRun: (@convention(c) () -> Void)?
    private var retroReset: (@convention(c) () -> Void)?
    private var retroPause: (@convention(c) (Int8) -> Void)?
    private var retroSerializeSize: (@convention(c) () -> Int)?
    private var retroSerialize: (@convention(c) (UnsafeMutableRawPointer, Int) -> Bool)?
    private var retroUnserialize: (@convention(c) (UnsafeRawPointer, Int) -> Bool)?
    private var retroCheatReset: (@convention(c) () -> Void)?
    private var retroCheatSet: (@convention(c) (UInt32, Bool, UnsafePointer<CChar>) -> Void)?
    private var retroGetMemoryData: (@convention(c) (UInt32) -> UnsafeMutableRawPointer?)?
    private var retroGetMemorySize: (@convention(c) (UInt32) -> Int)?
    private var retroGetRegion: (@convention(c) () -> UInt32)?

    private(set) var pixelFormat: RetroPixelFormat = .rgb1555
    private(set) var avInfo = RetroSystemAVInfo()
    private(set) var loaded = false

    /// core options：核心通过 SET_VARIABLES 下发，FBNeo 金手指就是靠这套开关生效。
    private(set) var options: [String: String] = [:]
    private var optionCStrings: [String: UnsafeMutablePointer<CChar>] = [:]
    private var optionsUpdated = false
    private(set) var rotation = 0
    /// 加载时的 cheat.dat 时间戳，用来判断库更新后是否需要重进游戏。
    let cheatStamp: TimeInterval

    var isArcadeCore: Bool { prefix.hasPrefix("fbneo") }

    /// 核心报告的制式：0=NTSC / 1=PAL。与安卓 `retro_get_region` 同口径，用于联机指纹。
    var region: Int { Int(retroGetRegion?() ?? 0) }

    deinit {
        for pointer in optionCStrings.values { free(pointer) }
    }

    var onVideo: ((VideoFrame) -> Void)?
    /// 硬件渲染帧：直接给出共享 IOSurface 的 `CVPixelBuffer`，不经过 CPU 拷贝。
    var onHWVideo: ((CVPixelBuffer) -> Void)?
    var onAudio: (([Int16]) -> Void)?
    var inputState = RetroInputState()
    /// 核心是否已切到硬件渲染（PSP 走这条）。
    private(set) var hardwareRendering = false
    private(set) var renderTarget: GLRenderTarget?
    private var contextResetFn: (@convention(c) () -> Void)?
    private var contextDestroyFn: (@convention(c) () -> Void)?

    var hardwareFramebuffer: UInt32 { renderTarget?.framebufferHandle ?? 0 }

    init?(prefix: String, systemDirectory: URL) {
        self.prefix = prefix
        self.systemDirectory = systemDirectory.path
        self.cheatStamp = ArcadeCheats.stamp()
        let rtldDefault = LibretroCore.openCore(prefix)
        guard let rtldDefault, LibretroCore.hasSymbol(rtldDefault, prefix + "retro_init") else { return nil }

        retroInit = LibretroCore.symbol(rtldDefault, prefix + "retro_init")
        retroDeinit = LibretroCore.symbol(rtldDefault, prefix + "retro_deinit")
        retroSetEnvironment = LibretroCore.symbol(rtldDefault, prefix + "retro_set_environment")
        retroSetVideoRefresh = LibretroCore.symbol(rtldDefault, prefix + "retro_set_video_refresh")
        retroSetAudioSample = LibretroCore.symbol(rtldDefault, prefix + "retro_set_audio_sample")
        retroSetAudioSampleBatch = LibretroCore.symbol(rtldDefault, prefix + "retro_set_audio_sample_batch")
        retroSetInputPoll = LibretroCore.symbol(rtldDefault, prefix + "retro_set_input_poll")
        retroSetInputState = LibretroCore.symbol(rtldDefault, prefix + "retro_set_input_state")
        retroGetSystemAVInfo = LibretroCore.symbol<@convention(c) (UnsafeMutableRawPointer) -> Void>(rtldDefault, prefix + "retro_get_system_av_info")
        retroLoadGame = LibretroCore.symbol<@convention(c) (UnsafeMutableRawPointer) -> Bool>(rtldDefault, prefix + "retro_load_game")
        retroUnloadGame = LibretroCore.symbol(rtldDefault, prefix + "retro_unload_game")
        retroRun = LibretroCore.symbol(rtldDefault, prefix + "retro_run")
        retroReset = LibretroCore.symbol(rtldDefault, prefix + "retro_reset")
        retroPause = LibretroCore.symbol(rtldDefault, prefix + "retro_pause")
        retroSerializeSize = LibretroCore.symbol(rtldDefault, prefix + "retro_serialize_size")
        retroSerialize = LibretroCore.symbol(rtldDefault, prefix + "retro_serialize")
        retroUnserialize = LibretroCore.symbol(rtldDefault, prefix + "retro_unserialize")
        retroCheatReset = LibretroCore.symbol(rtldDefault, prefix + "retro_cheat_reset")
        retroCheatSet = LibretroCore.symbol(rtldDefault, prefix + "retro_cheat_set")
        retroGetMemoryData = LibretroCore.symbol(rtldDefault, prefix + "retro_get_memory_data")
        retroGetMemorySize = LibretroCore.symbol(rtldDefault, prefix + "retro_get_memory_size")
        retroGetRegion = LibretroCore.symbol<@convention(c) () -> UInt32>(rtldDefault, prefix + "retro_get_region")
        LibretroCore.active = self
    }

    private static func symbol<T>(_ handle: UnsafeMutableRawPointer?, _ name: String) -> T? {
        guard let pointer = lookup(handle, name) else { return nil }
        return unsafeBitCast(pointer, to: T.self)
    }

    static func lookup(_ handle: UnsafeMutableRawPointer?, _ name: String) -> UnsafeMutableRawPointer? {
        name.withCString { dlsym(handle, $0) }
    }

    /// 核心动态库位置：Arcade.app/Frameworks/<前缀去下划线>.dylib。
    static func coreURL(_ prefix: String) -> URL? {
        let name = String(prefix.dropLast())
        let fileManager = FileManager.default
        if let frameworks = Bundle.main.privateFrameworksPath {
            let url = URL(fileURLWithPath: frameworks).appendingPathComponent(name + ".dylib")
            if fileManager.fileExists(atPath: url.path) { return url }
        }
        return Bundle.main.url(forResource: name, withExtension: "dylib")
    }

    static func openCore(_ prefix: String) -> UnsafeMutableRawPointer? {
        guard let url = coreURL(prefix) else { return nil }
        return dlopen(url.path, RTLD_NOW | RTLD_LOCAL)
    }

    static func hasSymbol(_ handle: UnsafeMutableRawPointer?, _ name: String) -> Bool {
        lookup(handle, name) != nil
    }

    func start() {
        retroSetEnvironment?(retroEnvironment)
        retroSetVideoRefresh?(retroVideoRefresh)
        retroSetAudioSample?(retroAudioSample)
        retroSetAudioSampleBatch?(retroAudioSampleBatch)
        retroSetInputPoll?(retroInputPoll)
        retroSetInputState?(retroInputState)
        retroInit?()
    }

    func loadGame(path: URL) -> Bool {
        var info = RetroGameInfo()
        let cPath = strdup(path.path)
        info.path = UnsafePointer(cPath)
        info.data = nil
        info.size = 0
        info.meta = nil
        let ok = withUnsafeMutablePointer(to: &info) { retroLoadGame?(UnsafeMutableRawPointer($0)) } ?? false
        free(cPath)
        loaded = ok
        if ok {
            var av = RetroSystemAVInfo()
            withUnsafeMutablePointer(to: &av) { retroGetSystemAVInfo?(UnsafeMutableRawPointer($0)) }
            avInfo = av
        }
        return ok
    }

    func unload() {
        guard !retired else { return }
        retired = true
        if loaded { retroUnloadGame?() }
        loaded = false
        if hardwareRendering {
            renderTarget?.makeCurrent()
            contextDestroyFn?()
            contextDestroyFn = nil
            contextResetFn = nil
            renderTarget?.destroy()
            renderTarget = nil
            hardwareRendering = false
        }
        retroDeinit?()
        if LibretroCore.active === self { LibretroCore.active = nil }
    }

    func runFrame() { retroRun?() }
    func reset() { retroReset?() }
    /// 投屏接管期间暂停/恢复核心（暂停后不再推进帧，避免手机侧空转掉电）。
    func pause(_ paused: Bool) { retroPause?(paused ? 1 : 0) }

    func applyCheats(_ codes: [(index: UInt32, code: String)]) {
        retroCheatReset?()
        for item in codes {
            item.code.withCString { retroCheatSet?(item.index, true, $0) }
        }
    }

    func serialize() -> Data? {
        guard let size = retroSerializeSize?(), size > 0 else { return nil }
        var data = Data(count: size)
        let ok = data.withUnsafeMutableBytes { buffer -> Bool in
            guard let base = buffer.baseAddress else { return false }
            return retroSerialize?(base, size) ?? false
        }
        return ok ? data : nil
    }

    func unserialize(_ data: Data) -> Bool {
        data.withUnsafeBytes { buffer -> Bool in
            guard let base = buffer.baseAddress else { return false }
            return retroUnserialize?(base, data.count) ?? false
        }
    }

    /// 电池存档（SRAM）：RETRO_MEMORY_SAVE_RAM = 0。
    func batterySave() -> Data? {
        guard let data = retroGetMemoryData?(0),
              let size = retroGetMemorySize?(0), size > 0 else { return nil }
        return Data(bytes: data, count: size)
    }

    func loadBattery(_ data: Data) {
        guard let target = retroGetMemoryData?(0),
              let size = retroGetMemorySize?(0), size > 0 else { return }
        data.copyBytes(to: target.assumingMemoryBound(to: UInt8.self), count: min(size, data.count))
    }

    // MARK: - 回调

    fileprivate func environment(_ command: UInt32, _ data: UnsafeMutableRawPointer?) -> Bool {
        switch command {
        case 1: // SET_ROTATION
            guard let data else { return false }
            let turns = data.assumingMemoryBound(to: Int32.self).pointee
            guard turns >= 0, turns <= 3 else { return false }
            rotation = Int(turns)
            return true
        case 3: // GET_CAN_DUPE
            data?.assumingMemoryBound(to: Bool.self).pointee = true
            return true
        case 9, 31: // GET_SYSTEM_DIRECTORY / GET_SAVE_DIRECTORY
            guard let data else { return false }
            let duplicate = strdup(systemDirectory)
            data.assumingMemoryBound(to: UnsafePointer<CChar>?.self).pointee = UnsafePointer(duplicate)
            return true
        case 10: // SET_PIXEL_FORMAT
            guard let data else { return false }
            let value = data.assumingMemoryBound(to: Int32.self).pointee
            pixelFormat = RetroPixelFormat(rawValue: value) ?? .rgb1555
            return true
        case 14: // SET_HW_RENDER：PSP 等 GLES 核心要求宿主提供 GL 上下文与 FBO
            guard let data else { return false }
            let callback = data.assumingMemoryBound(to: RetroHWRenderCallback.self)
            let type = callback.pointee.contextType
            guard type == 2 || type == 4 || type == 5 else { return false }
            // PSP 输出固定 480×272；核心随后可用 av_info 报告实际可见区域。
            let width = max(Int(avInfo.geometry.baseWidth), 480)
            let height = max(Int(avInfo.geometry.baseHeight), 272)
            guard let target = GLRenderTarget(kind: GLRenderTarget.Kind(rawValue: type) ?? .gles2,
                                              width: width, height: height) else { return false }
            renderTarget?.destroy()
            renderTarget = target
            hardwareRendering = true
            callback.pointee.getCurrentFramebuffer = hwCurrentFramebuffer
            callback.pointee.getProcAddress = hwProcAddress
            callback.pointee.depth = true
            // PSP 依赖 stencil（与安卓端 GL_DEPTH_STENCIL renderbuffer 一致）。
            callback.pointee.stencil = true
            callback.pointee.bottomLeftOrigin = true
            contextResetFn = callback.pointee.contextReset
            contextDestroyFn = callback.pointee.contextDestroy
            // 上下文此刻就绪，必须在同一线程回调核心，GL 资源才能在正确上下文里创建。
            target.makeCurrent()
            contextResetFn?()
            return true
        case 11, 35, 37: // SET_INPUT_DESCRIPTORS / controller info / geometry：接受即可
            return true
        case 15: // GET_VARIABLE，返回缓存的 C 字符串（核心不会释放）
            guard let data else { return false }
            let slots = data.assumingMemoryBound(to: UnsafePointer<CChar>?.self)
            guard let keyPointer = slots[0] else { return false }
            let key = String(cString: keyPointer)
            guard let value = cString(for: key) else {
                slots[1] = nil
                return false
            }
            slots[1] = UnsafePointer(value)
            return true
        case 16: // SET_VARIABLES
            readVariables(data)
            return true
        case 17: // GET_VARIABLE_UPDATE
            data?.assumingMemoryBound(to: Bool.self).pointee = optionsUpdated
            optionsUpdated = false
            return true
        default:
            return false
        }
    }

    /// 两种形态：`{key,spec}…` 以 NULL 结尾；FBNeo 金手指用单条形态，后面没有终止符。
    private func readVariables(_ data: UnsafeMutableRawPointer?) {
        guard let data else { return }
        let pairs = data.assumingMemoryBound(to: UnsafePointer<CChar>?.self)
        if let head = pairs[0].map({ String(cString: $0) }), head.hasPrefix("fbneo-cheat-") {
            let value = pairs[1].map { String(cString: $0) } ?? ""
            setOption(head, value)
            return
        }
        var index = 0
        while index < 512, let keyPointer = pairs[index * 2] {
            let key = String(cString: keyPointer)
            if key.isEmpty { break }
            let spec = pairs[index * 2 + 1].map { String(cString: $0) } ?? ""
            setOption(key, Self.defaultOption(from: spec))
            index += 1
        }
    }

    /// `desc; opt1|opt2` → opt1，并按现有 Android 行为修正几个已知选项。
    static func defaultOption(from spec: String) -> String {
        guard let separator = spec.firstIndex(of: ";") else { return spec.trimmed }
        let options = spec[spec.index(after: separator)...]
            .split(separator: "|", omittingEmptySubsequences: false)
            .map { $0.trimmed }
        var selected = options.first ?? ""
        if spec.contains("6 button pad") { selected = "6 button pad" }
        if spec.lowercased().contains("neogeo"), spec.contains("MVS") { selected = "MVS" }
        return selected
    }

    private func cString(for key: String) -> UnsafeMutablePointer<CChar>? {
        guard let value = options[key] else { return nil }
        if let cached = optionCStrings[key], String(cString: cached) == value { return cached }
        if let old = optionCStrings.removeValue(forKey: key) { free(old) }
        guard let duplicate = strdup(value) else { return nil }
        optionCStrings[key] = duplicate
        return duplicate
    }

    func setOption(_ key: String, _ value: String) {
        options[key] = value
        optionsUpdated = true
        if let old = optionCStrings.removeValue(forKey: key) { free(old) }
    }

    // MARK: - 街机金手指（core option 通道）

    /// 核心在 load 时把 cheat.dat 里属于本 romset 的条目下发成 `fbneo-cheat-<n>-<driver>-<名称>`。
    func cheatOptions(driver: String) -> [[String: Any]] {
        guard isArcadeCore, !driver.isEmpty else { return [] }
        let marker = "-\(driver)-"
        var list: [[String: Any]] = []
        for key in options.keys.sorted() where key.hasPrefix("fbneo-cheat-") && key.contains(marker) {
            guard let cut = key.range(of: marker) else { continue }
            let display = String(key[cut.upperBound...]).replacingOccurrences(of: "_", with: " ").trimmed
            if display.isEmpty { continue }
            let value = options[key] ?? ""
            list.append(["key": key, "name": display, "raw": display, "on": !value.hasPrefix("0 ")])
            if list.count >= 400 { break }
        }
        return list
    }

    func setArcadeCheat(key: String, on: Bool) -> Bool {
        guard key.hasPrefix("fbneo-cheat-") else { return false }
        var rest = key.dropFirst("fbneo-cheat-".count)
        guard let firstDash = rest.firstIndex(of: "-") else { return false }
        rest = rest[rest.index(after: firstDash)...]
        if let secondDash = rest.firstIndex(of: "-") {
            rest = rest[rest.index(after: secondDash)...]
        }
        let display = String(rest).replacingOccurrences(of: "_", with: " ").trimmed
        guard !display.isEmpty else { return false }
        setOption(key, on ? "1 - \(display)" : "0 - Disabled")
        return true
    }

    fileprivate func video(_ data: UnsafeRawPointer?, _ width: UInt32, _ height: UInt32, _ pitch: Int) {
        if hardwareRendering {
            // HW 模式下核心只给一个标记（`RETRO_HW_FRAME_BUFFER_VALID` 或 NULL=重复帧），
            // 真正的内容在我们给它的 FBO 里。
            guard let target = renderTarget else { return }
            if let buffer = target.presentFrame() { onHWVideo?(buffer) }
            return
        }
        guard let data, width > 0, height > 0 else { return }
        let w = Int(width), h = Int(height)
        let bytesPerRow = w * 4
        guard let out = malloc(bytesPerRow * h) else { return }
        let dst = out.assumingMemoryBound(to: UInt8.self)
        switch pixelFormat {
        case .xrgb8888:
            let src = data.assumingMemoryBound(to: UInt32.self)
            let srcPitch = pitch / 4
            for y in 0..<h {
                let row = src.advanced(by: y * srcPitch)
                for x in 0..<w {
                    let pixel = row[x]
                    let offset = y * bytesPerRow + x * 4
                    dst[offset] = UInt8(pixel & 0xFF)
                    dst[offset + 1] = UInt8((pixel >> 8) & 0xFF)
                    dst[offset + 2] = UInt8((pixel >> 16) & 0xFF)
                    dst[offset + 3] = 255
                }
            }
        case .rgb565:
            let src = data.assumingMemoryBound(to: UInt16.self)
            let srcPitch = pitch / 2
            for y in 0..<h {
                let row = src.advanced(by: y * srcPitch)
                for x in 0..<w {
                    let pixel = row[x]
                    let offset = y * bytesPerRow + x * 4
                    dst[offset] = UInt8(pixel & 0x1F) << 3
                    dst[offset + 1] = UInt8((pixel >> 5) & 0x3F) << 2
                    dst[offset + 2] = UInt8((pixel >> 11) & 0x1F) << 3
                    dst[offset + 3] = 255
                }
            }
        case .rgb1555:
            let src = data.assumingMemoryBound(to: UInt16.self)
            let srcPitch = pitch / 2
            for y in 0..<h {
                let row = src.advanced(by: y * srcPitch)
                for x in 0..<w {
                    let pixel = row[x]
                    let offset = y * bytesPerRow + x * 4
                    dst[offset] = UInt8(pixel & 0x1F) << 3
                    dst[offset + 1] = UInt8((pixel >> 5) & 0x1F) << 3
                    dst[offset + 2] = UInt8((pixel >> 10) & 0x1F) << 3
                    dst[offset + 3] = 255
                }
            }
        }
        let frame = VideoFrame(width: w, height: h, bytesPerRow: bytesPerRow, pixels: out)
        if let onVideo { onVideo(frame) } else { frame.freeBuffer() }
    }

    fileprivate func audioBatch(_ data: UnsafePointer<Int16>?, _ frames: Int) -> Int {
        guard let data, frames > 0 else { return 0 }
        let buffer = UnsafeBufferPointer(start: data, count: frames * 2)
        onAudio?(Array(buffer))
        return frames
    }

    fileprivate func pollInput() {}

    fileprivate func input(port: UInt32, device: UInt32, index: UInt32, id: UInt32) -> Int16 {
        if device == 1 { return inputState.pressed(port: port, id: id) ? 1 : 0 } // RETRO_DEVICE_JOYPAD
        if device == 5, index == 0 { return inputState.axis(port: port, id: id) } // RETRO_DEVICE_ANALOG 左摇杆
        return 0
    }
}

private func retroEnvironment(_ command: UInt32, _ data: UnsafeMutableRawPointer?) -> Bool {
    LibretroCore.active?.environment(command, data) ?? false
}

extension StringProtocol {
    var trimmed: String { String(self).trimmingCharacters(in: .whitespacesAndNewlines) }
}

private func retroVideoRefresh(_ data: UnsafeRawPointer?, _ width: UInt32, _ height: UInt32, _ pitch: Int) {
    LibretroCore.active?.video(data, width, height, pitch)
}

/// 核心通过这两个 C 入口拿渲染目标与 GL 函数指针。
private func hwCurrentFramebuffer() -> UInt {
    UInt(LibretroCore.active?.hardwareFramebuffer ?? 0)
}

private func hwProcAddress(_ name: UnsafePointer<CChar>?) -> UnsafeMutableRawPointer? {
    guard let name else { return nil }
    return GLRenderTarget.procAddress(String(cString: name))
}

private func retroAudioSample(_ left: Int16, _ right: Int16) {
    LibretroCore.active?.onAudio?([left, right])
}

private func retroAudioSampleBatch(_ data: UnsafePointer<Int16>?, _ frames: Int) -> Int {
    LibretroCore.active?.audioBatch(data, frames) ?? 0
}

private func retroInputPoll() {
    LibretroCore.active?.pollInput()
}

private func retroInputState(_ port: UInt32, _ device: UInt32, _ index: UInt32, _ id: UInt32) -> Int16 {
    LibretroCore.active?.input(port: port, device: device, index: index, id: id) ?? 0
}
