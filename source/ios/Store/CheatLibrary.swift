import Foundation
import CryptoKit

/// 金手指库：签名索引 → 按平台换票下载 → 校验解压入库 → 按 ROM 指纹匹配 → 生成 RetroArch `.cht` 文本。
///
/// 与 Android `CheatLibrary` 对齐的要点：
/// - 索引必须通过 ACMF1 签名校验（`cheat-index` 作用域），revision 与签名一致且不得回退；
/// - 平台包是 gzip 压缩的 JSON，`sha256` 校验压缩包、`expandedSha256` 校验解压内容；
/// - 只做 fc / sfc / md / gba 四个家用机平台，街机走 FBNeo 的 `cheat.dat` 另一条链路；
/// - 生成 `.cht` 文本交给大厅现有的解析、入库、逐条开关与 `retro_cheat_set` 提交，不另造执行器。
final class CheatLibrary {
    static let shared = CheatLibrary()

    static let indexName = "childhood-arcade-cheats.json"
    static let platforms = ["fc", "sfc", "md", "gba"]
    private static let maxPackBytes = 64 << 20
    private static let maxExpandedBytes = 160 << 20
    private static let maxEntries = 2000
    private static let apiBase = "https://childhood.kugent.com/prod-api"
    private static let romExtensions = [".nes", ".sfc", ".smc", ".md", ".gen", ".smd", ".bin", ".gba", ".rom"]

    /// 索引入口：Gitee 为主（main / master 都试），网站为备。
    private static var indexAddresses: [String] {
        ["https://gitee.com/jiavir/childhood-arcade/raw/main/source/www/games/cheats/" + indexName,
         "https://gitee.com/jiavir/childhood-arcade/raw/master/source/www/games/cheats/" + indexName,
         "https://childhood.kugent.com/games/cheats/" + indexName]
    }

    private let lock = NSLock()
    private var packCache: [String: (stamp: Date, pack: [String: Any])] = [:]
    private var syncing = false

    // MARK: - 存储

    private var directory: URL { Paths.cheats.appendingPathComponent("library", isDirectory: true) }

    private func packURL(_ platform: String) -> URL { directory.appendingPathComponent(platform + ".json") }

    private var manifestURL: URL { directory.appendingPathComponent("manifest.json") }

    private var temporaryURL: URL { Paths.downloads.appendingPathComponent("cheat-\(UUID().uuidString).gz") }

    private func installed(_ platform: String) -> Bool {
        let attributes = try? FileManager.default.attributesOfItem(atPath: packURL(platform).path)
        guard let bytes = (attributes?[.size] as? NSNumber)?.int64Value else { return false }
        return bytes > 2
    }

    private func manifest() -> [String: Any] {
        guard let data = try? Data(contentsOf: manifestURL),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return [:]
        }
        return object
    }

    private func writeManifest(_ value: [String: Any]) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        try data.write(to: manifestURL, options: .atomic)
    }

    /// 已安装状态，供大厅决定显示"下载"还是"匹配"。
    func status() -> [String: Any] {
        let saved = manifest()
        let records = saved["platforms"] as? [String: Any] ?? [:]
        var installedRecords: [String: Any] = [:]
        var games = 0
        var codes = 0
        for platform in Self.platforms {
            guard let record = records[platform] as? [String: Any], installed(platform) else { continue }
            installedRecords[platform] = record
            games += (record["gameCount"] as? NSNumber)?.intValue ?? 0
            codes += (record["cheatCount"] as? NSNumber)?.intValue ?? 0
        }
        return [
            "releaseTag": saved["releaseTag"] as? String ?? "",
            "installed": installedRecords,
            "games": games,
            "codes": codes,
            "updatedAt": saved["updatedAt"] as? String ?? ""
        ]
    }

    // MARK: - 同步

    /// 拉索引并按平台安装；已装且两个摘要都一致时跳过。
    func sync(platforms: [String], token: String, progress: @escaping (String, String, Int64, Int64) -> Void) throws -> [String: Any] {
        lock.lock()
        if syncing {
            lock.unlock()
            throw ArcadeError("INVALID_ARGUMENT", "金手指库正在更新，请稍候")
        }
        syncing = true
        lock.unlock()
        defer {
            lock.lock()
            syncing = false
            lock.unlock()
        }

        let wanted = platforms.filter { Self.platforms.contains($0) }
        let targets = wanted.isEmpty ? Self.platforms : wanted
        guard !token.isEmpty, token.count <= 8192,
              !token.contains("\r"), !token.contains("\n") else {
            throw ArcadeError("AUTH_REQUIRED", "AUTH_REQUIRED")
        }

        let index = try fetchIndex()
        guard let resources = index["resources"] as? [[String: Any]], !resources.isEmpty else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指索引没有可下载内容")
        }

        var saved = manifest()
        var records = saved["platforms"] as? [String: Any] ?? [:]
        var installedNow = 0
        var skipped = 0
        for platform in targets {
            guard let resource = Self.resource(for: resources, platform: platform) else { continue }
            let sha = (resource["sha256"] as? String ?? "").lowercased()
            let expandedSha = resource["expandedSha256"] as? String ?? ""
            let existing = records[platform] as? [String: Any]
            if let existing,
               sha == (existing["sha256"] as? String ?? ""),
               installed(platform),
               (try? Self.sha256File(packURL(platform))) == expandedSha {
                skipped += 1
                continue
            }
            progress(platform, "start", 0, (resource["bytes"] as? NSNumber)?.int64Value ?? 0)
            try install(platform: platform, resource: resource, token: token, progress: progress)
            records[platform] = [
                "version": resource["version"] as? String ?? "",
                "name": resource["name"] as? String ?? "",
                "sha256": sha,
                "bytes": (resource["bytes"] as? NSNumber)?.int64Value ?? 0,
                "expandedSha256": expandedSha,
                "gameCount": (resource["gameCount"] as? NSNumber)?.intValue ?? 0,
                "cheatCount": (resource["cheatCount"] as? NSNumber)?.intValue ?? 0,
                "installedAt": Self.now()
            ]
            installedNow += 1
        }
        guard installedNow > 0 || skipped > 0 else {
            throw ArcadeError("INVALID_ARGUMENT", "索引里没有可用的家用机金手指包")
        }

        saved["releaseTag"] = index["releaseTag"] as? String ?? ""
        saved["updatedAt"] = Self.now()
        saved["platforms"] = records
        try writeManifest(saved)

        var result = status()
        result["installedNow"] = installedNow
        result["skipped"] = skipped
        return result
    }

    private func fetchIndex() throws -> [String: Any] {
        var lastError = "金手指索引未通过签名校验，请稍后重试"
        for address in Self.indexAddresses {
            do {
                let body = try Self.fetch(address, limit: 4 << 20)
                let envelope = try Self.fetch(address + ".sig", limit: 4096)
                let signed = try ManifestVerifier.verify(envelope: envelope, scope: "cheat-index", body: body)
                guard let value = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else {
                    throw ArcadeError("INVALID_ARGUMENT", "金手指索引格式不受支持")
                }
                guard (value["schema"] as? NSNumber)?.intValue == 1,
                      value["kind"] as? String == "cheat-resource-index",
                      (value["revision"] as? NSNumber)?.int64Value == signed.revision else {
                    throw ArcadeError("INVALID_ARGUMENT", "金手指索引版本不匹配")
                }
                try ManifestVerifier.checkFreshness(signed)
                ManifestVerifier.accept(signed)
                return value
            } catch {
                lastError = (error as? ArcadeError)?.message ?? error.localizedDescription
            }
        }
        throw ArcadeError("NETWORK", lastError)
    }

    private static func resource(for resources: [[String: Any]], platform: String) -> [String: Any]? {
        let marker = "cheats:" + platform
        var byProvide: [String: Any]?
        var byId: [String: Any]?
        for item in resources {
            if let provides = item["provides"] as? [String], provides.contains(marker) {
                byProvide = item
                break
            }
            if byId == nil {
                let id = item["id"] as? String ?? ""
                if id.contains("-cheats-" + platform + "-") || id.hasSuffix("-cheats-" + platform) {
                    byId = item
                }
            }
        }
        return byProvide ?? byId
    }

    // MARK: - 安装单个平台包

    private func install(platform: String, resource: [String: Any], token: String,
                         progress: (String, String, Int64, Int64) -> Void) throws {
        let expectedBytes = (resource["bytes"] as? NSNumber)?.int64Value ?? 0
        let expectedSha = (resource["sha256"] as? String ?? "").lowercased()
        guard expectedBytes >= 1, expectedBytes <= Int64(Self.maxPackBytes) else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包体积异常：\(expectedBytes)")
        }
        guard expectedSha.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包校验值无效")
        }

        let ticket = try self.ticket(resource: resource, token: token)
        guard let address = URL(string: ticket.url) else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指授权地址无效")
        }
        guard let hosts = ticket.allowedHosts, hosts.contains(address.host?.lowercased() ?? "") else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指授权地址无效")
        }

        let temp = temporaryURL
        try FileManager.default.createDirectory(at: Paths.downloads, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temp) }

        var request = URLRequest(url: address)
        request.timeoutInterval = 120
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        guard let response = DeviceProof.send(request), response.status == 200 else {
            throw ArcadeError("NETWORK", "金手指包下载失败，请稍后重试")
        }
        guard response.body.count <= Self.maxPackBytes else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包过大")
        }
        guard Int64(response.body.count) == expectedBytes else {
            throw ArcadeError("INVALID_ARGUMENT", "下载体积不符：\(response.body.count)/\(expectedBytes)")
        }
        let digest = SHA256.hash(data: response.body).map { String(format: "%02x", $0) }.joined()
        guard digest == expectedSha else {
            throw ArcadeError("INVALID_ARGUMENT", "校验值不符")
        }
        try response.body.write(to: temp, options: .atomic)
        progress(platform, "unpack", expectedBytes, expectedBytes)

        let expanded = try Self.gunzip(response.body, limit: Self.maxExpandedBytes)
        guard expanded.count >= 2 else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包解压后为空")
        }
        let expandedSha = SHA256.hash(data: expanded).map { String(format: "%02x", $0) }.joined()
        guard expandedSha == (resource["expandedSha256"] as? String ?? "") else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指解压内容校验失败")
        }
        guard let pack = (try? JSONSerialization.jsonObject(with: expanded)) as? [String: Any] else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包结构异常")
        }
        try Self.validatePack(pack, platform: platform)

        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try expanded.write(to: packURL(platform), options: .atomic)
        lock.lock()
        packCache[platform] = (Date(), pack)
        lock.unlock()
        progress(platform, "done", Int64(expanded.count), Int64(expanded.count))
    }

    private static func validatePack(_ pack: [String: Any], platform: String) throws {
        if let schema = (pack["schema"] as? NSNumber)?.intValue, schema != 1 {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包版本不受支持")
        }
        guard let games = pack["games"] as? [[String: Any]], !games.isEmpty else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包没有游戏数据")
        }
        guard games.count <= 60000 else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包游戏条目过多")
        }
        let declared = pack["platform"] as? String ?? ""
        if !declared.isEmpty, declared != platform {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包平台不匹配：\(declared)")
        }
    }

    // MARK: - 换票

    private struct Ticket {
        let url: String
        let allowedHosts: [String]?
    }

    private func ticket(resource: [String: Any], token: String) throws -> Ticket {
        guard (resource["access"] as? String) == "account-ticket" else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指服务需要更新，请稍后重试")
        }
        let address = Self.apiBase + "/app/arcade/cheats/tickets"
        guard let url = URL(string: address) else {
            throw ArcadeError("INTERNAL", "金手指服务地址无效")
        }
        let body: [String: Any] = [
            "resourceId": resource["id"] as? String ?? "",
            "revision": (resource["revision"] as? NSNumber)?.int64Value ?? 0
        ]
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        // cheats/tickets 属服务端 protectedDownload，无设备证明必 401，先确保公钥已登记。
        DeviceProof.shared.ensureRegistered()
        for (key, value) in DeviceProof.shared.headers(method: "POST", url: address) {
            request.setValue(value, forHTTPHeaderField: key)
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        guard let response = DeviceProof.send(request) else {
            throw ArcadeError("NETWORK", "金手指暂不可下载，请稍后重试")
        }
        let object = (try? JSONSerialization.jsonObject(with: response.body)) as? [String: Any] ?? [:]
        let code = (object["code"] as? NSNumber)?.intValue ?? response.status
        let error = object["errorCode"] as? String ?? ""
        if response.status != 200 || code >= 400 {
            if error == "DOWNLOAD_QUOTA_EXCEEDED" {
                throw ArcadeError("INVALID_ARGUMENT", "今天的金手指同步额度已用完，请明天再试")
            }
            if error.hasPrefix("DEVICE_") {
                throw ArcadeError("INVALID_ARGUMENT", "设备凭证尚未就绪，请稍后重试或更新应用")
            }
            if response.status == 401 || code == 401 || error == "AUTH_EXPIRED" || error == "AUTH_REQUIRED" {
                throw ArcadeError("AUTH_EXPIRED", "AUTH_EXPIRED")
            }
            throw ArcadeError("NETWORK", object["msg"] as? String ?? "金手指暂不可下载，请稍后重试")
        }
        guard (object["sha256"] as? String ?? "").lowercased() == (resource["sha256"] as? String ?? "").lowercased(),
              (object["bytes"] as? NSNumber)?.int64Value == (resource["bytes"] as? NSNumber)?.int64Value else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指版本已更新，请重新同步")
        }
        guard let raw = object["url"] as? String, let gate = URL(string: raw),
              gate.host == "childhood.kugent.com", gate.query == nil, gate.fragment == nil,
              gate.path.range(of: "^/prod-api/app/arcade/cheats/download/[a-f0-9-]{36}$", options: .regularExpression) != nil else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指授权地址无效")
        }
        let expires = (object["expiresAtMs"] as? NSNumber)?.int64Value ?? 0
        let server = (object["serverTimeMs"] as? NSNumber)?.int64Value ?? 0
        if expires - server < 5000 {
            throw ArcadeError("INVALID_ARGUMENT", "金手指授权已过期，请重新同步")
        }
        return Ticket(url: raw, allowedHosts: (object["allowedHosts"] as? [String])?.map { $0.lowercased() })
    }

    // MARK: - 匹配

    /// 按 ROM 指纹匹配，转成 `.cht` 文本；没有可用 ROM 时退回标题匹配。
    func query(request: [String: Any], store: GameStore) throws -> [String: Any] {
        let system = request["system"] as? String ?? "nes"
        guard let platform = Self.platformOf(system) else {
            throw ArcadeError("INVALID_ARGUMENT", "当前平台暂不支持金手指库")
        }
        guard installed(platform) else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指库尚未下载 \(platform.uppercased()) 平台")
        }
        guard let pack = try loadPack(platform),
              let games = pack["games"] as? [[String: Any]] else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指库尚未下载 \(platform.uppercased()) 平台")
        }

        let rom = try resolveROM(request: request, platform: platform, store: store)
        let fingerprint = rom.map { Self.fingerprint($0) }
        var stem = fingerprint.map { Self.normStem($0.stem) } ?? ""
        if stem.isEmpty { stem = Self.normStem(request["name"] as? String ?? "") }
        if stem.isEmpty { stem = Self.normStem(request["id"] as? String ?? "") }
        let wantedTitle = Self.normalize(request["title"] as? String ?? "")

        var best: [String: Any]?
        var bestScore = 0.0
        var method = ""
        for game in games {
            var score = 0.0
            var how = ""
            if let fingerprint {
                let crc = game["crc32"] as? String ?? ""
                if !crc.isEmpty, crc != "00000000", crc.lowercased() == fingerprint.crc32.lowercased() {
                    let size = (game["size"] as? NSNumber)?.intValue ?? 0
                    if size == 0 || size == fingerprint.size {
                        score = 1.0
                        how = "crc32+size"
                    }
                }
                if score == 0, let sha1 = game["sha1"] as? String, !sha1.isEmpty,
                   sha1.lowercased() == fingerprint.sha1.lowercased() {
                    score = 0.98
                    how = "sha1"
                }
                if score == 0, let md5 = game["md5"] as? String, !md5.isEmpty,
                   md5.lowercased() == fingerprint.md5.lowercased() {
                    score = 0.95
                    how = "md5"
                }
                if score == 0, stem.count >= 2,
                   let external = game["external_id"] as? String, external.count >= 2,
                   Self.normStem(external) == stem {
                    score = 0.95
                    how = "external_id"
                }
            }
            if score == 0, wantedTitle.count >= 2,
               Self.normalize(game["title"] as? String ?? "") == wantedTitle {
                score = 0.9
                how = "title"
            }
            if score == 0, wantedTitle.count >= 4 {
                let title = Self.normalize(game["title"] as? String ?? "")
                if title.count >= 4, title.hasPrefix(wantedTitle) || wantedTitle.hasPrefix(title) {
                    score = 0.75
                    how = "title-prefix"
                }
            }
            if score > bestScore {
                bestScore = score
                best = game
                method = how
            }
        }

        var out: [String: Any] = ["platform": platform, "scanned": games.count]
        if let fingerprint {
            out["fingerprint"] = [
                "crc32": fingerprint.crc32, "size": fingerprint.size,
                "md5": fingerprint.md5, "sha1": fingerprint.sha1,
                "stem": fingerprint.stem, "zipped": fingerprint.zipped
            ]
        }
        guard let best else {
            out["matched"] = false
            out["message"] = "金手指库里没有匹配到这个 ROM"
            return out
        }
        var entries: [(name: String, code: String)] = []
        let built = Self.build(best, platform: platform, entries: &entries)
        out["matched"] = true
        out["confidence"] = bestScore
        out["method"] = method
        out["title"] = built["title"] as? String ?? ""
        out["game"] = built
        out["available"] = entries.count
        out["skipped"] = built["skipped"] as? Int ?? 0
        let inherited = best["inherited_from"] as? String ?? ""
        if !inherited.isEmpty { out["inheritedFrom"] = inherited }
        var cht = ""
        for (index, entry) in entries.enumerated() {
            cht += "cheat\(index)_desc = \"\(Self.escape(entry.name))\"\n"
            cht += "cheat\(index)_code = \"\(Self.escape(entry.code))\"\n"
        }
        cht += "cheats = \(entries.count)\n"
        out["cht"] = cht
        return out
    }

    private func loadPack(_ platform: String) throws -> [String: Any]? {
        let file = packURL(platform)
        let attributes = try? FileManager.default.attributesOfItem(atPath: file.path)
        let stamp = (attributes?[.modificationDate] as? Date) ?? Date.distantPast
        lock.lock()
        if let cached = packCache[platform], cached.stamp == stamp {
            lock.unlock()
            return cached.pack
        }
        lock.unlock()
        guard let data = try? Data(contentsOf: file),
              let pack = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return nil
        }
        lock.lock()
        packCache[platform] = (stamp, pack)
        lock.unlock()
        return pack
    }

    /// 结构化码还原成核心能吃的码串；只放行大厅 `CheatCodes.normalize` 认得的格式。
    private static func build(_ game: [String: Any], platform: String,
                              entries: inout [(name: String, code: String)]) -> [String: Any] {
        var skipped = 0
        var seen = Set<String>()
        if let sets = game["sets"] as? [[String: Any]] {
            for set in sets {
                guard let items = set["items"] as? [[String: Any]] else { continue }
                for item in items {
                    guard let code = Self.code(item, platform: platform), !code.isEmpty else {
                        skipped += 1
                        continue
                    }
                    guard seen.insert(code).inserted else { continue }
                    var name = (item["name_zh"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    if name.isEmpty { name = (item["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
                    if name.isEmpty { name = "金手指 \(entries.count + 1)" }
                    guard entries.count < maxEntries else {
                        skipped += 1
                        continue
                    }
                    entries.append((name, code))
                }
            }
        }
        return [
            "title": game["title"] as? String ?? "",
            "count": entries.count,
            "skipped": skipped,
            "crc32": game["crc32"] as? String ?? "",
            "externalId": game["external_id"] as? String ?? ""
        ]
    }

    private static func code(_ item: [String: Any], platform: String) -> String? {
        let status = item["status"] as? String ?? ""
        if ["invalid", "masked", "encrypted", "patch_partial"].contains(status) { return nil }
        let codes = item["codes"] as? [[String: Any]]
        switch platform {
        case "fc":
            if status == "patch" {
                var parts: [String] = []
                for one in codes ?? [] {
                    let src = one["src"] as? String ?? ""
                    if !src.isEmpty { parts.append(src.uppercased()) }
                }
                return parts.isEmpty ? nil : parts.joined(separator: "+")
            }
            return status == "raw_ready" ? filter(item["raw"] as? String, pattern: nesCode) : nil
        case "sfc":
            guard status == "native" || status == "raw_ready" else { return nil }
            return filter(item["raw"] as? String, pattern: sfcCode)
        case "md":
            guard status == "native" || status == "raw_ready" else { return nil }
            return filter(item["raw"] as? String, pattern: mdCode)
        case "gba":
            guard status == "raw_ready", let codes else { return nil }
            var parts: [String] = []
            for one in codes {
                guard let address = hex(one["addr"] as? String, width: 8),
                      let value = hexValue(one["value"] as? String) else { continue }
                parts.append(address + " " + value)
            }
            return parts.isEmpty ? nil : parts.joined(separator: " ")
        default:
            return nil
        }
    }

    private static let nesCode = "^(?:[APZLGITYEOXUKSVN]{6}|[APZLGITYEOXUKSVN]{8}|[0-9A-F]{8}|[0-9A-F]{4}:[0-9A-F]{2}|[0-9A-F]{4}\\?[0-9A-F]{2}:[0-9A-F]{2})$"
    private static let sfcCode = "^(?:[0-9A-F]{8}|[0-9A-F]{4}-[0-9A-F]{4})$"
    private static let mdCode = "^(?:[0-9A-F]{6}:(?:[0-9A-F]{2}|[0-9A-F]{4})|[ABCDEFGHJKLMNPRSTVWXYZ0-9]{4}-[ABCDEFGHJKLMNPRSTVWXYZ0-9]{4})$"

    private static func filter(_ raw: String?, pattern: String) -> String? {
        guard var value = raw?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() else { return nil }
        value = value.replacingOccurrences(of: "\\s+", with: "", options: .regularExpression)
        if value.isEmpty { return nil }
        // 含通配符的占位码前端会拒绝，提前剔掉，避免整批导入失败。
        if value.contains("XX") || value.contains("??") || value.contains("**") { return nil }
        var output: [String] = []
        for token in value.components(separatedBy: "+") where !token.isEmpty {
            if token.range(of: pattern, options: .regularExpression) != nil { output.append(token) }
        }
        return output.isEmpty ? nil : output.joined(separator: "+")
    }

    private static func hex(_ value: String?, width: Int) -> String? {
        guard var raw = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return nil }
        if raw.hasPrefix("0x") { raw = String(raw.dropFirst(2)) }
        if raw.isEmpty || raw.count > width { return nil }
        var digits = ""
        for character in raw {
            guard character.isHexDigit else { return nil }
            digits.append(Character(character.uppercased()))
        }
        while digits.count < width { digits = "0" + digits }
        return digits
    }

    /// GBA 写入值宽度由值本身决定（2 / 4 / 8），与 mGBA 的 `.cht` 单行语法一致。
    private static func hexValue(_ value: String?) -> String? {
        guard var raw = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return nil }
        if raw.hasPrefix("0x") { raw = String(raw.dropFirst(2)) }
        if raw.isEmpty || raw.count > 8 { return nil }
        var digits = ""
        for character in raw {
            guard character.isHexDigit else { return nil }
            digits.append(Character(character.uppercased()))
        }
        let width = digits.count <= 2 ? 2 : (digits.count <= 4 ? 4 : 8)
        while digits.count < width { digits = "0" + digits }
        return digits
    }

    private static func escape(_ value: String) -> String {
        value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    }

    static func platformOf(_ system: String) -> String? {
        switch system {
        case "nes": return "fc"
        case "sfc", "snes": return "sfc"
        case "md": return "md"
        case "gba": return "gba"
        default: return nil
        }
    }

    private static func normalize(_ value: String) -> String {
        value.lowercased().replacingOccurrences(of: "[^\\p{L}\\p{N}]+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// 去掉目录、扩展名与非字母数字，用来吃下 `nes68` / `nes-68` / `roms/nes-68.nes` 这类差异。
    static func normStem(_ value: String) -> String {
        let name = (value as NSString).lastPathComponent
        let stem = (name as NSString).deletingPathExtension
        return stem.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "", options: .regularExpression)
    }

    // MARK: - ROM 解析与指纹

    private func resolveROM(request: [String: Any], platform: String, store: GameStore) throws -> URL? {
        let hash = request["hash"] as? String ?? ""
        if hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
           let row = try? store.find(romHash: hash) {
            let file = Paths.library.appendingPathComponent(row.path)
            if FileManager.default.fileExists(atPath: file.path) { return file }
        }
        let name = request["name"] as? String ?? ""
        if !name.isEmpty, !name.contains("..") {
            let direct = Paths.library.appendingPathComponent(platform == "fc" ? "nes/roms/\(name)" : "\(platform)/roms/\(name)")
            if FileManager.default.fileExists(atPath: direct.path) { return direct }
            if let found = Self.findFile(named: name, in: Paths.library) { return found }
        }
        let id = request["id"] as? String ?? ""
        if id.range(of: "^[A-Za-z0-9._-]{1,100}$", options: .regularExpression) != nil {
            for ext in Self.romExtensions {
                let guess = Paths.library.appendingPathComponent(platform == "fc" ? "nes/roms/\(id)\(ext)" : "\(platform)/roms/\(id)\(ext)")
                if FileManager.default.fileExists(atPath: guess.path) { return guess }
            }
        }
        return nil
    }

    private static func findFile(named name: String, in directory: URL, depth: Int = 3) -> URL? {
        guard depth >= 0,
              let entries = try? FileManager.default.contentsOfDirectory(at: directory,
                                                                         includingPropertiesForKeys: [.isDirectoryKey],
                                                                         options: [.skipsHiddenFiles]) else { return nil }
        for entry in entries {
            let isDirectory = (try? entry.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory ?? false
            if isDirectory {
                if let found = findFile(named: name, in: entry, depth: depth - 1) { return found }
            } else if entry.lastPathComponent == name {
                return entry
            }
        }
        return nil
    }

    struct Fingerprint {
        var crc32 = ""
        var md5 = ""
        var sha1 = ""
        var stem = ""
        var size = 0
        var zipped = false
    }

    /// 裸 ROM 算内容 crc32/size；zip 取中央目录里最大的 ROM 条目解出来再算，口径与库里一致。
    static func fingerprint(_ file: URL) -> Fingerprint {
        var out = Fingerprint()
        out.stem = (file.lastPathComponent as NSString).deletingPathExtension
        if file.pathExtension.lowercased() == "zip", let entries = try? ZipArchive.entries(at: file) {
            out.zipped = true
            let candidates = entries.filter { entry in
                !entry.isDirectory && romExtensions.contains { entry.name.lowercased().hasSuffix($0) }
            }
            if let best = candidates.max(by: { $0.uncompressedSize < $1.uncompressedSize }) {
                let temp = Paths.staging.appendingPathComponent("fingerprint-\(UUID().uuidString)")
                try? FileManager.default.createDirectory(at: Paths.staging, withIntermediateDirectories: true)
                defer { try? FileManager.default.removeItem(at: temp) }
                if (try? ZipArchive.extract(best, from: file, to: temp)) != nil,
                   let computed = digestStream(at: temp) {
                    out.crc32 = computed.crc32
                    out.md5 = computed.md5
                    out.sha1 = computed.sha1
                    out.size = computed.size
                    out.stem = (best.name as NSString).deletingPathExtension
                    return out
                }
            }
        }
        if let computed = digestStream(at: file) {
            out.crc32 = computed.crc32
            out.md5 = computed.md5
            out.sha1 = computed.sha1
            out.size = computed.size
        }
        return out
    }

    private static func digestStream(at url: URL) -> (crc32: String, md5: String, sha1: String, size: Int)? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        var crc: UInt32 = 0xFFFF_FFFF
        var md5 = Insecure.MD5()
        var sha1 = Insecure.SHA1()
        var size = 0
        while true {
            let data = handle.readData(ofLength: 1 << 20)
            if data.isEmpty { break }
            size += data.count
            for byte in data {
                crc = crcTable[Int((crc ^ UInt32(byte)) & 0xFF)] ^ (crc >> 8)
            }
            md5.update(data: data)
            sha1.update(data: data)
        }
        crc ^= 0xFFFF_FFFF
        let md5Hex = md5.finalize().map { String(format: "%02X", $0) }.joined()
        let sha1Hex = sha1.finalize().map { String(format: "%02X", $0) }.joined()
        return (String(format: "%08X", crc), md5Hex, sha1Hex, size)
    }

    private static let crcTable: [UInt32] = (0..<256).map { index -> UInt32 in
        var value = UInt32(index)
        for _ in 0..<8 {
            value = (value & 1) == 1 ? (0xEDB8_8320 ^ (value >> 1)) : (value >> 1)
        }
        return value
    }

    // MARK: - 网络与解压

    private static func fetch(_ address: String, limit: Int) throws -> Data {
        guard let url = URL(string: address) else {
            throw ArcadeError("INVALID_ARGUMENT", "清单地址无效")
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        guard let response = DeviceProof.send(request), response.status == 200 else {
            throw ArcadeError("NETWORK", "清单下载失败")
        }
        guard response.body.count <= limit else {
            throw ArcadeError("INVALID_ARGUMENT", "清单内容过大")
        }
        return response.body
    }

    private static func sha256File(_ url: URL) throws -> String {
        guard let handle = try? FileHandle(forReadingFrom: url) else {
            throw ArcadeError("NOT_FOUND", "金手指包不存在")
        }
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let data = handle.readData(ofLength: 1 << 20)
            if data.isEmpty { break }
            hasher.update(data: data)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// gzip 解压（zlib 的 16 + MAX_WBITS 窗口）；分块输出并限制总长度。
    private static func gunzip(_ data: Data, limit: Int) throws -> Data {
        guard !data.isEmpty else { throw ArcadeError("INVALID_ARGUMENT", "金手指包解压后为空") }
        var stream = z_stream()
        guard inflateInit2_(&stream, 16 + MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw ArcadeError("INTERNAL", "解压初始化失败")
        }
        defer { inflateEnd(&stream) }

        var output = Data()
        let chunk = 1 << 20
        var buffer = [UInt8](repeating: 0, count: chunk)
        var status: Int32 = Z_OK
        try data.withUnsafeBytes { raw in
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: raw.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = uInt(raw.count)
            while true {
                status = buffer.withUnsafeMutableBytes { out -> Int32 in
                    stream.next_out = out.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(chunk)
                    return zlib.inflate(&stream, Z_NO_FLUSH)
                }
                if status != Z_OK && status != Z_STREAM_END {
                    throw ArcadeError("INVALID_ARGUMENT", "金手指包解压失败")
                }
                let produced = chunk - Int(stream.avail_out)
                if produced > 0 {
                    output.append(contentsOf: buffer[0..<produced])
                    if output.count > limit {
                        throw ArcadeError("INVALID_ARGUMENT", "解压后体积超过上限")
                    }
                }
                if status == Z_STREAM_END { break }
                if produced == 0 && stream.avail_in == 0 { break }
            }
        }
        guard status == Z_STREAM_END else {
            throw ArcadeError("INVALID_ARGUMENT", "金手指包解压未完成")
        }
        return output
    }

    private static func now() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        return formatter.string(from: Date())
    }
}
