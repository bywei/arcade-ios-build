import Foundation
import AudioToolbox

/// AAC-LC 编码（AudioToolbox），参数对齐安卓端：44100 Hz / 立体声 / 128 kbps。
/// 每个 AAC 帧（1024 采样）一个 AU，交给 RTP 按 AAC-hbr 打包。
final class AacEncoder {
    private var converter: AudioConverterRef?
    private let sampleRate: Int
    private var remainder: [Int16] = []
    private var nextUs: Int?
    private let lock = NSLock()

    var onUnit: ((Data, Int) -> Void)?
    var onFailure: ((String) -> Void)?

    init(sampleRate: Int, bitrate: Int = 128_000) throws {
        self.sampleRate = sampleRate
        var input = AudioStreamBasicDescription(
            mSampleRate: Float64(sampleRate),
            mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
            mBytesPerPacket: 4,
            mFramesPerPacket: 1,
            mBytesPerFrame: 4,
            mChannelsPerFrame: 2,
            mBitsPerChannel: 16,
            mReserved: 0
        )
        var output = AudioStreamBasicDescription(
            mSampleRate: Float64(sampleRate),
            mFormatID: kAudioFormatMPEG4AAC,
            mFormatFlags: 0,
            mBytesPerPacket: 0,
            mFramesPerPacket: 1024,
            mBytesPerFrame: 0,
            mChannelsPerFrame: 2,
            mBitsPerChannel: 0,
            mReserved: 0
        )
        var ref: AudioConverterRef?
        guard AudioConverterNew(&input, &output, &ref) == noErr, let ref else {
            throw StreamFailure(message: "无法创建声音编码器")
        }
        var rate = UInt32(bitrate)
        AudioConverterSetProperty(ref, kAudioConverterEncodeBitRate,
                                  UInt32(MemoryLayout<UInt32>.size), &rate)
        converter = ref
    }

    /// 送入一批 PCM（16 位有符号、双声道交织）。
    func feed(_ samples: [Int16], timeUs: Int) {
        guard !samples.isEmpty else { return }
        lock.lock()
        defer { lock.unlock() }
        remainder.append(contentsOf: samples)
        let frameCount = remainder.count / 2
        guard frameCount >= 1024 else { return }
        let usable = frameCount / 1024 * 1024
        let chunk = Array(remainder[0..<(usable * 2)])
        remainder.removeFirst(usable * 2)

        if nextUs == nil || abs(timeUs - (nextUs ?? timeUs)) > 120_000 {
            nextUs = timeUs
        }
        encode(chunk, frames: usable)
    }

    private func encode(_ samples: [Int16], frames: Int) {
        guard let converter else { return }
        let box = FeedBox(samples)
        var produced = 0
        while produced < frames {
            var packets: UInt32 = 1
            var output = [UInt8](repeating: 0, count: 4096)
            var description = AudioStreamPacketDescription()
            let status: OSStatus = output.withUnsafeMutableBytes { raw -> OSStatus in
                var list = AudioBufferList(
                    mNumberBuffers: 1,
                    mBuffers: AudioBuffer(mNumberChannels: 2, mDataByteSize: 4096, mData: raw.baseAddress)
                )
                return withUnsafeMutablePointer(to: &description) { desc in
                    AudioConverterFillComplexBuffer(
                        converter, aacInputProc, Unmanaged.passUnretained(box).toOpaque(),
                        &packets, &list, desc
                    )
                }
            }
            if description.mDataByteSize > 0 {
                // 单包时 AudioToolbox 回填 description；无需额外处理
            }
            guard status == noErr, packets > 0 else { break }
            let size = Int(description.mDataByteSize)
            guard size > 0, size <= output.count else { break }
            let unit = Data(output[0..<size])
            let stamp = nextUs ?? 0
            onUnit?(unit, stamp)
            produced += Int(packets) * 1024
            nextUs = stamp + Int(packets) * 1024 * 1_000_000 / sampleRate
        }
    }

    deinit {
        if let converter { AudioConverterDispose(converter) }
        converter = nil
    }
}

/// FillComplexBuffer 的输入源：回调是 C 函数指针，需要一块不受 Swift 容器生命周期影响的缓冲。
private final class FeedBox {
    let samples: UnsafeMutablePointer<Int16>
    let count: Int
    var offset = 0

    init(_ data: [Int16]) {
        count = data.count
        samples = UnsafeMutablePointer<Int16>.allocate(capacity: max(1, count))
        data.withUnsafeBufferPointer { buffer in
            if let base = buffer.baseAddress {
                samples.update(from: base, count: count)
            }
        }
    }

    deinit { samples.deallocate() }
}

private func aacInputProc(
    _ converter: AudioConverterRef,
    _ ioNumberDataPackets: UnsafeMutablePointer<UInt32>,
    _ ioData: UnsafeMutablePointer<AudioBufferList>,
    _ outDataPacketDescription: UnsafeMutablePointer<UnsafeMutablePointer<AudioStreamPacketDescription>?>?,
    _ inUserData: UnsafeMutableRawPointer?
) -> OSStatus {
    guard let inUserData else {
        ioNumberDataPackets.pointee = 0
        return noErr
    }
    let box = Unmanaged<FeedBox>.fromOpaque(inUserData).takeUnretainedValue()
    let remaining = (box.count - box.offset) / 2
    if remaining <= 0 {
        ioNumberDataPackets.pointee = 0
        return noErr
    }
    let frames = min(Int(ioNumberDataPackets.pointee), remaining)
    ioData.pointee.mNumberBuffers = 1
    ioData.pointee.mBuffers.mNumberChannels = 2
    ioData.pointee.mBuffers.mDataByteSize = UInt32(frames * 4)
    ioData.pointee.mBuffers.mData = UnsafeMutableRawPointer(box.samples.advanced(by: box.offset))
    box.offset += frames * 2
    ioNumberDataPackets.pointee = UInt32(frames)
    return noErr
}
