import Foundation

/// 统一错误：code 与 source/ios/contracts/bridge-contract.json 的 errorCodes 一一对应。
struct ArcadeError: Error {
    let code: String
    let message: String
    let hint: String?

    init(_ code: String, _ message: String, hint: String? = nil) {
        self.code = code
        self.message = message
        self.hint = hint
    }

    static func unsupported(_ what: String) -> ArcadeError {
        ArcadeError("UNSUPPORTED_PLATFORM", what, hint: "当前版本不提供该能力")
    }

    static func coreUnavailable(_ core: String) -> ArcadeError {
        ArcadeError("CORE_UNAVAILABLE", "缺少可运行的核心：\(core)", hint: "该平台尚未随包发布")
    }

    static func cancelled() -> ArcadeError {
        ArcadeError("CANCELLED", "操作已取消")
    }

    static func notFound(_ what: String) -> ArcadeError {
        ArcadeError("NOT_FOUND", "找不到\(what)")
    }

    static func invalid(_ message: String) -> ArcadeError {
        ArcadeError("INVALID_ARGUMENT", message)
    }

    static func internalError(_ message: String) -> ArcadeError {
        ArcadeError("INTERNAL", message)
    }

    /// 供 WKScriptMessageHandlerWithReply 回传；只含基础类型。
    func jsonObject() -> [String: Any] {
        var body: [String: Any] = ["code": code, "message": message]
        if let hint { body["hint"] = hint }
        return body
    }
}

extension ArcadeError: LocalizedError {
    var errorDescription: String? { hint.map { "\(message)（\($0)）" } ?? message }
}
