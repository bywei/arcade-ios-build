import Foundation
import Darwin

/// RTP/RTCP 发送端，对齐安卓 `PspRtp`：
/// 96 = H.264（FU-A 分片，单包负载 ≤1180），97 = AAC-hbr，视频时钟 90 kHz，音频时钟 = 采样率。
/// 所有媒体包都经 SRTP 保护后才落到 UDP；RTCP 同样是 SRTP 包（SRTCP）。
final class RtpSender {
    static let videoPayload: UInt8 = 96
    static let audioPayload: UInt8 = 97
    static let payloadLimit = 1180

    private final class Track {
        let payload: UInt8
        let clock: Int
        let ssrc: UInt32
        var sequence: UInt16
        let base: UInt32
        var packets: UInt32 = 0
        var octets: UInt32 = 0
        var lastSenderReport: Int = .min

        init(payload: UInt8, clock: Int) {
            self.payload = payload
            self.clock = clock
            self.ssrc = UInt32.random(in: 1...UInt32.max)
            self.sequence = UInt16.random(in: 0...UInt16.max)
            self.base = UInt32.random(in: 0...UInt32.max)
        }

        func ticks(_ micros: Int) -> UInt32 {
            base &+ UInt32(truncatingIfNeeded: (micros * clock) / 1_000_000)
        }
    }

    private let socketFD: Int32
    private let peer: sockaddr_in
    private let outbound: SrtpContext
    private let inbound: SrtpContext
    private let video = Track(payload: RtpSender.videoPayload, clock: 90_000)
    private var audio: Track
    private let lock = NSLock()
    private var listening = false

    /// 收到 PLI 或检测到丢包时回调，由会话转给编码器强制 IDR。
    var onKeyFrameRequest: (() -> Void)?

    let localPort: UInt16

    init(invitation: StreamInvitation, outboundKey: Data, inboundKey: Data, sampleRate: Int) throws {
        guard SrtpContext.available else { throw StreamFailure(message: "当前构建缺少媒体加密库") }
        outbound = try SrtpContext(masterKey: outboundKey, inbound: false)
        inbound = try SrtpContext(masterKey: inboundKey, inbound: true)
        audio = Track(payload: RtpSender.audioPayload, clock: sampleRate)

        var fd: Int32 = -1
        var bound = sockaddr_in()
        fd = socket(AF_INET, SOCK_DGRAM, 0)
        guard fd >= 0 else { throw StreamFailure(message: "无法创建串流数据通道") }
        bound.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        bound.sin_family = sa_family_t(AF_INET)
        bound.sin_port = 0
        bound.sin_addr.s_addr = INADDR_ANY
        let result = withUnsafePointer(to: &bound) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard result == 0 else {
            close(fd)
            throw StreamFailure(message: "无法创建串流数据通道")
        }
        var local = sockaddr_in()
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &local) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &size) }
        }
        socketFD = fd
        localPort = UInt16(bigEndian: local.sin_port)

        var target = sockaddr_in()
        target.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        target.sin_family = sa_family_t(AF_INET)
        target.sin_port = UInt16(invitation.port).bigEndian
        guard inet_pton(AF_INET, invitation.address, &target.sin_addr) == 1 else {
            close(fd)
            throw StreamFailure(message: "电视地址无效")
        }
        peer = target
    }

    deinit { close(socketFD) }

    // MARK: - 媒体

    func sendVideo(_ nals: [Data], timeUs: Int) throws {
        lock.lock()
        defer { lock.unlock() }
        for (index, nal) in nals.enumerated() {
            guard !nal.isEmpty else { continue }
            let last = index == nals.count - 1
            let bytes = [UInt8](nal)
            if bytes.count <= RtpSender.payloadLimit {
                try emit(video, payload: bytes, timeUs: timeUs, marker: last)
                continue
            }
            let type = bytes[0] & 0x1F
            var start = 1
            while start < bytes.count {
                let size = min(RtpSender.payloadLimit - 2, bytes.count - start)
                let end = start + size == bytes.count
                var fragment = [UInt8](repeating: 0, count: size + 2)
                fragment[0] = (bytes[0] & 0xE0) | 28
                fragment[1] = type | (start == 1 ? 0x80 : 0) | (end ? 0x40 : 0)
                fragment.replaceSubrange(2..<(size + 2), with: bytes[start..<(start + size)])
                try emit(video, payload: fragment, timeUs: timeUs, marker: last && end)
                start += size
            }
        }
    }

    func sendAudio(_ unit: Data, timeUs: Int) throws {
        guard !unit.isEmpty, unit.count + 4 <= RtpSender.payloadLimit else { return }
        lock.lock()
        defer { lock.unlock() }
        var payload: [UInt8] = [0, 16]
        let size = UInt16(truncatingIfNeeded: unit.count << 3)
        payload.append(UInt8(size >> 8))
        payload.append(UInt8(size & 0xFF))
        payload.append(contentsOf: unit)
        try emit(audio, payload: payload, timeUs: timeUs, marker: true)
    }

    private func emit(_ track: Track, payload: [UInt8], timeUs: Int, marker: Bool) throws {
        if track.lastSenderReport == .min || timeUs - track.lastSenderReport >= 500_000 {
            try sendSenderReport(track, timeUs: timeUs)
            track.lastSenderReport = timeUs
        }
        var packet = [UInt8](repeating: 0, count: 12 + payload.count)
        packet[0] = 0x80
        packet[1] = track.payload | (marker ? 0x80 : 0)
        packet[2] = UInt8(track.sequence >> 8)
        packet[3] = UInt8(track.sequence & 0xFF)
        track.sequence = track.sequence &+ 1
        let ticks = track.ticks(timeUs)
        packet[4] = UInt8((ticks >> 24) & 0xFF)
        packet[5] = UInt8((ticks >> 16) & 0xFF)
        packet[6] = UInt8((ticks >> 8) & 0xFF)
        packet[7] = UInt8(ticks & 0xFF)
        packet[8] = UInt8((track.ssrc >> 24) & 0xFF)
        packet[9] = UInt8((track.ssrc >> 16) & 0xFF)
        packet[10] = UInt8((track.ssrc >> 8) & 0xFF)
        packet[11] = UInt8(track.ssrc & 0xFF)
        packet.replaceSubrange(12..<(12 + payload.count), with: payload)
        try transmit(packet, rtcp: false)
        track.packets &+= 1
        track.octets &+= UInt32(payload.count)
    }

    private func sendSenderReport(_ track: Track, timeUs: Int) throws {
        let now = Date().timeIntervalSince1970
        let seconds = UInt32(now + 2_208_988_800)
        let fraction = UInt32(truncatingIfNeeded: UInt64((now - floor(now)) * 4_294_967_296))
        var report: [UInt8] = [0x80, 200, 0, 6]
        report.append(contentsOf: be32(track.ssrc))
        report.append(contentsOf: be32(seconds))
        report.append(contentsOf: be32(fraction))
        report.append(contentsOf: be32(track.ticks(timeUs)))
        report.append(contentsOf: be32(track.packets))
        report.append(contentsOf: be32(track.octets))
        try transmit(report, rtcp: true)
    }

    // MARK: - 接收

    /// 监听电视回传的 RTCP：PLI 立刻要关键帧，RR 里的丢包也按丢帧处理。
    func startListening() {
        lock.lock()
        if listening {
            lock.unlock()
            return
        }
        listening = true
        lock.unlock()
        Thread.detachNewThread { [weak self] in self?.receiveLoop() }
    }

    private func receiveLoop() {
        var buffer = [UInt8](repeating: 0, count: 1500)
        while true {
            var source = sockaddr_in()
            var length = socklen_t(MemoryLayout<sockaddr_in>.size)
            let read = buffer.withUnsafeMutableBytes { raw -> Int in
                guard let base = raw.baseAddress else { return -1 }
                return withUnsafeMutablePointer(to: &source) { pointer in
                    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        recvfrom(socketFD, base, 1500, 0, $0, &length)
                    }
                }
            }
            if read <= 0 { continue }
            let packet = Array(buffer[0..<read])
            guard packet.count >= 8 else { continue }
            let kind = packet[1]
            let isRtcp = kind >= 192 && kind <= 223
            guard let plain = inbound.unprotect(packet, rtcp: isRtcp), plain.count >= 8 else { continue }
            if isRtcp, plain[1] == 206, plain.count >= 12, (plain[0] & 0x1F) == 1 {
                onKeyFrameRequest?()
            } else if isRtcp, plain[1] == 201 {
                // 接收报告里的累计丢包非零说明电视端缺帧，补一个关键帧最省事。
                if plain.count >= 32, let lost = RtcpReader.int24(plain, offset: 13), lost > 0 {
                    onKeyFrameRequest?()
                }
            }
        }
    }

    private func transmit(_ packet: [UInt8], rtcp: Bool) throws {
        guard let protected = outbound.protect(packet, rtcp: rtcp) else {
            throw StreamFailure(message: "无法保护串流媒体包")
        }
        var target = peer
        let sent = protected.withUnsafeBytes { raw -> Int in
            guard let base = raw.baseAddress else { return -1 }
            return withUnsafePointer(to: &target) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    sendto(socketFD, base, protected.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
        }
        if sent < 0 { throw StreamFailure(message: "串流数据发送失败") }
    }

    private func be32(_ value: UInt32) -> [UInt8] {
        [UInt8((value >> 24) & 0xFF), UInt8((value >> 16) & 0xFF), UInt8((value >> 8) & 0xFF), UInt8(value & 0xFF)]
    }
}

enum RtcpReader {
    static func int24(_ bytes: [UInt8], offset: Int) -> Int? {
        guard offset + 2 < bytes.count else { return nil }
        let raw = Int(bytes[offset]) << 16 | Int(bytes[offset + 1]) << 8 | Int(bytes[offset + 2])
        return (raw & 0x800000) != 0 ? raw - 0x1000000 : raw
    }
}
