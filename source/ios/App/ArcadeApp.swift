import SwiftUI

@main
struct ArcadeApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .statusBarHidden(true)
                .persistentSystemOverlays(.hidden)
        }
    }
}

final class AppModel: ObservableObject {
    @Published private(set) var revision = 0
    @Published var session: GameSession?

    let store: GameStore?
    let router: BridgeRouter?
    let host: WebHost?
    let sync: SyncBridge?
    let startupError: String?

    private let saves = SaveStore()
    private var pendingCheats: [String] = []

    init() {
        CrashLog.install()
        do {
            let store = try GameStore()
            let engine = EngineService(store: store, saves: saves)
            let importer = ImportService(store: store)
            let router = BridgeRouter(store: store, saves: saves, importer: importer, engine: engine)
            let sync = SyncBridge(store: store, saves: saves, importer: importer)
            self.store = store
            self.router = router
            self.sync = sync
            self.host = WebHost(router: router, sync: sync)
            self.startupError = nil
            sync.onLaunch = { [weak self] hash in self?.launch(hash: hash) }
            sync.onCheats = { [weak self] codes in
                guard let self else { return }
                self.pendingCheats = codes
                self.session?.applyCheats(codes)
            }
        } catch {
            self.store = nil
            self.router = nil
            self.sync = nil
            self.host = nil
            self.startupError = "初始化失败：\(error)"
        }
    }

    func launch(hash: String) {
        guard let store else { return }
        let row = (try? store.get(id: hash)) ?? (try? store.find(romHash: hash))
        guard let row else {
            sync?.toast("找不到这个游戏")
            return
        }
        let session = GameSession(store: store, saves: saves)
        session.start(game: row) { [weak self] ok, message in
            guard let self else { return }
            if ok {
                self.session = session
                if !self.pendingCheats.isEmpty { session.applyCheats(self.pendingCheats) }
            } else {
                self.sync?.toast(message ?? "启动失败")
            }
        }
    }

    func stopGame() {
        guard let session else {
            sync?.gameExited()
            return
        }
        session.stop()
        self.session = nil
        sync?.gameExited()
    }
}
