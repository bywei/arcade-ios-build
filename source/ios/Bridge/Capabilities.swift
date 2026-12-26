import Foundation

/// 能力清单：页面据此决定入口与说明，不按"某方法是否存在"猜能力。
struct Capabilities {
    let platforms: [String]
    let cores: [String: String]
    let features: [String: Bool]

    static func current() -> Capabilities {
        // 与 PlatformRegistry（Android）保持一致；cores 为空表示该核心尚未进包。
        Capabilities(
            platforms: [
                "nes", "snes", "md", "gba", "gb", "gbc", "wsc", "pce", "sms",
                "gg", "sg1k", "ngp", "lynx", "a2600", "a7800", "vb", "arcade", "ps1", "psp"
            ],
            cores: CoreRegistry.shared.availability(),
            features: [
                "cheat": true,
                "fastForward": true,
                "arcadeCheat": true,
                "resourcePack": true,
                // 联机走原生 WebSocket + 锁步帧驱动；云存档由页面经 XHR 垫片直连服务端。
                "netplay": true,
                "lanPad": false,
                "cloudSave": true,
                "download": true,
                // PSP 投屏在原生游戏页发起（电视是接收端），页面侧只读能力位。
                "streaming": true,
                // 会员页走服务端 alipay.trade.wap.pay + 应用内收银台，不引第三方 SDK。
                "member": true,
                // 微信 iOS 闭环依赖 Universal Links，免费签名的 profile 拿不到该能力，链路没通就不展示。
                "memberWechat": false,
                "memberAlipay": true
            ]
        )
    }

    func jsonObject() -> [String: Any] {
        ["platforms": platforms, "cores": cores, "features": features]
    }
}
