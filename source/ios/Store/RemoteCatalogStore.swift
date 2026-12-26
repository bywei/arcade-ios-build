import Foundation
import SQLite3

private let SQLITE_TRANSIENT_EXT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/// 远程扩展目录：2 万条记录单独存一个 SQLite，按 position 顺序分块返回。
/// 分块语义与 Android `GameDirectory.chunk` 一致：每批 64 条 + total + revision。
final class RemoteCatalogStore {
    struct Entry {
        let id: String
        let hash: String
        let system: String
        let path: String
        let title: String
        let bytes: Int64
        let record: String
    }

    private var db: OpaquePointer?
    private let queue = DispatchQueue(label: "org.childhood.arcade.remote.catalog")
    private let pageSize = 64

    init() {
        try? Paths.ensureDirectories()
        // 目录库损坏不应该拦住大厅启动：退回内存库，功能仍在，只是重启后要重新同步。
        if sqlite3_open_v2(Paths.remoteDatabase.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) != SQLITE_OK {
            if let handle = db { sqlite3_close(handle) }
            db = nil
            sqlite3_open(":memory:", &db)
        }
        sqlite3_busy_timeout(db, 3000)
        try? exec("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS remote_entries(
            position INTEGER PRIMARY KEY,
            id TEXT NOT NULL,
            hash TEXT NOT NULL,
            system TEXT NOT NULL DEFAULT '',
            path TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            bytes INTEGER NOT NULL DEFAULT 0,
            record TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_remote_hash ON remote_entries(hash);
        CREATE INDEX IF NOT EXISTS idx_remote_id ON remote_entries(id);
        CREATE TABLE IF NOT EXISTS remote_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)
    }

    deinit {
        if let db { sqlite3_close(db) }
    }

    private func exec(_ sql: String) throws {
        var error: UnsafeMutablePointer<CChar>?
        if sqlite3_exec(db, sql, nil, nil, &error) != SQLITE_OK {
            let message = error.map { String(cString: $0) } ?? "未知错误"
            sqlite3_free(error)
            throw ArcadeError.internalError("扩展目录数据库执行失败：\(message)")
        }
    }

    // MARK: - 读

    var rows: Int {
        queue.sync { countLocked() }
    }

    var isEmpty: Bool { rows == 0 }

    func meta(_ key: String) -> String {
        queue.sync { metaLocked(key) }
    }

    /// `readRemoteCatalogChunk` 的返回体，直接拼字符串避免二次序列化两万条。
    func chunkJSON(offset: Int) -> String {
        queue.sync {
            let total = countLocked()
            var items: [String] = []
            if offset >= 0 && offset < total {
                var statement: OpaquePointer?
                let sql = "SELECT record FROM remote_entries ORDER BY position LIMIT \(pageSize) OFFSET ?"
                if sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK {
                    sqlite3_bind_int(statement, 1, Int32(offset))
                    while sqlite3_step(statement) == SQLITE_ROW {
                        if let text = sqlite3_column_text(statement, 0) {
                            items.append(String(cString: text))
                        }
                    }
                }
                sqlite3_finalize(statement)
            }
            let revision = Self.quote(metaLocked("revision"))
            return "{\"games\":[\(items.joined(separator: ","))],\"total\":\(total),\"revision\":\(revision)}"
        }
    }

    func entry(hash: String) -> Entry? {
        queue.sync { entryLocked(column: "hash", value: hash) }
    }

    func entry(id: String) -> Entry? {
        queue.sync { entryLocked(column: "id", value: id) }
    }

    private func entryLocked(column: String, value: String) -> Entry? {
        guard !value.isEmpty else { return nil }
        var statement: OpaquePointer?
        let sql = "SELECT id,hash,system,path,title,bytes,record FROM remote_entries WHERE \(column) = ? LIMIT 1"
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(statement) }
        sqlite3_bind_text(statement, 1, value, -1, SQLITE_TRANSIENT_EXT)
        guard sqlite3_step(statement) == SQLITE_ROW else { return nil }
        func text(_ index: Int32) -> String {
            guard let cString = sqlite3_column_text(statement, index) else { return "" }
            return String(cString: cString)
        }
        return Entry(
            id: text(0),
            hash: text(1),
            system: text(2),
            path: text(3),
            title: text(4),
            bytes: sqlite3_column_int64(statement, 5),
            record: text(6)
        )
    }

    private func countLocked() -> Int {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT COUNT(*) FROM remote_entries", -1, &statement, nil) == SQLITE_OK else { return 0 }
        defer { sqlite3_finalize(statement) }
        guard sqlite3_step(statement) == SQLITE_ROW else { return 0 }
        return Int(sqlite3_column_int64(statement, 0))
    }

    private func metaLocked(_ key: String) -> String {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT value FROM remote_meta WHERE key = ?", -1, &statement, nil) == SQLITE_OK else { return "" }
        defer { sqlite3_finalize(statement) }
        sqlite3_bind_text(statement, 1, key, -1, SQLITE_TRANSIENT_EXT)
        guard sqlite3_step(statement) == SQLITE_ROW, let text = sqlite3_column_text(statement, 0) else { return "" }
        return String(cString: text)
    }

    // MARK: - 写

    /// 全量替换：一个事务里先清空再插入，中途失败时旧目录仍然可用。
    func replace(entries: [Entry], meta values: [String: String]) throws {
        try queue.sync {
            try exec("BEGIN IMMEDIATE")
            do {
                try exec("DELETE FROM remote_entries")
                var statement: OpaquePointer?
                let sql = "INSERT OR REPLACE INTO remote_entries(position,id,hash,system,path,title,bytes,record) VALUES(?,?,?,?,?,?,?,?)"
                guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else {
                    throw ArcadeError.internalError("扩展目录写入准备失败")
                }
                defer { sqlite3_finalize(statement) }
                for (index, entry) in entries.enumerated() {
                    sqlite3_reset(statement)
                    sqlite3_bind_int(statement, 1, Int32(index))
                    sqlite3_bind_text(statement, 2, entry.id, -1, SQLITE_TRANSIENT_EXT)
                    sqlite3_bind_text(statement, 3, entry.hash, -1, SQLITE_TRANSIENT_EXT)
                    sqlite3_bind_text(statement, 4, entry.system, -1, SQLITE_TRANSIENT_EXT)
                    sqlite3_bind_text(statement, 5, entry.path, -1, SQLITE_TRANSIENT_EXT)
                    sqlite3_bind_text(statement, 6, entry.title, -1, SQLITE_TRANSIENT_EXT)
                    sqlite3_bind_int64(statement, 7, entry.bytes)
                    sqlite3_bind_text(statement, 8, entry.record, -1, SQLITE_TRANSIENT_EXT)
                    guard sqlite3_step(statement) == SQLITE_DONE else {
                        throw ArcadeError.internalError("扩展目录写入失败")
                    }
                }
                var metaStatement: OpaquePointer?
                if sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO remote_meta(key,value) VALUES(?,?)", -1, &metaStatement, nil) == SQLITE_OK {
                    for (key, value) in values {
                        sqlite3_reset(metaStatement)
                        sqlite3_bind_text(metaStatement, 1, key, -1, SQLITE_TRANSIENT_EXT)
                        sqlite3_bind_text(metaStatement, 2, value, -1, SQLITE_TRANSIENT_EXT)
                        sqlite3_step(metaStatement)
                    }
                }
                sqlite3_finalize(metaStatement)
                try exec("COMMIT")
            } catch {
                try? exec("ROLLBACK")
                throw error
            }
        }
    }

    static func quote(_ text: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [text]),
              let array = String(data: data, encoding: .utf8) else { return "\"\"" }
        return String(array.dropFirst().dropLast())
    }
}
