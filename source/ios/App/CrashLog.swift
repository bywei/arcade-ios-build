import Foundation

/// 崩溃留痕：未捕获异常与致命信号落盘，供大厅“诊断”页读回（对齐 Android `crash/last.txt`）。
/// 只保留最近一次，最多 8 KiB，避免真机上无法用调试器时拿不到任何线索。
enum CrashLog {
    static var directory: URL {
        Paths.supportRoot.appendingPathComponent("crash", isDirectory: true)
    }

    static var file: URL {
        directory.appendingPathComponent("last.txt")
    }

    static func install() {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        NSSetUncaughtExceptionHandler { exception in
            let text = """
            \(exception.name.rawValue): \(exception.reason ?? "")
            \(exception.callStackSymbols.joined(separator: "\n"))
            """
            CrashLog.write(text)
        }
        for code in [SIGABRT, SIGILL, SIGSEGV, SIGFPE, SIGBUS, SIGPIPE] {
            signal(code) { received in
                let text = """
                signal \(received)
                \(Thread.callStackSymbols.joined(separator: "\n"))
                """
                CrashLog.write(text)
                signal(received, SIG_DFL)
                raise(received)
            }
        }
    }

    static func write(_ text: String) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let trimmed = String(text.prefix(8192))
        try? trimmed.data(using: .utf8)?.write(to: file, options: .atomic)
    }

    static func read() -> String {
        guard let data = try? Data(contentsOf: file) else { return "" }
        return String(decoding: data.prefix(8192), as: UTF8.self)
    }

    static func clear() {
        try? FileManager.default.removeItem(at: file)
    }
}
