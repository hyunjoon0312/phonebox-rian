import Foundation
import WebKit

/// Exposes the small set of native panel actions that iOS can safely match.
final class PanelNativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let messageName = "phoneboxNative"

    private let bridgeKey: String
    private let computerIDs: Set<String>
    private let onOptions: @MainActor () -> Void
    private let onSelect: @MainActor (String) -> Void

    init(
        bridgeKey: String,
        computers: [PairedComputer],
        onOptions: @escaping @MainActor () -> Void,
        onSelect: @escaping @MainActor (String) -> Void
    ) {
        self.bridgeKey = bridgeKey
        self.computerIDs = Set(computers.map(\.id))
        self.onOptions = onOptions
        self.onSelect = onSelect
        super.init()
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame,
              let body = message.body as? [String: Any],
              body["key"] as? String == bridgeKey,
              let method = body["method"] as? String else {
            replyHandler(["ok": false], nil)
            return
        }

        if method == "connectionSettings" {
            DispatchQueue.main.async { [onOptions] in
                onOptions()
                replyHandler(["ok": true], nil)
            }
            return
        }

        guard method == "selectPc",
              let id = body["id"] as? String,
              computerIDs.contains(id) else {
            replyHandler(["ok": false], nil)
            return
        }

        DispatchQueue.main.async { [onSelect] in
            onSelect(id)
            replyHandler(["ok": true], nil)
        }
    }
}
