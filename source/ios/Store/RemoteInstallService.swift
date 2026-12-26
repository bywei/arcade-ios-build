import Foundation
import CryptoKit

/// 云端安装：按服务端安装计划换票、逐件下载校验、解包后把主游戏入库、配套文件落到 BIOS 目录。
///
/// 协议与 Android `RemoteGameDownload` 一致：
/// `POST /app/arcade/resources/resource-plans` 取计划，
/// `POST /app/arcade/resources/resource-tickets` 逐件换票，
/// `POST /app/arcade/resources/resource-reports` 回执结果。
final class RemoteInstallService {
    static let apiHost = "childhood.kugent.com"
    static let apiPath = "/prod-api"

    private let catalog: RemoteCatalogService
    private let importer: ImportService
    private let store: GameStore
    private let queue = DispatchQueue(label: "org.childhood.arcade.remote.install")
    private var cancelled = false
    private(set) var busy = false

    var onProgress: ((Int64, Int64, String) -> Void)?
    var onFinished: ((Bool, String) -> Void)?

    init(catalog: RemoteCatalogService, importer: ImportService, store: GameStore) {
        self.catalog = catalog
        self.importer = importer
        self.store = store
    }

    var isBusy: Bool { queue.sync { busy } }

    func cancel() {
        queue.async { self.cancelled = true }
    }

    // MARK: - 入口

    func installPlan(hash: String, requestJSON: String) {
        guard let data = requestJSON.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            onFinished?(false, "安装请求无效")
            return
        }
        start(kind: .plan(hash: hash, request: request))
    }

    func installDelivery(hash: String, deliveryJSON: String) {
        guard let data = deliveryJSON.data(using: .utf8),
              let delivery = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            onFinished?(false, "安装请求无效")
            return
        }
        start(kind: .delivery(hash: hash, delivery: delivery))
    }

    private enum Kind {
        case plan(hash: String, request: [String: Any])
        case delivery(hash: String, delivery: [String: Any])
    }

    private func start(kind: Kind) {
        let busyNow = queue.sync { () -> Bool in
            if busy { return true }
            busy = true
            cancelled = false
            return false
        }
        if busyNow {
            onFinished?(false, "资源任务正在运行，请稍后重试")
            return
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let result: Result<String, Error>
            switch kind {
            case .plan(let hash, let request):
                result = Result { try self.runPlan(hash: hash, request: request) }
            case .delivery(let hash, let delivery):
                result = Result { try self.runDelivery(hash: hash, delivery: delivery) }
            }
            self.queue.sync { self.busy = false }
            switch result {
            case .success(let message):
                self.onFinished?(true, message)
            case .failure(let error):
                let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
                self.onFinished?(false, message)
            }
        }
    }

    // MARK: - 安装计划

    private func runPlan(hash: String, request: [String: Any]) throws -> String {
        guard let game = catalog.record(hash: hash) else {
            throw ArcadeError("CATALOG_STALE", "游戏已从扩展目录移除，请刷新后重试")
        }
        let api = request["api"] as? String ?? ""
        let token = request["token"] as? String ?? ""
        guard !token.isEmpty else { throw ArcadeError("AUTH_REQUIRED", "请先登录游戏厅账号") }
        try Self.validateAPI(api)
        guard var plan = request["plan"] as? [String: Any] else {
            throw ArcadeError("INVALID_ARGUMENT", "安装计划无效")
        }

        var attempt = 0
        var lastError: Error?
        while attempt < 2 {
            try checkCancelled()
            do {
                return try runPlanOnce(game: game, api: api, token: token, plan: plan)
            } catch {
                lastError = error
                attempt += 1
                if attempt >= 2 { break }
                if let code = (error as? ArcadeError)?.code, ["AUTH_REQUIRED", "AUTH_EXPIRED", "CATALOG_STALE",
                                                             "RESOURCE_NOT_PUBLISHED", "DOWNLOAD_QUOTA_EXCEEDED",
                                                             "NO_SPACE"].contains(code) {
                    throw error
                }
                onProgress?(0, 1, "正在重新准备资源")
                plan = try fetchPlan(api: api, token: token, game: game, excluded: [])
            }
        }
        throw lastError ?? ArcadeError("NETWORK", "资源暂时无法下载，请稍后重试")
    }

    private func runPlanOnce(game: [String: Any], api: String, token: String, plan: [String: Any]) throws -> String {
        guard let planToken = plan["planToken"] as? String, !planToken.isEmpty,
              let artifacts = plan["artifacts"] as? [[String: Any]], !artifacts.isEmpty else {
            throw ArcadeError("INVALID_ARGUMENT", "安装计划缺少资源")
        }
        let total = (plan["totalBytes"] as? NSNumber)?.int64Value ?? 0
        let required = (plan["requiredFreeBytes"] as? NSNumber)?.int64Value ?? total
        guard total >= 1 else { throw ArcadeError("INVALID_ARGUMENT", "安装计划大小无效") }
        guard Int64(freeBytes()) >= required else {
            throw ArcadeError("NO_SPACE", "存储空间不足，请清理或更换存储位置")
        }

        let gameID = game["id"] as? String ?? ""
        // 主文件最后下载，依赖包先落地，任何一步失败都能整体丢弃。
        let ordered = artifacts.filter { ($0["gameId"] as? String) != gameID }
            + artifacts.filter { ($0["gameId"] as? String) == gameID }

        let stage = Paths.staging.appendingPathComponent("remote-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: stage, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: stage) }

        var completed: Int64 = 0
        var parts: [(dir: URL, isMain: Bool, runtime: Bool)] = []
        for (index, artifact) in ordered.enumerated() {
            try checkCancelled()
            guard let artifactID = artifact["artifactId"] as? String else {
                throw ArcadeError("INVALID_ARGUMENT", "安装计划条目无效")
            }
            let isMain = (artifact["gameId"] as? String) == gameID
            let ticket = try fetchTicket(api: api, token: token, planToken: planToken,
                                        artifactID: artifactID, reason: "install")
            // runtime-zip 是"运行文件"本身，不是一个包：直接按目录里声明的路径落盘。
            let runtime = (ticket["format"] as? String) == "runtime-zip"
            let archive = stage.appendingPathComponent("object-\(index).zip")
            let bytes = try transfer(ticket: ticket, to: archive, completed: completed, total: total)
            completed += bytes
            let dir = stage.appendingPathComponent("part-\(index)", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            if runtime {
                if isMain {
                    let expected = (game["hash"] as? String ?? "").lowercased()
                    let actual = (ticket["sha256"] as? String ?? "").lowercased()
                    guard expected.isEmpty || expected == actual else {
                        throw ArcadeError("INVALID_ARGUMENT", "运行文件版本与目录不一致")
                    }
                }
                let target = dir.appendingPathComponent(ZipArchive.sanitize(game["path"] as? String ?? "runtime.bin"))
                try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? FileManager.default.removeItem(at: target)
                try FileManager.default.moveItem(at: archive, to: target)
            } else {
                _ = try ZipArchive.extractAll(at: archive, to: dir)
            }
            try? FileManager.default.removeItem(at: archive)
            parts.append((dir, isMain, runtime))
        }

        try checkCancelled()
        onProgress?(total, total, "正在校验安装资源")
        guard let main = parts.first(where: { $0.isMain }) else {
            throw ArcadeError("INVALID_ARGUMENT", "安装计划缺少主文件")
        }
        if !main.runtime {
            try Self.validateMainPack(main.dir, game: game)
        }

        onProgress?(total, total, "正在安装游戏及配套文件")
        let mainFile = try Self.mainFile(in: main.dir, path: game["path"] as? String ?? "")
        // 配套文件（BIOS、依赖 rom、金手指库）统一落到核心的 system 目录。
        try copyExtras(dirs: parts.map { $0.dir }, except: mainFile)
        try checkCancelled()

        _ = try importer.import(from: mainFile) { [weak self] done, message in
            self?.onProgress?(total, total, message.isEmpty ? "正在安装游戏及配套文件" : message)
            _ = done
        }
        Self.report(api: api, token: token, planToken: planToken, outcome: "SUCCESS")
        return "安装完成，可以开始游戏"
    }

    private func fetchPlan(api: String, token: String, game: [String: Any], excluded: [String]) throws -> [String: Any] {
        var body: [String: Any] = [
            "gameId": game["id"] as? String ?? "",
            "planRevision": game["planRevision"] as? String ?? "",
            "excludedSourceGroups": excluded
        ]
        if let downloadID = game["downloadId"] as? String, !downloadID.isEmpty {
            body["downloadId"] = downloadID
        }
        return try control(api: api, token: token, path: "resource-plans", body: body)
    }

    private func fetchTicket(api: String, token: String, planToken: String,
                             artifactID: String, reason: String) throws -> [String: Any] {
        let ticket = try control(api: api, token: token, path: "resource-tickets", body: [
            "planToken": planToken,
            "artifactId": artifactID,
            "reason": reason,
            "offset": 0
        ])
        guard let url = ticket["url"] as? String, url.hasPrefix("https://"),
              let sha = ticket["sha256"] as? String, sha.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let bytes = (ticket["bytes"] as? NSNumber)?.int64Value, bytes >= 1 else {
            throw ArcadeError("INVALID_ARGUMENT", "下载授权无效")
        }
        if let expires = (ticket["expiresAtMs"] as? NSNumber)?.doubleValue,
           let server = (ticket["serverTimeMs"] as? NSNumber)?.doubleValue,
           expires - server < 5000 {
            throw ArcadeError("TICKET_INVALID", "下载授权即将过期，请重新下载")
        }
        return ticket
    }

    // MARK: - 直链安装

    private func runDelivery(hash: String, delivery: [String: Any]) throws -> String {
        guard hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw ArcadeError.invalid("游戏标识无效")
        }
        guard let url = delivery["url"] as? String, url.hasPrefix("https://"),
              let sha = delivery["sha256"] as? String, sha.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let bytes = (delivery["bytes"] as? NSNumber)?.int64Value, bytes >= 1 else {
            throw ArcadeError("INVALID_ARGUMENT", "下载票据无效")
        }
        guard Int64(freeBytes()) >= bytes * 3 + 64 * 1024 * 1024 else {
            throw ArcadeError("NO_SPACE", "存储空间不足，请清理后重试")
        }

        let stage = Paths.staging.appendingPathComponent("remote-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: stage, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: stage) }

        let headers = (delivery["headers"] as? [String: String]) ?? [:]
        let archive = stage.appendingPathComponent("object.zip")
        let transferred = try download(url: url, headers: headers, expected: bytes,
                                       completed: 0, total: bytes, destination: archive)
        guard transferred == bytes else { throw ArcadeError("INVALID_ARGUMENT", "下载大小与目录不一致") }
        let actual = try ImportService.sha256(of: archive)
        guard actual.lowercased() == sha.lowercased() else {
            throw ArcadeError("INVALID_ARGUMENT", "游戏下载校验失败，请重试")
        }
        try checkCancelled()

        let dir = stage.appendingPathComponent("part-0", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        _ = try ZipArchive.extractAll(at: archive, to: dir)
        onProgress?(bytes, bytes, "正在安装所选游戏及配套依赖")

        guard let game = catalog.record(hash: hash) else {
            throw ArcadeError("CATALOG_STALE", "游戏已从扩展目录移除，请刷新后重试")
        }
        let mainFile = try Self.mainFile(in: dir, path: game["path"] as? String ?? "")
        try copyExtras(dirs: [dir], except: mainFile)
        _ = try importer.import(from: mainFile) { [weak self] _, message in
            self?.onProgress?(bytes, bytes, message.isEmpty ? "正在安装所选游戏" : message)
        }
        return "安装完成，可以开始游戏"
    }

    // MARK: - 包结构

    /// 与 Android `validateSinglePack` 等效：主包必须自报单游戏清单且与目录条目一致。
    private static func validateMainPack(_ dir: URL, game: [String: Any]) throws {
        guard let manifest = manifest(in: dir) else {
            throw ArcadeError("INVALID_ARGUMENT", "此下载不是单个游戏安装包")
        }
        guard (manifest["schema"] as? NSNumber)?.intValue == 1,
              (manifest["kind"] as? String) == "game-resources",
              let games = manifest["games"] as? [[String: Any]], games.count == 1 else {
            throw ArcadeError("INVALID_ARGUMENT", "此下载不是单个游戏安装包")
        }
        let declared = games[0]
        for field in ["id", "hash", "path", "system"] {
            let expected = (game[field] as? String ?? "").lowercased()
            let actual = (declared[field] as? String ?? "").lowercased()
            guard expected == actual else {
                throw ArcadeError("INVALID_ARGUMENT", "下载的游戏与所选版本不一致")
            }
        }
    }

    private static func manifest(in dir: URL) -> [String: Any]? {
        for candidate in [dir.appendingPathComponent("manifest.json"),
                          dir.appendingPathComponent("game-pack/manifest.json")] {
            if let data = try? Data(contentsOf: candidate),
               let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                return object
            }
        }
        return nil
    }

    private static func mainFile(in dir: URL, path: String) throws -> URL {
        let manager = FileManager.default
        let sanitized = ZipArchive.sanitize(path)
        if !sanitized.isEmpty {
            let target = dir.appendingPathComponent(sanitized)
            if manager.fileExists(atPath: target.path) { return target }
        }
        // 旧资源包可能把文件放在子目录里，按文件名兜一次。
        let name = (path as NSString).lastPathComponent
        if let found = findFile(named: name, in: dir) { return found }
        throw ArcadeError("INVALID_ARGUMENT", "安装包缺少运行文件")
    }

    private static func findFile(named name: String, in dir: URL) -> URL? {
        guard !name.isEmpty,
              let enumerator = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else { return nil }
        for case let url as URL in enumerator where url.lastPathComponent == name {
            return url
        }
        return nil
    }

    /// 配套文件按文件名落到 BIOS 目录；`cheat.dat` 交给街机金手指库。
    private func copyExtras(dirs: [URL], except mainFile: URL) throws {
        let manager = FileManager.default
        try manager.createDirectory(at: Paths.bios, withIntermediateDirectories: true)
        let mainPath = mainFile.resolvingSymlinksInPath().path
        for dir in dirs {
            guard let enumerator = manager.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey]) else { continue }
            for case let url as URL in enumerator {
                guard (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { continue }
                if url.resolvingSymlinksInPath().path == mainPath { continue }
                if url.lastPathComponent == "manifest.json" { continue }
                if url.lastPathComponent.lowercased() == "cheat.dat" {
                    try? ArcadeCheats.install(from: url)
                    continue
                }
                let target = Paths.bios.appendingPathComponent(url.lastPathComponent)
                try? manager.removeItem(at: target)
                try? manager.copyItem(at: url, to: target)
            }
        }
    }

    // MARK: - 网络

    private static func validateAPI(_ api: String) throws {
        guard let url = URL(string: api), url.scheme == "https",
              url.host == apiHost, url.path == apiPath, url.query == nil else {
            throw ArcadeError("INVALID_ARGUMENT", "资源服务地址无效")
        }
    }

    private func control(api: String, token: String, path: String, body: [String: Any]) throws -> [String: Any] {
        guard let url = URL(string: api + "/app/arcade/resources/" + path) else {
            throw ArcadeError("INVALID_ARGUMENT", "资源服务地址无效")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("childhood-arcade-ios", forHTTPHeaderField: "User-Agent")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        // resources/(plan|ticket|report) 属服务端 protectedDownload，缺设备证明一律 401。
        DeviceProof.shared.ensureRegistered()
        for (key, value) in DeviceProof.shared.headers(method: "POST", url: url.absoluteString) {
            request.setValue(value, forHTTPHeaderField: key)
        }

        let semaphore = DispatchSemaphore(value: 0)
        var result: Result<[String: Any], Error> = .failure(ArcadeError("NETWORK", "资源服务暂不可用"))
        let task = URLSession.shared.dataTask(with: request) { data, response, error in
            defer { semaphore.signal() }
            if let error {
                result = .failure(error)
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard let data, data.count <= 2 * 1024 * 1024,
                  let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                result = .failure(ArcadeError("NETWORK", "资源服务暂不可用"))
                return
            }
            let code = (object["code"] as? NSNumber)?.intValue ?? 200
            if status != 200 || code >= 400 {
                let raw = (object["errorCode"] as? String) ?? (object["msg"] as? String) ?? ""
                result = .failure(Self.mapped(raw: raw, status: status))
                return
            }
            result = .success(object)
        }
        task.resume()
        if semaphore.wait(timeout: .now() + 40) == .timedOut {
            task.cancel()
            throw ArcadeError("NETWORK", "资源服务响应超时")
        }
        return try result.get()
    }

    private static func mapped(raw: String, status: Int) -> ArcadeError {
        switch raw {
        case "DOWNLOAD_QUOTA_EXCEEDED": return ArcadeError(raw, "今天的下载额度已用完，请明天再试")
        case "DEVICE_MISMATCH": return ArcadeError(raw, "下载授权属于另一台设备，请在当前设备重新下载")
        case "TICKET_INVALID": return ArcadeError(raw, "下载授权已失效，请重新下载")
        case "AUTH_REQUIRED", "AUTH_EXPIRED": return ArcadeError(raw, "登录已过期，请重新登录游戏厅账号")
        case "CATALOG_STALE": return ArcadeError(raw, "扩展目录已更新，请刷新后重试")
        case "RESOURCE_NOT_PUBLISHED": return ArcadeError(raw, "该版本资源尚未发布，暂时无法下载")
        case "SOURCE_TEMP_UNAVAILABLE", "RESOURCE_TEMP_UNAVAILABLE":
            return ArcadeError(raw, "资源服务器繁忙，请稍后重试")
        case "PLAN_EXPIRED": return ArcadeError(raw, "下载计划已过期，请重新下载")
        default:
            if status == 401 { return ArcadeError("AUTH_EXPIRED", "登录已过期，请重新登录游戏厅账号") }
            return ArcadeError(raw.isEmpty ? "NETWORK" : raw, "资源暂时无法下载，请稍后重试")
        }
    }

    private func transfer(ticket: [String: Any], to destination: URL, completed: Int64, total: Int64) throws -> Int64 {
        guard let url = ticket["url"] as? String,
              let sha = ticket["sha256"] as? String,
              let bytes = (ticket["bytes"] as? NSNumber)?.int64Value else {
            throw ArcadeError("INVALID_ARGUMENT", "下载授权无效")
        }
        let hosts = (ticket["allowedHosts"] as? [String]) ?? []
        guard let parsed = URL(string: url), parsed.scheme == "https",
              hosts.contains(where: { $0.lowercased() == (parsed.host ?? "").lowercased() }) else {
            throw ArcadeError("INVALID_ARGUMENT", "下载地址不在授权范围")
        }
        let headers = (ticket["headers"] as? [String: String]) ?? [:]
        let transferred = try download(url: url, headers: headers, expected: bytes,
                                       completed: completed, total: total, destination: destination)
        guard transferred == bytes else { throw ArcadeError("INVALID_ARGUMENT", "下载大小校验失败") }
        let actual = try ImportService.sha256(of: destination)
        guard actual.lowercased() == sha.lowercased() else {
            throw ArcadeError("INVALID_ARGUMENT", "下载文件校验失败")
        }
        return transferred
    }

    private func download(url: String, headers: [String: String], expected: Int64,
                          completed: Int64, total: Int64, destination: URL? = nil) throws -> Int64 {
        guard let parsed = URL(string: url), parsed.scheme == "https" else {
            throw ArcadeError("INVALID_ARGUMENT", "下载地址无效")
        }
        var request = URLRequest(url: parsed)
        request.timeoutInterval = 60
        request.setValue("childhood-arcade-ios", forHTTPHeaderField: "User-Agent")
        for (key, value) in headers where value.count <= 512 {
            request.setValue(value, forHTTPHeaderField: key)
        }

        let delegate = TransferDelegate(expected: expected) { [weak self] written in
            self?.onProgress?(completed + written, max(total, 1), "正在下载游戏及配套文件")
        }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 1800
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        let semaphore = DispatchSemaphore(value: 0)
        let task = session.downloadTask(with: request)
        delegate.onFinish = { semaphore.signal() }
        task.resume()
        if semaphore.wait(timeout: .now() + 1800) == .timedOut {
            task.cancel()
            throw ArcadeError("NETWORK", "下载超时，请重试")
        }
        guard let location = delegate.location else {
            throw delegate.error ?? ArcadeError("NETWORK", "下载失败，请重试")
        }
        let target = destination ?? Paths.staging.appendingPathComponent("download-\(UUID().uuidString).zip")
        try? FileManager.default.removeItem(at: target)
        try FileManager.default.moveItem(at: location, to: target)
        if delegate.written > expected { throw ArcadeError("INVALID_ARGUMENT", "下载大小超出目录声明") }
        return delegate.written
    }

    private static func report(api: String, token: String, planToken: String, outcome: String) {
        guard let url = URL(string: api + "/app/arcade/resources/resource-reports") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 15
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = [
            "planToken": planToken,
            "outcome": outcome,
            "requestId": UUID().uuidString
        ]
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        for (key, value) in DeviceProof.shared.headers(method: "POST", url: url.absoluteString) {
            request.setValue(value, forHTTPHeaderField: key)
        }
        URLSession.shared.dataTask(with: request).resume()
    }

    private func checkCancelled() throws {
        if queue.sync(execute: { cancelled }) {
            throw ArcadeError("CANCELLED", "已取消下载或安装")
        }
    }

    private func freeBytes() -> Int64 {
        guard let values = try? Paths.supportRoot.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
              let bytes = values.volumeAvailableCapacityForImportantUsage else { return 0 }
        return bytes
    }
}

/// 下载进度与落盘：临时文件必须在 delegate 返回前搬走。
private final class TransferDelegate: NSObject, URLSessionDownloadDelegate {
    let expected: Int64
    private let onBytes: (Int64) -> Void
    private(set) var written: Int64 = 0
    private(set) var location: URL?
    private(set) var error: Error?
    var onFinish: (() -> Void)?

    init(expected: Int64, onBytes: @escaping (Int64) -> Void) {
        self.expected = expected
        self.onBytes = onBytes
        super.init()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        written = totalBytesWritten
        onBytes(totalBytesWritten)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        let parking = FileManager.default.temporaryDirectory
            .appendingPathComponent("arcade-remote-\(UUID().uuidString).zip")
        do {
            try FileManager.default.moveItem(at: location, to: parking)
            self.location = parking
        } catch {
            self.error = error
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error { self.error = error }
        onFinish?()
        onFinish = nil
    }
}
