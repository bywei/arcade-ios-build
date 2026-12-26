import AVFoundation

/// 音频输出：AVAudioEngine + 环形缓冲，libretro 的 Int16 立体声帧直接入队。
final class AudioOutput {
    private let engine = AVAudioEngine()
    private var source: AVAudioSourceNode?
    private let sampleRate: Double
    private let capacity: Int
    private var buffer: [Int16]
    private var readIndex = 0
    private var writeIndex = 0
    private var available = 0
    private let lock = NSLock()
    private(set) var running = false

    init(sampleRate: Double = 44100) {
        self.sampleRate = sampleRate
        self.capacity = Int(sampleRate) * 2 * 2 // 约 2 秒
        self.buffer = [Int16](repeating: 0, count: capacity)
    }

    func start() {
        guard !running else { return }
        let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2)
        guard let format else { return }
        let node = AVAudioSourceNode { [weak self] _, _, frameCount, audioBufferList -> OSStatus in
            guard let self else { return noErr }
            let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
            self.lock.lock()
            for frame in 0..<Int(frameCount) {
                let sample = self.dequeue()
                for buffer in buffers {
                    guard let data = buffer.mData?.assumingMemoryBound(to: Float.self) else { continue }
                    data[frame] = Float(sample) / 32768.0
                }
            }
            self.lock.unlock()
            return noErr
        }
        source = node
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .gameChat, options: [.mixWithOthers])
            try AVAudioSession.sharedInstance().setActive(true)
            try engine.start()
            running = true
        } catch {
            running = false
        }
    }

    func stop() {
        guard running else { return }
        engine.stop()
        if let source { engine.detach(source) }
        source = nil
        running = false
        lock.lock()
        readIndex = 0; writeIndex = 0; available = 0
        lock.unlock()
    }

    func enqueue(_ samples: [Int16]) {
        guard running, !samples.isEmpty else { return }
        lock.lock()
        for sample in samples {
            if available >= capacity { break }
            buffer[writeIndex] = sample
            writeIndex = (writeIndex + 1) % capacity
            available += 1
        }
        lock.unlock()
    }

    private func dequeue() -> Int16 {
        guard available > 0 else { return 0 }
        let sample = buffer[readIndex]
        readIndex = (readIndex + 1) % capacity
        available -= 1
        return sample
    }

    var queuedFrames: Int {
        lock.lock(); defer { lock.unlock() }
        return available / 2
    }
}
