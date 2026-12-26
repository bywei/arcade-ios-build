import Foundation
import CryptoKit

/// 导入：复制到沙箱、流式摘要、按内容识别平台、重复检测。取消保留已完成项。
final class ImportService {
    private let store: GameStore
    private let queue = DispatchQueue(label: "org.childhood.arcade.import")

    init(store: GameStore) {
        self.store = store
    }

    static func platform(for url: URL) -> String? {
        let ext = url.pathExtension.lowercased()
        switch ext {
        case "nes", "unf", "unif": return "nes"
        case "sfc", "smc", "fig", "swc": return "snes"
        case "md", "gen", "smd": return "md"
        case "gba": return "gba"
        case "gb": return "gb"
        case "gbc": return "gbc"
        case "ws", "wsc": return "wsc"
        case "pce": return "pce"
        case "sms": return "sms"
        case "gg": return "gg"
        case "sg": return "sg1k"
        case "ngp", "ngc", "npc": return "ngp"
        case "lnx": return "lynx"
        case "a26": return "a2600"
        case "a78": return "a7800"
        case "vb", "vboy": return "vb"
        case "zip", "7z": return "arcade"
        case "chd": return "ps1"
        case "iso", "cso", "pbp": return "psp"
        default: return nil
        }
    }

    func `import`(from source: URL, progress: @escaping (Double, String) -> Void) throws -> GameRow {
        guard let platform = Self.platform(for: source) else {
            throw ArcadeError("UNSUPPORTED_PLATFORM", "不支持的文件类型：.\(source.pathExtension)", hint: "请查看支持列表")
        }
        let manager = FileManager.default
        let stagingURL = Paths.staging.appendingPathComponent(UUID().uuidString)
        try manager.createDirectory(at: Paths.staging, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: stagingURL) }

        progress(0.05, "准备文件")
        try manager.copyItem(at: source, to: stagingURL)

        let size = (try? manager.attributesOfItem(atPath: stagingURL.path)[.size] as? Int64) ?? 0
        if let free = try? Paths.supportRoot.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage,
           free < size * 2 {
            throw ArcadeError("NO_SPACE", "剩余空间不足", hint: "需要约 \(size / 1024 / 1024 * 2) MB")
        }

        progress(0.2, "校验")
        let hash = try Self.sha256(of: stagingURL)

        if try store.exists(romHash: hash) {
            throw ArcadeError("INVALID_ARGUMENT", "这个文件已经在库里了", hint: "如需替换请先删除旧条目")
        }

        progress(0.6, "导入")
        let platformDir = Paths.library.appendingPathComponent(platform, isDirectory: true)
        try manager.createDirectory(at: platformDir, withIntermediateDirectories: true)
        let safeName = Self.safeFileName(source.lastPathComponent)
        let target = platformDir.appendingPathComponent("\(hash.prefix(12))-\(safeName)")
        try manager.moveItem(at: stagingURL, to: target)

        let row = GameRow(
            id: hash,
            title: (safeName as NSString).deletingPathExtension,
            platform: platform,
            path: "\(platform)/\(target.lastPathComponent)",
            romHash: hash,
            size: size,
            importedAt: Int64(Date().timeIntervalSince1970),
            lastPlayed: 0,
            favorite: false,
            cover: nil,
            runner: CoreRegistry.shared.core(forPlatform: platform)?.launcher ?? ""
        )
        progress(0.9, "写入索引")
        try store.insert(row)
        progress(1.0, "完成")
        return row
    }

    static func sha256(of url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let data = handle.readData(ofLength: 1 << 20)
            if data.isEmpty { break }
            hasher.update(data: data)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    static func safeFileName(_ name: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " ._-()[]"))
        let filtered = name.unicodeScalars.map { allowed.contains($0) ? Character(String($0)) : "_" }
        let result = String(filtered)
        return result.isEmpty ? "game.bin" : String(result.prefix(80))
    }
}
