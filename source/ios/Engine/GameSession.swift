import Foundation
import UIKit
import CryptoKit
import CoreVideo

/// 一局游戏的运行会话：核心线程 + 视频/音频 + 存档。
/// 联机时会话从“自由跑”切到“受控步进”：暂停定时器，由远端帧事件驱动 `runFrame`。
final class GameSession {
    private let queue = DispatchQueue(label: "org.childhood.arcade.engine", qos: .userInteractive)
    private var timer: DispatchSourceTimer?
    private var core: LibretroCore?
    private(set) var game: GameRow?
    private(set) var running = false
    /// 已执行帧数：联机快照与兼容性指纹要用到。
    private(set) var frames: UInt64 = 0
    /// 受控步进标记：联机期间本地按键只记录掩码，不再直接写核心。
    private(set) var netplayActive = false
    /// 本机按键掩码（位序与 libretro joypad id 一致）。
    private var localMask: UInt16 = 0

    let screen = MetalScreen()
    let audio = AudioOutput()
    private let store: GameStore
    private let saves: SaveStore

    var onExit: (() -> Void)?
    var onError: ((String) -> Void)?

    /// 投屏接管：帧改送编码器而非屏幕上（托管期手机不显示画面）。
    var streamVideoSink: ((CVPixelBuffer) -> Void)?
    var streamAudioSink: (([Int16]) -> Void)?
    /// 投屏时是否在手机本地同时显示画面。默认关：只显示投屏状态页，省一次整帧上屏的功耗。
    var mirrorDuringStream = false

    var engineId: String {
        guard let coreInfo = game.flatMap({ CoreRegistry.shared.core(forPlatform: $0.platform) }) else {
            return "libretro-unknown"
        }
        return "libretro-" + coreInfo.prefix.trimmingCharacters(in: CharacterSet(charactersIn: "_"))
    }

    /// 核心家族名：与安卓 `libfceumm.so` 归一后同值（`fceumm`），联机指纹只认这个。
    var coreFamily: String {
        var name = engineId
        if name.hasPrefix("libretro-") { name = String(name.dropFirst("libretro-".count)) }
        if name.hasPrefix("lib") { name = String(name.dropFirst(3)) }
        if name.hasSuffix(".so") { name = String(name.dropLast(3)) }
        while name.hasSuffix("_") { name = String(name.dropLast()) }
        return name
    }

    /// 跨端可复算的摘要（小写 hex），用于把字符串比较统一成 64 位指纹字段。
    static func compatDigest(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    var romHash: String { game?.romHash ?? "" }
    var fps: Double { core?.avInfo.timing.fps ?? 60 }
    var localButtonMask: UInt16 { localMask }

    init(store: GameStore, saves: SaveStore) {
        self.store = store
        self.saves = saves
    }

    func start(game: GameRow, completion: @escaping (Bool, String?) -> Void) {
        guard !running else { completion(false, "已有游戏在运行"); return }
        guard let coreInfo = CoreRegistry.shared.core(forPlatform: game.platform) else {
            completion(false, "平台 \(game.platform) 暂无可用核心")
            return
        }
        // system 目录只放 BIOS 与街机依赖：libretro 核心只在这里找运行依赖文件。
        guard let core = LibretroCore(prefix: coreInfo.prefix, systemDirectory: Paths.bios) else {
            completion(false, "核心未随包提供：\(coreInfo.prefix)")
            return
        }
        guard let url = try? Paths.resolve(relative: game.path) else {
            completion(false, "游戏文件缺失")
            return
        }
        self.core = core
        self.game = game
        core.onVideo = { [weak self] frame in self?.screen.present(frame) }
        // PSP 走硬件渲染：核心画进共享 IOSurface 的 FBO，这里直接拿到 CVPixelBuffer。
        core.onHWVideo = { [weak self] buffer in
            guard let self else { return }
            if let sink = self.streamVideoSink {
                sink(buffer)
                // 打开"手机镜像"时才在本地也画一帧；默认不画，避免多一次上屏开销。
                if self.mirrorDuringStream { self.screen.present(buffer) }
            } else {
                self.screen.present(buffer)
            }
        }
        core.onAudio = { [weak self] samples in
            guard let self else { return }
            if let sink = self.streamAudioSink { sink(samples) } else { self.audio.enqueue(samples) }
        }
        core.start()
        guard core.loadGame(path: url) else {
            core.unload()
            self.core = nil
            completion(false, "核心加载游戏失败")
            return
        }
        if let battery = batteryURL(gameID: game.id).flatMap({ try? Data(contentsOf: $0) }) {
            core.loadBattery(battery)
        }
        audio.start()
        frames = 0
        netplayActive = false
        localMask = 0
        startFreeRun()
        running = true
        try? store.markPlayed(id: game.id)
        completion(true, nil)
    }

    private func startFreeRun() {
        timer?.cancel()
        let fps = max(30.0, min(120.0, core?.avInfo.timing.fps ?? 60))
        let source = DispatchSource.makeTimerSource(queue: queue)
        source.schedule(deadline: .now(), repeating: 1.0 / fps, leeway: .milliseconds(1))
        source.setEventHandler { [weak self] in
            guard let self, !self.netplayActive else { return }
            self.core?.runFrame()
            self.frames += 1
        }
        source.resume()
        timer = source
    }

    func stop() {
        guard running else { return }
        timer?.cancel(); timer = nil
        running = false
        netplayActive = false
        queue.sync {
            guard let core, let game else { return }
            if let battery = core.batterySave() {
                let url = batteryURL(gameID: game.id)
                try? FileManager.default.createDirectory(at: url?.deletingLastPathComponent() ?? Paths.saves, withIntermediateDirectories: true)
                if let url { try? battery.write(to: url, options: .atomic) }
            }
            if let state = core.serialize() {
                try? saves.rotateExitSave(gameId: game.id, data: state)
            }
            core.unload()
        }
        core = nil
        audio.stop()
        screen.clear()
        game = nil
    }

    func press(button: UInt32, down: Bool, player: Int = 1) {
        if netplayActive {
            // 锁步：本地按键只记录掩码，等远端帧事件统一写入核心。
            if down { localMask |= (UInt16(1) << UInt16(button)) } else { localMask &= ~(UInt16(1) << UInt16(button)) }
            return
        }
        core?.inputState.set(port: UInt32(max(0, player - 1)), button: button, down: down)
    }

    func reset() { core?.reset() }

    /// 电视虚拟手柄输入：16 位按键掩码 + 左摇杆（与安卓 `core.remote` 同语义）。
    func remote(mask: UInt16, x: Int16, y: Int16) {
        guard let core else { return }
        for button in UInt16(0)..<16 {
            core.inputState.set(port: 0, button: UInt32(button), down: (mask & (UInt16(1) << button)) != 0)
        }
        core.inputState.setAxis(port: 0, x: x, y: y)
    }

    func pauseCore(_ paused: Bool) { core?.pause(paused) }

    func saveState(slot: Int = 0) -> Bool {
        guard let core, let game, let data = core.serialize() else { return false }
        return (try? saves.write(gameId: game.id, slot: slot, data: data, label: nil)) != nil
    }

    func loadState(slot: Int = 0) -> Bool {
        guard let core, let game, let data = try? saves.read(gameId: game.id, slot: slot) else { return false }
        return core.unserialize(data)
    }

    func applyCheats(_ codes: [String]) {
        core?.applyCheats(codes.enumerated().map { (index: UInt32($0.offset), code: $0.element) })
    }

    /// 即时序列化（用于桥契约 session.snapshot / 退出存档）。
    func snapshot() -> Data? { core?.serialize() }

    /// 联机快照：与安卓同构的信封，`state.format` 固定 libretro-base64。
    func netplayEnvelope() -> [String: Any]? {
        guard let core, let game, let data = core.serialize() else { return nil }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return [
            "schema": 1,
            "engine": engineId,
            "hash": game.romHash,
            "frames": Int(frames),
            "state": [
                "format": "libretro-base64",
                "data": data.base64EncodedString(),
                "bytes": data.count,
                "sha256": digest
            ]
        ]
    }

    /// 应用联机快照：严格校验引擎、游戏与内容摘要，任何不符都保留本机现状。
    func applyNetplayEnvelope(_ envelope: [String: Any]) -> String? {
        guard let core, let game else { return "当前没有正在运行的游戏" }
        guard (envelope["schema"] as? NSNumber)?.intValue == 1 else { return "联机进度格式不受支持" }
        guard let engine = envelope["engine"] as? String, engine == engineId else {
            return "两端模拟器核心不同，无法同步进度"
        }
        guard let hash = envelope["hash"] as? String, hash == game.romHash else {
            return "两端游戏文件不同，无法同步进度"
        }
        guard let state = envelope["state"] as? [String: Any],
              (state["format"] as? String) == "libretro-base64",
              let encoded = state["data"] as? String,
              let bytes = (state["bytes"] as? NSNumber)?.intValue, bytes > 0, bytes <= 16 * 1024 * 1024,
              let expect = state["sha256"] as? String,
              let data = Data(base64Encoded: encoded), data.count == bytes else {
            return "联机进度内容不完整"
        }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard digest == expect.lowercased() else { return "联机进度校验失败" }
        return core.unserialize(data) ? nil : "联机进度无法写入核心"
    }

    // MARK: - 联机步进

    /// 进入受控步进：停掉自由定时器，保留核心与画面。
    func beginNetplay() -> Bool {
        guard running, core != nil else { return false }
        timer?.cancel(); timer = nil
        netplayActive = true
        localMask = 0
        queue.sync {
            core?.inputState.buttons[0] = 0
            core?.inputState.buttons[1] = 0
        }
        return true
    }

    /// 退出受控步进，恢复自由跑。
    func endNetplay() {
        guard netplayActive else { return }
        netplayActive = false
        localMask = 0
        queue.sync {
            core?.inputState.buttons[0] = 0
            core?.inputState.buttons[1] = 0
        }
        if running { startFreeRun() }
    }

    /// 按远端帧执行一次：先把两个端口的输入写进核心，再跑一帧。
    @discardableResult
    func stepNetplay(mask0: UInt16, mask1: UInt16) -> UInt64 {
        queue.sync {
            core?.inputState.buttons[0] = mask0
            core?.inputState.buttons[1] = mask1
            core?.runFrame()
            frames += 1
        }
        return frames
    }

    /// 兼容性指纹：canonical 字段与安卓 `NetplayCompatibility` 同构，但取值改成**两端都能算**的口径。
    /// 核心只以家族名 + 协议版本参与，不再暴露 dylib/.so 二进制摘要；
    /// 核心选项表两端表示法不同（安卓是排序后的选项数组、iOS 是核心下发的键值），放进来会让
    /// iOS 与 Android 永远匹配不上，因此固定为 `[]`，配置差异交给对局内表现暴露。
    func compatibility() -> [String: Any]? {
        guard let game, game.romHash.count == 64 else { return nil }
        let canonical = [
            "gameHash=\(game.romHash.lowercased())",
            "coreId=\(coreFamily)",
            "coreHash=\(Self.compatDigest("arcade-core:\(coreFamily):1"))",
            "biosHashes=",
            "coreOptions=[]",
            "dipSwitches=core-default-and-snapshot",
            "region=\(core?.region ?? 0)",
            "inputSchema=1",
            "saveStateSchema=1"
        ].joined(separator: "\n")
        return [
            "fingerprint": Self.compatDigest(canonical),
            "engine": coreFamily,
            "gameHash": game.romHash,
            "fps": core?.avInfo.timing.fps ?? 60,
            "inputMapping": [8, 0, 2, 3, 4, 5, 6, 7]
        ]
    }

    private func batteryURL(gameID: String) -> URL? {
        let dir = Paths.saves.appendingPathComponent(gameID, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("battery.srm")
    }
}
