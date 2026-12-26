import Foundation
import CoreImage
import CoreVideo

/// 把核心输出（480×272）缩到电视协商的档位尺寸（如 320×176）。
/// 尺寸一致时直接返回原帧，避免无意义的 GPU 往返。
final class StreamScaler {
    private let width: Int
    private let height: Int
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var pool: CVPixelBufferPool?

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
        var buffer: CVPixelBuffer?
        let attributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true,
        ]
        CVPixelBufferPoolCreate(
            kCFAllocatorDefault, nil, attributes as CFDictionary, &pool)
        if pool == nil {
            CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA,
                                attributes as CFDictionary, &buffer)
        }
    }

    func fit(_ source: CVPixelBuffer) -> CVPixelBuffer {
        if CVPixelBufferGetWidth(source) == width, CVPixelBufferGetHeight(source) == height {
            return source
        }
        var target: CVPixelBuffer?
        if let pool {
            CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &target)
        }
        if target == nil {
            CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, nil, &target)
        }
        guard let target else { return source }
        let image = CIImage(cvPixelBuffer: source)
        let scaleX = CGFloat(width) / CGFloat(CVPixelBufferGetWidth(source))
        let scaleY = CGFloat(height) / CGFloat(CVPixelBufferGetHeight(source))
        let scaled = image.transformed(by: CGAffineTransform(scaleX: scaleX, y: scaleY))
        context.render(scaled, to: target, bounds: CGRect(x: 0, y: 0, width: width, height: height),
                       colorSpace: CGColorSpaceCreateDeviceRGB())
        return target
    }
}
