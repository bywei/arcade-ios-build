import Foundation
import UIKit
import WebKit

/// 桥路由：唯一入口 arcade.postMessage({requestId, method, payload})。
/// 方法名与 source/ios/contracts/bridge-contract.json 一一对应，契约测试会校验。
final class BridgeRouter: NSObject, WKScriptMessageHandlerWithReply {
    private weak var webView: WKWebView?
    private let store: GameStore
    private let saves: SaveStore
    private let importer: ImportService
    private let engine: EngineHosting
    private let picker = DocumentPicker()
    private var cancelledTasks = Set<String>()

    init(store: GameStore, saves: SaveStore, importer: ImportService, engine: EngineHosting) {
        self.store = store
        self.saves = saves
        self.importer = importer
        self.engine = engine
    }

    func attach(webView: WKWebView) {
        self.webView = webView
    }

    // MARK: - 入口

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard let body = message.body as? [String: Any],
              let method = body["method"] as? String else {
            replyHandler(reply(requestId: "", error: .invalid("消息格式错误")), nil)
            return
        }
        let requestId = body["requestId"] as? String ?? ""
        let payload = body["payload"] as? [String: Any] ?? [:]

        do {
            if let result = try dispatch(method: method, requestId: requestId, payload: payload, reply: replyHandler) {
                replyHandler(reply(requestId: requestId, result: result), nil)
            }
            // result == nil 表示已在异步分支回复
        } catch let error as ArcadeError {
            replyHandler(reply(requestId: requestId, error: error), nil)
        } catch {
            replyHandler(reply(requestId: requestId, error: .internalError("\(error)")), nil)
        }
    }

    private func reply(requestId: String, result: Any) -> [String: Any] {
        ["requestId": requestId, "ok": true, "result": result]
    }

    private func reply(requestId: String, error: ArcadeError) -> [String: Any] {
        ["requestId": requestId, "ok": false, "error": error.jsonObject()]
    }

    // MARK: - 分发

    private func dispatch(
        method: String,
        requestId: String,
        payload: [String: Any],
        reply: @escaping (Any?, String?) -> Void
    ) throws -> Any? {
        switch method {
        case "platform.bootstrap":
            return bootstrap()

        case "diagnostics.snapshot":
            return diagnostics()

        case "library.query":
            let filter = payload["filter"] as? String ?? "all"
            let search = payload["search"] as? String ?? ""
            let platform = payload["platform"] as? String ?? ""
            let offset = payload["offset"] as? Int ?? 0
            let limit = min(payload["limit"] as? Int ?? 60, 200)
            let (total, rows) = try store.query(filter: filter, search: search, platform: platform, offset: offset, limit: limit)
            return ["total": total, "items": rows.map { $0.jsonObject() }]

        case "library.getItem":
            guard let id = payload["id"] as? String, let row = try store.get(id: id) else {
                throw ArcadeError.notFound("游戏")
            }
            return ["item": row.jsonObject()]

        case "import.pick":
            let multiple = payload["multiple"] as? Bool ?? true
            DispatchQueue.main.async { [weak self] in
                guard let self, let host = Self.topViewController() else {
                    reply(AppBridgeRouterReply.error(requestId: requestId, .internalError("无法打开文件选择器")), nil)
                    return
                }
                self.picker.present(multiple: multiple, from: host) { urls in
                    let files: [[String: Any]] = urls.map {
                        ["path": $0.path, "name": $0.lastPathComponent]
                    }
                    reply(AppBridgeRouterReply.success(requestId: requestId, ["files": files]), nil)
                }
            }
            return nil

        case "import.start":
            guard let path = payload["path"] as? String else { throw ArcadeError.invalid("缺少文件路径") }
            let url = URL(fileURLWithPath: path)
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                do {
                    let row = try self.importer.import(from: url) { value, stage in
                        self.emit(requestId: requestId, stage: stage, value: value)
                    }
                    DispatchQueue.main.async {
                        reply(AppBridgeRouterReply.success(requestId: requestId, ["game": row.jsonObject()]), nil)
                    }
                } catch let error as ArcadeError {
                    DispatchQueue.main.async {
                        reply(AppBridgeRouterReply.error(requestId: requestId, error), nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        reply(AppBridgeRouterReply.error(requestId: requestId, .internalError("\(error)")), nil)
                    }
                }
            }
            return nil

        case "import.cancel":
            if let taskId = payload["taskId"] as? String { cancelledTasks.insert(taskId) }
            return ["cancelled": true]

        case "game.start":
            guard let id = payload["id"] as? String, let row = try store.get(id: id) else {
                throw ArcadeError.notFound("游戏")
            }
            let session = try engine.start(game: row, restoreSlot: payload["slot"] as? Int)
            try store.markPlayed(id: id)
            return ["sessionId": session, "core": row.runner]

        case "game.pause":
            engine.pause()
            return ["paused": true]

        case "game.resume":
            engine.resume()
            return ["paused": false]

        case "game.close":
            try engine.close(save: payload["save"] as? Bool ?? false)
            return ["closed": true]

        case "save.list":
            guard let gameId = payload["gameId"] as? String else { throw ArcadeError.invalid("缺少 gameId") }
            return ["slots": saves.list(gameId: gameId).map { $0.jsonObject() }]

        case "save.create":
            guard let gameId = payload["gameId"] as? String, let slot = payload["slot"] as? Int else {
                throw ArcadeError.invalid("缺少 gameId 或 slot")
            }
            guard let data = try engine.snapshot() else {
                throw ArcadeError("SAVE_INCOMPATIBLE", "当前无法获取存档数据", hint: "等游戏暂停后再试")
            }
            try saves.write(gameId: gameId, slot: slot, data: data, label: payload["label"] as? String)
            return ["slot": ["slot": slot, "bytes": data.count]]

        case "save.restore":
            guard let gameId = payload["gameId"] as? String, let slot = payload["slot"] as? Int else {
                throw ArcadeError.invalid("缺少 gameId 或 slot")
            }
            _ = try saves.read(gameId: gameId, slot: slot)
            guard try engine.restore(slot: slot) else {
                throw ArcadeError("SAVE_INCOMPATIBLE", "存档与当前核心不兼容", hint: "换用保存时的核心版本")
            }
            return ["restored": true]

        case "backup.export":
            guard let gameId = payload["gameId"] as? String else { throw ArcadeError.invalid("缺少 gameId") }
            let url = try saves.export(gameId: gameId)
            let bytes = Self.directorySize(url)
            return ["path": url.path, "bytes": bytes]

        case "backup.import":
            guard let path = payload["path"] as? String else { throw ArcadeError.invalid("缺少备份路径") }
            let count = try saves.importBackup(at: URL(fileURLWithPath: path))
            return ["restored": count]

        case "input.configure":
            let layout = payload["layout"] as? [String: Any] ?? [:]
            let url = Paths.supportRoot.appendingPathComponent("input-layout.json")
            let data = try JSONSerialization.data(withJSONObject: layout, options: .prettyPrinted)
            try data.write(to: url, options: .atomic)
            return ["applied": true]

        case "cheat.list":
            let gameId = payload["gameId"] as? String ?? ""
            var row: GameRow?
            if !gameId.isEmpty { row = try? store.get(id: gameId) }
            let driver = row.map { ArcadeCheats.driver(for: $0.path) } ?? ""
            let core = LibretroCore.active
            let entries = core?.cheatOptions(driver: driver) ?? []
            return [
                "entries": entries,
                "driver": driver,
                "supported": core?.isArcadeCore ?? false,
                "running": core != nil
            ]

        case "cheat.toggle":
            let code = payload["code"] as? String ?? ""
            let enabled = payload["enabled"] as? Bool ?? false
            let applied = code.isEmpty ? false : (LibretroCore.active?.setArcadeCheat(key: code, on: enabled) ?? false)
            return ["enabled": enabled, "applied": applied]

        case "resource.plan":
            throw ArcadeError.unsupported("在线资源计划")
        case "resource.download":
            throw ArcadeError.unsupported("在线资源下载")
        case "resource.cancel":
            return ["cancelled": true]

        case "account.status":
            return ["signedIn": false, "member": [:]]

        case "cloud.save":
            throw ArcadeError.unsupported("云存档上传")
        case "cloud.restore":
            throw ArcadeError.unsupported("云存档恢复")

        case "netplay.host", "netplay.join", "pad.connect":
            throw ArcadeError.unsupported("联机与虚拟手柄")
        case "netplay.leave":
            return ["left": true]

        default:
            throw ArcadeError.unsupported(method)
        }
    }

    // MARK: - 具体返回

    private func bootstrap() -> [String: Any] {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "0"
        return [
            "capabilities": Capabilities.current().jsonObject(),
            "paths": [
                "library": Paths.library.path,
                "saves": Paths.saves.path,
                "covers": Paths.covers.path
            ],
            "theme": [:],
            "version": ["name": version, "build": build, "bundleId": Bundle.main.bundleIdentifier ?? ""]
        ]
    }

    private func diagnostics() -> [String: Any] {
        let device = UIDevice.current
        let free = (try? Paths.supportRoot.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?
            .volumeAvailableCapacityForImportantUsage ?? 0
        return [
            "device": [
                "model": device.model,
                "system": "\(device.systemName) \(device.systemVersion)",
                "name": device.name
            ],
            "storage": ["freeBytes": free],
            "signing": [
                "bundleId": Bundle.main.bundleIdentifier ?? "",
                "expiresAt": 0
            ],
            "logs": []
        ]
    }

    private func emit(requestId: String, stage: String, value: Double) {
        let payload: [String: Any] = [
            "requestId": requestId,
            "type": "progress",
            "stage": stage,
            "value": value
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript("window.__arcadeEvent && window.__arcadeEvent(\(json));")
        }
    }

    // MARK: - 工具

    static func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }

    static func directorySize(_ url: URL) -> Int64 {
        let enumerator = FileManager.default.enumerator(at: url, includingPropertiesForKeys: [.fileSizeKey])
        var total: Int64 = 0
        while let file = enumerator?.nextObject() as? URL {
            let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            total += Int64(size)
        }
        return total
    }
}

/// 便于异步分支构造回复。
enum AppBridgeRouterReply {
    static func success(requestId: String, _ result: Any) -> [String: Any] {
        ["requestId": requestId, "ok": true, "result": result]
    }

    static func error(requestId: String, _ error: ArcadeError) -> [String: Any] {
        ["requestId": requestId, "ok": false, "error": error.jsonObject()]
    }
}
