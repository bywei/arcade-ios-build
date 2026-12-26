import Foundation

struct SaveSlot {
    let gameId: String
    let slot: Int
    let label: String
    let bytes: Int64
    let updatedAt: Int64

    func jsonObject() -> [String: Any] {
        ["slot": slot, "label": label, "bytes": bytes, "updatedAt": updatedAt]
    }
}

/// 存档：槽 0–3 手动/快速，4–5 轮换退出档；写入走临时文件再原子替换。
final class SaveStore {
    private let manager = FileManager.default

    func list(gameId: String) -> [SaveSlot] {
        let dir = Paths.saves.appendingPathComponent(gameId, isDirectory: true)
        var result: [SaveSlot] = []
        for slot in 0...5 {
            let url = dir.appendingPathComponent("slot\(slot).state")
            guard let attrs = try? manager.attributesOfItem(atPath: url.path),
                  let bytes = attrs[.size] as? Int64,
                  let date = attrs[.modificationDate] as? Date else { continue }
            result.append(SaveSlot(
                gameId: gameId,
                slot: slot,
                label: slot >= 4 ? "退出存档" : "存档 \(slot + 1)",
                bytes: bytes,
                updatedAt: Int64(date.timeIntervalSince1970)
            ))
        }
        return result
    }

    func write(gameId: String, slot: Int, data: Data, label: String?) throws {
        guard (0...5).contains(slot) else { throw ArcadeError.invalid("槽位超出范围") }
        let dir = Paths.saves.appendingPathComponent(gameId, isDirectory: true)
        try manager.createDirectory(at: dir, withIntermediateDirectories: true)
        let target = dir.appendingPathComponent("slot\(slot).state")
        let temp = dir.appendingPathComponent("slot\(slot).tmp")
        try data.write(to: temp, options: .atomic)
        if manager.fileExists(atPath: target.path) {
            _ = try manager.replaceItemAt(target, withItemAt: temp)
        } else {
            try manager.moveItem(at: temp, to: target)
        }
        let meta = ["label": label ?? "", "slot": slot, "updatedAt": Int(Date().timeIntervalSince1970)] as [String: Any]
        if let json = try? JSONSerialization.data(withJSONObject: meta, options: .prettyPrinted) {
            try? json.write(to: dir.appendingPathComponent("slot\(slot).json"), options: .atomic)
        }
    }

    func read(gameId: String, slot: Int) throws -> Data {
        let url = Paths.saves.appendingPathComponent(gameId, isDirectory: true)
            .appendingPathComponent("slot\(slot).state")
        guard let data = try? Data(contentsOf: url) else {
            throw ArcadeError("SAVE_INCOMPATIBLE", "这个槽位没有可用存档", hint: "换一个槽位试试")
        }
        return data
    }

    /// 退出档轮换：把当前槽 4 挪到 5，再写新的 4。
    func rotateExitSave(gameId: String, data: Data) throws {
        let dir = Paths.saves.appendingPathComponent(gameId, isDirectory: true)
        let latest = dir.appendingPathComponent("slot4.state")
        let previous = dir.appendingPathComponent("slot5.state")
        if manager.fileExists(atPath: latest.path) {
            try? manager.removeItem(at: previous)
            try? manager.moveItem(at: latest, to: previous)
        }
        try write(gameId: gameId, slot: 4, data: data, label: "退出存档")
    }

    /// 导出：目录 + manifest，不含 ROM、凭据。
    func export(gameId: String) throws -> URL {
        let dir = Paths.saves.appendingPathComponent(gameId, isDirectory: true)
        guard manager.fileExists(atPath: dir.path) else {
            throw ArcadeError.notFound("该游戏的存档")
        }
        let exportRoot = Paths.supportRoot.appendingPathComponent("Backups", isDirectory: true)
        try manager.createDirectory(at: exportRoot, withIntermediateDirectories: true)
        let stamp = Int(Date().timeIntervalSince1970)
        let target = exportRoot.appendingPathComponent("\(gameId)-\(stamp)", isDirectory: true)
        try manager.createDirectory(at: target, withIntermediateDirectories: true)
        var manifest: [String: Any] = ["gameId": gameId, "createdAt": stamp, "formatVersion": 1, "files": []]
        var files: [[String: Any]] = []
        for slot in list(gameId: gameId) {
            let source = dir.appendingPathComponent("slot\(slot.slot).state")
            let name = "slot\(slot.slot).state"
            try manager.copyItem(at: source, to: target.appendingPathComponent(name))
            files.append(["name": name, "slot": slot.slot, "bytes": slot.bytes])
        }
        manifest["files"] = files
        let data = try JSONSerialization.data(withJSONObject: manifest, options: .prettyPrinted)
        try data.write(to: target.appendingPathComponent("manifest.json"), options: .atomic)
        return target
    }

    func importBackup(at url: URL) throws -> Int {
        let manifestURL = url.appendingPathComponent("manifest.json")
        guard let data = try? Data(contentsOf: manifestURL),
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let gameId = manifest["gameId"] as? String,
              let files = manifest["files"] as? [[String: Any]] else {
            throw ArcadeError("SAVE_INCOMPATIBLE", "备份包缺少清单", hint: "请确认选择的是游戏厅导出的备份目录")
        }
        var restored = 0
        for file in files {
            guard let name = file["name"] as? String, let slot = file["slot"] as? Int else { continue }
            let source = url.appendingPathComponent(name)
            guard let content = try? Data(contentsOf: source) else { continue }
            try write(gameId: gameId, slot: slot, data: content, label: file["label"] as? String)
            restored += 1
        }
        return restored
    }
}
