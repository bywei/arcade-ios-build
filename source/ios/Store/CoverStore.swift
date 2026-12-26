import Foundation
import UIKit

/// 自定义封面仓库：与 Android `CustomCoverStore` 对齐——索引与图片分离、索引原子写、旧图随手清理。
/// 图片放在可写沙箱，经 `arcade-media://covers/...` 交给 WKWebView 读取，不占用包内只读资源区。
enum CoverStore {
    struct Entry {
        let image: String
        let thumbnail: String
    }

    static let urlPrefix = "arcade-media://covers/"
    static let maxBytes = 10 * 1024 * 1024

    private static let lock = NSLock()

    static var directory: URL {
        Paths.supportRoot.appendingPathComponent("CustomCovers", isDirectory: true)
    }

    static var stagingDirectory: URL {
        directory.appendingPathComponent("staging", isDirectory: true)
    }

    private static var indexFile: URL {
        directory.appendingPathComponent("index.json")
    }

    static func ensureDirectories() {
        let manager = FileManager.default
        try? manager.createDirectory(at: directory, withIntermediateDirectories: true)
        try? manager.createDirectory(at: stagingDirectory, withIntermediateDirectories: true)
    }

    /// 供大厅读取的索引；读坏时返回 `__readError`，前端会提示“原文件已保留”而不是清空。
    static func indexJSON() -> String {
        lock.lock(); defer { lock.unlock() }
        guard FileManager.default.fileExists(atPath: indexFile.path) else { return "{}" }
        guard let data = try? Data(contentsOf: indexFile),
              (try? JSONSerialization.jsonObject(with: data)) != nil else {
            return "{\"__readError\":true}"
        }
        return String(decoding: data, as: UTF8.self)
    }

    /// 暂存一张待确认封面，返回 stage 令牌与预览地址。
    static func stage(dataURL: String) throws -> (stage: String, preview: String) {
        guard let comma = dataURL.firstIndex(of: ",") else {
            throw ArcadeError.invalid("图片格式无法识别")
        }
        let encoded = String(dataURL[dataURL.index(after: comma)...])
        guard let data = Data(base64Encoded: encoded, options: .ignoreUnknownCharacters), !data.isEmpty else {
            throw ArcadeError.invalid("图片格式无法识别")
        }
        guard data.count <= maxBytes else { throw ArcadeError.invalid("图片大小需在 10 MiB 以内") }
        guard let source = UIImage(data: data) else {
            throw ArcadeError.invalid("无法读取图片，请选择 JPG、PNG 或 WebP 图片")
        }
        guard source.size.width * source.size.height <= 32_000_000 else {
            throw ArcadeError.invalid("图片分辨率过大，请选择 3200 万像素以内的图片")
        }
        ensureDirectories()
        let name = UUID().uuidString.lowercased()
        try writeJPEG(source, maxSide: 1600, to: stagingDirectory.appendingPathComponent("\(name).jpg"))
        try writeJPEG(source, maxSide: 384, to: stagingDirectory.appendingPathComponent("\(name)-thumb.jpg"))
        return (name, urlPrefix + "staging/\(name).jpg")
    }

    /// 确认使用暂存封面：移动到正式目录并原子更新索引，成功后清理旧图。
    static func save(key: String, stage: String) throws -> Entry {
        lock.lock(); defer { lock.unlock() }
        ensureDirectories()
        let name = sanitize(stage)
        let stagedImage = stagingDirectory.appendingPathComponent("\(name).jpg")
        let stagedThumb = stagingDirectory.appendingPathComponent("\(name)-thumb.jpg")
        guard FileManager.default.fileExists(atPath: stagedImage.path),
              FileManager.default.fileExists(atPath: stagedThumb.path) else {
            throw ArcadeError.notFound("待保存封面")
        }
        let base = "\(sanitize(key))-\(Int(Date().timeIntervalSince1970 * 1000))"
        let image = directory.appendingPathComponent("\(base).jpg")
        let thumb = directory.appendingPathComponent("\(base)-thumb.jpg")
        try? FileManager.default.removeItem(at: image)
        try? FileManager.default.removeItem(at: thumb)
        try FileManager.default.moveItem(at: stagedImage, to: image)
        do {
            try FileManager.default.moveItem(at: stagedThumb, to: thumb)
        } catch {
            try? FileManager.default.removeItem(at: image)
            throw error
        }
        var values = loadIndex()
        let old = values[key]
        let entry = Entry(
            image: urlPrefix + image.lastPathComponent,
            thumbnail: urlPrefix + thumb.lastPathComponent
        )
        values[key] = entry
        do {
            try writeIndex(values)
        } catch {
            try? FileManager.default.removeItem(at: image)
            try? FileManager.default.removeItem(at: thumb)
            throw error
        }
        if let old { removeFiles(old) }
        return entry
    }

    /// 恢复默认封面：先更新索引再删图，索引写失败时原图仍在。
    static func remove(key: String) throws {
        lock.lock(); defer { lock.unlock() }
        var values = loadIndex()
        guard let old = values.removeValue(forKey: key) else { return }
        try writeIndex(values)
        removeFiles(old)
    }

    /// 丢弃所有暂存图；未确认的封面不应该留在沙箱里。
    static func discardStaged() {
        lock.lock(); defer { lock.unlock() }
        let manager = FileManager.default
        let files = (try? manager.contentsOfDirectory(at: stagingDirectory, includingPropertiesForKeys: nil)) ?? []
        for file in files { try? manager.removeItem(at: file) }
    }

    // MARK: - 私有

    private static func loadIndex() -> [String: Entry] {
        guard let data = try? Data(contentsOf: indexFile),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: [String: Any]] else {
            return [:]
        }
        var values: [String: Entry] = [:]
        for (key, raw) in object {
            guard let image = raw["image"] as? String, let thumb = raw["thumbnail"] as? String else { continue }
            values[key] = Entry(image: image, thumbnail: thumb)
        }
        return values
    }

    private static func writeIndex(_ values: [String: Entry]) throws {
        var object: [String: [String: String]] = [:]
        for (key, entry) in values {
            object[key] = ["image": entry.image, "thumbnail": entry.thumbnail]
        }
        let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
        ensureDirectories()
        try data.write(to: indexFile, options: .atomic)
    }

    private static func removeFiles(_ entry: Entry) {
        for url in [entry.image, entry.thumbnail] {
            let name = url.hasPrefix(urlPrefix) ? String(url.dropFirst(urlPrefix.count)) : ""
            guard !name.isEmpty, !name.contains("..") else { continue }
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
    }

    private static func sanitize(_ text: String) -> String {
        let mapped = text.unicodeScalars.map { scalar -> Character in
            let keep = CharacterSet.alphanumerics.contains(scalar) || scalar.value == 45 || scalar.value == 95
            return keep ? Character(scalar) : "-"
        }
        let name = String(mapped)
        return name.isEmpty ? "cover" : String(name.prefix(80))
    }

    private static func writeJPEG(_ image: UIImage, maxSide: CGFloat, to url: URL) throws {
        let width = image.size.width
        let height = image.size.height
        guard width > 0, height > 0 else { throw ArcadeError.invalid("图片尺寸无效") }
        let scale = min(1, maxSide / max(width, height))
        let size = CGSize(width: max(1, (width * scale).rounded()), height: max(1, (height * scale).rounded()))
        let renderer = UIGraphicsImageRenderer(size: size)
        let resized = renderer.image { context in
            UIColor(red: 0.06, green: 0.09, blue: 0.13, alpha: 1).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let data = resized.jpegData(compressionQuality: 0.86) else {
            throw ArcadeError.invalid("封面压缩失败")
        }
        try data.write(to: url, options: .atomic)
    }
}
