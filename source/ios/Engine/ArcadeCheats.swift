import Foundation

/// FBNeo 街机金手指库：只负责把 cheat.dat 放到核心会读的 `<systemDir>/fbneo/cheats/cheat.dat`。
/// 具体条目由核心在 load 时展开成 `fbneo-cheat-*` core option，开关走 LibretroCore.setOption。
enum ArcadeCheats {
    static let maxBytes = 32 * 1024 * 1024

    static var directory: URL {
        Paths.library.appendingPathComponent("fbneo/cheats", isDirectory: true)
    }

    static var datURL: URL { directory.appendingPathComponent("cheat.dat") }

    static func installed() -> Bool {
        let attributes = try? FileManager.default.attributesOfItem(atPath: datURL.path)
        let size = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
        return size > 1024
    }

    static func stamp() -> TimeInterval {
        let attributes = try? FileManager.default.attributesOfItem(atPath: datURL.path)
        return (attributes?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
    }

    static func status() -> [String: Any] {
        let attributes = try? FileManager.default.attributesOfItem(atPath: datURL.path)
        let size = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
        return ["installed": installed(), "bytes": size]
    }

    /// 资源包里的 cheat.dat 通常是裸文件；校验每条记录格式后再原子替换，避免半个文件把核心喂崩。
    static func install(from source: URL) throws {
        let attributes = try? FileManager.default.attributesOfItem(atPath: source.path)
        let size = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
        guard size > 0, size <= maxBytes else { throw ArcadeError("INVALID_ARGUMENT", "街机金手指库体积异常") }
        let text = (try? String(contentsOf: source, encoding: .utf8)) ?? ""
        guard try validate(text) >= 1 else { throw ArcadeError("INVALID_ARGUMENT", "街机金手指库没有有效记录") }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let staged = directory.appendingPathComponent("cheat.dat.stage")
        try? FileManager.default.removeItem(at: staged)
        try FileManager.default.copyItem(at: source, to: staged)
        try? FileManager.default.removeItem(at: datURL)
        try FileManager.default.moveItem(at: staged, to: datURL)
    }

    static func remove() {
        try? FileManager.default.removeItem(at: datURL)
    }

    /// 返回有效条目数；格式不符直接报错，与 Java 端 `ArcadeCheats.validateDat` 同义。
    static func validate(_ text: String) throws -> Int {
        var entries = 0
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let row = line.trimmed
            if row.isEmpty || row.hasPrefix(";") || row.hasPrefix("#") { continue }
            guard row.hasPrefix(":") else { throw ArcadeError("INVALID_ARGUMENT", "街机金手指记录格式不受支持") }
            let parts = row.split(separator: ":", omittingEmptySubsequences: false)
            guard parts.count >= 6 else { throw ArcadeError("INVALID_ARGUMENT", "街机金手指记录格式不受支持") }
            let driver = String(parts[1])
            let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_+.-")
            guard !driver.isEmpty, driver.count <= 100,
                  driver.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
                throw ArcadeError("INVALID_ARGUMENT", "街机金手指驱动名不合法")
            }
            entries += 1
            if entries > 200_000 { break }
        }
        return entries
    }

    /// 从游戏文件名推 romset：`mslug.zip` → `mslug`。
    static func driver(for path: String) -> String {
        var name = (path as NSString).lastPathComponent
        if name.lowercased().hasSuffix(".zip") { name = String(name.dropLast(4)) }
        name = name.lowercased()
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789_+.-")
        guard !name.isEmpty, name.count <= 64,
              name.unicodeScalars.allSatisfy({ allowed.contains($0) }) else { return "" }
        return name
    }
}
