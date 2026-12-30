import AppKit
import ConsoleCore
import SwiftUI

private let previewRecords: [PriorityRecord] = {
    let at = "2026-12-29T03:00:00.000Z"
    let plan = [
        PriorityValue(field: "일", values: ["도서 앱 1월 출시 준비"]),
        PriorityValue(field: "정한 사람", values: ["내가 정함"]),
        PriorityValue(field: "기준", values: ["독자가 바로 쓰는 것부터"]),
        PriorityValue(field: "먼저", values: ["검색 고치기 / 나 / 2027-01-05", "책 상세 화면 속도 개선 / 화면 담당 / 없음"]),
        PriorityValue(field: "나중", values: ["책장 꾸미기 / 출시와 관계없음"]),
        PriorityValue(field: "볼 숫자", values: ["검색 실패 / 하루 9건"]),
    ]
    let original = plan.flatMap { item in item.values.map { "\(item.field): \($0)" } }
    return [
        PriorityRecord(id: 3, writtenAt: at, approvedAt: at, decidedOn: "2026-12-20", checkOn: "2027-01-10",
                       dateNotes: ["나중에 적음(9일 뒤)"], kept: "일부", hasResult: true, original: original,
                       current: plan + [
                           PriorityValue(field: "지킴", values: ["일부"]),
                           PriorityValue(field: "실제", values: ["검색은 고쳤고 속도 개선은 다음 주로 넘어감"]),
                           PriorityValue(field: "숫자", values: ["하루 2건"]),
                       ],
                       changes: ["지킴: 못 지킴(2027-01-10) → 일부(2027-01-12)"],
                       entries: [PriorityEntry(kind: "결과", writtenAt: at, lines: ["지킴: 못 지킴", "실제: 검색은 고쳤고 속도 개선은 다음 주로 넘어감"])]),
        PriorityRecord(id: 2, writtenAt: at, approvedAt: at, decidedOn: "2026-12-01", checkOn: "2026-12-15",
                       isOverdue: true, original: original,
                       current: [PriorityValue(field: "일", values: ["독서 모임 기능을 이번 분기에 넣을지 다음 분기로 넘길지 정하기"])] + plan.dropFirst()),
        PriorityRecord(id: 1, redactedAt: at, writtenAt: at, approvedAt: at, decidedOn: nil, checkOn: nil),
    ]
}()

/// 백엔드 없이 우선순위 탭을 굽는다. scene: list(기본)·empty·overdue·form·confirm·correct
@MainActor
func renderPriorityPreview(path: String, scene: String, size: CGSize?, darkMode: Bool) -> Bool {
    let view: AnyView
    let defaultSize: CGSize
    switch scene {
    case "form", "confirm", "correct":
        defaultSize = CGSize(width: 600, height: 620)
        view = AnyView(formPreview(scene: scene))
    default:
        defaultSize = CGSize(width: 1100, height: 760)
        view = AnyView(VStack(spacing: 0) {
            ConsoleHeaderView(tab: .constant(.priority), status: .live)
            PriorityRecordsContent(
                records: scene == "empty" ? [] : previewRecords,
                selectedId: .constant(scene == "overdue" ? 2 : 3), isLoading: false,
                errorMessage: nil, notice: nil, onOpenForm: { _ in }, onExport: { _ in }, onRefresh: {}
            )
        })
    }
    let target = size ?? defaultSize
    let hostingView = NSHostingView(rootView: view.frame(width: target.width, height: target.height))
    hostingView.appearance = NSAppearance(named: darkMode ? .darkAqua : .aqua)
    hostingView.frame = NSRect(origin: .zero, size: target)
    hostingView.layoutSubtreeIfNeeded()
    guard let bitmap = hostingView.bitmapImageRepForCachingDisplay(in: hostingView.bounds) else { return false }
    hostingView.cacheDisplay(in: hostingView.bounds, to: bitmap)
    guard let data = bitmap.representation(using: .png, properties: [:]) else { return false }
    do {
        try data.write(to: URL(fileURLWithPath: path))
        return true
    } catch { return false }
}

private func formPreview(scene: String) -> some View {
    let record = previewRecords[0]
    var draft = scene == "correct" ? PriorityDraft(prefilling: .first, from: record) : PriorityDraft()
    if scene == "form" {
        draft.set("도서 앱 1월 출시 준비", field: .work, row: 0, part: 0)
        draft.set("검색 고치기", field: .first, row: 0, part: 0)
        draft.addRow(.first)
    }
    let problems = scene == "form" ? [PriorityProblem(field: "기준", raw: "", message: "적어 주세요")] : []
    let card = PriorityCard(previewId: "p1", lines: record.original + ["정한 날: 2026-12-29 · 정한 날 안 적음(적은 날로 봄)"])
    return PriorityFormContent(
        mode: scene == "correct" ? .correct(record) : .record,
        draft: .constant(draft), target: .constant(.first), problems: problems,
        notice: problems.isEmpty ? nil : "표시한 칸을 고쳐 주세요.",
        card: scene == "confirm" ? card : nil, isBusy: false,
        onPrepare: {}, onApply: {}, onBack: {}, onClose: {}
    )
}
