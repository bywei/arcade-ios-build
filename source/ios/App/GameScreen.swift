import SwiftUI
import MetalKit

struct MetalViewRepresentable: UIViewRepresentable {
    let screen: MetalScreen

    func makeUIView(context: Context) -> MTKView { screen }
    func updateUIView(_ uiView: MTKView, context: Context) {}
}

/// 游戏运行页：视频铺满 + 触屏手柄 + 暂停菜单 + 联机面板。
struct GameScreen: View {
    @ObservedObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @StateObject private var netplay = NetplayCoordinator()
    @StateObject private var pad = GamepadBridge.shared
    @ObservedObject private var stream = PspStreamSession.shared
    @State private var paused = false
    @State private var showMenu = false
    @State private var showNetplay = false
    @State private var showStream = false
    @State private var toast: String?

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let session = model.session {
                if stream.active {
                    if stream.mirrorLocal {
                        mirroring(session: session)
                    } else {
                        streaming(session: session)
                    }
                } else {
                    MetalViewRepresentable(screen: session.screen)
                        .ignoresSafeArea()
                    TouchControls(onPress: { button, down in
                        session.press(button: button, down: down)
                    }, enabled: !paused)
                }
                VStack {
                    HStack {
                        Spacer()
                        Button(action: { paused.toggle(); showMenu = paused }) {
                            Image(systemName: paused ? "play.fill" : "pause.fill")
                                .font(.system(size: 18, weight: .bold))
                                .padding(12)
                                .background(.black.opacity(0.45), in: Circle())
                                .foregroundStyle(.white)
                        }
                        .padding(.trailing, 16)
                        .padding(.top, 8)
                    }
                    Spacer()
                }
                if showMenu { menu(session: session) }
                if showStream {
                    Color.black.opacity(0.45).ignoresSafeArea()
                    StreamStatusView(game: session, stream: stream) { showStream = false }
                }
                if showNetplay {
                    Color.black.opacity(0.45).ignoresSafeArea()
                    NetplayPanel(coordinator: netplay) { showNetplay = false }
                }
                if let toast {
                    Text(toast).font(.footnote).padding(10)
                        .background(.black.opacity(0.7), in: Capsule())
                        .foregroundStyle(.white)
                        .padding(.bottom, 120)
                }
                Color.clear
                    .frame(width: 0, height: 0)
                    .onAppear {
                        netplay.attach(session: session)
                        // 实体手柄与触屏手柄共用同一入口：联机时同样只记录本地掩码。
                        pad.refresh()
                        pad.onButton = { button, down in session.press(button: button, down: down) }
                    }
                    .onChange(of: netplay.phase) { _, phase in
                        // 真正开始锁步后自动收起面板，把画面还给玩家。
                        if phase == .running { showNetplay = false }
                    }
            }
        }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            pad.releaseAll()
            pad.onButton = nil
            netplay.leave()
            stream.stop()
            model.stopGame()
        }
    }

    /// 打开“手机镜像”时的样子：画面继续在电视，手机也同时画出这一局，顶部留一条状态提示。
    private func mirroring(session: GameSession) -> some View {
        ZStack(alignment: .top) {
            MetalViewRepresentable(screen: session.screen)
                .ignoresSafeArea()
            TouchControls(onPress: { button, down in
                session.press(button: button, down: down)
            }, enabled: !paused)
            HStack(spacing: 8) {
                Image(systemName: stream.phase == .ready ? "tv.fill" : "tv")
                Text(stream.phase == .ready ? "画面同送 \(stream.television)" : stream.phase.label)
                    .font(.caption)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(.black.opacity(0.55), in: Capsule())
            .foregroundStyle(.white)
            .padding(.top, 10)
            .allowsHitTesting(false)
        }
    }

    /// 投屏期间手机不镜像画面（托管期约定）：只留状态与“在手机继续”。
    private func streaming(session: GameSession) -> some View {
        VStack(spacing: 14) {
            Image(systemName: stream.phase == .ready ? "tv.fill" : "tv")
                .font(.system(size: 44, weight: .light))
                .foregroundStyle(.white.opacity(0.9))
            Text(stream.phase == .ready ? "游戏正在电视上运行" : stream.phase.label)
                .font(.headline)
                .foregroundStyle(.white)
            Text(stream.status)
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.7))
                .multilineTextAlignment(.center)
            Label(stream.padConnected ? "电视手柄已连接" : "请在电视上连接手柄",
                  systemImage: "gamecontroller")
                .font(.caption)
                .foregroundStyle(.white.opacity(0.65))
            Button {
                stream.stop(reason: "已断开电视，回到手机继续")
            } label: {
                Label("在手机继续", systemImage: "iphone.gen3")
            }
            .buttonStyle(.borderedProminent)
            .tint(.white.opacity(0.2))
            .foregroundStyle(.white)
            .padding(.top, 6)
            Text(session.game?.title ?? "")
                .font(.caption2)
                .foregroundStyle(.white.opacity(0.45))
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func menu(session: GameSession) -> some View {
        VStack(spacing: 14) {
            Text(session.game?.title ?? "游戏").font(.headline).foregroundStyle(.white)
            if !pad.connectedNames.isEmpty {
                Label(pad.connectedNames.joined(separator: "、"), systemImage: "gamecontroller.fill")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.75))
            }
            if netplay.isPlaying {
                Text("联机进行中，存档与重置已暂停")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.7))
            }
            HStack(spacing: 12) {
                if netplay.isPlaying {
                    action("联机面板") { showNetplay = true; paused = false; showMenu = false }
                    action("退出联机") { netplay.leave(); paused = false; showMenu = false }
                } else {
                    action("联机") { showNetplay = true; paused = false; showMenu = false }
                    if (session.game?.platform ?? "") == "psp" {
                        action(stream.active ? "投屏状态" : "投屏到电视") {
                            showStream = true; paused = false; showMenu = false
                        }
                    }
                    action("保存") { toast = session.saveState() ? "已存档到槽 1" : "存档失败" }
                    action("读取") { toast = session.loadState() ? "已读取槽 1" : "没有可用存档" }
                    action("重置") { session.reset(); paused = false; showMenu = false }
                }
                action("退出") { model.stopGame(); dismiss() }
            }
        }
        .padding(20)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18))
    }

    private func action(_ title: String, run: @escaping () -> Void) -> some View {
        Button(title, action: run)
            .buttonStyle(.borderedProminent)
            .tint(.white.opacity(0.2))
            .foregroundStyle(.white)
    }
}

/// 触屏手柄：十字键 + ABXY + 肩键 + start/select；支持同时按。
struct TouchControls: View {
    let onPress: (UInt32, Bool) -> Void
    var enabled = true

    var body: some View {
        GeometryReader { proxy in
            let size = min(proxy.size.width, proxy.size.height)
            ZStack {
                dpad(size: size * 0.28)
                    .position(x: size * 0.18, y: proxy.size.height - size * 0.2)
                face(size: size * 0.16)
                    .position(x: proxy.size.width - size * 0.18, y: proxy.size.height - size * 0.2)
                HStack(spacing: 18) {
                    hold("SELECT", button: 2)
                    hold("START", button: 3)
                }
                .position(x: proxy.size.width / 2, y: proxy.size.height - 24)
                HStack(spacing: 14) {
                    hold("L", button: 10)
                    hold("R", button: 11)
                }
                .position(x: proxy.size.width / 2, y: 34)
            }
        }
        .allowsHitTesting(enabled)
        .opacity(enabled ? 1 : 0.35)
    }

    private func dpad(size: CGFloat) -> some View {
        let step = size / 3
        return ZStack {
            pad("▲", button: 4, size: step).offset(y: -step)
            pad("▼", button: 5, size: step).offset(y: step)
            pad("◀", button: 6, size: step).offset(x: -step)
            pad("▶", button: 7, size: step).offset(x: step)
        }
        .frame(width: size, height: size)
    }

    private func face(size: CGFloat) -> some View {
        ZStack {
            pad("Y", button: 1, size: size).offset(y: -size)
            pad("A", button: 8, size: size).offset(y: size)
            pad("X", button: 9, size: size).offset(x: -size)
            pad("B", button: 0, size: size).offset(x: size)
        }
        .frame(width: size, height: size)
    }

    private func pad(_ title: String, button: UInt32, size: CGFloat) -> some View {
        Text(title)
            .font(.system(size: size * 0.42, weight: .bold))
            .frame(width: size, height: size)
            .background(.white.opacity(0.16), in: Circle())
            .foregroundStyle(.white.opacity(0.9))
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { _ in onPress(button, true) }
                    .onEnded { _ in onPress(button, false) }
            )
    }

    private func hold(_ title: String, button: UInt32) -> some View {
        Text(title)
            .font(.system(size: 12, weight: .semibold))
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(.white.opacity(0.14), in: Capsule())
            .foregroundStyle(.white.opacity(0.85))
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { _ in onPress(button, true) }
                    .onEnded { _ in onPress(button, false) }
            )
    }
}
