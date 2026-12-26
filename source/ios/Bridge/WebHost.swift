import WebKit

/// 只读资源处理器：arcade://app/<path> → bundle 内 web/ 目录；arcade-media://covers/<path> → 沙箱封面目录。
final class AssetSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "arcade"
    static let mediaScheme = "arcade-media"
    static let host = "app"

    private let root: URL

    init(root: URL) {
        self.root = root.standardizedFileURL
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(ArcadeError.notFound("资源"))
            return
        }
        var relative = url.path
        if relative.hasPrefix("/") { relative.removeFirst() }
        if relative.isEmpty { relative = "index.html" }
        let decoded = relative.removingPercentEncoding ?? relative
        let target = root.appendingPathComponent(decoded).standardizedFileURL

        guard target.path.hasPrefix(root.path), FileManager.default.fileExists(atPath: target.path) else {
            urlSchemeTask.didFailWithError(ArcadeError.notFound(decoded))
            return
        }
        do {
            let data = try Data(contentsOf: target)
            let response = URLResponse(
                url: url,
                mimeType: Self.mimeType(for: target.pathExtension),
                expectedContentLength: data.count,
                textEncodingName: "utf-8"
            )
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(data)
            urlSchemeTask.didFinish()
        } catch {
            urlSchemeTask.didFailWithError(error)
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html"
        case "js", "mjs": return "text/javascript"
        case "css": return "text/css"
        case "json": return "application/json"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "svg": return "image/svg+xml"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "mp3": return "audio/mpeg"
        case "ogg": return "audio/ogg"
        case "wav": return "audio/wav"
        default: return "application/octet-stream"
        }
    }
}

/// WKWebView 宿主：加载随包大厅，只暴露 arcade 消息通道。
final class WebHost {
    let webView: WKWebView
    private let promptBridge: PromptBridge

    init(router: BridgeRouter, sync: SyncBridge) {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        let webRoot = Bundle.main.url(forResource: "web", withExtension: nil)
            ?? Bundle.main.bundleURL.appendingPathComponent("web", isDirectory: true)
        configuration.setURLSchemeHandler(AssetSchemeHandler(root: webRoot), forURLScheme: AssetSchemeHandler.scheme)
        // 可写媒体：arcade-media://covers/<文件> 走沙箱自定义封面，arcade-media://remote-covers/<hash> 走扩展目录封面缓存。
        CoverStore.ensureDirectories()
        configuration.setURLSchemeHandler(
            MediaSchemeHandler(coversRoot: CoverStore.directory, remoteRoot: Paths.remoteCovers, catalog: sync.catalog),
            forURLScheme: MediaSchemeHandler.scheme
        )
        configuration.userContentController.addScriptMessageHandler(router, contentWorld: .page, name: "arcade")
        if let shim = Bundle.main.url(forResource: "NativeArcade", withExtension: "js"),
           let source = try? String(contentsOf: shim, encoding: .utf8) {
            configuration.userContentController.addUserScript(
                WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
        }

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = false
        let promptBridge = PromptBridge(sync: sync)
        webView.uiDelegate = promptBridge
        self.webView = webView
        self.promptBridge = promptBridge
        router.attach(webView: webView)
        sync.attach(webView: webView)
        webView.load(URLRequest(url: URL(string: "\(AssetSchemeHandler.scheme)://\(AssetSchemeHandler.host)/index.html")!))
    }
}
