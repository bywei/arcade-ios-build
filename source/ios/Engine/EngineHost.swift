import Foundation

/// 核心宿主协议：桥契约 session.* 的落地形态。
protocol EngineHosting: AnyObject {
    var isRunning: Bool { get }
    func start(game: GameRow, restoreSlot: Int?) throws -> String
    func pause()
    func resume()
    func close(save: Bool) throws
    func snapshot() throws -> Data?
    func restore(slot: Int) throws -> Bool
}

/// 把 GameSession 包装成桥契约需要的同步接口（数据库/核心初始化都在本地，耗时可控）。
final class EngineService: EngineHosting {
    private(set) var isRunning = false
    private(set) var sessionId: String?
    private var current: GameSession?
    private let store: GameStore
    private let saves: SaveStore

    init(store: GameStore, saves: SaveStore) {
        self.store = store
        self.saves = saves
    }

    func start(game: GameRow, restoreSlot: Int?) throws -> String {
        guard CoreRegistry.shared.isBundled(game.platform) else {
            throw ArcadeError.coreUnavailable(game.platform)
        }
        let session = GameSession(store: store, saves: saves)
        let semaphore = DispatchSemaphore(value: 0)
        var failure: String?
        session.start(game: game) { ok, message in
            if !ok { failure = message }
            semaphore.signal()
        }
        _ = semaphore.wait(timeout: .now() + 10)
        if let failure {
            session.stop()
            throw ArcadeError("CORE_UNAVAILABLE", failure, hint: "确认该平台核心已随包编译")
        }
        if let restoreSlot, !session.loadState(slot: restoreSlot) {
            session.stop()
            throw ArcadeError("SAVE_INCOMPATIBLE", "没有可用的恢复存档", hint: "从头开始这一局")
        }
        current = session
        isRunning = true
        let id = UUID().uuidString
        sessionId = id
        return id
    }

    func pause() { current?.press(button: 3, down: false) }

    func resume() {}

    func close(save: Bool) throws {
        if save, let current, let game = current.game, let data = current.snapshot() {
            try saves.write(gameId: game.id, slot: 4, data: data, label: "退出存档")
        }
        current?.stop()
        current = nil
        isRunning = false
        sessionId = nil
    }

    func snapshot() throws -> Data? { current?.snapshot() }

    func restore(slot: Int) throws -> Bool {
        guard let current else { throw ArcadeError("SAVE_INCOMPATIBLE", "游戏未在运行", hint: "先启动游戏再读档") }
        return current.loadState(slot: slot)
    }
}
