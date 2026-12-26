import Foundation
import CryptoKit

/// 扩展目录同步：拉取清单 → 结构校验 → 全量入库 → 通知大厅分块读取。
///
/// 数据源与 Android 一致，优先发布仓库的 `remote-game-catalog-v2.json` 资产，失败回退网站目录；
/// 校验规则照 `assets/remote-catalog.js` 的 `normalizeGame`，非法条目丢弃但不影响整份目录。
final class RemoteCatalogService {
    static let websiteCatalog = "https://childhood.kugent.com/games/remote/v2/catalog.json"
    static let releaseAPI = "https://gitee.com/api/v5/repos/jiavir/childhood-games/releases/latest"
    static let releaseAsset = "remote-game-catalog-v2.json"
    static let maxBytes = 64 * 1024 * 1024

    private static let systems: Set<String> = [
        "nes", "gba", "md", "sfc", "gbc", "wsc", "pce", "sms", "gg", "tg", "sg1k", "sgx",
        "ngp", "lynx", "a2600", "a7800", "vb", "arcade", "neogeo", "cps1", "cps2",
        "pgm", "konami", "sega", "irem"
    ]

    private let store: RemoteCatalogStore
    private let queue = DispatchQueue(label: "org.childhood.arcade.remote.sync")
    private var refreshing = false
    private let session: URLSession

    var onReady: (() -> Void)?
    var onStatus: ((Bool, String) -> Void)?

    init(store: RemoteCatalogStore) {
        self.store = store
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 120
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.session = URLSession(configuration: config)
    }

    var isRefreshing: Bool { queue.sync { refreshing } }

    // MARK: - 对外

    /// 触发一次后台刷新；已有缓存时先让大厅读缓存，再回报最新结果。
    func refresh() {
        queue.async { [weak self] in
            guard let self else { return }
            guard !self.refreshing else { return }
            self.refreshing = true
            defer { self.refreshing = false }

            let cached = !self.store.isEmpty
            if cached { self.onReady?() }

            do {
                let data = try self.downloadCatalog()
                let parsed = try Self.parse(data)
                guard !parsed.entries.isEmpty else { throw ArcadeError.internalError("扩展目录没有可下载的游戏") }
                try self.store.replace(entries: parsed.entries, meta: [
                    "revision": parsed.revision,
                    "releaseTag": parsed.releaseTag,
                    "downloadable": String(parsed.downloadable),
                    "fetchedAt": String(Int(Date().timeIntervalSince1970))
                ])
                self.onReady?()
                self.onStatus?(true, "扩展目录 \(parsed.entries.count) 款 · 可下载 \(parsed.downloadable) 款")
            } catch {
                let reason = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
                self.onStatus?(false, reason)
            }
        }
    }

    func chunkJSON(offset: Int) -> String {
        store.chunkJSON(offset: offset)
    }

    func stateJSON() -> String {
        let rows = store.rows
        let downloadable = Int(store.meta("downloadable")) ?? 0
        let payload: [String: Any] = [
            "rows": rows,
            "downloadable": downloadable,
            "revision": store.meta("revision"),
            "releaseTag": store.meta("releaseTag"),
            "fetchedAt": Int(store.meta("fetchedAt")) ?? 0,
            "refreshing": isRefreshing
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }

    /// 目录条目的原始记录（JSON 文本），云端安装按 hash 取回。
    func record(hash: String) -> [String: Any]? {
        guard let entry = store.entry(hash: hash), let data = entry.record.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    func coverURL(hash: String, large: Bool) -> String {
        guard let game = record(hash: hash) else { return "" }
        let thumb = game["coverThumbUrl"] as? String ?? ""
        let full = game["coverUrl"] as? String ?? ""
        if large, !full.isEmpty { return full }
        return thumb.isEmpty ? full : thumb
    }

    // MARK: - 下载

    private func downloadCatalog() throws -> Data {
        var failures: [String] = []
        for address in try addresses() {
            do {
                let data = try Self.fetch(session: session, address: address)
                try verifySignature(address: address, body: data)
                return data
            } catch {
                failures.append("\(Self.host(of: address))：\((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)")
            }
        }
        throw ArcadeError("NETWORK", failures.isEmpty ? "扩展目录暂不可用" : failures.joined(separator: "；"), hint: "请检查网络后重试")
    }

    /// 同域有 `.sig` 就强制验签，目录被篡改直接放弃该来源；没有签名的旧发布源按原样读取。
    private func verifySignature(address: String, body: Data) throws {
        guard let envelope = try? Self.fetch(session: session, address: address + ".sig", limit: 4096) else { return }
        let signed = try ManifestVerifier.verify(envelope: envelope, scope: "remote-catalog", body: body)
        try ManifestVerifier.checkFreshness(signed)
        ManifestVerifier.accept(signed)
    }

    private func addresses() throws -> [String] {
        var list: [String] = []
        if let asset = try? Self.releaseAssetURL(session: session) {
            list.append(asset)
        }
        list.append(Self.websiteCatalog)
        return list
    }

    private static func releaseAssetURL(session: URLSession) throws -> String {
        let data = try fetch(session: session, address: releaseAPI, limit: 2 * 1024 * 1024)
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let assets = object["assets"] as? [[String: Any]] else {
            throw ArcadeError("NETWORK", "发布信息不可读")
        }
        for asset in assets where (asset["name"] as? String) == releaseAsset {
            if let url = asset["browser_download_url"] as? String, url.hasPrefix("https://") {
                return url
            }
        }
        throw ArcadeError("NETWORK", "发布资产尚未上传")
    }

    private static func fetch(session: URLSession, address: String, limit: Int = maxBytes) throws -> Data {
        guard let url = URL(string: address), url.scheme == "https" else {
            throw ArcadeError.invalid("扩展目录地址无效")
        }
        var request = URLRequest(url: url)
        request.setValue("childhood-arcade-ios", forHTTPHeaderField: "User-Agent")
        let semaphore = DispatchSemaphore(value: 0)
        var result: Result<Data, Error> = .failure(ArcadeError("NETWORK", "请求未完成"))
        let task = session.dataTask(with: request) { data, response, error in
            defer { semaphore.signal() }
            if let error {
                result = .failure(error)
                return
            }
            guard let http = response as? HTTPURLResponse, http.statusCode == 200, let data else {
                result = .failure(ArcadeError("NETWORK", "目录服务返回异常"))
                return
            }
            guard data.count <= limit else {
                result = .failure(ArcadeError("NETWORK", "扩展目录超过读取上限"))
                return
            }
            result = .success(data)
        }
        task.resume()
        if semaphore.wait(timeout: .now() + 120) == .timedOut {
            task.cancel()
            throw ArcadeError("NETWORK", "目录下载超时")
        }
        return try result.get()
    }

    private static func host(of address: String) -> String {
        URL(string: address)?.host ?? "目录地址"
    }

    // MARK: - 校验

    struct Parsed {
        let entries: [RemoteCatalogStore.Entry]
        let revision: String
        let releaseTag: String
        let downloadable: Int
    }

    static func parse(_ data: Data) throws -> Parsed {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ArcadeError.internalError("扩展目录格式不受支持")
        }
        let schema = (object["schema"] as? NSNumber)?.intValue ?? 0
        guard schema == 1 || schema == 2, (object["kind"] as? String) == "game-catalog",
              let games = object["games"] as? [[String: Any]] else {
            throw ArcadeError.internalError("扩展目录格式不受支持")
        }
        guard games.count <= 50000 else { throw ArcadeError.internalError("扩展目录数量超过限制") }

        var entries: [RemoteCatalogStore.Entry] = []
        var seenIDs = Set<String>()
        var seenHashes = Set<String>()
        var downloadable = 0
        entries.reserveCapacity(games.count)

        for game in games {
            if (game["visible"] as? Bool) == false || (game["downloadable"] as? Bool) == false { continue }
            guard let normalized = normalize(game) else { continue }
            guard seenIDs.insert(normalized.id).inserted else { continue }
            guard seenHashes.insert(normalized.hash).inserted else { continue }
            guard let encoded = try? JSONSerialization.data(withJSONObject: normalized.json),
                  let record = String(data: encoded, encoding: .utf8) else { continue }
            downloadable += 1
            entries.append(RemoteCatalogStore.Entry(
                id: normalized.id,
                hash: normalized.hash,
                system: normalized.system,
                path: normalized.path,
                title: normalized.title,
                bytes: normalized.bytes,
                record: record
            ))
        }

        let tag = (object["releaseTag"] as? String) ?? (object["version"] as? String) ?? ""
        return Parsed(entries: entries, revision: sha256(data), releaseTag: tag, downloadable: downloadable)
    }

    private static func normalize(_ value: [String: Any]) -> (id: String, hash: String, system: String, path: String, title: String, bytes: Int64, json: [String: Any])? {
        guard let id = value["id"] as? String, id.hasPrefix("remote-"), matches(id, "^remote-[A-Za-z0-9_.-]{1,93}$"),
              !id.contains("..") else { return nil }
        guard let hash = value["hash"] as? String, matches(hash.lowercased(), "^[a-f0-9]{64}$") else { return nil }
        guard let title = value["title"] as? String, !title.isEmpty, title.count <= 100 else { return nil }
        let system = (value["system"] as? String) ?? ""
        guard systems.contains(system) else { return nil }
        let bytes = (value["bytes"] as? NSNumber)?.int64Value ?? 0
        guard bytes >= 1, bytes <= 8 * 1024 * 1024 * 1024 else { return nil }
        guard let path = value["path"] as? String, matches(path, "^[A-Za-z0-9._/-]{1,239}$"),
              !path.contains(".."), !path.contains("//"), !path.hasPrefix("/"), !path.hasSuffix("/") else { return nil }

        var json = value
        json["hash"] = hash.lowercased()
        json["system"] = system
        json["path"] = path
        json["title"] = title
        json["bytes"] = bytes
        json["remote"] = true
        json["remoteCatalog"] = true

        for field in ["coverUrl", "coverThumbUrl", "installUrl"] {
            if let text = value[field] as? String, !text.isEmpty {
                guard text.hasPrefix("https://") else { return nil }
            }
        }
        if let install = value["installUrl"] as? String, !install.isEmpty {
            let installBytes = (value["installBytes"] as? NSNumber)?.int64Value ?? 0
            let installHash = value["installSha256"] as? String ?? ""
            guard installBytes >= 1, installBytes <= 8 * 1024 * 1024 * 1024,
                  matches(installHash.lowercased(), "^[a-f0-9]{64}$") else { return nil }
            json["installSha256"] = installHash.lowercased()
            json["installBytes"] = installBytes
        }
        if let delivery = value["delivery"] as? String, !delivery.isEmpty,
           !matches(delivery, "^[A-Za-z0-9-]{1,40}$") { return nil }
        return (id, hash.lowercased(), system, path, title, bytes, json)
    }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
