import Foundation

/// 串流过程中的可展示错误。
struct StreamFailure: Error, LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// 电视端展示的配对地址：`arcadepsp://<局域网IP>:<端口>/<证书指纹 64 hex>/<票据 32 hex>`。
/// 指纹是电视自签证书的 SHA-256，票据一次性；两者都不合法就不发起任何网络连接。
struct StreamInvitation {
    let address: String
    let port: Int
    let pin: String
    let ticket: String

    static func parse(_ value: String) throws -> StreamInvitation {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: text), url.scheme?.lowercased() == "arcadepsp",
              url.user == nil, url.query == nil, url.fragment == nil,
              let host = url.host, isPrivateIPv4(host),
              let port = url.port, (1024...65535).contains(port) else {
            throw StreamFailure(message: "请输入电视上显示的完整 PSP 配对地址")
        }
        let parts = url.path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 3,
              parts[1].count == 64, parts[1].allSatisfy(isHex),
              parts[2].count == 32, parts[2].allSatisfy(isHex) else {
            throw StreamFailure(message: "PSP 配对地址格式无效")
        }
        return StreamInvitation(
            address: host,
            port: port,
            pin: parts[1].lowercased(),
            ticket: parts[2].lowercased()
        )
    }

    var webSocketURL: URL? { URL(string: "wss://\(address):\(port)/psp/\(ticket)") }

    private static func isHex(_ c: Character) -> Bool {
        c.isHexDigit && c.isASCII
    }

    /// 只接受局域网/链路本地地址，避免把配对地址误当成公网入口。
    static func isPrivateIPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4,
              parts.allSatisfy({ $0.count <= 3 && $0.allSatisfy(\.isNumber) }),
              let a = Int(parts[0]), let b = Int(parts[1]),
              let c = Int(parts[2]), let d = Int(parts[3]),
              (0...255).contains(a), (0...255).contains(b),
              (0...255).contains(c), (0...255).contains(d) else { return false }
        if a == 10 || a == 127 { return true }
        if a == 172 { return (16...31).contains(b) }
        if a == 192 { return b == 168 }
        if a == 169 { return b == 254 }
        return false
    }
}
