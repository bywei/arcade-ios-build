import Foundation

/// 会员权益与支付。
///
/// 自签包不上架、不受 IAP 约束，所以可以直接走支付宝。微信这条在 iOS 上闭环不了：
/// 微信 SDK 1.8+ 强制 Universal Links，而免费 Apple ID 的 profile 不支持
/// `associated-domains`，付完回不到应用——**链路没打通就不展示微信**，只上支付宝。
///
/// 支付形态选 `alipay.trade.wap.pay`（手机网站支付）：服务端回一个签名收银台 URL，
/// 客户端用 `SFSafariViewController` 在应用内打开，付完关掉再靠订单状态轮询收口。
/// 好处是不引第三方 SDK、不需要客户端签名绑定与 URL scheme 白名单，Android 端同一套接口。
enum MemberCenter {
    static let apiBase = "https://childhood.kugent.com/prod-api"
    private static let service = "/app/guard/member"

    /// 不给 `Result` 用：它的 Failure 必须遵守 `Error`，而这里只想带一句中文提示。
    enum Outcome {
        case success(Any)
        case failure(String)
    }

    struct Plan {
        let type: String
        let name: String
        let price: Int
        let period: String
        let note: String
    }

    /// 与服务端 `MemberServiceImpl.PRICE_*` 对齐；真实金额一律以服务端订单为准。
    static let plans: [Plan] = [
        Plan(type: "MONTHLY", name: "月卡", price: 18, period: "30 天", note: "先试一个月"),
        Plan(type: "YEARLY", name: "年卡", price: 128, period: "365 天", note: "每月约 10.7 元，最常用"),
        Plan(type: "FAMILY", name: "家庭卡", price: 198, period: "365 天", note: "全家设备共用权益")
    ]

    static func plan(_ type: String) -> Plan? {
        plans.first { $0.type == type }
    }

    static func plansJSON() -> String {
        let list: [[String: Any]] = plans.map {
            ["type": $0.type, "name": $0.name, "price": $0.price,
             "period": $0.period, "note": $0.note]
        }
        let data = (try? JSONSerialization.data(withJSONObject: list)) ?? Data("[]".utf8)
        return String(data: data, encoding: .utf8) ?? "[]"
    }

    /// 统一的会员接口调用。`data` 原样回给调用方，判空交给上层。
    static func call(token: String, method: String = "GET", path: String,
                     query: [String: String] = [:],
                     completion: @escaping (Outcome) -> Void) {
        var components = URLComponents(string: apiBase + service + path)
        if !query.isEmpty {
            components?.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        guard let url = components?.url else {
            completion(.failure("会员服务地址无效"))
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 20
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("childhood-arcade-ios", forHTTPHeaderField: "User-Agent")
        URLSession.shared.dataTask(with: request) { data, _, error in
            if let error {
                completion(.failure(error.localizedDescription))
                return
            }
            guard let data, data.count <= 4 * 1024 * 1024,
                  let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                completion(.failure("会员服务暂不可用"))
                return
            }
            let code = (root["code"] as? NSNumber)?.intValue ?? 200
            guard code == 200 else {
                completion(.failure((root["msg"] as? String) ?? "会员服务返回异常"))
                return
            }
            completion(.success(root["data"] ?? [String: Any]()))
        }.resume()
    }

    /// 订单号：服务端 `GsSubscriptionOrder.orderNo`。
    static func orderNo(from data: Any) -> String {
        (data as? [String: Any])?["orderNo"] as? String ?? ""
    }

    static func amount(from data: Any) -> String {
        guard let value = (data as? [String: Any])?["amount"] else { return "" }
        if let number = value as? NSNumber { return number.stringValue }
        return value as? String ?? ""
    }

    /// 支付状态：服务端回 `PAID`/`PENDING`/`CLOSED` 等字符串。
    static func status(from data: Any) -> String {
        if let text = data as? String { return text }
        return (data as? [String: Any])?["status"] as? String ?? "PENDING"
    }
}
