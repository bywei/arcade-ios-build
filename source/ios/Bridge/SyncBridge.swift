import Foundation
import UIKit
import WebKit
import GameController
import SafariServices

/// 同步桥：大厅脚本通过 window.prompt('__arcade__'+json) 调用，WKUIDelegate 转发到这里。
/// 返回字符串与 Android 的 JSON/布尔字符串语义一致；异步结果通过 window.Arcade.* 回推。
final class SyncBridge {
    private let store: GameStore
    private let saves: SaveStore
    private let importer: ImportService
    private let resources: ResourceService
    private(set) var catalog: RemoteCatalogService
    private let remoteInstall: RemoteInstallService
    private let picker = DocumentPicker()
    private weak var webView: WKWebView?
    private let storeDir: URL
    /// 正在收银台里的订单（关掉支付页后回来轮询用）。
    private var payToken: String?
    private var payOrderNo: String?
    /// 收银台 delegate 是 weak，得由桥这边保活。
    private var paySafari: SafariPresenter?

    var onLaunch: ((String) -> Void)?
    var onStop: (() -> Void)?
    var onCheats: (([String]) -> Void)?
    private var cheats: [String] = []

    init(store: GameStore, saves: SaveStore, importer: ImportService) {
        self.store = store
        self.saves = saves
        self.importer = importer
        self.resources = ResourceService(store: store, importer: importer)
        self.catalog = RemoteCatalogService(store: RemoteCatalogStore())
        self.remoteInstall = RemoteInstallService(catalog: catalog, importer: importer, store: store)
        self.storeDir = Paths.library.appendingPathComponent("store", isDirectory: true)
        try? FileManager.default.createDirectory(at: storeDir, withIntermediateDirectories: true)
        self.resources.onDownloadProgress = { [weak self] id, done, total in
            guard let self else { return }
            self.evaluate("window.Arcade.onlineResourceDownloadProgress && window.Arcade.onlineResourceDownloadProgress(\(self.jsString(id)), \(done), \(total))")
        }
        self.resources.onDownloadResult = { [weak self] id, ok, message in
            guard let self else { return }
            self.evaluate("window.Arcade.onlineResourceDownloadResult && window.Arcade.onlineResourceDownloadResult(\(self.jsString(id)), \(ok), \(self.jsString(message ?? "")))")
        }
        self.resources.onImportProgress = { [weak self] id, done, total, message in
            guard let self else { return }
            self.evaluate("window.Arcade.onlineResourceImportProgress && window.Arcade.onlineResourceImportProgress(\(self.jsString(id)), \(done), \(total), \(self.jsString(message)))")
        }
        self.resources.onImportResult = { [weak self] id, ok, message in
            guard let self else { return }
            self.evaluate("window.Arcade.onlineResourceImportResult && window.Arcade.onlineResourceImportResult(\(self.jsString(id)), \(ok), \(self.jsString(message ?? "")))")
        }
        self.catalog.onReady = { [weak self] in
            self?.evaluate("window.Arcade.remoteCatalogReady && window.Arcade.remoteCatalogReady()")
        }
        self.catalog.onStatus = { [weak self] ok, message in
            guard let self else { return }
            self.evaluate("window.Arcade.remoteCatalogStatus && window.Arcade.remoteCatalogStatus(\(ok ? "true" : "false"), \(self.jsString(message)))")
        }
        self.remoteInstall.onProgress = { [weak self] done, total, message in
            guard let self else { return }
            self.evaluate("window.Arcade.remoteGameProgress && window.Arcade.remoteGameProgress(\(done), \(total), \(self.jsString(message)))")
        }
        self.remoteInstall.onFinished = { [weak self] ok, message in
            guard let self else { return }
            self.evaluate("window.Arcade.remoteGameInstalled && window.Arcade.remoteGameInstalled(\(ok), \(self.jsString(message)))")
        }
    }

    func attach(webView: WKWebView) {
        self.webView = webView
    }

    func handle(method: String, args: [Any]) -> String {
        switch method {
        case "launchGame":
            guard let hash = args.first as? String else { return "false" }
            DispatchQueue.main.async { [weak self] in self?.onLaunch?(hash) }
            return "true"
        case "stopGame":
            DispatchQueue.main.async { [weak self] in self?.onStop?() }
            return "true"
        case "pickCustomGames", "scanAndImportGames":
            DispatchQueue.main.async { [weak self] in self?.pickGames() }
            return "1"
        case "readStore":
            guard let key = args.first as? String else { return "" }
            return readStore(key) ?? ""
        case "writeStore":
            guard args.count >= 2, let key = args[0] as? String, let value = args[1] as? String else { return "false" }
            return writeStore(key, value) ? "true" : "false"
        case "listStoreKeys":
            return json(storeKeys())
        case "writeBatch":
            guard let text = args.first as? String else { return "false" }
            return writeBatch(text) ? "true" : "false"
        case "customCoverIndex":
            return CoverStore.indexJSON()
        case "stageCustomCover":
            guard args.count >= 2, let id = args[0] as? Int, let data = args[1] as? String else { return "1" }
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                do {
                    let staged = try CoverStore.stage(dataURL: data)
                    self.coverResult(id, ok: true,
                                     text: self.json(["image": staged.preview, "stage": staged.stage]))
                } catch {
                    self.coverResult(id, ok: false, text: error.localizedDescription)
                }
            }
            return "1"
        case "saveCustomCover":
            guard args.count >= 3, let id = args[0] as? Int,
                  let key = args[1] as? String, let stage = args[2] as? String else { return "1" }
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                do {
                    let entry = try CoverStore.save(key: key, stage: stage)
                    self.coverResult(id, ok: true,
                                     text: self.json(["image": entry.image, "thumbnail": entry.thumbnail]))
                } catch {
                    self.coverResult(id, ok: false, text: "封面保存失败，原封面已保留")
                }
            }
            return "1"
        case "removeCustomCover":
            guard args.count >= 2, let id = args[0] as? Int, let key = args[1] as? String else { return "1" }
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                do {
                    try CoverStore.remove(key: key)
                    self.coverResult(id, ok: true, text: "{}")
                } catch {
                    self.coverResult(id, ok: false, text: "封面删除失败，原文件已保留")
                }
            }
            return "1"
        case "discardCustomCover":
            CoverStore.discardStaged()
            return "1"
        case "coverUploadStart":
            // iOS 不做局域网扫码上传：手机本身就是本机，用“选择图片文件”即可。
            return json(["error": "iOS 版请用“选择图片文件”更换封面"])
        case "coverUploadStatus":
            return json(["state": "idle"])
        case "coverUploadStop", "cancelResourceExport":
            return "true"
        case "crashReport":
            return CrashLog.read()
        case "prepareBackup":
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self else { return }
                do {
                    let text = try self.buildBackup()
                    self.evaluate("window.Arcade.backupPrepared && window.Arcade.backupPrepared(\(self.jsString(text)))")
                } catch {
                    self.evaluate("window.Arcade.backupPrepared && window.Arcade.backupPrepared('', \(self.jsString("\(error)")))")
                }
            }
            return "1"
        case "exportBackup":
            guard let text = args.first as? String else { return "false" }
            DispatchQueue.main.async { [weak self] in self?.shareBackup(text) }
            return "true"
        case "resourceApiBase":
            return Self.resourceApiBase

        // 扩展目录：原生拉取并入库，大厅按 64 条一批分块读取。
        case "refreshVerifiedRemoteCatalog", "refreshRemoteCatalog", "refreshRemoteCatalogIfChanged":
            catalog.refresh()
            return "1"
        case "readRemoteCatalogChunk":
            let offset = (args.first as? NSNumber)?.intValue ?? 0
            return catalog.chunkJSON(offset: offset)
        case "remoteCatalogState":
            return catalog.stateJSON()
        case "installRemoteGame":
            guard let hash = args.first as? String else { return "1" }
            let delivery = args.count > 1 ? (args[1] as? String ?? "") : ""
            if delivery.isEmpty {
                evaluate("window.Arcade.remoteGameInstalled && window.Arcade.remoteGameInstalled(false, \(jsString("安装信息不完整，请刷新目录后重试")))")
            } else {
                remoteInstall.installDelivery(hash: hash, deliveryJSON: delivery)
            }
            return "1"
        case "installRemotePlan":
            guard let hash = args.first as? String,
                  let request = args.count > 1 ? args[1] as? String : nil else { return "1" }
            remoteInstall.installPlan(hash: hash, requestJSON: request)
            return "1"
        // JS 直连服务端的请求统一由原生代发：WKWebView 里 arcade:// 页面对 https 的 CORS 无法通过。
        case "httpRequest":
            guard let text = args.first as? String else { return "0" }
            handleHTTP(text)
            return "1"

        case "readAsset":
            guard let path = args.first as? String else { return "" }
            return readAsset(path)
        case "readGameLibrary":
            let id = args.first as? Int ?? 0
            sendLibrary(id: id)
            return "1"
        case "deleteGame":
            guard let hash = args.first as? String else { return "false" }
            try? store.delete(id: hash, removeFile: true)
            evaluate("window.Arcade.gameDeleted && window.Arcade.gameDeleted(true, '')")
            return "true"
        case "deleteGameSaves":
            guard let hash = args.first as? String else { return "false" }
            let dir = Paths.saves.appendingPathComponent(hash, isDirectory: true)
            try? FileManager.default.removeItem(at: dir)
            return "true"
        case "deviceInfo":
            return json(deviceInfo(index: args.first as? Int ?? 0))
        case "inputCapabilities":
            return json(["gamepads": controllerNames(), "keyboard": true, "touch": true, "players": 4])
        case "controllerSnapshot":
            return json(controllers())
        case "keyboardSnapshot":
            return "[]"
        case "gameStorageStatus", "importStorageStatus":
            return json(["freeBytes": freeBytes(), "external": false])
        case "isTelevision", "pspAvailable", "pspStreamAvailable", "pspHasSave":
            return "false"
        case "onlineResourceTaskActive":
            return resources.hasActiveTask ? "true" : "false"
        case "downloadResourcePack":
            guard args.count >= 4,
                  let id = args[0] as? String,
                  let url = args[1] as? String else { return "false" }
            let bytes = (args[2] as? NSNumber)?.int64Value ?? 0
            let sha = args[3] as? String ?? ""
            resources.download(id: id, url: url, bytes: bytes, sha256: sha)
            return "1"
        case "importOnlineResourcePack":
            guard let id = args.first as? String else { return "false" }
            resources.importPack(id: id)
            return "1"
        case "cancelResourcePackDownload":
            if let id = args.first as? String { resources.cancel(id: id) }
            return "true"
        case "deleteResourcePack":
            if let id = args.first as? String { resources.delete(id: id) }
            return "true"
        case "cancelGamePackImport":
            remoteInstall.cancel()
            return "true"
        case "fetchOnlineResourceIndex":
            sendOnlineIndex()
            return "1"
        case "arcadeCheatStatus":
            return json(arcadeCheatStatus())
        case "arcadeCheatList":
            let driver = args.first as? String ?? ""
            return json(LibretroCore.active?.cheatOptions(driver: driver) ?? [])
        case "setArcadeCheat":
            guard args.count >= 2, let key = args[0] as? String else { return "false" }
            let on = (args[1] as? NSNumber)?.boolValue ?? (args[1] as? Bool) ?? false
            let applied = LibretroCore.active?.setArcadeCheat(key: key, on: on) ?? false
            return applied ? "true" : "false"
        case "syncArcadeCheats":
            evaluate("window.Arcade.arcadeCheatSynced && window.Arcade.arcadeCheatSynced(false, 'iOS 版请从在线资源导入街机金手指库')")
            return "1"
        case "arcadeCheatSynced":
            return "true"
        case "arcadeCheatProgress":
            return "true"
        case "cheatLibraryStatus":
            return json(CheatLibrary.shared.status())
        case "queryCheatLibrary":
            let request = (args.first as? NSNumber)?.intValue ?? 0
            let payload = args.count > 1 ? (args[1] as? String ?? "{}") : "{}"
            queryCheatLibrary(request: request, payload: payload)
            return "1"
        case "syncCheatLibrary":
            let platforms = (args.first as? String ?? "").split(separator: ",").map(String.init)
            let token = args.count > 1 ? (args[1] as? String ?? "") : ""
            syncCheatLibrary(platforms: platforms, token: token)
            return "1"
        case "releaseDownloadState", "onlineCoreSnapshot":
            return "null"
        case "checkForUpdates", "checkTestVersion":
            checkForUpdates()
            return "1"
        case "downloadReleaseApk", "installReleaseApk":
            // 自签包不能自己换包：统一把人送去 IPA 口袋重装。
            openPocket(silent: false)
            return "1"
        case "memberCenter":
            loadMember(token: args.first as? String ?? "")
            return "1"
        case "memberOrder":
            createMemberOrder(token: args.first as? String ?? "",
                              plan: args.count > 1 ? (args[1] as? String ?? "") : "")
            return "1"
        case "memberPay":
            openMemberPay(token: args.first as? String ?? "",
                          orderNo: args.count > 1 ? (args[1] as? String ?? "") : "")
            return "1"
        case "openPayUrl":
            openPayUrl(args.first as? String ?? "",
                       orderNo: args.count > 1 ? (args[1] as? String ?? "") : "")
            return "1"
        case "memberOrders":
            loadMemberOrders(token: args.first as? String ?? "")
            return "1"
        case "memberPayStatus":
            pollMemberPay(token: args.first as? String ?? "",
                          orderNo: args.count > 1 ? (args[1] as? String ?? "") : "",
                          notify: false)
            return "1"
        case "setCheats":
            let parsed: [String]
            if let direct = args.first as? [String] {
                parsed = direct
            } else if let text = args.first as? String,
                      let list = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String] {
                parsed = list
            } else {
                return json(["ok": false, "applied": 0])
            }
            cheats = parsed
            DispatchQueue.main.async { [weak self] in self?.onCheats?(parsed) }
            return json(["ok": true, "applied": parsed.count])
        case "clearCheats":
            cheats = []
            DispatchQueue.main.async { [weak self] in self?.onCheats?([]) }
            return json(["ok": true, "applied": 0])
        case "setVideoMode", "setKeyboardCapture", "setHoldFastForwardEnabled", "setInputConfig",
             "configureScreenControls", "configureGameStorage", "clearGameResources":
            return "true"
        case "readAutomaticBackup", "readAutomaticBackupPart", "scanBackups":
            return "1"
        case "requestDiagnostics":
            evaluate("window.Arcade.diagnosticsResult && window.Arcade.diagnosticsResult(\(js(diagnostics())))")
            return "1"
        case "copyDiagnostics":
            if let text = args.first as? String { UIPasteboard.general.string = text }
            evaluate("window.Arcade.diagnosticsCopied && window.Arcade.diagnosticsCopied()")
            return "true"
        case "finishApp":
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { exit(0) }
            return "true"
        case "checkGameInstallations":
            let id = args.first as? Int ?? 0
            let payload = args.count > 1 ? (args[1] as? String ?? "[]") : "[]"
            checkInstallations(id: id, payload: payload)
            return "1"
        case "checkResources":
            DispatchQueue.main.async { [weak self] in
                self?.evaluate("window.Arcade.resourceCheckResult && window.Arcade.resourceCheckResult('资源检查完成')")
            }
            return "1"
        case "gameLibraryHealthy":
            evaluate("window.Arcade.gameStorageChanged && window.Arcade.gameStorageChanged()")
            return "true"
        case "prepareGameDirectory", "queryGameDirectory", "readGameDirectoryOrder",
             "readGameDirectoryFamily",
             "scanGameStorage", "backupExportLocations",
             "readBackup", "exportBackupTo", "exportImportedResources",
             "downloadReleaseApk", "installReleaseApk", "openPsp", "openPspBackup",
             "openPspReceiver",
             "syncArcadeCheats", "requestReleaseDownloadState", "markReleaseDownloadRead",
             "nativeGameControls", "beginTextInput", "endTextInput", "focusImportControls",
             "keyboardButton", "setBuddy":
            return neutral(method)
        default:
            return neutral(method)
        }
    }

    // MARK: - 金手指库

    /// 按 ROM 指纹匹配；结果回推 `Arcade.cheatLibraryResult(request, ok, raw)`。
    private func queryCheatLibrary(request: Int, payload: String) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            var ok = false
            var text = ""
            do {
                guard let data = payload.data(using: .utf8),
                      let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                    throw ArcadeError.invalid("匹配请求格式不正确")
                }
                text = self.json(try CheatLibrary.shared.query(request: body, store: self.store))
                ok = true
            } catch {
                text = (error as? ArcadeError)?.message ?? error.localizedDescription
            }
            self.evaluate("window.Arcade.cheatLibraryResult && window.Arcade.cheatLibraryResult(\(request), \(ok), \(self.jsString(text)))")
        }
    }

    /// 下载并安装金手指库；进度回推 `cheatLibraryProgress`，结果回推 `cheatLibrarySynced`。
    private func syncCheatLibrary(platforms: [String], token: String) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            do {
                let result = try CheatLibrary.shared.sync(platforms: platforms, token: token) { platform, phase, done, total in
                    self.evaluate("window.Arcade.cheatLibraryProgress && window.Arcade.cheatLibraryProgress(\(self.jsString(platform)), \(self.jsString(phase)), \(done), \(total))")
                }
                self.evaluate("window.Arcade.cheatLibrarySynced && window.Arcade.cheatLibrarySynced(true, \(self.jsString(self.json(result))))")
            } catch {
                let code = (error as? ArcadeError)?.code ?? ""
                let text = (code == "AUTH_REQUIRED" || code == "AUTH_EXPIRED")
                    ? code
                    : ((error as? ArcadeError)?.message ?? error.localizedDescription)
                self.evaluate("window.Arcade.cheatLibrarySynced && window.Arcade.cheatLibrarySynced(false, \(self.jsString(text)))")
            }
        }
    }

    // MARK: - HTTP 代理

    /// 只放行自家服务端，避免把 bridge 变成任意 URL 的代理。
    private static let httpHosts: Set<String> = ["childhood.kugent.com"]
    /// 云存档单条上限 8 MiB，再留出 JSON 包装余量；联机快照走原生通道，不受这里限制。
    private static let httpLimit = 12 * 1024 * 1024

    private func handleHTTP(_ text: String) {
        guard let data = text.data(using: .utf8),
              let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = (payload["id"] as? NSNumber)?.intValue else { return }
        func fail(_ message: String) {
            guard let body = try? JSONSerialization.data(withJSONObject: ["id": id, "error": message]),
                  let json = String(data: body, encoding: .utf8) else { return }
            evaluate("window.__arcadeHttpDone && window.__arcadeHttpDone(\(json))")
        }
        guard let urlText = payload["url"] as? String,
              let url = URL(string: urlText), url.scheme == "https",
              let host = url.host?.lowercased(), Self.httpHosts.contains(host) else {
            fail("不允许的请求地址")
            return
        }
        let method = ((payload["method"] as? String) ?? "GET").uppercased()
        guard ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].contains(method) else {
            fail("不支持的请求方式")
            return
        }
        let binary = payload["binary"] as? Bool ?? false

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var request = URLRequest(url: url)
            request.httpMethod = method
            let timeoutMs = (payload["timeout"] as? NSNumber)?.doubleValue ?? 20000
            request.timeoutInterval = min(max(timeoutMs / 1000, 5), 60)
            request.setValue("childhood-arcade-ios", forHTTPHeaderField: "User-Agent")
            if let headers = payload["headers"] as? [String: String] {
                for (key, value) in headers where value.count <= 1024 {
                    let lower = key.lowercased()
                    if lower == "authorization" || lower == "content-type" || lower == "accept"
                        || lower.hasPrefix("x-arcade-") {
                        request.setValue(value, forHTTPHeaderField: key)
                    }
                }
            }
            // /app/arcade/resources/* 属服务端 protectedDownload，前端不会自己生成设备证明头，
            // 这里统一补上；先确保公钥已登记，未登记时宁可不带头也不发半套头。
            if url.path.hasPrefix("/prod-api/app/arcade/") {
                DeviceProof.shared.ensureRegistered()
                for (key, value) in DeviceProof.shared.headers(method: method, url: url.absoluteString) {
                    request.setValue(value, forHTTPHeaderField: key)
                }
            }
            if method != "GET", method != "HEAD", let body = payload["body"] as? String, !body.isEmpty {
                request.httpBody = body.data(using: .utf8)
            }

            let task = URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
                var body: [String: Any] = ["id": id]
                if let error {
                    body["error"] = error.localizedDescription
                } else {
                    body["status"] = (response as? HTTPURLResponse)?.statusCode ?? 0
                    let content = data ?? Data()
                    if content.count > Self.httpLimit {
                        body["error"] = "响应过大"
                    } else if binary {
                        body["base64"] = content.base64EncodedString()
                    } else {
                        body["text"] = String(decoding: content, as: UTF8.self)
                    }
                }
                guard let encoded = try? JSONSerialization.data(withJSONObject: body),
                      let json = String(data: encoded, encoding: .utf8) else { return }
                self?.evaluate("window.__arcadeHttpDone && window.__arcadeHttpDone(\(json))")
            }
            task.resume()
        }
    }

    // MARK: - 存储

    private func file(for key: String) -> URL {
        let safe = key.replacingOccurrences(of: "/", with: "_")
        return storeDir.appendingPathComponent(safe).appendingPathExtension("json")
    }

    private func readStore(_ key: String) -> String? {
        try? String(contentsOf: file(for: key), encoding: .utf8)
    }

    private func writeStore(_ key: String, _ value: String) -> Bool {
        do {
            try value.data(using: .utf8)?.write(to: file(for: key), options: .atomic)
            return true
        } catch {
            return false
        }
    }

    /// 批量恢复：先在新目录写全量快照再整体换目录，中途失败时原存档原封不动（同 Android 语义）。
    private func writeBatch(_ text: String) -> Bool {
        guard text.utf8.count <= 64 * 1024 * 1024,
              let data = text.data(using: .utf8),
              let entries = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else {
            return false
        }
        var replaced = Set<String>()
        var prepared: [(String, String)] = []
        for entry in entries {
            guard let key = entry["key"] as? String, Self.isStoreKey(key) else { return false }
            guard replaced.insert(key + ".json").inserted else { return false }
            guard let value = Self.storeText(entry["value"]) else { return false }
            prepared.append((key, value))
        }
        let manager = FileManager.default
        let root = storeDir.deletingLastPathComponent()
        let stage = root.appendingPathComponent("store.stage", isDirectory: true)
        let backup = root.appendingPathComponent("store.previous", isDirectory: true)
        do {
            try? manager.removeItem(at: stage)
            try manager.createDirectory(at: stage, withIntermediateDirectories: true)
            let files = (try? manager.contentsOfDirectory(at: storeDir, includingPropertiesForKeys: nil)) ?? []
            for file in files {
                let name = file.lastPathComponent
                guard name.hasSuffix(".json") || name.hasSuffix(".json.bak") else { continue }
                guard name != "custom.json", name != "custom.json.bak" else { continue }
                guard !replaced.contains(name) else { continue }
                try manager.copyItem(at: file, to: stage.appendingPathComponent(name))
            }
            for (key, value) in prepared {
                let target = stage.appendingPathComponent(key.replacingOccurrences(of: "/", with: "_") + ".json")
                try value.data(using: .utf8)?.write(to: target, options: .atomic)
            }
            try? manager.removeItem(at: backup)
            try manager.moveItem(at: storeDir, to: backup)
            do {
                try manager.moveItem(at: stage, to: storeDir)
            } catch {
                try? manager.moveItem(at: backup, to: storeDir)
                throw error
            }
            try? manager.removeItem(at: backup)
            return true
        } catch {
            try? manager.removeItem(at: stage)
            if !manager.fileExists(atPath: storeDir.path) {
                try? manager.moveItem(at: backup, to: storeDir)
            }
            return false
        }
    }

    /// 导出备份：与大厅 `ArcadeLib.validateBackup` 一致的 JSON（存档位、合卡电池、收藏与设置，不含游戏文件）。
    private func buildBackup() throws -> String {
        let manager = FileManager.default
        let files = (try? manager.contentsOfDirectory(at: storeDir, includingPropertiesForKeys: nil)) ?? []
        var entries: [[String: Any]] = []
        for file in files.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
            guard file.pathExtension == "json" else { continue }
            let key = file.deletingPathExtension().lastPathComponent
            guard key != "custom" else { continue }
            guard let text = try? String(contentsOf: file, encoding: .utf8),
                  let value = Self.jsonValue(text) else { continue }
            entries.append(["key": key, "value": value])
        }
        let payload: [String: Any] = [
            "schema": 1,
            "app": "childhood-arcade",
            "created": Int(Date().timeIntervalSince1970 * 1000),
            "entries": entries
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        return String(decoding: data, as: UTF8.self)
    }

    /// 系统分享面板导出 `.arcadebak`，用户可存到“文件”、隔空投送或存到 iCloud 云盘。
    private func shareBackup(_ text: String) {
        do {
            try FileManager.default.createDirectory(at: Paths.staging, withIntermediateDirectories: true)
            let name = "童年游戏厅_存档备份_\(Self.stampText()).arcadebak"
            let url = Paths.staging.appendingPathComponent(name)
            try text.data(using: .utf8)?.write(to: url, options: .atomic)
            guard let host = Self.topViewController() else {
                toast("无法打开分享面板")
                return
            }
            let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            if let popover = controller.popoverPresentationController {
                popover.sourceView = host.view
                popover.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.maxY - 60, width: 1, height: 1)
            }
            host.present(controller, animated: true)
        } catch {
            toast("备份导出失败：\(error.localizedDescription)")
        }
    }

    private static func jsonValue(_ text: String) -> Any? {
        guard let data = text.data(using: .utf8) else { return text }
        if let object = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) {
            return object
        }
        return text
    }

    private static func stampText() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMddHHmmss"
        return formatter.string(from: Date())
    }

    /// 封面暂存结果回推：大厅侧 `CustomGameCovers.result(id, ok, json)`。
    private func coverResult(_ id: Int, ok: Bool, text: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.evaluate("window.CustomGameCovers && window.CustomGameCovers.result(\(id), \(ok), \(self.jsString(text)))")
        }
    }

    private static let resourceApiBase = "https://childhood.kugent.com/prod-api"

    private static func isStoreKey(_ key: String) -> Bool {
        if key == "prefs" { return true }
        return key.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil
    }

    /// `writeBatch` 的 value 允许是字符串或 JSON 对象，统一落成文本（与 Android `toString()` 一致）。
    private static func storeText(_ value: Any?) -> String? {
        guard let value else { return nil }
        if let text = value as? String { return text }
        if JSONSerialization.isValidJSONObject(value),
           let data = try? JSONSerialization.data(withJSONObject: value) {
            return String(decoding: data, as: UTF8.self)
        }
        if let number = value as? NSNumber { return number.stringValue }
        return nil
    }

    /// 街机金手指状态：核心在跑且是 FBNeo 才 supported；库更新后需要重进游戏才生效。
    private func arcadeCheatStatus() -> [String: Any] {
        var status = ArcadeCheats.status()
        let core = LibretroCore.active
        status["supported"] = core?.isArcadeCore ?? false
        status["requiresRestart"] = (core?.isArcadeCore ?? false)
            && ArcadeCheats.installed()
            && ArcadeCheats.stamp() != (core?.cheatStamp ?? 0)
        return status
    }

    private func storeKeys() -> [String] {
        let files = (try? FileManager.default.contentsOfDirectory(at: storeDir, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }.map { $0.deletingPathExtension().lastPathComponent }
    }

    private func readAsset(_ path: String) -> String {
        guard let url = try? Paths.resolve(relative: path),
              let data = try? Data(contentsOf: url) else { return "" }
        return data.base64EncodedString()
    }

    /// 在线资源索引：iOS 先读随包索引（离线可用），远程索引后续接入时替换此处即可。
    private func sendOnlineIndex() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            var text = ""
            let webRoot = Bundle.main.url(forResource: "web", withExtension: nil)
                ?? Bundle.main.bundleURL.appendingPathComponent("web", isDirectory: true)
            let indexURL = webRoot.appendingPathComponent("online-resources-preview.json")
            if let data = try? Data(contentsOf: indexURL) {
                text = String(data: data, encoding: .utf8) ?? ""
            }
            DispatchQueue.main.async {
                if text.isEmpty {
                    self.evaluate("window.Arcade.onlineResourceIndexResult && window.Arcade.onlineResourceIndexResult(false, '无法读取内置资源索引', 'bundle')")
                } else {
                    self.evaluate("window.Arcade.onlineResourceIndexResult && window.Arcade.onlineResourceIndexResult(true, \(self.jsString(text)), 'bundle')")
                }
            }
        }
    }

    // MARK: - 游戏库

    private func sendLibrary(id: Int) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let rows = (try? self.store.query(filter: "all", search: "", platform: "", offset: 0, limit: 5000).1) ?? []
            let items: [[String: Any]] = rows.map { row in
                [
                    "id": row.romHash.isEmpty ? row.id : row.romHash,
                    "arcadeId": row.id,
                    "hash": row.romHash,
                    "title": row.title,
                    "system": row.platform,
                    "platform": row.platform,
                    "path": row.path,
                    "file": (row.path as NSString).lastPathComponent,
                    "size": row.size,
                    "favorite": row.favorite,
                    "lastPlayed": row.lastPlayed
                ]
            }
            let payload = (try? JSONSerialization.data(withJSONObject: items)) ?? Data("[]".utf8)
            let json = String(data: payload, encoding: .utf8) ?? "[]"
            DispatchQueue.main.async {
                self.evaluate("window.Arcade.libraryProgress && window.Arcade.libraryProgress('正在读取游戏目录…')")
                self.evaluate("window.Arcade.libraryChunk && window.Arcade.libraryChunk(\(id), \(self.jsString(json)), true)")
            }
        }
    }

    // MARK: - 设备

    private func deviceInfo(index: Int) -> [String: Any] {
        let controllers = GCController.controllers()
        guard index < controllers.count else { return [:] }
        let controller = controllers[index]
        return [
            "name": controller.vendorName ?? "手柄",
            "descriptor": "ios-gamecontroller",
            "players": 1
        ]
    }

    private func controllers() -> [[String: Any]] {
        GCController.controllers().enumerated().map { index, controller in
            ["id": index, "name": controller.vendorName ?? "手柄", "vendor": controller.vendorName ?? ""]
        }
    }

    private func controllerNames() -> [String] {
        GCController.controllers().map { $0.vendorName ?? "手柄" }
    }

    private func freeBytes() -> Int64 {
        guard let values = try? Paths.supportRoot.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
              let bytes = values.volumeAvailableCapacityForImportantUsage else { return 0 }
        return bytes
    }

    private func diagnostics() -> [String: Any] {
        [
            "device": [
                "model": UIDevice.current.model,
                "system": "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)"
            ],
            "storage": ["freeBytes": freeBytes()],
            "signing": ["bundleId": Bundle.main.bundleIdentifier ?? ""],
            "logs": []
        ]
    }

    private func writeBackup(_ text: String) {
        let dir = Paths.supportRoot.appendingPathComponent("Backups", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let stamp = Int(Date().timeIntervalSince1970)
        try? text.data(using: .utf8)?.write(to: dir.appendingPathComponent("backup-\(stamp).json"), options: .atomic)
    }

    // MARK: - 版本与更新

    /// 查一次版本索引，把结果按页面 `releaseCheckResult` 的签名回推。
    /// iOS 不回传 APK 直链，`downloadUrl` 固定为 IPA 口袋站点，页面按钮因此只负责“去装新的”。
    private func checkForUpdates() {
        ReleaseUpdater.check { [weak self] release in
            guard let self else { return }
            DispatchQueue.main.async {
                guard let release else {
                    self.toast("读不到版本信息，请稍后再试")
                    return
                }
                let current = ReleaseUpdater.current
                let notes = "[" + release.notes.map { self.jsString($0) }.joined(separator: ",") + "]"
                let script = "window.Arcade.releaseCheckResult && window.Arcade.releaseCheckResult("
                    + "\(self.jsString(current.name)), \(current.code), "
                    + "\(self.jsString(release.latest.name)), \(release.latest.code), "
                    + "\(self.jsString(release.websiteUrl)), \(self.jsString(ReleaseUpdater.downloadUrl)), "
                    + "\(self.jsString(release.fileName)), \(self.jsString(release.sha256)), \(release.bytes), "
                    + "\(self.jsString(release.catalogTag)), \(notes), "
                    + "\(self.jsString(release.websiteUrl)))"
                self.evaluate(script)
            }
        }
    }

    /// 跳 IPA 口袋站点；站点打不开时退化成提示文案，不静默失败。
    private func openPocket(silent: Bool) {
        DispatchQueue.main.async {
            guard let url = URL(string: ReleaseUpdater.pocketSite) else { return }
            UIApplication.shared.open(url, options: [:]) { opened in
                guard !opened, !silent else { return }
                self.toast("请用 IPA 口袋安装新版：\(ReleaseUpdater.pocketSite)")
            }
        }
    }

    // MARK: - 会员与支付

    /// 只查权益；套餐表由客户端内置，与服务端 `MemberServiceImpl` 的价格常量对齐。
    private func loadMember(token: String) {
        guard !token.isEmpty else {
            evaluate("window.Arcade.memberCenterResult && window.Arcade.memberCenterResult(false, '{}', \(jsString(MemberCenter.plansJSON())), '请先登录')")
            return
        }
        MemberCenter.call(token: token, path: "/benefits") { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let benefits):
                // 权益本身不含会员状态，靠订单列表算出“有效至”，页面才好显示身份。
                MemberCenter.call(token: token, path: "/orders") { [weak self] orders in
                    guard let self else { return }
                    var merged = (benefits as? [String: Any]) ?? [:]
                    if case .success(let list) = orders { merged["orders"] = list }
                    self.evaluate("window.Arcade.memberCenterResult && window.Arcade.memberCenterResult(true, \(self.jsString(self.json(merged))), \(self.jsString(MemberCenter.plansJSON())), '')")
                }
            case .failure(let message):
                self.evaluate("window.Arcade.memberCenterResult && window.Arcade.memberCenterResult(false, '{}', \(self.jsString(MemberCenter.plansJSON())), \(self.jsString(message)))")
            }
        }
    }

    private func createMemberOrder(token: String, plan: String) {
        guard !token.isEmpty, !plan.isEmpty else {
            evaluate("window.Arcade.memberOrderResult && window.Arcade.memberOrderResult(false, '', '', '请先登录')")
            return
        }
        MemberCenter.call(token: token, method: "POST", path: "/subscribe",
                          query: ["planType": plan]) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let data):
                let orderNo = MemberCenter.orderNo(from: data)
                let amount = MemberCenter.amount(from: data)
                if orderNo.isEmpty {
                    self.evaluate("window.Arcade.memberOrderResult && window.Arcade.memberOrderResult(false, '', '', '下单失败：缺少订单号')")
                } else {
                    self.evaluate("window.Arcade.memberOrderResult && window.Arcade.memberOrderResult(true, \(self.jsString(orderNo)), \(self.jsString(amount)), '')")
                }
            case .failure(let message):
                self.evaluate("window.Arcade.memberOrderResult && window.Arcade.memberOrderResult(false, '', '', \(self.jsString(message)))")
            }
        }
    }

    /// 取签名收银台 URL，用 `SFSafariViewController` 在应用内打开——付完点完成回到大厅，
    /// 再按订单状态收口，全程不跳出应用、也不需要支付宝 SDK。
    private func openMemberPay(token: String, orderNo: String) {
        guard !token.isEmpty, !orderNo.isEmpty else {
            evaluate("window.Arcade.memberPayResult && window.Arcade.memberPayResult(false, '请先登录')")
            return
        }
        MemberCenter.call(token: token, method: "POST", path: "/payment/alipay/wap",
                          query: ["orderNo": orderNo]) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let data):
                let payUrl = (data as? [String: Any])?["payUrl"] as? String ?? ""
                guard let url = URL(string: payUrl), !payUrl.isEmpty else {
                    self.evaluate("window.Arcade.memberPayResult && window.Arcade.memberPayResult(false, '收银台地址无效，请稍后重试')")
                    return
                }
                DispatchQueue.main.async {
                    guard let host = Self.topViewController() else {
                        self.evaluate("window.Arcade.memberPayResult && window.Arcade.memberPayResult(false, '当前没有可用的窗口')")
                        return
                    }
                    self.payToken = token
                    self.payOrderNo = orderNo
                    let safari = SafariPresenter { [weak self] in
                        guard let self else { return }
                        let no = self.payOrderNo
                        let token = self.payToken
                        self.payOrderNo = nil
                        self.payToken = nil
                        self.paySafari = nil
                        guard let number = no, let credential = token else { return }
                        self.settleMemberPay(token: credential, orderNo: number)
                    }
                    self.paySafari = safari
                    safari.present(url, from: host)
                    self.evaluate("window.Arcade.memberPayResult && window.Arcade.memberPayResult(true, '')")
                }
            case .failure(let message):
                self.evaluate("window.Arcade.memberPayResult && window.Arcade.memberPayResult(false, \(self.jsString(message)))")
            }
        }
    }

    /// 联机计费（arcade）的端内收银台：打开服务端签名 URL，关掉后让页面立刻查一次订单。
    /// 与会员页共用 `SafariPresenter`，区别只是回调打给联机会员面板。
    private func openPayUrl(_ rawURL: String, orderNo: String) {
        guard rawURL.hasPrefix("https://"), let url = URL(string: rawURL) else {
            evaluate("window.NetplayPayClosed && window.NetplayPayClosed(\(jsString(orderNo)), \(jsString("收银台地址无效，请稍后重试")))")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard let host = Self.topViewController() else {
                self.evaluate("window.NetplayPayClosed && window.NetplayPayClosed(\(self.jsString(orderNo)), \(self.jsString("当前没有可用的窗口")))")
                return
            }
            let safari = SafariPresenter { [weak self] in
                guard let self else { return }
                self.paySafari = nil
                self.evaluate("window.NetplayPayClosed && window.NetplayPayClosed(\(self.jsString(orderNo)))")
            }
            self.paySafari = safari
            safari.present(url, from: host)
        }
    }

    private func pollMemberPay(token: String, orderNo: String, notify: Bool) {
        guard !token.isEmpty, !orderNo.isEmpty else { return }
        MemberCenter.call(token: token, path: "/payment/status/" + orderNo) { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let data):
                let status = MemberCenter.status(from: data)
                if notify {
                    self.evaluate("window.Arcade.memberPaid && window.Arcade.memberPaid(\(self.jsString(orderNo)), \(self.jsString(status)))")
                } else {
                    self.evaluate("window.Arcade.memberPayStatusResult && window.Arcade.memberPayStatusResult(\(self.jsString(orderNo)), \(self.jsString(status)))")
                }
            case .failure(let message):
                if notify {
                    self.evaluate("window.Arcade.memberPaid && window.Arcade.memberPaid(\(self.jsString(orderNo)), 'UNKNOWN')")
                } else {
                    self.evaluate("window.Arcade.memberPayStatusResult && window.Arcade.memberPayStatusResult(\(self.jsString(orderNo)), \(self.jsString("UNKNOWN")))")
                }
                _ = message
            }
        }
    }

    private func loadMemberOrders(token: String) {
        guard !token.isEmpty else {
            evaluate("window.Arcade.memberOrdersResult && window.Arcade.memberOrdersResult(false, '[]', '请先登录')")
            return
        }
        MemberCenter.call(token: token, path: "/orders") { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let data):
                self.evaluate("window.Arcade.memberOrdersResult && window.Arcade.memberOrdersResult(true, \(self.jsString(self.json(data))), '')")
            case .failure(let message):
                self.evaluate("window.Arcade.memberOrdersResult && window.Arcade.memberOrdersResult(false, '[]', \(self.jsString(message)))")
            }
        }
    }

    // MARK: - 安装校验

    private func checkInstallations(id: Int, payload: String) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            var results: [Bool] = []
            if let data = payload.data(using: .utf8),
               let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
                for item in list {
                    let hash = item["hash"] as? String ?? ""
                    results.append(hash.isEmpty ? false : ((try? self.store.exists(romHash: hash)) ?? false))
                }
            }
            let data = (try? JSONSerialization.data(withJSONObject: results)) ?? Data("[]".utf8)
            let json = String(data: data, encoding: .utf8) ?? "[]"
            DispatchQueue.main.async {
                self.evaluate("window.Arcade.gameInstallationsResult && window.Arcade.gameInstallationsResult(\(id), \(self.jsString(json)))")
            }
        }
    }

    // MARK: - 导入

    private func pickGames() {
        guard let presenter = Self.topViewController() else {
            toast("当前没有可用的窗口")
            return
        }
        picker.present(multiple: true, from: presenter) { [weak self] urls in
            guard let self else { return }
            guard !urls.isEmpty else {
                self.evaluate("window.Arcade.customGamesResult && window.Arcade.customGamesResult(false, '已取消选择')")
                return
            }
            DispatchQueue.global(qos: .userInitiated).async {
                var imported = 0
                var failed: [String] = []
                for (index, url) in urls.enumerated() {
                    do {
                        _ = try self.importer.`import`(from: url) { done, message in
                            let total = Double(urls.count)
                            self.evaluate("window.Arcade.customGameProgress && window.Arcade.customGameProgress(\(Double(index) + done), \(total), \(self.jsString(message)))")
                        }
                        imported += 1
                    } catch {
                        failed.append("\(url.lastPathComponent)：\(error.localizedDescription)")
                    }
                }
                let message: String
                if failed.isEmpty {
                    message = "已导入 \(imported) 个游戏"
                } else {
                    message = "导入 \(imported) 个，失败 \(failed.count) 个：\(failed.prefix(2).joined(separator: "；"))"
                }
                DispatchQueue.main.async {
                    self.evaluate("window.Arcade.customGamesResult && window.Arcade.customGamesResult(\(imported > 0), \(self.jsString(message)))")
                }
            }
        }
    }

    private static func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        var controller = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
        while let presented = controller?.presentedViewController {
            controller = presented
        }
        return controller
    }

    // MARK: - 回推

    func toast(_ message: String) {
        evaluate("window.arcadeToast && window.arcadeToast(\(jsString(message)))")
    }

    /// 原生全屏页退出后，把大厅恢复到详情页。
    func gameExited() {
        evaluate("window.ARCADE_IOS_EXIT && window.ARCADE_IOS_EXIT()")
    }

    private func evaluate(_ script: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(script)
        }
    }

    private func json(_ object: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let text = String(data: data, encoding: .utf8) else { return "null" }
        return text
    }

    private func jsString(_ text: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [text]),
              let array = String(data: data, encoding: .utf8) else { return "\"\"" }
        return String(array.dropFirst().dropLast())
    }

    private func js(_ object: Any) -> String {
        json(object)
    }

    private func neutral(_ method: String) -> String {
        switch method {
        case "releaseDownloadState", "onlineCoreSnapshot", "nativeGameControls":
            return "null"
        case "downloadReleaseApk", "installReleaseApk", "openPsp",
             "openPspBackup", "openPspReceiver",
             "scanGameStorage", "readBackup", "exportBackupTo", "exportImportedResources",
             "checkForUpdates", "checkTestVersion",
             "scanCheats", "backupExportLocations",
             "coverUploadStart", "setBuddy",
             "beginTextInput", "endTextInput", "keyboardButton", "focusImportControls",
             "requestReleaseDownloadState", "markReleaseDownloadRead", "prepareGameDirectory",
             "queryGameDirectory", "readGameDirectoryOrder", "readGameDirectoryFamily":
            return "1"
        default:
            return "false"
        }
    }

    /// 收银台关掉后隔几档再查：服务端异步通知可能晚几秒，刚付完就问会误报未支付。
    private func settleMemberPay(token: String, orderNo: String) {
        for delay in [0.5, 2.0, 4.5] {
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.pollMemberPay(token: token, orderNo: orderNo, notify: true)
            }
        }
    }
}
