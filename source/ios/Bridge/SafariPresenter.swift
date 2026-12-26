import SafariServices
import UIKit

/// 应用内收银台。
///
/// `SFSafariViewControllerDelegate` 是 Objective-C 协议，遵守它的类型必须继承 `NSObject`。
/// `SyncBridge` 是纯 Swift 类，没必要为了这一个回调改成 NSObject 子类，
/// 所以用这个薄壳承载 delegate，并把"收银台关掉了"这件事回调出去。
final class SafariPresenter: NSObject, SFSafariViewControllerDelegate {
    private let onClose: () -> Void
    private weak var safari: SFSafariViewController?

    init(onClose: @escaping () -> Void) {
        self.onClose = onClose
        super.init()
    }

    func present(_ url: URL, from host: UIViewController) {
        let controller = SFSafariViewController(url: url)
        controller.delegate = self
        safari = controller
        host.present(controller, animated: true)
    }

    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
        safari = nil
        onClose()
    }

    func safariViewController(_ controller: SFSafariViewController, didCompleteInitialLoad didLoadSuccessfully: Bool) {
        // 收银台打不开时（域名不可达、商户参数错）也要让上层收口，不然页面一直等付款结果。
        guard !didLoadSuccessfully else { return }
        controller.dismiss(animated: true) { [weak self] in
            self?.safari = nil
            self?.onClose()
        }
    }
}
