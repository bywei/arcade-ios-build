import WebKit

/// 可写媒体通道：同一个 `arcade-media` scheme 下按 host 分流。
/// - `arcade-media://covers/<文件>`：自定义封面（沙箱 CustomCovers）
/// - `arcade-media://remote-covers/<hash>`：扩展目录封面，未缓存时按需下载并落盘
final class MediaSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "arcade-media"

    private let local: AssetSchemeHandler
    private let remoteRoot: URL
    private weak var catalog: RemoteCatalogService?
    private let session: URLSession
    private var tasks: [ObjectIdentifier: WKURLSchemeTask] = [:]
    private var downloads: [ObjectIdentifier: URLSessionDataTask] = [:]
    private let lock = NSLock()

    init(coversRoot: URL, remoteRoot: URL, catalog: RemoteCatalogService?) {
        self.local = AssetSchemeHandler(root: coversRoot)
        self.remoteRoot = remoteRoot
        self.catalog = catalog
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 30
        self.session = URLSession(configuration: config)
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(ArcadeError.notFound("媒体"))
            return
        }
        switch url.host {
        case "covers":
            local.webView(webView, start: urlSchemeTask)
        case "remote-covers":
            serveRemote(url, task: urlSchemeTask)
        default:
            urlSchemeTask.didFailWithError(ArcadeError.notFound("媒体"))
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask as AnyObject)
        lock.lock()
        tasks.removeValue(forKey: key)
        let task = downloads.removeValue(forKey: key)
        lock.unlock()
        task?.cancel()
    }

    // MARK: - 远程封面

    private func serveRemote(_ url: URL, task: WKURLSchemeTask) {
        let name = url.path.hasPrefix("/") ? String(url.path.dropFirst()) : url.path
        let decoded = name.removingPercentEncoding ?? name
        guard decoded.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            task.didFailWithError(ArcadeError.invalid("封面标识无效"))
            return
        }
        let large = (url.query ?? "").contains("large=1")
        let file = remoteRoot.appendingPathComponent(large ? "\(decoded)-large.jpg" : "\(decoded).jpg")

        if let data = try? Data(contentsOf: file), !data.isEmpty {
            finish(task, url: url, data: data, mime: Self.mime(of: data))
            return
        }

        guard let address = catalog?.coverURL(hash: decoded, large: large), let remote = URL(string: address),
              remote.scheme == "https" else {
            task.didFailWithError(ArcadeError.notFound("封面"))
            return
        }

        let key = ObjectIdentifier(task as AnyObject)
        lock.lock()
        tasks[key] = task
        lock.unlock()

        let download = session.dataTask(with: remote) { [weak self] data, response, error in
            guard let self else { return }
            self.lock.lock()
            let alive = self.tasks.removeValue(forKey: key) != nil
            self.downloads.removeValue(forKey: key)
            self.lock.unlock()
            guard alive else { return }
            guard let data, !data.isEmpty, (response as? HTTPURLResponse)?.statusCode == 200 else {
                task.didFailWithError(error ?? ArcadeError.notFound("封面"))
                return
            }
            try? FileManager.default.createDirectory(at: self.remoteRoot, withIntermediateDirectories: true)
            try? data.write(to: file, options: .atomic)
            self.finish(task, url: url, data: data, mime: Self.mime(of: data))
        }
        lock.lock()
        downloads[key] = download
        lock.unlock()
        download.resume()
    }

    private static func mime(of data: Data) -> String {
        if data.count >= 8, data[0] == 0x89, data[1] == 0x50 { return "image/png" }
        if data.count >= 3, data[0] == 0xFF, data[1] == 0xD8 { return "image/jpeg" }
        if data.count >= 12, data[0] == 0x52, data[1] == 0x49, data[8] == 0x57 { return "image/webp" }
        if data.count >= 6, data[0] == 0x47, data[1] == 0x49 { return "image/gif" }
        return "image/jpeg"
    }

    private func finish(_ task: WKURLSchemeTask, url: URL, data: Data, mime: String) {
        let response = URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: nil)
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }
}
