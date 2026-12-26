import Foundation

/// SRTP 会话。发送与接收方向各持一个（libSRTP 的 ssrc_any_outbound / ssrc_any_inbound）。
/// 密钥是信令下发的 30 字节（16 字节 key + 14 字节 salt），与安卓端 libSRTP 完全同源。
final class SrtpContext {
    private var handle: UnsafeMutableRawPointer?

    static var available: Bool { arcade_srtp_ready() != 0 }

    init(masterKey: Data, inbound: Bool) throws {
        guard masterKey.count == 30 else { throw StreamFailure(message: "串流媒体密钥无效") }
        var pointer: UnsafeMutableRawPointer?
        let status = masterKey.withUnsafeBytes { raw -> Int32 in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return -1 }
            return arcade_srtp_open(&pointer, base, inbound ? 1 : 0)
        }
        guard status == 0, let pointer else {
            throw StreamFailure(message: status == -3 ? "当前构建缺少媒体加密库" : "无法创建串流加密会话")
        }
        handle = pointer
    }

    /// 就地把 RTP/RTCP 包加密并追加认证标签。
    func protect(_ packet: [UInt8], rtcp: Bool) -> [UInt8]? {
        guard let handle, !packet.isEmpty else { return nil }
        var buffer = packet
        buffer.append(contentsOf: [UInt8](repeating: 0, count: 64))
        let size = buffer.withUnsafeMutableBytes { raw -> Int32 in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return -1 }
            return arcade_srtp_protect(handle, base, Int32(packet.count), rtcp ? 1 : 0)
        }
        guard size > 0 else { return nil }
        return Array(buffer[0..<Int(size)])
    }

    func unprotect(_ packet: [UInt8], rtcp: Bool) -> [UInt8]? {
        guard let handle, !packet.isEmpty else { return nil }
        var buffer = packet
        let size = buffer.withUnsafeMutableBytes { raw -> Int32 in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return -1 }
            return arcade_srtp_unprotect(handle, base, Int32(packet.count), rtcp ? 1 : 0)
        }
        guard size > 0 else { return nil }
        return Array(buffer[0..<Int(size)])
    }

    deinit {
        if let handle { arcade_srtp_close(handle) }
        handle = nil
    }
}
