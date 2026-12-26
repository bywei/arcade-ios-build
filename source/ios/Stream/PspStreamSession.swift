import Foundation
import UIKit
import CoreVideo
import Combine

/// PSP 投屏会话（手机是主机、电视是显示端）。
/// 与安卓 `PspStreamSession.host()` 一一对应：WSS 配对 → 媒体密钥协商 → 核心出帧 → H.264/AAC → SRTP/RTP → UDP。
/// 托管期约定：手机不显示游戏画面，只显示投屏状态与本机存档/继续入口。
final class PspStreamSession: ObservableObject {
    enum Phase: Equatable {
        case idle
        case connecting
        case waiting
        case ready

        var label: String {
            switch self {
            case .idle: return "未投屏"
            case .connecting: return "正在连接电视"
            case .waiting: return "等待电视首帧"
            case .ready: return "已在电视上运行"
            }
        }
    }

    static let shared = PspStreamSession()

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var status = ""
    @Published private(set) var television = "电视"
    @Published private(set) var padConnected = false
    @Published private(set) var active = false
    @Published private(set) var invitation = ""
    /// 电视端能否自己跑 PSP（`accepted.localPlay`）。false 表示电视只会接流。
    @Published private(set) var televisionRunsLocally = false

    /// 投屏时是否在手机本地同时显示画面。默认关（托管期约定：手机只留状态页）。
    /// 打开后核心帧除了进编码器，还会走一次本机 Metal 上屏，代价是多一份 GPU 与功耗。
    @Published var mirrorLocal: Bool = UserDefaults.standard.bool(forKey: "psp.mirror") {
        didSet {
            UserDefaults.standard.set(mirrorLocal, forKey: "psp.mirror")
            game?.mirrorDuringStream = mirrorLocal
        }
    }

    private let queue = DispatchQueue(label: "org.childhood.arcade.psp-session")
    private weak var game: GameSession?
    private var wire: StreamWire?
    private var rtp: RtpSender?
    private var video: H264Encoder?
    private var audio: AacEncoder?
    private var heartbeat: DispatchSourceTimer?
    private var scaler: StreamScaler?
    private var stopped = false
    private var created: Double = 0
    private var lastEncode: Double = 0
    private var lastIdr: Double = 0
    private var received = -1
    private var running = true
    private let mirrorLock = NSLock()
    private var phaseMirror: Phase = .idle

    private var trust: String {
        get { UserDefaults.standard.string(forKey: "psp.trust") ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: "psp.trust") }
    }

    private init() {}

    var lastTelevision: String {
        UserDefaults.standard.string(forKey: "psp.television") ?? ""
    }

    // MARK: - 生命周期

    func start(game: GameSession, invitation text: String) {
        guard !active else { return }
        let parsed: StreamInvitation
        do {
            parsed = try StreamInvitation.parse(text)
        } catch {
            publish(phase: .idle, status: (error as? StreamFailure)?.message ?? "配对地址无效")
            return
        }
        guard SrtpContext.available else {
            publish(phase: .idle, status: "当前构建缺少媒体加密库，无法投屏")
            return
        }
        self.game = game
        game.mirrorDuringStream = mirrorLocal
        active = true
        stopped = false
        running = true
        received = -1
        created = ProcessInfo.processInfo.systemUptime
        padConnected = false
        invitation = text
        publish(phase: .connecting, status: "正在连接电视")

        queue.async { [weak self] in
            self?.run(parsed)
        }
    }

    func stop(reason: String? = nil) {
        queue.async { [weak self] in
            guard let self, !self.stopped else { return }
            self.stopped = true
            self.cleanup()
            if let reason {
                self.publish(phase: .idle, status: reason)
            } else {
                self.publish(phase: .idle, status: "投屏已结束，可在手机继续游戏")
            }
        }
    }

    private func cleanup() {
        heartbeat?.cancel()
        heartbeat = nil
        wire?.close()
        wire = nil
        rtp = nil
        video = nil
        audio = nil
        scaler = nil
        if let game {
            game.streamVideoSink = nil
            game.streamAudioSink = nil
            game.mirrorDuringStream = false
        }
        let ready = currentPhase == .ready
        publish(phase: .idle, status: ready ? "投屏已结束" : (status.isEmpty ? "投屏已结束" : status))
        DispatchQueue.main.async { [weak self] in
            self?.active = false
            self?.padConnected = false
            self?.televisionRunsLocally = false
        }
    }

    private var currentPhase: Phase {
        mirrorLock.lock()
        defer { mirrorLock.unlock() }
        return phaseMirror
    }

    private func currentPhase<T>(_ body: (Phase) -> T) -> T {
        mirrorLock.lock()
        defer { mirrorLock.unlock() }
        return body(phaseMirror)
    }

    private func publish(phase newPhase: Phase? = nil, status text: String? = nil) {
        if let newPhase {
            mirrorLock.lock()
            phaseMirror = newPhase
            mirrorLock.unlock()
        }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if let newPhase { self.phase = newPhase }
            if let text, !text.isEmpty { self.status = text }
        }
    }

    // MARK: - 主流程

    private func run(_ invitation: StreamInvitation) {
        do {
            let wire = try StreamWire(invitation: invitation)
            self.wire = wire
            wire.onMessage = { [weak self] message in self?.handle(message) }
            wire.onClosed = { [weak self] reason in
                guard let self, !self.stopped else { return }
                self.stopped = true
                self.cleanup()
                self.publish(phase: .idle, status: reason ?? "电视连接已结束")
            }
            // WebSocket 握手完成后才能发首帧 hello，否则 URLSession 会直接以“未连接”失败。
            wire.onOpen = { [weak self] in
                guard let self, let wire = self.wire else { return }
                do {
                    let title = self.game?.game?.title ?? "PSP 游戏"
                    let phone = UIDevice.current.model
                    try wire.send([
                        "type": "hello",
                        "phone": phone.isEmpty ? "iPhone" : phone,
                        "title": title,
                        "resume": self.trust,
                    ])
                    self.publish(phase: .connecting,
                                 status: self.trust.isEmpty ? "请在电视上选择允许" : "正在恢复电视连接")
                } catch {
                    self.fail((error as? StreamFailure)?.message ?? "无法连接电视")
                }
            }
            wire.connect()

            // 电视确认与媒体协商都在 accepted 里，超时由这里的看门狗兜住。
            schedule(timeout: 50) { [weak self] in
                guard let self, self.currentPhase == .connecting else { return }
                self.fail("等待电视确认超时")
            }
        } catch {
            fail((error as? StreamFailure)?.message ?? "无法连接电视")
        }
    }

    private func handle(_ message: [String: Any]) {
        let type = message["type"] as? String ?? ""
        switch type {
        case "accepted":
            accept(message)
        case "rejected":
            fail(message["message"] as? String ?? "电视未接受配对")
        case "heartbeat":
            let pad = message["pad"] as? Bool ?? false
            DispatchQueue.main.async { [weak self] in self?.padConnected = pad }
        case "ready":
            guard currentPhase != .ready else { break }
            publish(phase: .ready, status: "电视已就绪" + (padConnected ? "，请在电视继续游戏" : "，等待电视手柄"))
        case "input":
            guard running else { break }
            let sequence = message["sequence"] as? Int ?? -1
            let mask = message["mask"] as? Int ?? 0
            let x = message["x"] as? Int ?? 0
            let y = message["y"] as? Int ?? 0
            guard sequence > received, (0...65535).contains(mask),
                  abs(x) <= 32767, abs(y) <= 32767 else { break }
            received = sequence
            let buttons = UInt16(truncatingIfNeeded: mask)
            game?.remote(mask: buttons, x: Int16(clamping: x), y: Int16(clamping: y))
        case "pause":
            running = false
            game?.pauseCore(true)
            publish(status: "电视已暂停游戏")
        case "resume":
            running = true
            game?.pauseCore(false)
            publish(status: "电视已继续游戏")
        case "state":
            running = message["running"] as? Bool ?? true
            if !running {
                game?.remote(mask: 0, x: 0, y: 0)
            }
            game?.pauseCore(!running)
        case "save":
            save(andEnd: message["end"] as? Bool ?? false)
        case "ended":
            let text = message["message"] as? String ?? "投屏已结束"
            queue.async { [weak self] in
                guard let self, !self.stopped else { return }
                self.stopped = true
                self.cleanup()
                self.publish(phase: .idle, status: text)
            }
        default:
            break
        }
    }

    private func accept(_ message: [String: Any]) {
        guard let resume = message["resume"] as? String, isValidResume(resume),
              let port = message["port"] as? Int, (1024...65535).contains(port),
              let keyText = message["key"] as? String,
              let televisionKey = Data(base64Encoded: keyText), televisionKey.count == 30,
              let profileText = message["profile"] as? String,
              let profile = PspProfile(rawValue: profileText) else {
            fail(message["message"] as? String ?? "电视未接受配对")
            return
        }
        trust = resume
        let label = message["television"] as? String ?? "电视"
        // 电视自己能不能跑 PSP：新电视端会带 localPlay；老协议没有这个字段，按“只能接流”处理。
        let localPlay = message["localPlay"] as? Bool ?? false
        UserDefaults.standard.set(label, forKey: "psp.television")
        DispatchQueue.main.async { [weak self] in
            self?.television = label
            self?.padConnected = false
            self?.televisionRunsLocally = localPlay
        }
        publish(phase: .waiting, status: localPlay ? "电视可本地运行，仍按投屏继续" : "电视不能本地运行，由手机推送画面")

        guard let wire, let game else { fail("投屏已结束"); return }
        do {
            let phoneKey = Data((0..<30).map { _ in UInt8.random(in: 0...255) })
            let target = StreamInvitation(address: wire.invitation.address, port: port,
                                          pin: wire.invitation.pin, ticket: wire.invitation.ticket)
            let rtp = try RtpSender(invitation: target, outboundKey: phoneKey, inboundKey: televisionKey,
                                    sampleRate: PspProfile.sampleRate)
            self.rtp = rtp
            rtp.onKeyFrameRequest = { [weak self] in self?.requestKeyFrame() }

            // 电视端按 profile 建解码器：分辨率必须与协商一致。
            let video = try H264Encoder(width: profile.width, height: profile.height,
                                        bitrate: profile.bitrate, fps: 30)
            let audio = try AacEncoder(sampleRate: PspProfile.sampleRate)
            self.video = video
            self.audio = audio
            video.onNALs = { [weak self] nals, timeUs in
                guard let self, let rtp = self.rtp else { return }
                do { try rtp.sendVideo(nals, timeUs: timeUs) }
                catch { self.fail((error as? StreamFailure)?.message ?? "电视画面发送失败") }
            }
            video.onFailure = { [weak self] reason in self?.fail(reason) }
            audio.onUnit = { [weak self] unit, timeUs in
                guard let self, let rtp = self.rtp else { return }
                do { try rtp.sendAudio(unit, timeUs: timeUs) }
                catch { self.fail((error as? StreamFailure)?.message ?? "电视声音发送失败") }
            }
            audio.onFailure = { [weak self] reason in self?.fail(reason) }
            self.scaler = StreamScaler(width: profile.width, height: profile.height)

            game.streamVideoSink = { [weak self] buffer in self?.encodeVideo(buffer) }
            game.streamAudioSink = { [weak self] samples in self?.encodeAudio(samples) }

            try wire.send(["type": "media", "port": Int(rtp.localPort), "key": phoneKey.base64EncodedString()])
            rtp.startListening()
            startHeartbeat()
            created = ProcessInfo.processInfo.systemUptime
            publish(phase: .waiting, status: "正在等待电视首帧")
            schedule(timeout: 9) { [weak self] in
                guard let self, self.currentPhase == .waiting else { return }
                self.fail("电视画面等待超时")
            }
        } catch {
            fail((error as? StreamFailure)?.message ?? "无法建立媒体通道")
        }
    }

    private func startHeartbeat() {
        heartbeat?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in
            guard let self, let wire = self.wire, !self.stopped else { return }
            do {
                try wire.send(["type": "heartbeat", "pad": self.padConnected])
            } catch {
                self.fail("控制连接已断开")
            }
            // 电视迟迟不出画面时，每秒补一个关键帧请求（安卓端同策略）。
            let now = ProcessInfo.processInfo.systemUptime
            if self.currentPhase != .ready, now - self.created > 0.8, now - self.lastIdr > 0.8 {
                self.lastIdr = now
                self.requestKeyFrame()
            }
        }
        timer.resume()
        heartbeat = timer
    }

    private func requestKeyFrame() {
        video?.requestKeyFrame()
    }

    private func save(andEnd: Bool) {
        guard let game else { return }
        let ok = game.saveState(slot: 0)
        do {
            try wire?.send(["type": "saved", "error": ok ? "" : "保存失败"])
        } catch {
            // 控制通道断开时不再追发结束消息。
        }
        if andEnd {
            DispatchQueue.main.async { [weak self] in
                self?.status = ok ? "已保存并结束投屏" : "保存失败，投屏仍在继续"
            }
            if ok {
                stop(reason: "已保存并结束投屏")
            }
        }
    }

    private func fail(_ reason: String) {
        guard !stopped else { return }
        stopped = true
        cleanup()
        publish(phase: .idle, status: reason)
    }

    private func schedule(timeout seconds: Double, _ action: @escaping () -> Void) {
        queue.asyncAfter(deadline: .now() + seconds) { [weak self] in
            guard self != nil else { return }
            action()
        }
    }

    private func isValidResume(_ value: String) -> Bool {
        value.count == 48 && value.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
    }

    // MARK: - 编码

    private func encodeVideo(_ buffer: CVPixelBuffer) {
        guard !stopped, running, let video else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastEncode >= 1.0 / 30.0 else { return }
        lastEncode = now
        let timeUs = Int((now - created) * 1_000_000)
        let frame = scaler?.fit(buffer) ?? buffer
        video.encode(frame, timeUs: timeUs)
    }

    private func encodeAudio(_ samples: [Int16]) {
        guard !stopped, running, let audio else { return }
        audio.feed(samples, timeUs: Int((ProcessInfo.processInfo.systemUptime - created) * 1_000_000))
    }
}

/// 电视协商的视频档位（与安卓 `PspStreamMedia.Profile` 一致）。
enum PspProfile: String {
    case standard
    case compatible

    static let sampleRate = 44100

    var width: Int { self == .standard ? 480 : 320 }
    var height: Int { self == .standard ? 272 : 176 }
    var bitrate: Int { self == .standard ? 2_500_000 : 1_200_000 }
}
