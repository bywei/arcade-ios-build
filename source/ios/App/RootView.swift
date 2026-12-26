import SwiftUI
import WebKit

struct RootView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        Group {
            if let host = model.host {
                WebViewContainer(webView: host.webView)
                    .ignoresSafeArea()
            } else {
                VStack(spacing: 12) {
                    Text("游戏厅未能启动")
                        .font(.headline)
                    Text(model.startupError ?? "未知错误")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.black)
                .foregroundStyle(.white)
            }
        }
        .preferredColorScheme(.dark)
        .fullScreenCover(isPresented: Binding(
            get: { model.session != nil },
            set: { if !$0 { model.stopGame() } }
        )) {
            if let session = model.session {
                GameScreen(model: model)
                    .environmentObject(model)
                    .statusBarHidden(true)
                    .onDisappear { session.stop() }
            }
        }
    }
}

struct WebViewContainer: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
