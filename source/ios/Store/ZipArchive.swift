import Foundation

/// 最小 ZIP 读取：只支持 store / deflate，足够处理资源包与游戏压缩包。
/// 不依赖第三方库，避免为解压再引一个二进制依赖。
struct ZipEntry {
    let name: String
    let method: UInt16
    let compressedSize: Int
    let uncompressedSize: Int
    let localHeaderOffset: Int
    var isDirectory: Bool { name.hasSuffix("/") }
}

enum ZipError: Error, LocalizedError {
    case notZip
    case corrupt(String)
    case unsupported(String)
    case tooLarge(String)

    var errorDescription: String? {
        switch self {
        case .notZip: return "不是有效的 ZIP 文件"
        case .corrupt(let detail): return "压缩包已损坏：\(detail)"
        case .unsupported(let detail): return "暂不支持：\(detail)"
        case .tooLarge(let name): return "压缩包内文件过大：\(name)"
        }
    }
}

enum ZipArchive {
    static let maxEntryBytes = 512 * 1024 * 1024

    static func entries(at url: URL) throws -> [ZipEntry] {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let size = Int((try? handle.seekToEnd()) ?? 0)
        guard size > 22 else { throw ZipError.notZip }

        // EOCD 最多 64KB（含注释），从尾部向前找。
        let tailLength = min(size, 65_557)
        try handle.seek(toOffset: UInt64(size - tailLength))
        let tail = try handle.readData(ofLength: tailLength)
        guard let eocd = lastIndex(of: [0x50, 0x4b, 0x05, 0x06], in: tail) else { throw ZipError.notZip }

        func u16(_ data: Data, _ offset: Int) -> UInt16 {
            guard offset + 2 <= data.count else { return 0 }
            return UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
        }
        func u32(_ data: Data, _ offset: Int) -> UInt32 {
            guard offset + 4 <= data.count else { return 0 }
            return UInt32(data[offset]) | (UInt32(data[offset + 1]) << 8)
                | (UInt32(data[offset + 2]) << 16) | (UInt32(data[offset + 3]) << 24)
        }

        let count = Int(u16(tail, eocd + 10))
        let directoryOffset = Int(u32(tail, eocd + 16))
        guard directoryOffset < size, count <= 20_000 else { throw ZipError.corrupt("中央目录位置异常") }

        try handle.seek(toOffset: UInt64(directoryOffset))
        let directory = try handle.readData(ofLength: size - directoryOffset)

        var result: [ZipEntry] = []
        var cursor = 0
        for _ in 0..<count {
            guard cursor + 46 <= directory.count, u32(directory, cursor) == 0x0201_4b50 else { break }
            let method = u16(directory, cursor + 10)
            let compressed = Int(u32(directory, cursor + 20))
            let uncompressed = Int(u32(directory, cursor + 24))
            let nameLength = Int(u16(directory, cursor + 28))
            let extraLength = Int(u16(directory, cursor + 30))
            let commentLength = Int(u16(directory, cursor + 32))
            let localOffset = Int(u32(directory, cursor + 42))
            let nameStart = cursor + 46
            guard nameStart + nameLength <= directory.count else { throw ZipError.corrupt("文件名越界") }
            let nameData = directory.subdata(in: nameStart..<(nameStart + nameLength))
            let name = String(data: nameData, encoding: .utf8)
                ?? String(decoding: nameData, as: UTF8.self)
            result.append(ZipEntry(
                name: name,
                method: method,
                compressedSize: compressed,
                uncompressedSize: uncompressed,
                localHeaderOffset: localOffset
            ))
            cursor = nameStart + nameLength + extraLength + commentLength
        }
        guard !result.isEmpty else { throw ZipError.corrupt("没有可读取的条目") }
        return result
    }

    /// 解压单个条目到目标路径（自动建父目录）。
    static func extract(_ entry: ZipEntry, from url: URL, to destination: URL) throws {
        guard entry.uncompressedSize <= maxEntryBytes else { throw ZipError.tooLarge(entry.name) }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        try handle.seek(toOffset: UInt64(entry.localHeaderOffset))
        let header = try handle.readData(ofLength: 30)
        guard header.count == 30 else { throw ZipError.corrupt("本地头读取失败") }
        func u16(_ data: Data, _ offset: Int) -> UInt16 {
            UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
        }
        let nameLength = Int(u16(header, 26))
        let extraLength = Int(u16(header, 28))
        let dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength
        try handle.seek(toOffset: UInt64(dataStart))
        let compressed = try handle.readData(ofLength: entry.compressedSize)

        let output: Data
        switch entry.method {
        case 0:
            output = compressed
        case 8:
            output = try decompress(compressed, expected: entry.uncompressedSize)
        default:
            throw ZipError.unsupported("压缩方式 \(entry.method)")
        }
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try output.write(to: destination, options: .atomic)
    }

    static func extractAll(at url: URL, to directory: URL) throws -> [URL] {
        var files: [URL] = []
        for entry in try entries(at: url) where !entry.isDirectory {
            let safeName = sanitize(entry.name)
            guard !safeName.isEmpty else { continue }
            let target = directory.appendingPathComponent(safeName)
            try extract(entry, from: url, to: target)
            files.append(target)
        }
        return files
    }

    /// 去掉绝对路径与 `..`，只保留文件名层级。
    static func sanitize(_ name: String) -> String {
        let parts = name.split(separator: "/").filter { $0 != "." && $0 != ".." }
        return parts.joined(separator: "/")
    }

    private static func decompress(_ data: Data, expected: Int) throws -> Data {
        guard !data.isEmpty else { return Data() }
        var stream = z_stream()
        guard inflateInit2_(&stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
            throw ZipError.corrupt("解压初始化失败")
        }
        defer { inflateEnd(&stream) }

        var output = Data(count: max(expected, 1))
        var status: Int32 = Z_OK
        data.withUnsafeBytes { input in
            output.withUnsafeMutableBytes { buffer in
                stream.next_in = UnsafeMutablePointer<Bytef>(mutating: input.bindMemory(to: Bytef.self).baseAddress)
                stream.avail_in = uInt(input.count)
                stream.next_out = buffer.bindMemory(to: Bytef.self).baseAddress
                stream.avail_out = uInt(buffer.count)
                status = zlib.inflate(&stream, Z_FINISH)
            }
        }
        guard status == Z_STREAM_END || status == Z_OK else {
            throw ZipError.corrupt("解压失败 \(status)")
        }
        return Data(output.prefix(Int(stream.total_out)))
    }

    private static func lastIndex(of pattern: [UInt8], in data: Data) -> Int? {
        guard data.count >= pattern.count else { return nil }
        let bytes = [UInt8](data)
        var index = bytes.count - pattern.count
        while index >= 0 {
            if Array(bytes[index..<(index + pattern.count)]) == pattern { return index }
            index -= 1
        }
        return nil
    }
}
