import Foundation
import SQLite3

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

struct GameRow {
    let id: String
    let title: String
    let platform: String
    let path: String
    let romHash: String
    let size: Int64
    let importedAt: Int64
    let lastPlayed: Int64
    let favorite: Bool
    let cover: String?
    let runner: String

    func jsonObject() -> [String: Any] {
        [
            "id": id,
            "title": title,
            "platform": platform,
            "size": size,
            "romHash": romHash,
            "importedAt": importedAt,
            "lastPlayed": lastPlayed,
            "favorite": favorite,
            "cover": cover ?? "",
            "runner": runner
        ]
    }
}

/// 游戏库：单写队列 + 事务；查询只回当前页。
final class GameStore {
    private var db: OpaquePointer?
    private let queue = DispatchQueue(label: "org.childhood.arcade.store")

    init() throws {
        try Paths.ensureDirectories()
        if sqlite3_open_v2(Paths.database.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) != SQLITE_OK {
            throw ArcadeError.internalError("打开数据库失败")
        }
        sqlite3_busy_timeout(db, 3000)
        try migrate()
    }

    deinit {
        if let db { sqlite3_close(db) }
    }

    private func migrate() throws {
        let sql = """
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS games(
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            platform TEXT NOT NULL,
            path TEXT NOT NULL,
            rom_hash TEXT NOT NULL DEFAULT '',
            size INTEGER NOT NULL DEFAULT 0,
            imported_at INTEGER NOT NULL,
            last_played INTEGER NOT NULL DEFAULT 0,
            favorite INTEGER NOT NULL DEFAULT 0,
            cover TEXT,
            runner TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_games_platform ON games(platform);
        CREATE INDEX IF NOT EXISTS idx_games_last ON games(last_played DESC);
        CREATE TABLE IF NOT EXISTS saves(
            game_id TEXT NOT NULL,
            slot INTEGER NOT NULL,
            file TEXT NOT NULL,
            label TEXT,
            bytes INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            format_version INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY(game_id, slot)
        );
        """
        try exec(sql)
    }

    private func exec(_ sql: String) throws {
        var error: UnsafeMutablePointer<CChar>?
        if sqlite3_exec(db, sql, nil, nil, &error) != SQLITE_OK {
            let message = error.map { String(cString: $0) } ?? "未知错误"
            sqlite3_free(error)
            throw ArcadeError.internalError("数据库执行失败：\(message)")
        }
    }

    // MARK: - 查询

    func query(filter: String, search: String, platform: String, offset: Int, limit: Int) throws -> (Int, [GameRow]) {
        var clauses: [String] = []
        var args: [String] = []
        if filter == "favorite" { clauses.append("favorite = 1") }
        if !platform.isEmpty { clauses.append("platform = ?"); args.append(platform) }
        if !search.isEmpty { clauses.append("(title LIKE ? OR rom_hash LIKE ?)"); args.append("%\(search)%"); args.append("%\(search)%") }
        let whereSQL = clauses.isEmpty ? "" : " WHERE " + clauses.joined(separator: " AND ")

        let total = try scalar("SELECT COUNT(*) FROM games" + whereSQL, args)
        var sql = "SELECT id,title,platform,path,rom_hash,size,imported_at,last_played,favorite,cover,runner FROM games"
        sql += whereSQL
        sql += filter == "recent" || filter == "all"
            ? " ORDER BY last_played DESC, imported_at DESC LIMIT ? OFFSET ?"
            : " ORDER BY imported_at DESC LIMIT ? OFFSET ?"

        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else {
            throw ArcadeError.internalError("查询准备失败")
        }
        defer { sqlite3_finalize(statement) }
        var index: Int32 = 1
        for arg in args {
            sqlite3_bind_text(statement, index, arg, -1, SQLITE_TRANSIENT)
            index += 1
        }
        sqlite3_bind_int(statement, index, Int32(limit)); index += 1
        sqlite3_bind_int(statement, index, Int32(offset))

        var rows: [GameRow] = []
        while sqlite3_step(statement) == SQLITE_ROW {
            rows.append(readRow(statement))
        }
        return (Int(total), rows)
    }

    func get(id: String) throws -> GameRow? {
        var statement: OpaquePointer?
        let sql = "SELECT id,title,platform,path,rom_hash,size,imported_at,last_played,favorite,cover,runner FROM games WHERE id = ?"
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(statement) }
        sqlite3_bind_text(statement, 1, id, -1, SQLITE_TRANSIENT)
        guard sqlite3_step(statement) == SQLITE_ROW else { return nil }
        return readRow(statement)
    }

    func exists(romHash: String) throws -> Bool {
        try scalar("SELECT COUNT(*) FROM games WHERE rom_hash = ?", [romHash]) > 0
    }

    func find(romHash: String) throws -> GameRow? {
        var statement: OpaquePointer?
        let sql = "SELECT id,title,platform,path,rom_hash,size,imported_at,last_played,favorite,cover,runner FROM games WHERE rom_hash = ? LIMIT 1"
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(statement) }
        sqlite3_bind_text(statement, 1, romHash, -1, SQLITE_TRANSIENT)
        guard sqlite3_step(statement) == SQLITE_ROW else { return nil }
        return readRow(statement)
    }

    private func scalar(_ sql: String, _ args: [String]) throws -> Int {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return 0 }
        defer { sqlite3_finalize(statement) }
        var index: Int32 = 1
        for arg in args {
            sqlite3_bind_text(statement, index, arg, -1, SQLITE_TRANSIENT)
            index += 1
        }
        guard sqlite3_step(statement) == SQLITE_ROW else { return 0 }
        return Int(sqlite3_column_int64(statement, 0))
    }

    private func readRow(_ statement: OpaquePointer?) -> GameRow {
        func text(_ index: Int32) -> String {
            guard let cString = sqlite3_column_text(statement, index) else { return "" }
            return String(cString: cString)
        }
        return GameRow(
            id: text(0),
            title: text(1),
            platform: text(2),
            path: text(3),
            romHash: text(4),
            size: sqlite3_column_int64(statement, 5),
            importedAt: sqlite3_column_int64(statement, 6),
            lastPlayed: sqlite3_column_int64(statement, 7),
            favorite: sqlite3_column_int(statement, 8) == 1,
            cover: sqlite3_column_text(statement, 9) == nil ? nil : text(9),
            runner: text(10)
        )
    }

    // MARK: - 写入

    func insert(_ row: GameRow) throws {
        try queue.sync {
            let sql = """
            INSERT OR REPLACE INTO games(id,title,platform,path,rom_hash,size,imported_at,last_played,favorite,cover,runner)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)
            """
            var statement: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else {
                throw ArcadeError.internalError("写入准备失败")
            }
            defer { sqlite3_finalize(statement) }
            sqlite3_bind_text(statement, 1, row.id, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(statement, 2, row.title, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(statement, 3, row.platform, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(statement, 4, row.path, -1, SQLITE_TRANSIENT)
            sqlite3_bind_text(statement, 5, row.romHash, -1, SQLITE_TRANSIENT)
            sqlite3_bind_int64(statement, 6, row.size)
            sqlite3_bind_int64(statement, 7, row.importedAt)
            sqlite3_bind_int64(statement, 8, row.lastPlayed)
            sqlite3_bind_int(statement, 9, row.favorite ? 1 : 0)
            if let cover = row.cover {
                sqlite3_bind_text(statement, 10, cover, -1, SQLITE_TRANSIENT)
            } else {
                sqlite3_bind_null(statement, 10)
            }
            sqlite3_bind_text(statement, 11, row.runner, -1, SQLITE_TRANSIENT)
            guard sqlite3_step(statement) == SQLITE_DONE else {
                throw ArcadeError.internalError("写入失败")
            }
        }
    }

    func markPlayed(id: String) throws {
        let sql = "UPDATE games SET last_played = ? WHERE id = ?"
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(statement) }
        sqlite3_bind_int64(statement, 1, Int64(Date().timeIntervalSince1970))
        sqlite3_bind_text(statement, 2, id, -1, SQLITE_TRANSIENT)
        sqlite3_step(statement)
    }

    func setFavorite(id: String, favorite: Bool) throws {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, "UPDATE games SET favorite = ? WHERE id = ?", -1, &statement, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(statement) }
        sqlite3_bind_int(statement, 1, favorite ? 1 : 0)
        sqlite3_bind_text(statement, 2, id, -1, SQLITE_TRANSIENT)
        sqlite3_step(statement)
    }

    func delete(id: String, removeFile: Bool) throws {
        guard let row = try get(id: id) else { return }
        var statement: OpaquePointer?
        if sqlite3_prepare_v2(db, "DELETE FROM games WHERE id = ?", -1, &statement, nil) == SQLITE_OK {
            sqlite3_bind_text(statement, 1, id, -1, SQLITE_TRANSIENT)
            sqlite3_step(statement)
        }
        sqlite3_finalize(statement)
        if removeFile, let url = try? Paths.resolve(relative: row.path) {
            try? FileManager.default.removeItem(at: url)
        }
    }
}
