import SwiftUI

/// PSP 投屏面板：输入电视配对地址、查看投屏状态、断开或回到手机继续。
/// 托管期约定不镜像手机画面，所以这里只有状态，不摆第二份游戏画面。
struct StreamStatusView: View {
    let game: GameSession
    @ObservedObject var stream: PspStreamSession
    var onClose: () -> Void

    @State private var address = ""

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                Text("投屏到电视").font(.headline).foregroundStyle(.white)
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.system(size: 13, weight: .bold))
                        .padding(8)
                        .background(.white.opacity(0.15), in: Circle())
                        .foregroundStyle(.white)
                }
            }

            if stream.active {
                status
            } else {
                entry
            }
        }
        .padding(20)
        .frame(maxWidth: 360)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18))
        .onAppear {
            if address.isEmpty { address = stream.invitation }
        }
    }

    private var entry: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("电视上打开《童年游戏厅》电视端，选“接收投屏”，把屏幕上的配对地址填到这里。")
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.75))
            TextField("arcadepsp://192.168.1.10:8848/…", text: $address)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.system(.footnote, design: .monospaced))
                .padding(10)
                .background(.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 10))
                .foregroundStyle(.white)
            Button {
                stream.start(game: game, invitation: address)
            } label: {
                Label("开始投屏", systemImage: "airplayvideo")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(.white.opacity(0.2))
            .foregroundStyle(.white)
            if !stream.status.isEmpty {
                Text(stream.status).font(.caption).foregroundStyle(.white.opacity(0.7))
            }
            Text("投屏期间手机会暂停显示画面，电视关掉后回到手机接着玩。")
                .font(.caption2)
                .foregroundStyle(.white.opacity(0.55))
        }
    }

    private var status: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Image(systemName: stream.phase == .ready ? "tv.fill" : "tv")
                    .foregroundStyle(.white)
                VStack(alignment: .leading, spacing: 2) {
                    Text(stream.television).font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                    Text(stream.phase.label).font(.caption).foregroundStyle(.white.opacity(0.7))
                }
            }
            if !stream.status.isEmpty {
                Text(stream.status).font(.caption).foregroundStyle(.white.opacity(0.75))
            }
            if stream.phase != .idle {
                Label(stream.televisionRunsLocally ? "电视自己也能跑这一局" : "电视不跑 PSP，画面由手机推送",
                      systemImage: stream.televisionRunsLocally ? "tv.and.mediabox" : "iphone.gen3.radiowaves.left.and.right")
                    .font(.caption2)
                    .foregroundStyle(.white.opacity(0.6))
            }
            HStack(spacing: 8) {
                Label(stream.padConnected ? "电视已连手柄" : "等待电视手柄",
                      systemImage: stream.padConnected ? "gamecontroller.fill" : "gamecontroller")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.75))
                Spacer()
                if stream.phase == .ready {
                    Label("画面在电视", systemImage: "checkmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(.green)
                }
            }
            Toggle(isOn: $stream.mirrorLocal) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("手机上同时显示画面").font(.caption).foregroundStyle(.white)
                    Text("默认关闭以省电；打开后手机也会画这一局，可能略降帧率")
                        .font(.caption2)
                        .foregroundStyle(.white.opacity(0.55))
                }
            }
            .toggleStyle(.switch)
            .tint(.white.opacity(0.6))
            Button(role: .destructive) {
                stream.stop(reason: "已断开电视，回到手机继续")
                onClose()
            } label: {
                Label("断开并回到手机", systemImage: "iphone.gen3")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(.red.opacity(0.65))
            .foregroundStyle(.white)
        }
    }
}
