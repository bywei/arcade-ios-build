import Foundation

/// 在线资源包：下载 → 校验 → 解包 → 逐个导入游戏库。
/// 结果与页面 `onlineResource*` 回调一一对应；下载记录写在 Cache/Downloads 的 sidecar，重启后仍可导入。
final class ResourceService: NSObject {
    struct Record: Codable {
        let id: String
        let url: String
        let bytes: Int64
        let sha256: String
        var name: String
        var imported: Bool
    }

    private let importer: ImportService
    private let store: GameStore
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60 * 30
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()
    private var taskIDs: [Int: String] = [:]
    private var importing = Set<String>()
    private var downloadTasks: [String: URLSessionDownloadTask] = [:]
    private var pendingProgress: [String: (Int64, Int64)] = [:]
    private let lock = NSLock()

    var onDownloadProgress: ((String, Int64, Int64) -> Void)?
    var onDownloadResult: ((String, Bool, String?) -> Void)?
    var onImportProgress: ((String, Int64, Int64, String) -> Void)?
    var onImportResult: ((String, Bool, String?) -> Void)?

    init(store: GameStore, importer: ImportService) {
        self.store = store
        self.importer = importer
        super.init()
    }

    func isActive(_ id: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return downloadTasks[id] != nil || importing.contains(id)
    }

    var hasActiveTask: Bool {
        lock.lock(); defer { lock.unlock() }
        return !downloadTasks.isEmpty || !importing.isEmpty
    }

    func download(id: String, url: String, bytes: Int64, sha256: String) {
        guard let remote = URL(string: url) else {
            onDownloadResult?(id, false, "下载地址无效")
            return
        }
        if let record = loadRecord(id), record.sha256 == sha256, fileURL(id: id) != nil {
            onDownloadResult?(id, true, nil)
            return
        }
        var record = Record(id: id, url: url, bytes: bytes, sha256: sha256,
                            name: remote.lastPathComponent, imported: false)
        record.name = remote.lastPathComponent
        save(record: record)

        let task = session.downloadTask(with: remote)
        task.taskDescription = id
        taskIDs[task.taskIdentifier] = id
        lock.lock(); downloadTasks[id] = task; lock.unlock()
        onDownloadProgress?(id, 0, max(bytes, 1))
        task.resume()
    }

    func cancel(id: String) {
        lock.lock()
        let task = downloadTasks.removeValue(forKey: id)
        lock.unlock()
        guard let task else { return }
        task.cancel()
        onDownloadResult?(id, false, "已取消下载")
    }

    func delete(id: String) {
        cancel(id: id)
        try? FileManager.default.removeItem(at: zipURL(id: id))
        try? FileManager.default.removeItem(at: sidecarURL(id: id))
        try? FileManager.default.removeItem(at: Paths.staging.appendingPathComponent("pack-\(id)", isDirectory: true))
    }

    /// 导入已下载的资源包：解压到 staging，按扩展名挑出游戏逐个入库，其余文件作为 BIOS 放到 Library/bios。
    func importPack(id: String) {
        lock.lock()
        if importing.contains(id) { lock.unlock(); return }
        lock.unlock()
        guard let zip = fileURL(id: id), let record = loadRecord(id) else {
            onImportResult?(id, false, "资源包尚未下载")
            return
        }
        lock.lock(); importing.insert(id); lock.unlock()
        let staging = Paths.staging.appendingPathComponent("pack-\(id)", isDirectory: true)
        try? FileManager.default.removeItem(at: staging)

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            defer {
                self.lock.lock(); self.importing.remove(id); self.lock.unlock()
            }
            do {
                try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
                let files = try ZipArchive.extractAll(at: zip, to: staging)
                let roms = files.filter { ImportService.platform(for: $0) != nil }
                let extras = files.filter { ImportService.platform(for: $0) == nil }
                let total = max(roms.count, 1)
                self.onImportProgress?(id, 0, Int64(total), "正在导入资源包")
                var imported = 0
                var failed: [String] = []
                for (index, file) in roms.enumerated() {
                    do {
                        _ = try self.importer.`import`(from: file) { done, message in
                            self.onImportProgress?(id, Int64(index) + Int64(done * Double(total)), Int64(total), message)
                        }
                        imported += 1
                    } catch {
                        failed.append("\(file.lastPathComponent)：\(error.localizedDescription)")
                    }
                    self.onImportProgress?(id, Int64(index + 1), Int64(total), "已导入 \(imported)/\(roms.count)")
                }
                try? self.copyExtras(extras)
                try? FileManager.default.removeItem(at: staging)
                var updated = record
                updated.imported = true
                self.save(record: updated)
                let message = failed.isEmpty
                    ? "已导入 \(imported) 个游戏"
                    : "导入 \(imported) 个，失败 \(failed.count) 个：\(failed.prefix(2).joined(separator: "；"))"
                self.onImportResult?(id, imported > 0 || failed.isEmpty, message)
            } catch {
                try? FileManager.default.removeItem(at: staging)
                self.onImportResult?(id, false, error.localizedDescription)
            }
        }
    }

    // MARK: - 文件

    private var downloadsDir: URL { Paths.downloads }

    private func zipURL(id: String) -> URL { downloadsDir.appendingPathComponent("\(id).zip") }

    private func sidecarURL(id: String) -> URL { downloadsDir.appendingPathComponent("\(id).json") }

    private func fileURL(id: String) -> URL? {
        let url = zipURL(id: id)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    private func loadRecord(_ id: String) -> Record? {
        guard let data = try? Data(contentsOf: sidecarURL(id: id)) else { return nil }
        return try? JSONDecoder().decode(Record.self, from: data)
    }

    private func save(record: Record) {
        try? FileManager.default.createDirectory(at: downloadsDir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(record) {
            try? data.write(to: sidecarURL(id: record.id), options: .atomic)
        }
    }

    private func copyExtras(_ files: [URL]) throws {
        guard !files.isEmpty else { return }
        let bios = Paths.library.appendingPathComponent("bios", isDirectory: true)
        try FileManager.default.createDirectory(at: bios, withIntermediateDirectories: true)
        for file in files {
            // cheat.dat 必须落在核心约定的 fbneo/cheats 下，不能当普通 BIOS 处理。
            if file.lastPathComponent.lowercased() == "cheat.dat" {
                try? ArcadeCheats.install(from: file)
                continue
            }
            let target = bios.appendingPathComponent(file.lastPathComponent)
            try? FileManager.default.removeItem(at: target)
            try? FileManager.default.copyItem(at: file, to: target)
        }
    }

    /// 下载完成后统一校验大小与 SHA-256，失败则删除临时文件。
    private func finish(id: String, temporary: URL) {
        defer {
            lock.lock(); downloadTasks[id] = nil; lock.unlock()
        }
        guard let record = loadRecord(id) else {
            onDownloadResult?(id, false, "下载记录丢失")
            return
        }
        do {
            let attributes = try? FileManager.default.attributesOfItem(atPath: temporary.path)
            let size = (attributes?[.size] as? NSNumber)?.int64Value ?? 0
            if record.bytes > 0 && size != record.bytes {
                throw ArcadeError("INVALID_ARGUMENT", "下载大小不符（\(size)/\(record.bytes)）", hint: "请重试或换网络")
            }
            let digest = try ImportService.sha256(of: temporary)
            if !record.sha256.isEmpty && digest.lowercased() != record.sha256.lowercased() {
                throw ArcadeError("INVALID_ARGUMENT", "资源包校验失败", hint: "文件可能不完整，请重试")
            }
            try FileManager.default.createDirectory(at: downloadsDir, withIntermediateDirectories: true)
            let target = zipURL(id: id)
            try? FileManager.default.removeItem(at: target)
            try FileManager.default.moveItem(at: temporary, to: target)
            onDownloadResult?(id, true, nil)
        } catch {
            onDownloadResult?(id, false, error.localizedDescription)
        }
    }
}

extension ResourceService: URLSessionDownloadDelegate {
    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        guard let id = downloadTask.taskDescription else { return }
        // 回调返回后临时文件会被删除，先搬到稳定位置。
        let parking = FileManager.default.temporaryDirectory.appendingPathComponent("arcade-\(id)-\(UUID().uuidString).zip")
        do {
            try FileManager.default.moveItem(at: location, to: parking)
        } catch {
            onDownloadResult?(id, false, "下载文件写入失败")
            return
        }
        DispatchQueue.main.async { [weak self] in self?.finish(id: id, temporary: parking) }
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        guard let id = downloadTask.taskDescription else { return }
        onDownloadProgress?(id, totalBytesWritten, max(totalBytesExpectedToWrite, 1))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error, let id = task.taskDescription else { return }
        lock.lock()
        let pending = downloadTasks.removeValue(forKey: id) != nil
        lock.unlock()
        guard pending else { return }
        onDownloadResult?(id, false, error.localizedDescription)
    }
}
