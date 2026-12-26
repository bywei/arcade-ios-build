import Foundation
import Combine

struct NetplayRoomRow: Identifiable, Equatable {
    let id: String
    let state: String
    let fingerprint: String
    let members: Int
}

/// 联机协调器：房间生命周期、票据、快照搬运与帧步进，UI 只读这里的状态。
/// 网络与快照处理都放在后台队列，闭包只捕获值类型，回到主线程再改状态。
@MainActor
final class NetplayCoordinator: ObservableObject {
    enum Phase: Equatable {
        case idle
        case preparing
        case waiting
        case syncing
        case running
        case paused
        case ended
        case failed(String)
    }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var rooms: [NetplayRoomRow] = []
    @Published private(set) var seat = 0
    @Published private(set) var roomCode = ""
    @Published private(set) var status = ""
    @Published private(set) var busy = false
    @Published private(set) var signedIn = false
    @Published private(set) var memberCount = 0

    /// 兼容性指纹前 8 位：两端要相等才能同房，界面上直接给用户比对。
    @Published private(set) var fingerprintPrefix = ""

    private var wire: NetplayWire?
    private weak var session: GameSession?

    var inRoom: Bool { !roomCode.isEmpty }
    var canStart: Bool { seat == 1 && phase == .waiting }
    var canReady: Bool { seat == 2 && phase == .waiting }
    var isPlaying: Bool { phase == .running || phase == .syncing || phase == .paused }

    func attach(session: GameSession) {
        self.session = session
        refreshCredentials()
    }

    func refreshCredentials() {
        signedIn = NetplayService.credentials() != nil
        if !signedIn {
            status = "请先回到大厅，用账号登录联机服务器"
        } else if phase == .idle {
            status = ""
        }
    }

    // MARK: - 房间列表

    func loadRooms() {
        guard let credentials = NetplayService.credentials() else {
            refreshCredentials()
            return
        }
        signedIn = true
        busy = true
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let rows = try NetplayService.rooms(credentials).compactMap { item -> NetplayRoomRow? in
                    guard let id = item["roomId"] as? String else { return nil }
                    return NetplayRoomRow(
                        id: id,
                        state: item["state"] as? String ?? "",
                        fingerprint: item["fingerprint"] as? String ?? "",
                        members: (item["members"] as? NSNumber)?.intValue ?? 0
                    )
                }
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.rooms = rows
                    self.busy = false
                    self.status = rows.isEmpty ? "当前没有开放的房间，可以直接创建" : ""
                }
            } catch {
                let message = (error as? NetplayService.Failure)?.message ?? error.localizedDescription
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.rooms = []
                    self.busy = false
                    self.status = message
                }
            }
        }
    }

    // MARK: - 进出房间

    func create() { open(roomId: nil) }

    func join(_ room: NetplayRoomRow) { open(roomId: room.id) }

    private func open(roomId: String?) {
        guard let session, !busy else { return }
        refreshCredentials()
        guard let credentials = NetplayService.credentials() else { return }
        guard let compatibility = session.compatibility(),
              let fingerprint = compatibility["fingerprint"] as? String,
              fingerprint.count == 64 else {
            phase = .failed("无法生成兼容性指纹：请确认游戏文件与核心都在本机")
            return
        }
        guard session.beginNetplay() else {
            phase = .failed("游戏尚未就绪，请重新打开游戏后再联机")
            return
        }
        fingerprintPrefix = String(fingerprint.prefix(8))
        busy = true
        phase = .preparing
        roomCode = ""
        seat = 0
        memberCount = 0
        status = roomId == nil ? "正在创建房间…" : "正在加入房间…"
        let token = credentials.token
        let startBase = credentials.base

        DispatchQueue.global(qos: .userInitiated).async {
            var base = startBase
            do {
                var ticket = try NetplayService.ticket(NetplayService.Credentials(base: base, token: token), roomId: roomId)
                if (ticket["redirect"] as? Bool) == true, let node = ticket["nodeUrl"] as? String {
                    base = NetplayService.normalizeBase(node)
                    ticket = try NetplayService.ticket(NetplayService.Credentials(base: base, token: token), roomId: roomId)
                }
                if let node = ticket["nodeUrl"] as? String, !node.isEmpty {
                    base = NetplayService.normalizeBase(node)
                }
                guard let value = ticket["ticket"] as? String else {
                    throw NetplayService.Failure(message: "房间路由暂时不可用，请稍后重试", code: "NO_TICKET")
                }
                let resolvedBase = base
                DispatchQueue.main.async { [weak self] in
                    self?.connect(base: resolvedBase, ticket: value, fingerprint: fingerprint, roomId: roomId)
                }
            } catch {
                let message = (error as? NetplayService.Failure)?.message ?? error.localizedDescription
                DispatchQueue.main.async { [weak self] in self?.abort(message) }
            }
        }
    }

    private func connect(base: String, ticket: String, fingerprint: String, roomId: String?) {
        let wire = NetplayWire()
        self.wire = wire
        let session = self.session
        wire.maskProvider = { [weak session] in session?.localButtonMask ?? 0 }
        wire.onFrame = { [weak session] event in
            // 锁步：本地按远端下发的掩码跑一帧，必须在 wire 队列内同步完成。
            session?.stepNetplay(mask0: event.masks.first, mask1: event.masks.second)
        }
        wire.onJoined = { [weak self] seat, room, _ in
            guard let self else { return }
            self.seat = seat
            self.roomCode = room
            self.phase = .waiting
            self.busy = false
            self.status = seat == 1 ? "房间 \(room) 已创建，等待好友加入" : "已加入房间 \(room)，等待房主开始"
        }
        wire.onRoster = { [weak self] list in
            self?.memberCount = list.count
        }
        wire.onStart = { [weak self] _, _ in
            guard let self else { return }
            self.phase = .syncing
            self.status = "正在同步游戏进度…"
        }
        wire.onSnapshotRequest = { [weak self] epoch, frame in
            self?.uploadSnapshot(epoch: epoch, frame: frame)
        }
        wire.onSnapshot = { [weak self] object in
            self?.takeSnapshot(object)
        }
        wire.onRunning = { [weak self] in
            guard let self else { return }
            self.phase = .running
            self.status = "联机进行中"
        }
        wire.onPaused = { [weak self] _ in
            guard let self else { return }
            self.phase = .paused
            self.status = "联机已暂停，等待对方"
        }
        wire.onEnded = { [weak self] in
            guard let self else { return }
            self.phase = .ended
            self.status = "房间已结束"
            self.leave()
        }
        wire.onFailure = { [weak self] message in
            self?.abort(NetplayService.friendly(message))
        }
        wire.onDisconnected = { [weak self] message in
            guard let self, self.phase != .idle, self.phase != .ended else { return }
            self.abort("联机已断开：\(NetplayService.friendly(message))")
        }
        if let error = wire.connect(base: base, ticket: ticket, fingerprint: fingerprint, roomId: roomId, spectator: false) {
            abort(error)
        }
    }

    func ready() {
        if let error = wire?.ready() { status = NetplayService.friendly(error) }
    }

    func start() {
        if let error = wire?.start() { status = NetplayService.friendly(error) }
    }

    /// 离开房间：先摘掉回调，避免关闭连接时又触发一次断线处理。
    func leave() {
        let current = wire
        wire = nil
        current?.onDisconnected = nil
        current?.onFailure = nil
        current?.close()
        session?.endNetplay()
        phase = .idle
        seat = 0
        roomCode = ""
        memberCount = 0
        busy = false
        status = signedIn ? "" : "请先回到大厅登录联机服务器"
    }

    private func abort(_ message: String) {
        let current = wire
        wire = nil
        current?.onDisconnected = nil
        current?.onFailure = nil
        current?.close()
        session?.endNetplay()
        phase = .failed(message)
        status = message
        busy = false
        roomCode = ""
        seat = 0
        memberCount = 0
    }

    // MARK: - 快照

    private func uploadSnapshot(epoch: Int64, frame: Int64) {
        guard let session, let room = wire?.roomId, let credentials = NetplayService.credentials() else {
            abort("缺少联机会话，无法提供游戏进度")
            return
        }
        guard let envelope = session.netplayEnvelope() else {
            abort("无法序列化当前游戏进度")
            return
        }
        status = "正在上传游戏进度…"
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let json = try JSONSerialization.data(withJSONObject: envelope)
                let compressed = try NetplayService.gzip(json)
                _ = try NetplayService.uploadSnapshot(credentials, room: room, epoch: epoch, frame: frame, gzip: compressed)
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.phase == .syncing else { return }
                    self.status = "进度已上传，等待好友下载…"
                }
            } catch {
                let message = (error as? NetplayService.Failure)?.message ?? "联机进度上传失败"
                DispatchQueue.main.async { [weak self] in self?.abort(message) }
            }
        }
    }

    private func takeSnapshot(_ object: [String: Any]) {
        guard let session, let room = wire?.roomId, let credentials = NetplayService.credentials() else { return }
        guard let id = object["snapshotId"] as? String else { return }
        // 房主上传的就是本机进度，不必再下载一遍。
        if seat == 1 {
            if let error = wire?.synced(snapshotId: id) { abort(error) }
            status = "等待好友下载进度…"
            return
        }
        guard let bytes = (object["bytes"] as? NSNumber)?.intValue, bytes > 0,
              let sha = object["sha256"] as? String else {
            abort("联机进度信息不完整")
            return
        }
        status = "正在下载游戏进度…"
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let compressed = try NetplayService.downloadSnapshot(credentials, room: room, id: id)
                guard compressed.count == bytes else {
                    throw NetplayService.Failure(message: "联机进度文件不完整", code: "SNAPSHOT_BROKEN")
                }
                guard RemoteCatalogService.sha256(compressed) == sha.lowercased() else {
                    throw NetplayService.Failure(message: "联机进度校验失败", code: "SNAPSHOT_BROKEN")
                }
                let json = try NetplayService.gunzip(compressed, limit: 16 * 1024 * 1024)
                guard let envelope = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] else {
                    throw NetplayService.Failure(message: "联机进度格式无效", code: "SNAPSHOT_BROKEN")
                }
                DispatchQueue.main.async { [weak self] in
                    guard let self, let wire = self.wire else { return }
                    if let failure = session.applyNetplayEnvelope(envelope) {
                        self.abort(failure)
                        return
                    }
                    if let error = wire.synced(snapshotId: id) { self.abort(error) }
                    self.status = "进度已同步，等待房主开始"
                }
            } catch {
                let message = (error as? NetplayService.Failure)?.message ?? "联机进度下载失败"
                DispatchQueue.main.async { [weak self] in self?.abort(message) }
            }
        }
    }
}
