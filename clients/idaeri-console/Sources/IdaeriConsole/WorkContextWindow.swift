import AppKit
import ConsoleCore
import SwiftUI

/// 업무 노트의 편집 상태. 창 닫기 판정(AppKit)과 화면(SwiftUI)이 함께 본다.
private final class WorkContextEditState: ObservableObject {
    @Published var hasChanges = false
    @Published var isSaving = false
}

private struct WorkContextWindowContent: View {
    let client: ConsoleClient
    @ObservedObject var state: WorkContextEditState

    var body: some View {
        WorkContextView(client: client, hasChanges: $state.hasChanges, isSaving: $state.isSaving)
            .frame(minWidth: Layout.windowMinWidth, minHeight: Layout.contentMinHeight)
    }
}

/// 메뉴 「업무 ▸ 업무 노트…」로 여는 창. 닫으면 버리고 다시 열 때 새로 불러온다.
///
/// 메인 창의 시트로 띄우지 않는 이유는 다른 탭이 이미 시트(우선순위 양식 등)를 열고 있으면
/// 함께 뜨지 못하기 때문이다.
@MainActor
final class WorkContextWindow: NSObject, NSWindowDelegate {
    private let client: ConsoleClient
    private var window: NSWindow?
    private var state = WorkContextEditState()

    init(client: ConsoleClient) {
        self.client = client
    }

    func show() {
        if window == nil {
            state = WorkContextEditState()
            let created = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                backing: .buffered,
                defer: false
            )
            created.title = "업무 노트"
            created.isReleasedWhenClosed = false
            created.delegate = self
            created.contentView = NSHostingView(rootView: WorkContextWindowContent(client: client, state: state))
            created.center()
            window = created
        }
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if state.isSaving {
            NSSound.beep()
            return false
        }
        guard state.hasChanges else {
            return true
        }
        let alert = NSAlert()
        alert.messageText = "저장하지 않은 변경이 있습니다"
        alert.informativeText = "창을 닫으면 저장하지 않은 업무 노트·정정 메모와 결과를 확인하지 못한 정정·삭제·연결 요청이 사라집니다."
        alert.addButton(withTitle: "계속 편집")
        alert.addButton(withTitle: "변경 버리고 닫기").hasDestructiveAction = true
        return alert.runModal() == .alertSecondButtonReturn
    }

    func windowWillClose(_ notification: Notification) {
        window = nil
    }
}
