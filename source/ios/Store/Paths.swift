import Foundation

/// 沙箱目录约定，与方案第 7 章一致；备份排除可重建内容。
enum Paths {
    static var supportRoot: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("Arcade", isDirectory: true)
    }

    static var library: URL { supportRoot.appendingPathComponent("Library", isDirectory: true) }
    /// 核心的 system 目录：BIOS 与街机依赖（neogeo.zip 等）放这里，libretro 只会在这个目录找运行依赖。
    static var bios: URL { library.appendingPathComponent("bios", isDirectory: true) }
    static var saves: URL { supportRoot.appendingPathComponent("Saves", isDirectory: true) }
    static var cheats: URL { supportRoot.appendingPathComponent("Cheats", isDirectory: true) }
    static var database: URL { supportRoot.appendingPathComponent("arcade.sqlite") }
    /// 远程扩展目录单独一个库，避免 2 万条目录记录拖慢游戏库查询。
    static var remoteDatabase: URL { supportRoot.appendingPathComponent("remote.sqlite") }
    static var staging: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Staging", isDirectory: true)
    }
    static var covers: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Covers", isDirectory: true)
    }
    static var downloads: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Downloads", isDirectory: true)
    }
    /// 远程目录封面缓存：arcade-media://remote-covers/<hash> 从这里取。
    static var remoteCovers: URL { covers.appendingPathComponent("remote", isDirectory: true) }

    static func ensureDirectories() throws {
        let manager = FileManager.default
        for url in [supportRoot, library, bios, saves, cheats, staging, covers, downloads, remoteCovers] {
            try manager.createDirectory(at: url, withIntermediateDirectories: true)
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var coversURL = covers
        try? coversURL.setResourceValues(values)
        var downloadsURL = downloads
        try? downloadsURL.setResourceValues(values)
    }

    /// 资源 ID 到沙箱路径：只接受应用内相对路径，拒绝穿越。
    static func resolve(relative path: String) throws -> URL {
        guard !path.hasPrefix("/"), !path.contains("..") else {
            throw ArcadeError.invalid("非法资源路径")
        }
        return library.appendingPathComponent(path)
    }
}
