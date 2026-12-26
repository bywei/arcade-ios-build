import Foundation
import VideoToolbox
import CoreMedia
import CoreVideo

/// H.264 硬编码（VideoToolbox），参数对齐安卓 MediaCodec：
/// Baseline、30 fps、1 秒一个关键帧、码率由电视协商。
/// 输出是 Annex-B 前不含起始码的纯 NAL 数组（AVCC 长度前缀已拆掉），直接交给 RTP 分片。
final class H264Encoder {
    private var session: VTCompressionSession?
    private let fps: Int
    private var parameterSets: [Data] = []
    private let lock = NSLock()
    private var pendingKeyFrame = true

    /// NAL 数组 + 采集时间（微秒，会话内相对时间）。
    var onNALs: (([Data], Int) -> Void)?
    var onFailure: ((String) -> Void)?

    init(width: Int, height: Int, bitrate: Int, fps: Int = 30) throws {
        self.fps = fps
        var session: VTCompressionSession?
        let status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            width: Int32(width),
            height: Int32(height),
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: nil,
            imageBufferAttributes: nil,
            compressedDataAllocator: nil,
            outputCallback: nil,
            refcon: nil,
            compressionSessionOut: &session
        )
        guard status == noErr, let session else { throw StreamFailure(message: "无法创建视频编码器") }
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ProfileLevel,
                             value: kVTProfileLevel_H264_Baseline_AutoLevel)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameInterval,
                             value: NSNumber(value: fps))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate,
                             value: NSNumber(value: bitrate))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ExpectedFrameRate,
                             value: NSNumber(value: fps))
        VTCompressionSessionPrepareToEncodeFrames(session)
        self.session = session
    }

    func requestKeyFrame() {
        lock.lock()
        pendingKeyFrame = true
        lock.unlock()
    }

    func encode(_ buffer: CVPixelBuffer, timeUs: Int) {
        lock.lock()
        let force = pendingKeyFrame
        pendingKeyFrame = false
        let session = self.session
        lock.unlock()
        guard let session else { return }
        var properties: [CFString: Any] = [:]
        if force {
            properties[kVTEncodeFrameOptionKey_ForceKeyFrame] = kCFBooleanTrue as Any
        }
        let frameProperties: CFDictionary? = properties.isEmpty ? nil : (properties as CFDictionary)
        let status = VTCompressionSessionEncodeFrame(
            session,
            imageBuffer: buffer,
            presentationTimeStamp: CMTime(value: Int64(timeUs), timescale: 1_000_000),
            duration: .invalid,
            frameProperties: frameProperties,
            infoFlagsOut: nil
        ) { [weak self] status, _, sample in
            guard status == noErr, let self, let sample else { return }
            self.handle(sample, timeUs: timeUs)
        }
        if status != noErr {
            onFailure?("电视画面编码失败")
        }
    }

    private func handle(_ sample: CMSampleBuffer, timeUs: Int) {
        guard let format = CMSampleBufferGetFormatDescription(sample),
              let dataBuffer = CMSampleBufferGetDataBuffer(sample) else { return }
        let keyFrame = isKeyFrame(sample)

        var totalLength = 0
        var pointer: UnsafeMutablePointer<Int8>?
        guard CMBlockBufferGetDataPointer(dataBuffer, atOffset: 0, lengthAtOffsetOut: nil,
                                          totalLengthOut: &totalLength, dataPointerOut: &pointer) == noErr,
              let pointer, totalLength > 0 else { return }
        let raw = Data(bytes: pointer, count: totalLength)
        var nals = split(raw)

        if keyFrame, parameterSets.isEmpty {
            parameterSets = extractParameterSets(format)
        }
        if keyFrame, !parameterSets.isEmpty {
            nals = parameterSets + nals
        }
        guard !nals.isEmpty else { return }
        onNALs?(nals, timeUs)
    }

    /// 附件里没有 NotSync 标记就是关键帧。
    private func isKeyFrame(_ sample: CMSampleBuffer) -> Bool {
        guard let raw = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false),
              let attachments = raw as? [[String: Any]],
              let first = attachments.first else { return true }
        return (first[kCMSampleAttachmentKey_NotSync as String] as? Bool) != true
    }

    private func extractParameterSets(_ format: CMFormatDescription) -> [Data] {
        var count = 0
        var headerLength: Int32 = 0
        guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil,
            parameterSetCountOut: &count, nalUnitHeaderLengthOut: &headerLength) == noErr, count > 0 else { return [] }
        var sets: [Data] = []
        for index in 0..<count {
            var pointer: UnsafePointer<UInt8>?
            var size = 0
            guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                format, parameterSetIndex: index, parameterSetPointerOut: &pointer,
                parameterSetSizeOut: &size, parameterSetCountOut: nil,
                nalUnitHeaderLengthOut: nil) == noErr, let pointer, size > 0 else { continue }
            sets.append(Data(bytes: pointer, count: size))
        }
        return sets
    }

    /// AVCC（4 字节大端长度前缀）切成独立 NAL。
    private func split(_ data: Data) -> [Data] {
        var result: [Data] = []
        var offset = 0
        while offset + 4 <= data.count {
            let length = (Int(data[offset]) << 24) | (Int(data[offset + 1]) << 16)
                | (Int(data[offset + 2]) << 8) | Int(data[offset + 3])
            offset += 4
            guard length > 0, offset + length <= data.count else { break }
            result.append(data.subdata(in: offset..<(offset + length)))
            offset += length
        }
        return result
    }

    deinit {
        if let session { VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid) }
        session = nil
    }
}
