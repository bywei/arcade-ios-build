import WebKit

/// prompt 同步桥：大厅脚本用 window.prompt 同步取回 JSON 结果，避免改写数百处调用点。
final class PromptBridge: NSObject, WKUIDelegate {
    private let sync: SyncBridge

    init(sync: SyncBridge) {
        self.sync = sync
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        guard prompt.hasPrefix("__arcade__") else {
            completionHandler(defaultText)
            return
        }
        let payload = String(prompt.dropFirst("__arcade__".count))
        guard let data = payload.data(using: .utf8),
              let raw = try? JSONSerialization.jsonObject(with: data),
              let object = raw as? [String: Any],
              let method = object["m"] as? String else {
            completionHandler("null")
            return
        }
        let args = object["a"] as? [Any] ?? []
        completionHandler(sync.handle(method: method, args: args))
    }

    // 页面里的 alert/confirm 不应阻塞游戏，直接吞掉。
    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        completionHandler()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        completionHandler(true)
    }
}
