import SwiftUI

/// 联机面板：房间列表、创建/加入、准备与开始。覆盖在游戏画面上，不打断本地游玩。
struct NetplayPanel: View {
    @ObservedObject var coordinator: NetplayCoordinator
    var onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label("联机对战", systemImage: "person.2.wave.2")
                    .font(.headline)
                    .foregroundStyle(.white)
                Spacer()
                Button {
                    onClose()
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 20))
                        .foregroundStyle(.white.opacity(0.7))
                }
            }

            if !coordinator.status.isEmpty {
                Text(coordinator.status)
                    .font(.footnote)
                    .foregroundStyle(.white.opacity(0.86))
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !coordinator.signedIn {
                Text("联机需要账号登录：回到大厅的联机页登录后再进入游戏。")
                    .font(.footnote)
                    .foregroundStyle(.orange.opacity(0.95))
                HStack(spacing: 10) {
                    action("已登录，刷新") {
                        coordinator.refreshCredentials()
                        coordinator.loadRooms()
                    }
                }
            } else if coordinator.inRoom {
                roomBody
            } else {
                lobbyBody
            }

            Spacer(minLength: 0)
        }
        .padding(20)
        .frame(maxWidth: 480, alignment: .leading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 22))
        .padding(24)
    }

    private var lobbyBody: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !coordinator.fingerprintPrefix.isEmpty {
                Text("本机兼容指纹 \(coordinator.fingerprintPrefix)…（两端需一致）")
                    .font(.caption2)
                    .foregroundStyle(.white.opacity(0.6))
            }
            HStack(spacing: 10) {
                action("创建房间") { coordinator.create() }
                action("刷新房间") { coordinator.loadRooms() }
            }
            if coordinator.busy {
                ProgressView().tint(.white)
            }
            if !coordinator.rooms.isEmpty {
                Text("开放房间")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.6))
                ScrollView {
                    VStack(spacing: 8) {
                        ForEach(coordinator.rooms) { room in
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(room.id)
                                        .font(.system(.footnote, design: .monospaced))
                                        .foregroundStyle(.white)
                                    Text("\(room.state) · \(room.members) 人 · 指纹 \(room.fingerprint.prefix(8))")
                                        .font(.caption2)
                                        .foregroundStyle(.white.opacity(0.6))
                                }
                                Spacer()
                                Button("加入") { coordinator.join(room) }
                                    .buttonStyle(.borderedProminent)
                                    .tint(.white.opacity(0.18))
                                    .foregroundStyle(.white)
                            }
                            .padding(10)
                            .background(.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
                        }
                    }
                }
                .frame(maxHeight: 210)
            }
        }
    }

    private var roomBody: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text(coordinator.roomCode)
                    .font(.system(.title3, design: .monospaced).weight(.semibold))
                    .foregroundStyle(.white)
                Text(coordinator.seat == 1 ? "房主 1P" : "好友 2P")
                    .font(.caption)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(.white.opacity(0.16), in: Capsule())
                    .foregroundStyle(.white)
                Spacer()
                Text("\(max(coordinator.memberCount, 1)) 人在房")
                    .font(.caption2)
                    .foregroundStyle(.white.opacity(0.6))
            }
            Text("把房间号告诉好友，让对方用同一款游戏加入。").font(.caption).foregroundStyle(.white.opacity(0.6))

            HStack(spacing: 10) {
                if coordinator.canStart {
                    action("开始游戏") { coordinator.start() }
                }
                if coordinator.canReady {
                    action("我准备好了") { coordinator.ready() }
                }
                action("离开房间", tint: .red.opacity(0.35)) { coordinator.leave() }
            }

            if case .failed(let message) = coordinator.phase {
                Text(message).font(.footnote).foregroundStyle(.orange)
            }
            if coordinator.isPlaying {
                Label(coordinator.phase == .paused ? "已暂停" : "同步中", systemImage: "waveform.path.ecg")
                    .font(.caption)
                    .foregroundStyle(.green.opacity(0.9))
            }
        }
    }

    private func action(_ title: String, tint: Color = .white.opacity(0.18), run: @escaping () -> Void) -> some View {
        Button(title, action: run)
            .buttonStyle(.borderedProminent)
            .tint(tint)
            .foregroundStyle(.white)
    }
}
