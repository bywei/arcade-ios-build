import Foundation
import CryptoKit
import Security
import UIKit

/// 设备证明（ACDP1）：P-256 私钥只存本机 Keychain，服务端只保存 SPKI 公钥。
///
/// 与 Android `DeviceProof` / `DeviceProofText` 逐字一致：
/// - 请求签名文本 `ACDP1\n{METHOD}\n{PATH}\n{TIMESTAMP}\n{NONCE}\n{DEVICE_ID}`
/// - 注册声明文本 `ACDP-REG1\n{DEVICE_ID}\n{TIMESTAMP}\n{NONCE}`
/// - 签名算法 ECDSA P-256 + SHA-256，DER 编码后 Base64
/// - deviceId = SHA-256(SPKI) 十六进制
///
/// 服务端 `mode=enforce` 下，只要带了任意 `X-Arcade-*` 头就必须完整验签，而
/// `/app/arcade/cheats/tickets`、`/app/arcade/resources/*` 即使不带也强制要求，
/// 所以必须先注册成功再附头；注册失败时一律不附头，避免"半套头"被判无效。
final class DeviceProof {
    static let shared = DeviceProof()

    static let apiBase = "https://childhood.kugent.com/prod-api"
    /// 与 Android 3.2.4 的发布版号同一量级，需 ≥ 服务端 min-version-code（4199）。
    static let appVersion = 5199

    private let lock = NSLock()
    private let defaults = UserDefaults.standard
    private var cachedKey: P256.Signing.PrivateKey?
    private var identityLoaded = false
    private var cachedDeviceId = ""
    private var lastRegisterAttempt: TimeInterval = 0
    private var lastError = ""

    private static let service = "org.childhood.arcade.deviceproof"
    private static let account = "identity"

    struct Identity {
        let key: P256.Signing.PrivateKey
        let deviceId: String
        let publicBase64: String
    }

    // MARK: - 对外

    /// 供请求使用；未注册或未就绪时返回空表（宁可不带头走兼容，也不发半套头）。
    func headers(method: String, url: String) -> [String: String] {
        guard let path = Self.apiPath(url), path.hasPrefix("/app/arcade/") else { return [:] }
        let pair = identity()
        guard registeredDeviceId() == pair.deviceId else { return [:] }
        let stamp = String(Int64(Date().timeIntervalSince1970 * 1000))
        let nonce = Self.nonce()
        let text = Self.canonical(method: method, path: path, timestamp: stamp, nonce: nonce, deviceId: pair.deviceId)
        guard let data = text.data(using: .utf8),
              let signature = try? pair.key.signature(for: data) else { return [:] }
        return [
            "X-Arcade-Device": pair.deviceId,
            "X-Arcade-Timestamp": stamp,
            "X-Arcade-Nonce": nonce,
            "X-Arcade-Signature": signature.derRepresentation.base64EncodedString(),
            "X-Arcade-App": String(Self.appVersion)
        ]
    }

    /// 幂等登记公钥；60 秒内不重复请求。返回是否已登记成功。
    @discardableResult
    func ensureRegistered(force: Bool = false) -> Bool {
        let id = identity().deviceId
        if !force, registeredDeviceId() == id { return true }
        lock.lock()
        let now = Date().timeIntervalSince1970
        if !force, now - lastRegisterAttempt < 60 { lock.unlock(); return registeredDeviceId() == id }
        lastRegisterAttempt = now
        lock.unlock()

        let pair = identity()
        let stamp = String(Int64(now * 1000))
        let nonce = Self.nonce()
        let statement = Self.registration(deviceId: pair.deviceId, timestamp: stamp, nonce: nonce)
        guard let data = statement.data(using: .utf8),
              let signature = try? pair.key.signature(for: data) else {
            lastError = "签名失败"
            return false
        }
        let body: [String: Any] = [
            "deviceId": pair.deviceId,
            "publicKey": pair.publicBase64,
            "timestamp": stamp,
            "nonce": nonce,
            "signature": signature.derRepresentation.base64EncodedString(),
            "model": Self.modelName(),
            "sdk": ProcessInfo.processInfo.operatingSystemVersion.majorVersion,
            "appVersion": Self.appVersion
        ]
        guard let payload = try? JSONSerialization.data(withJSONObject: body),
              let address = URL(string: Self.apiBase + "/app/arcade/device/register") else {
            lastError = "登记请求无效"
            return false
        }
        var request = URLRequest(url: address)
        request.httpMethod = "POST"
        request.httpBody = payload
        request.timeoutInterval = 15
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue(String(Self.appVersion), forHTTPHeaderField: "X-Arcade-App")
        if let result = Self.send(request), result.status == 200,
           let object = (try? JSONSerialization.jsonObject(with: result.body)) as? [String: Any],
           (object["code"] as? NSNumber)?.intValue ?? 200 < 400,
           (object["deviceId"] as? String ?? "") == pair.deviceId {
            defaults.set(pair.deviceId, forKey: "deviceProofRegistered")
            return true
        }
        lastError = "登记未通过"
        return false
    }

    func statusJSON() -> [String: Any] {
        let pair = identity()
        return [
            "deviceId": pair.deviceId,
            "registered": registeredDeviceId() == pair.deviceId,
            "appVersion": Self.appVersion,
            "error": lastError
        ]
    }

    // MARK: - 身份

    func identity() -> Identity {
        lock.lock()
        defer { lock.unlock() }
        if identityLoaded, let key = cachedKey, !cachedDeviceId.isEmpty {
            return Identity(key: key, deviceId: cachedDeviceId, publicBase64: Self.base64(of: key.publicKey.derRepresentation))
        }
        let key: P256.Signing.PrivateKey
        if let raw = Self.readKeychain(), let restored = try? P256.Signing.PrivateKey(rawRepresentation: raw) {
            key = restored
        } else if let made = try? P256.Signing.PrivateKey() {
            key = made
            Self.writeKeychain(made.rawRepresentation)
        } else {
            // 极端情况（Keychain 与随机数都不可用）：用固定标量兜底，保证本次运行还能登记，不静默崩溃。
            key = try! P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 1, count: 32))
        }
        let der = key.publicKey.derRepresentation
        let digest = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
        cachedKey = key
        cachedDeviceId = digest
        identityLoaded = true
        return Identity(key: key, deviceId: digest, publicBase64: Self.base64(of: der))
    }

    private func registeredDeviceId() -> String {
        defaults.string(forKey: "deviceProofRegistered") ?? ""
    }

    // MARK: - 规范文本

    static func canonical(method: String, path: String, timestamp: String, nonce: String, deviceId: String) -> String {
        ["ACDP1", method.uppercased(), path, timestamp, nonce, deviceId].joined(separator: "\n")
    }

    static func registration(deviceId: String, timestamp: String, nonce: String) -> String {
        ["ACDP-REG1", deviceId, timestamp, nonce].joined(separator: "\n")
    }

    /// 把完整 URL 裁成 `/app/...?query`；不在 /prod-api 下时返回 nil（与 Android 一致）。
    static func apiPath(_ url: String) -> String? {
        guard let marker = url.range(of: "/prod-api/") else { return nil }
        var rest = String(url[marker.upperBound...])
        if let fragment = rest.firstIndex(of: "#") { rest = String(rest[rest.startIndex..<fragment]) }
        return "/" + rest
    }

    private static func nonce() -> String {
        var bytes = [UInt8](repeating: 0, count: 12)
        let status = bytes.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
        }
        if status != errSecSuccess {
            bytes = (0..<12).map { _ in UInt8.random(in: 0...255) }
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    private static func modelName() -> String {
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        return machine.isEmpty ? UIDevice.current.model : machine
    }

    private static func base64(of data: Data) -> String { data.base64EncodedString() }

    // MARK: - Keychain

    private static func keychainQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    private static func readKeychain() -> Data? {
        var query = keychainQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    private static func writeKeychain(_ data: Data) {
        SecItemDelete(keychainQuery() as CFDictionary)
        var query = keychainQuery()
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(query as CFDictionary, nil)
    }

    // MARK: - 同步 HTTP

    struct Response {
        let status: Int
        let body: Data
    }

    static func send(_ request: URLRequest) -> Response? {
        let semaphore = DispatchSemaphore(value: 0)
        var result: Response?
        let task = URLSession.shared.dataTask(with: request) { data, response, _ in
            if let http = response as? HTTPURLResponse {
                result = Response(status: http.statusCode, body: data ?? Data())
            }
            semaphore.signal()
        }
        task.resume()
        _ = semaphore.wait(timeout: .now() + 30)
        return result
    }
}
