import UIKit
import UniformTypeIdentifiers

/// 系统文件选择器：副本导入到沙箱，不遍历整机。
final class DocumentPicker: NSObject, UIDocumentPickerDelegate {
    private var completion: (([URL]) -> Void)?
    private weak var presenter: UIViewController?

    func present(multiple: Bool, from presenter: UIViewController, completion: @escaping ([URL]) -> Void) {
        self.completion = completion
        self.presenter = presenter
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
        picker.allowsMultipleSelection = multiple
        picker.delegate = self
        presenter.present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        completion?(urls)
        completion = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        completion?([])
        completion = nil
    }
}
