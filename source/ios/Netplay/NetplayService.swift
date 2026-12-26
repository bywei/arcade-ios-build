import Foundation
import zlib

/// 联机 HTTP 侧：票据、房间列表、快照上传下载。域名与鉴权方式与客户端其它请求保持一致。
enum NetplayService {
    static let defaultBase = "https://childhood.kugent.com/prod-api"
    private static let loginKey = "netplay-login:v1"
    private static let loginTTL: Double = 90 * 24 * 60 * 60 * 1000

    struct Credentials {
        let base: String
        let token: String
    }

    struct Failure: Error {
        let message: String
        /// 服务端错误码，便于按码分支处理（如 MEMBERSHIP_REQUIRED）。
        let code: String
    }

    // MARK: - 登录态

    /// 与页面共用同一份登录记录：大厅登录成功后原生可直接用这份 token 换票。
    static func credentials() -> Credentials? {
        let url = Paths.library.appendingPathComponent("store", isDirectory: true)
            .appendingPathComponent(loginKey).appendingPathExtension("json")
        guard let data = try? Data(contentsOf: url),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let token = object["token"] as? String, !token.isEmpty else { return nil }
        if let time = (object["time"] as? NSNumber)?.doubleValue, Date().timeIntervalSince1970 * 1000 - time > loginTTL {
            return nil
        }
        let base = normalizeBase(object["base"] as? String)
        return Credentials(base: base, token: token)
    }

    static func normalizeBase(_ value: String?) -> String {
        var text = (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        guard text.hasPrefix("https://") || text.hasPrefix("http://127.0.0.1") || text.hasPrefix("http://localhost") else {
            return defaultBase
        }
        return text
    }

    // MARK: - 房间

    static func ticket(_ credentials: Credentials, roomId: String?) throws -> [String: Any] {
        let body = try JSONSerialization.data(withJSONObject: ["roomId": roomId ?? ""])
        let value = try call(credentials, path: "/app/arcade/netplay/tickets", method: "POST", body: body, contentType: "application/json")
        guard let object = value as? [String: Any] else {
            throw Failure(message: "票据返回格式不正确", code: "TICKET_MALFORMED")
        }
        return object
    }

    static func rooms(_ credentials: Credentials) throws -> [[String: Any]] {
        let value = try call(credentials, path: "/app/arcade/netplay/rooms", method: "GET")
        if let list = value as? [[String: Any]] { return list }
        if let object = value as? [String: Any], let list = object["data"] as? [[String: Any]] { return list }
        return []
    }

    static func uploadSnapshot(_ credentials: Credentials, room: String, epoch: Int64, frame: Int64, gzip data: Data) throws -> [String: Any] {
        let path = "/app/arcade/netplay/rooms/\(room)/snapshots?epoch=\(epoch)&frame=\(frame)"
        let value = try call(credentials, path: path, method: "POST", body: data, contentType: "application/gzip", timeout: 120)
        return (value as? [String: Any]) ?? [:]
    }

    static func downloadSnapshot(_ credentials: Credentials, room: String, id: String) throws -> Data {
        let path = "/app/arcade/netplay/rooms/\(room)/snapshots/\(id)"
        return try callData(credentials, path: path, method: "GET", timeout: 120)
    }

    // MARK: - HTTP

    private static func call(_ credentials: Credentials, path: String, method: String, body: Data? = nil,
                             contentType: String? = nil, timeout: Double = 30) throws -> Any {
        let data = try callData(credentials, path: path, method: method, body: body, contentType: contentType, timeout: timeout)
        if data.isEmpty { return [:] }
        return (try? JSONSerialization.jsonObject(with: data)) ?? [:]
    }

    private static func callData(_ credentials: Credentials, path: String, method: String, body: Data? = nil,
                                 contentType: String? = nil, timeout: Double = 30) throws -> Data {
        guard let url = URL(string: credentials.base + path) else {
            throw Failure(message: "服务器地址无效", code: "INVALID_BASE")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.setValue("childhood-arcade-ios", forHTTPHeaderField: "User-Agent")
        request.setValue("Bearer \(credentials.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let contentType { request.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        request.httpBody = body

        let semaphore = DispatchSemaphore(value: 0)
        var status = 0
        var payload = Data()
        var transport: Error?
        let task = URLSession.shared.dataTask(with: request) { data, response, error in
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
            payload = data ?? Data()
            transport = error
            semaphore.signal()
        }
        task.resume()
        if semaphore.wait(timeout: .now() + timeout + 5) == .timedOut {
            task.cancel()
            throw Failure(message: "请求超时，请检查网络后重试", code: "TIMEOUT")
        }
        if let transport {
            throw Failure(message: "无法连接服务器：\(transport.localizedDescription)", code: "NETWORK")
        }
        if status == 401 || status == 403 {
            throw Failure(message: "登录已过期，请回到大厅重新登录", code: "AUTH_REQUIRED")
        }
        guard (200..<300).contains(status) else {
            var code = ""
            var message = "服务器返回 \(status)"
            if let object = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] {
                code = (object["error"] as? String) ?? (object["errorCode"] as? String) ?? ""
                message = (object["error"] as? String) ?? (object["msg"] as? String) ?? message
            }
            throw Failure(message: friendly(code.isEmpty ? message : code), code: code)
        }
        return payload
    }

    /// 服务端错误码到用户可读说明，措辞与页面保持一致。
    static func friendly(_ value: String) -> String {
        let messages: [String: String] = [
            "COMPATIBILITY_MISMATCH": "双方的游戏、模拟器核心或设置不同，请统一后重试",
            "MEMBERSHIP_REQUIRED": "房主权益未开通或已到期，请在会员页面查看",
            "PLAYERS_NOT_READY": "请等待两位玩家都准备完成",
            "ROOM_FULL": "房间座位已满，可以选择观战",
            "ROOM_NOT_FOUND": "房间已结束或暂时不可达，请刷新房间列表",
            "ALREADY_IN_ROOM": "当前账号已在其他房间中，请先离开",
            "ALREADY_IN_ANOTHER_ROOM": "账号仍在其他节点的房间中，稍后再试",
            "SPECTATOR_READ_ONLY": "观战者不能控制游戏",
            "HOST_ONLY": "这个操作需要由房主完成",
            "SNAPSHOT_QUOTA": "服务器暂存空间不足，请稍后重试",
            "SNAPSHOT_BUSY": "服务器正在处理其他联机进度，请稍后重试",
            "SNAPSHOT_TOO_LARGE": "联机进度超过服务器上限",
            "SNAPSHOT_NOT_VERIFIED": "联机进度校验未通过，请重新开始",
            "SNAPSHOT_EXPIRED": "联机进度已过期，请让房主重新开始",
            "PLAYER_DISCONNECTED": "请等待掉线成员重新连接",
            "ROOM_LIMIT": "服务器房间已满，请稍后再试",
            "INVALID_CONNECTION": "联机票据无效，请重新进入房间"
        ]
        if let text = messages[value] { return text }
        if value.range(of: "^class |Exception|java\\.", options: .regularExpression) != nil {
            return "服务器处理请求时出错，请稍后重试"
        }
        return value
    }

    // MARK: - gzip

    /// 与服务端 `NetplaySnapshots` 一致：快照为正体 gzip 流。
    static func gzip(_ data: Data) throws -> Data {
        var stream = z_stream()
        guard deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 16 + MAX_WBITS, 8,
                            Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw Failure(message: "联机进度压缩初始化失败", code: "GZIP")
        }
        defer { deflateEnd(&stream) }
        var output = Data()
        let chunk = 1 << 16
        var buffer = [UInt8](repeating: 0, count: chunk)
        var status: Int32 = Z_OK
        try data.withUnsafeBytes { raw in
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: raw.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = uInt(raw.count)
            repeat {
                status = buffer.withUnsafeMutableBytes { out -> Int32 in
                    stream.next_out = out.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(chunk)
                    return zlib.deflate(&stream, Z_FINISH)
                }
                guard status == Z_OK || status == Z_STREAM_END else {
                    throw Failure(message: "联机进度压缩失败", code: "GZIP")
                }
                let produced = chunk - Int(stream.avail_out)
                if produced > 0 { output.append(contentsOf: buffer[0..<produced]) }
                if output.count > 8 * 1024 * 1024 {
                    throw Failure(message: "联机进度压缩后过大", code: "SNAPSHOT_TOO_LARGE")
                }
                if status == Z_STREAM_END { break }
            } while true
        }
        return output
    }

    static func gunzip(_ data: Data, limit: Int) throws -> Data {
        guard !data.isEmpty else { throw Failure(message: "联机进度为空", code: "SNAPSHOT_EMPTY") }
        var stream = z_stream()
        guard inflateInit2_(&stream, 16 + MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw Failure(message: "联机进度解压初始化失败", code: "GZIP")
        }
        defer { inflateEnd(&stream) }
        var output = Data()
        let chunk = 1 << 18
        var buffer = [UInt8](repeating: 0, count: chunk)
        var status: Int32 = Z_OK
        try data.withUnsafeBytes { raw in
            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: raw.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = uInt(raw.count)
            while true {
                status = buffer.withUnsafeMutableBytes { out -> Int32 in
                    stream.next_out = out.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(chunk)
                    return zlib.inflate(&stream, Z_NO_FLUSH)
                }
                if status != Z_OK && status != Z_STREAM_END {
                    throw Failure(message: "联机进度解压失败", code: "SNAPSHOT_INVALID")
                }
                let produced = chunk - Int(stream.avail_out)
                if produced > 0 {
                    output.append(contentsOf: buffer[0..<produced])
                    if output.count > limit { throw Failure(message: "联机进度解压后过大", code: "SNAPSHOT_TOO_LARGE") }
                }
                if status == Z_STREAM_END { break }
                if produced == 0 && stream.avail_in == 0 { break }
            }
        }
        guard status == Z_STREAM_END else { throw Failure(message: "联机进度解压未完成", code: "SNAPSHOT_INVALID") }
        return output
    }
}
