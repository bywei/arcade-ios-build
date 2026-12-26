import Foundation

/// 联机传输层：一条 WebSocket 上跑房间指令与锁步帧事件，字段与服务端 `NetplayRooms` 对齐。
/// 协议版本固定 v=1；所有回调都回到主线程。
final class NetplayWire {
    struct FrameEvent {
        let epoch: Int64
        let frame: Int64
        let masks: (first: UInt16, second: UInt16)
        let catchup: Bool
    }

    private let queue = DispatchQueue(label: "org.childhood.arcade.netplay.wire")
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var pingTimer: DispatchSourceTimer?
    private var generation = 0
    private var sequence = 0
    private var pending: [Int: Int64] = [:]

    private(set) var state = "IDLE"
    private(set) var seat = 0
    private(set) var roomId: String?
    private(set) var epoch: Int64 = 0
    private(set) var nextFrame: Int64 = 0

    var onJoined: ((Int, String, Int64) -> Void)?
    var onRoster: (([[String: Any]]) -> Void)?
    var onStart: ((Int64, Int64) -> Void)?
    var onRunning: (() -> Void)?
    var onFrame: ((FrameEvent) -> Void)?
    var onSnapshotRequest: ((Int64, Int64) -> Void)?
    var onSnapshot: (([String: Any]) -> Void)?
    var onPaused: ((String) -> Void)?
    var onEnded: (() -> Void)?
    var onFailure: ((String) -> Void)?
    var onDisconnected: ((String) -> Void)?
    /// 取本机当前按键掩码：每帧随 ACK 一起上报，锁步靠它推进。
    var maskProvider: (() -> UInt16)?

    /// ticket 必须是 43 字符 base64url；fingerprint 必须是 64 位小写十六进制。
    func connect(base: String, ticket: String, fingerprint: String, roomId: String?, spectator: Bool) -> String? {
        guard ticket.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            return "联机票据格式不正确"
        }
        guard fingerprint.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            return "兼容性指纹格式不正确"
        }
        guard var components = URLComponents(string: base.replacingOccurrences(of: "http", with: "ws", options: [.anchored, .caseInsensitive])) else {
            return "服务器地址无效"
        }
        let basePath = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.path = basePath + "/app/arcade/netplay/ws"
        components.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
        guard let url = components.url else { return "服务器地址无效" }

        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 20
        configuration.waitsForConnectivity = false
        let session = URLSession(configuration: configuration)
        var request = URLRequest(url: url)
        // 服务端 allowed-origins 只放行安卓 WebView 的源；原生客户端补同一个 Origin 最稳。
        request.setValue("https://appassets.androidplatform.net", forHTTPHeaderField: "Origin")
        request.setValue("childhood-arcade-ios", forHTTPHeaderField: "User-Agent")
        let socket = session.webSocketTask(with: request)
        socket.maximumMessageSize = 1 << 20

        queue.sync {
            closeLocked(notify: false)
            generation += 1
            let current = generation
            self.session = session
            self.task = socket
            self.state = "CONNECTING"
            self.seat = 0
            self.roomId = nil
            self.epoch = 0
            self.nextFrame = 0
            self.sequence = 0
            self.pending = [:]
            socket.resume()
            listen(socket, generation: current)
            // onopen 在 WebSocket 里没有独立回调，用一次 ping 判定握手完成后再发 JOIN/CREATE。
            socket.sendPing { [weak self] error in
                guard let self else { return }
                self.queue.async {
                    guard current == self.generation else { return }
                    if let error {
                        self.fail("无法连接联机节点：\(error.localizedDescription)")
                        return
                    }
                    self.sendLocked([
                        "type": roomId == nil ? "CREATE" : "JOIN",
                        "roomId": roomId ?? "",
                        "role": spectator ? "SPECTATOR" : "PLAYER",
                        "fingerprint": fingerprint
                    ])
                    self.startPing()
                }
            }
        }
        return nil
    }

    func ready() -> String? {
        queue.sync {
            guard state == "WAITING", seat > 0 else { return "只有已入座的玩家可以准备" }
            return sendLocked(["type": "READY"])
        }
    }

    func start() -> String? {
        queue.sync {
            guard state == "WAITING", seat == 1 else { return "只有房主可以开始游戏" }
            return sendLocked(["type": "START"])
        }
    }

    func synced(snapshotId: String) -> String? {
        queue.sync {
            guard state == "SYNCING" else { return "当前不在同步阶段" }
            return sendLocked(["type": "SYNCED", "epoch": epoch, "frame": nextFrame, "snapshotId": snapshotId])
        }
    }

    func input(frame: Int64, mask: UInt16) -> String? {
        queue.sync {
            guard state == "RUNNING", seat > 0 else { return "当前不能上报输入" }
            guard frame >= nextFrame, frame - nextFrame < 120, pending.count < 120 else { return "输入帧过期" }
            sequence += 1
            let value = sequence
            pending[value] = frame
            return sendLocked(["type": "INPUT", "epoch": epoch, "frame": frame, "sequence": value, "mask": Int(mask)])
        }
    }

    /// 帧事件之后的上报：ACK + 下一帧输入，必须在锁步队列内部完成。
    private func advanceLocked(_ finished: Int64) {
        guard seat > 0 else { nextFrame += 1; return }
        _ = sendLocked(["type": "ACK", "epoch": epoch, "frame": finished])
        nextFrame += 1
        reportInputLocked()
    }

    private func reportInputLocked() {
        guard state == "RUNNING", seat > 0, pending.count < 120 else { return }
        sequence += 1
        let value = sequence
        pending[value] = nextFrame
        _ = sendLocked([
            "type": "INPUT",
            "epoch": epoch,
            "frame": nextFrame,
            "sequence": value,
            "mask": Int(maskProvider?() ?? 0)
        ])
    }

    func close() {
        queue.sync { closeLocked(notify: true) }
    }

    // MARK: - 内部

    private func startPing() {
        pingTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 15, repeating: 15)
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            if let error = self.sendLocked(["type": "PING"]) {
                self.fail(error)
                return
            }
            self.task?.sendPing { [weak self] error in
                guard let self, let error else { return }
                self.queue.async { self.fail("联机连接已断开：\(error.localizedDescription)") }
            }
        }
        timer.resume()
        pingTimer = timer
    }

    private func listen(_ socket: URLSessionWebSocketTask, generation: Int) {
        socket.receive { [weak self] result in
            guard let self else { return }
            self.queue.async {
                guard generation == self.generation, self.task === socket else { return }
                switch result {
                case .failure(let error):
                    self.fail(error.localizedDescription)
                case .success(let message):
                    self.listen(socket, generation: generation)
                    switch message {
                    case .string(let text): self.receiveLocked(text)
                    case .data(let data): self.receiveLocked(String(decoding: data, as: UTF8.self))
                    @unknown default: break
                    }
                }
            }
        }
    }

    private func receiveLocked(_ text: String) {
        guard let data = text.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = object["type"] as? String else {
            fail("联机协议数据无法解析")
            return
        }
        if let version = (object["v"] as? NSNumber)?.intValue, version != 1 {
            fail("联机协议版本不一致，请升级客户端")
            return
        }
        let number: (String) -> Int64? = { key in
            guard let value = object[key] as? NSNumber, value.doubleValue >= 0,
                  value.doubleValue <= 9_007_199_254_740_991, value.doubleValue == value.doubleValue.rounded() else { return nil }
            return value.int64Value
        }
        switch type {
        case "JOINED":
            guard let seatValue = (object["seat"] as? NSNumber)?.intValue, (0...2).contains(seatValue),
                  let joinedRoom = object["roomId"] as? String else {
                fail("入座信息不正确")
                return
            }
            seat = seatValue
            roomId = joinedRoom
            state = "WAITING"
            let joinedEpoch = (object["epoch"] as? NSNumber)?.int64Value ?? 0
            deliver { $0.onJoined?(seatValue, joinedRoom, joinedEpoch) }
        case "ROOM":
            let members = (object["members"] as? [[String: Any]]) ?? []
            deliver { $0.onRoster?(members) }
        case "START":
            guard let startEpoch = number("epoch"), startEpoch > epoch, let startFrame = number("frame") else {
                fail("开始帧信息不正确")
                return
            }
            epoch = startEpoch
            nextFrame = startFrame
            pending = [:]
            sequence = 0
            state = "SYNCING"
            deliver { $0.onStart?(startEpoch, startFrame) }
        case "SNAPSHOT_REQUEST":
            guard let value = number("frame") else { return }
            deliver { $0.onSnapshotRequest?(self.epoch, value) }
        case "SNAPSHOT":
            deliver { $0.onSnapshot?(object) }
        case "RUNNING":
            guard state == "SYNCING", number("epoch") == epoch, number("frame") == nextFrame else {
                fail("同步完成帧不一致")
                return
            }
            state = "RUNNING"
            deliver { $0.onRunning?() }
            reportInputLocked()
        case "FRAME":
            guard state == "RUNNING", number("epoch") == epoch, number("frame") == nextFrame,
                  let values = object["masks"] as? [NSNumber], values.count == 2,
                  values.allSatisfy({ $0.intValue >= 0 && $0.intValue <= 65535 }) else {
                fail("游戏帧顺序不一致")
                return
            }
            let event = FrameEvent(epoch: epoch, frame: nextFrame,
                                   masks: (UInt16(values[0].intValue), UInt16(values[1].intValue)),
                                   catchup: (object["catchup"] as? Bool) ?? false)
            onFrame?(event)
            guard state == "RUNNING" else { return }
            advanceLocked(event.frame)
        case "INPUT_ACK":
            if let value = (object["sequence"] as? NSNumber)?.intValue { pending.removeValue(forKey: value) }
        case "INPUT_SKIPPED":
            if let value = (object["sequence"] as? NSNumber)?.intValue { pending.removeValue(forKey: value) }
        case "PAUSED":
            state = "PAUSED"
            let reason = object["reason"] as? String ?? ""
            deliver { $0.onPaused?(reason) }
        case "ENDED":
            state = "ENDED"
            closeLocked(notify: false)
            deliver { $0.onEnded?() }
        case "ERROR":
            let code = object["error"] as? String ?? "联机失败"
            deliver { $0.onFailure?(code) }
        default:
            break
        }
    }

    @discardableResult
    private func sendLocked(_ message: [String: Any]) -> String? {
        guard let socket = task, socket.state == .running else { return "联机连接尚未就绪" }
        var payload = message
        payload["v"] = 1
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return "联机消息无法编码" }
        socket.send(.string(text)) { [weak self] error in
            guard let self, let error else { return }
            self.queue.async { self.fail(error.localizedDescription) }
        }
        return nil
    }

    private func deliver(_ block: @escaping (NetplayWire) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            block(self)
        }
    }

    private func fail(_ message: String) {
        guard state != "IDLE", state != "ENDED" else { return }
        let wasConnected = roomId != nil
        closeLocked(notify: false)
        deliver { $0.onFailure?(message) }
        if wasConnected { deliver { $0.onDisconnected?(message) } }
    }

    private func closeLocked(notify: Bool) {
        generation += 1
        pingTimer?.cancel()
        pingTimer = nil
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil
        state = "IDLE"
        seat = 0
        pending = [:]
        epoch = 0
        if notify { deliver { $0.onDisconnected?("已离开房间") } }
    }
}
