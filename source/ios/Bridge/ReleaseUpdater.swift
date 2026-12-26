import Foundation

/// iOS 自更新：自签 IPA 不能替换自身，也不走 App Store，所以这里只做
/// 「查版本 → 提示有新版 → 引导用 IPA 口袋重装」这一条链。
///
/// 版本索引先读 iOS 专用 `upgrade/ios-version.json`，仓库里还没有这份文件时
/// 回落到安卓在用的 `upgrade/version.json`（同一套站点，字段同源）。
enum ReleaseUpdater {
    static let website = "https://childhood.kugent.com/"
    /// IPA 口袋站点：iOS 版安装包只从这里装，应用内只负责跳转与说明。
    static let pocketSite = "https://appleipapocket.kugent.com/"
    static let pocketRepo = "https://github.com/bywei/apple-ipa-pocket"

    private static let indexes = [
        "https://childhood.kugent.com/upgrade/ios-version.json",
        "https://childhood.kugent.com/upgrade/version.json"
    ]

    struct Build: Equatable {
        let name: String
        let code: Int
    }

    /// 已解析好的一份发行信息，字段名称跟页面 `releaseCheckResult` 的入参对齐。
    struct Release {
        let latest: Build
        let websiteUrl: String
        let notes: [String]
        let catalogTag: String
        let fileName: String
        let sha256: String
        let bytes: Int
    }

    static var current: Build {
        let info = Bundle.main.infoDictionary ?? [:]
        return Build(name: info["CFBundleShortVersionString"] as? String ?? "0.0.0",
                     code: Int(info["CFBundleVersion"] as? String ?? "") ?? 0)
    }

    /// iOS 的安装入口永远是 IPA 口袋，不放 APK 直链。
    static var downloadUrl: String { pocketSite }

    /// 远端是否比本地新：先比三段版本号，完全相同再比 build 号。
    static func isNewer(_ remote: Build, than local: Build = current) -> Bool {
        let left = numbers(remote.name), right = numbers(local.name)
        for index in 0..<max(left.count, right.count) {
            let a = index < left.count ? left[index] : 0
            let b = index < right.count ? right[index] : 0
            if a != b { return a > b }
        }
        return remote.code > local.code
    }

    private static func numbers(_ version: String) -> [Int] {
        version.split(separator: ".").map { Int($0) ?? 0 }
    }

    /// 依次尝试索引地址，第一个能解析出版本号的就用。
    static func check(completion: @escaping (Release?) -> Void) {
        attempt(index: 0, completion: completion)
    }

    private static func attempt(index: Int, completion: @escaping (Release?) -> Void) {
        guard index < indexes.count, let url = URL(string: indexes[index]) else {
            completion(nil)
            return
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: request) { data, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status == 200, let data, let release = parse(data) {
                completion(release)
            } else {
                attempt(index: index + 1, completion: completion)
            }
        }.resume()
    }

    private static func parse(_ data: Data) -> Release? {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let name = root["versionName"] as? String, !name.isEmpty else { return nil }
        let code = root["versionCode"] as? Int ?? 0
        let apk = root["apk"] as? [String: Any] ?? [:]
        let catalog = (root["remoteCatalogV2"] as? [String: Any]) ?? (root["remoteCatalog"] as? [String: Any]) ?? [:]
        let notes = (root["releaseNotes"] as? [Any] ?? []).compactMap { $0 as? String }
        let base = name.replacingOccurrences(of: ".", with: "-")
        return Release(
            latest: Build(name: name, code: code),
            websiteUrl: root["websiteUrl"] as? String ?? website,
            notes: notes,
            catalogTag: catalog["releaseTag"] as? String ?? "",
            fileName: apk["fileName"] as? String ?? "childhood-arcade-\(base).ipa",
            sha256: apk["sha256"] as? String ?? "",
            bytes: apk["bytes"] as? Int ?? 0)
    }
}
