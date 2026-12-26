import Foundation
import CryptoKit
import Security

/// 与电视之间的加密控制通道：自签 TLS + 证书指纹固定 + WebSocket 文本帧（≤2048 字节 JSON）。
/// 指纹不在配对地址里就拒绝连接——避免把按键与存档交给同网段的冒充设备。
final class StreamWire: NSObject {
    let invitation: StreamInvitation
    private let operations: OperationQueue
    private let loopQueue = DispatchQueue(label: "org.childhood.arcade.psp-wire-loop")
    private let stateLock = NSLock()
    private var closed = false

    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 12
        config.waitsForConnectivity = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config, delegate: self, delegateQueue: operations)
    }()

    private lazy var task: URLSessionWebSocketTask = {
        guard let url = invitation.webSocketURL else {
            return URLSession.shared.webSocketTask(with: URL(string: "wss://127.0.0.1/psp/0")!)
        }
        return session.webSocketTask(with: url)
    }()

    var onMessage: (([String: Any]) -> Void)?
    var onOpen: (() -> Void)?
    var onClosed: ((String?) -> Void)?

    init(invitation: StreamInvitation) throws {
        guard invitation.webSocketURL != nil else { throw StreamFailure(message: "配对地址无法连接") }
        self.invitation = invitation
        let operations = OperationQueue()
        operations.maxConcurrentOperationCount = 1
        operations.name = "psp-wire-delegate"
        self.operations = operations
        super.init()
    }

    func connect() {
        task.resume()
        loopQueue.async { [weak self] in self?.loop() }
    }

    func send(_ message: [String: Any]) throws {
        stateLock.lock()
        let gone = closed
        stateLock.unlock()
        guard !gone else { throw StreamFailure(message: "已与电视断开") }
        let data = try JSONSerialization.data(withJSONObject: message)
        guard data.count <= 2048 else { throw StreamFailure(message: "控制消息过长") }
        let semaphore = DispatchSemaphore(value: 0)
        var failure: Error?
        task.send(.string(String(decoding: data, as: UTF8.self))) { error in
            failure = error
            semaphore.signal()
        }
        semaphore.wait()
        if let failure { throw StreamFailure(message: failure.localizedDescription) }
    }

    func close(reason: String? = nil) {
        stateLock.lock()
        if closed {
            stateLock.unlock()
            return
        }
        closed = true
        stateLock.unlock()
        task.cancel(with: .goingAway, reason: nil)
        session.invalidateAndCancel()
        if let reason { onClosed?(reason) }
    }

    private func loop() {
        while true {
            stateLock.lock()
            let gone = closed
            stateLock.unlock()
            if gone { return }
            let semaphore = DispatchSemaphore(value: 0)
            task.receive { [weak self] result in
                defer { semaphore.signal() }
                guard let self else { return }
                switch result {
                case .success(let message):
                    guard case .string(let text) = message,
                          let data = text.data(using: .utf8),
                          let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
                    self.onMessage?(object)
                case .failure(let error):
                    self.close(reason: error.localizedDescription)
                }
            }
            semaphore.wait()
        }
    }
}

extension StreamWire: URLSessionWebSocketDelegate {
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didOpenWithProtocol proto: String?) {
        onOpen?()
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        close(reason: "电视已结束投屏")
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              chain.count == 1,
              let certificate = chain.first else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        let der = SecCertificateCopyData(certificate) as Data
        let digest = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
        if digest == invitation.pin {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }
}
