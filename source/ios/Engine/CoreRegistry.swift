import Foundation
import Darwin

/// 核心注册表：核心以静态库随包链接，符号按 `<前缀>retro_*` 命名。
/// 构建脚本 build-ios.py 负责生成前缀与 CORES.lock.json；这里只做运行时探测。
final class CoreRegistry {
    static let shared = CoreRegistry()

    struct Core {
        let id: String
        let prefix: String
        let launcher: String
    }

    let cores: [Core] = [
        Core(id: "nes", prefix: "fceumm_", launcher: "fceumm"),
        Core(id: "snes", prefix: "snes9x2005_", launcher: "snes9x2005"),
        Core(id: "snes_plus", prefix: "snes9x2005plus_", launcher: "snes9x2005plus"),
        Core(id: "snes_multitap", prefix: "snes9x2005multitap_", launcher: "snes9x2005multitap"),
        Core(id: "md", prefix: "picodrive_", launcher: "picodrive"),
        Core(id: "gba", prefix: "mgba_", launcher: "mgba"),
        Core(id: "gb", prefix: "mgba_", launcher: "mgba"),
        Core(id: "gbc", prefix: "mgba_", launcher: "mgba"),
        Core(id: "wsc", prefix: "mednafen_wswan_", launcher: "mednafen_wswan"),
        Core(id: "pce", prefix: "mednafen_pce_fast_", launcher: "mednafen_pce_fast"),
        Core(id: "ngp", prefix: "mednafen_ngp_", launcher: "mednafen_ngp"),
        Core(id: "vb", prefix: "mednafen_vb_", launcher: "mednafen_vb"),
        Core(id: "lynx", prefix: "handy_", launcher: "handy"),
        Core(id: "a2600", prefix: "stella2023_", launcher: "stella2023"),
        Core(id: "a7800", prefix: "prosystem_", launcher: "prosystem"),
        Core(id: "arcade", prefix: "fbneo_", launcher: "fbneo"),
        Core(id: "ps1", prefix: "pcsx_rearmed_", launcher: "pcsx_rearmed"),
        Core(id: "psp", prefix: "ppsspp_", launcher: "ppsspp")
    ]

    /// coreId -> "bundled" / "missing"
    func availability() -> [String: String] {
        var result: [String: String] = [:]
        for core in cores {
            result[core.id] = isBundled(core.id) ? "bundled" : "missing"
        }
        return result
    }

    func core(forPlatform platform: String) -> Core? {
        let key = platform.lowercased()
        if let exact = cores.first(where: { $0.id == key }) { return exact }
        if ["gb", "gbc"].contains(key) { return cores.first { $0.id == "gba" } }
        if ["sms", "gg", "sg1k"].contains(key) { return cores.first { $0.id == "md" } }
        if ["tg"].contains(key) { return cores.first { $0.id == "pce" } }
        return nil
    }

    func isBundled(_ platform: String) -> Bool {
        guard let core = core(forPlatform: platform) else { return false }
        // 每个核心是 Frameworks/<core>.dylib，存在即视为可用；打开后再校验入口符号。
        guard LibretroCore.coreURL(core.prefix) != nil else { return false }
        guard let handle = LibretroCore.openCore(core.prefix) else { return false }
        return LibretroCore.hasSymbol(handle, core.prefix + "retro_init")
    }
}
