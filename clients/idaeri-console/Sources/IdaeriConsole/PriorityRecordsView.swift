import AppKit
import ConsoleCore
import SwiftUI

/// 우선순위 기록 탭 — 목록·상세를 보고, 적기·결과·수정·가림은 시트에서 한다.
struct PriorityRecordsView: View {
    let client: ConsoleClient
    /// 시트를 여는 동안 참. 마스코트가 탭을 바꿔 적던 내용이 사라지는 것을 막는다.
    @Binding var isEditing: Bool
    @State private var records: [PriorityRecord] = []
    @State private var selectedId: Int?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var notice: String?
    @State private var form: PriorityFormMode?

    var body: some View {
        PriorityRecordsContent(
            records: records, selectedId: $selectedId, isLoading: isLoading,
            errorMessage: errorMessage, notice: notice,
            onOpenForm: { mode in
                notice = nil
                isEditing = true
                form = mode
            },
            onExport: { number in Task { await export(number: number) } },
            onRefresh: { Task { await load() } }
        )
        .task { await load() }
        .sheet(item: $form, onDismiss: {
            isEditing = false
            // 저장되고 답만 못 받았을 수 있어 그냥 닫아도 다시 읽는다.
            Task { await load() }
        }) { mode in
            PriorityFormSheet(client: client, mode: mode) { notice = $0 }
        }
        .onDisappear { isEditing = false }
    }

    private func load() async {
        isLoading = true
        errorMessage = nil
        do {
            records = try await client.fetchPriorityRecords()
            if !records.contains(where: { $0.id == selectedId }) { selectedId = records.first?.id }
        } catch {
            errorMessage = priorityFailureText(error)
        }
        isLoading = false
    }

    private func export(number: Int?) async {
        do {
            let markdown = try await client.exportPriorityRecords(number: number)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(markdown, forType: .string)
            notice = number.map { "\($0)번 기록을 복사했어요. 원하는 곳에 붙여 넣으세요." }
                ?? "전체 기록을 복사했어요. 원하는 곳에 붙여 넣으세요."
        } catch {
            notice = priorityFailureText(error)
        }
    }
}

func priorityFailureText(_ error: Error) -> String {
    if let refused = error as? PriorityRequestError { return refused.message }
    if isRequestTimeout(error) { return "응답이 늦어요. 잠시 뒤 목록을 새로 고쳐 확인해 주세요." }
    return "이대리에 연결하지 못했어요. 이대리가 실행 중인지 확인해 주세요."
}

/// 렌더 fixture 에서도 실제 화면과 같은 목록·상세를 쓴다.
struct PriorityRecordsContent: View {
    let records: [PriorityRecord]
    @Binding var selectedId: Int?
    let isLoading: Bool
    let errorMessage: String?
    let notice: String?
    let onOpenForm: (PriorityFormMode) -> Void
    let onExport: (Int?) -> Void
    let onRefresh: () -> Void

    private var selected: PriorityRecord? { records.first { $0.id == selectedId } }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.lg) {
            HStack(spacing: Spacing.sm) {
                Text("우선순위 기록").font(.title2.bold()).foregroundStyle(CozyPalette.ink)
                Spacer()
                Button(action: onRefresh) { Label("새로고침", systemImage: "arrow.clockwise") }
                    .disabled(isLoading)
                Button("전체 복사") { onExport(nil) }
                    .disabled(records.isEmpty)
                    .help("모든 기록을 마크다운으로 복사합니다")
                Button { onOpenForm(.record) } label: { Label("새 기록", systemImage: "plus") }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut("n", modifiers: .command)
            }
            if let notice {
                Text(notice).font(Typography.body).foregroundStyle(CozyPalette.ink)
                    .textSelection(.enabled)
            }
            if let errorMessage {
                message(errorMessage, detail: "새로고침을 누르면 다시 시도합니다.")
            } else if isLoading && records.isEmpty {
                ProgressView("기록을 불러오는 중입니다").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if records.isEmpty {
                message("아직 기록이 없어요", detail: "무엇을 먼저 하고 무엇을 미뤘는지 적어 두면, 나중에 결과와 함께 다시 볼 수 있어요.")
            } else {
                HStack(alignment: .top, spacing: Spacing.lg) {
                    list.frame(width: 240)
                    if let selected {
                        PriorityRecordDetail(record: selected, onOpenForm: onOpenForm, onExport: onExport)
                            .id(selected.id)
                    }
                }
            }
        }
        .padding(Spacing.lg)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(CozyPalette.canvas)
    }

    private func message(_ title: String, detail: String) -> some View {
        VStack(spacing: Spacing.sm) {
            Text(title).font(Typography.emptyStateTitle).foregroundStyle(CozyPalette.ink)
            Text(detail).font(Typography.body).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var list: some View {
        ScrollView {
            ListPanel {
                ForEach(Array(records.enumerated()), id: \.element.id) { index, record in
                    if index > 0 { Divider() }
                    Button { selectedId = record.id } label: { row(record) }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(record.id == selectedId ? .isSelected : [])
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: Radius.panel, style: .continuous))
        }
    }

    private func row(_ record: PriorityRecord) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(record.title).font(Typography.bodyEmphasis)
                .foregroundStyle(record.isRedacted ? Color.secondary : CozyPalette.ink)
                .lineLimit(2)
            HStack(spacing: Spacing.xs) {
                Circle().fill(record.statusColor).frame(width: Stroke.dot, height: Stroke.dot)
                Text(record.statusLabel)
                Spacer(minLength: Spacing.xs)
                Text("\(record.id)번")
            }
            .font(Typography.caption).foregroundStyle(.secondary)
        }
        .padding(Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(record.id == selectedId ? CozyPalette.butter.opacity(0.24) : Color.clear)
        .contentShape(Rectangle())
    }
}

extension PriorityRecord {
    /// 색만으로 뜻을 전하지 않는다 — 늘 `statusLabel` 옆에 선다.
    var statusColor: Color {
        if isRedacted { return .secondary.opacity(0.4) }
        if hasResult { return kept == "못 지킴" ? .red : ConsoleAgentState.completed.accentColor }
        return isOverdue ? CozyPalette.apricot : .secondary.opacity(0.6)
    }
}

/// 정한 순서와 실제로 일어난 일을 나란히 놓는다. 이 기록을 남기는 까닭이 그 둘의 차이다.
private struct PriorityRecordDetail: View {
    let record: PriorityRecord
    let onOpenForm: (PriorityFormMode) -> Void
    let onExport: (Int?) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Spacing.lg) {
                heading
                if record.isRedacted {
                    Text("내용을 지운 기록이에요. 번호와 시각만 남아 있어요.").foregroundStyle(.secondary)
                } else {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .top, spacing: Spacing.lg) {
                            plan.frame(minWidth: 260)
                            outcome.frame(minWidth: 260)
                        }
                        VStack(alignment: .leading, spacing: Spacing.lg) { plan; outcome }
                    }
                    if !record.changes.isEmpty { lines("바뀐 값", record.changes) }
                    lines("처음 결정", record.original)
                    ForEach(Array(record.entries.enumerated()), id: \.offset) { _, entry in
                        lines("\(entry.kind) \(deliveryTimestamp(entry.writtenAt))", entry.lines)
                    }
                }
            }
            .padding(.trailing, Spacing.sm)
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: Spacing.sm) {
            Text(record.title).font(.title3.bold()).foregroundStyle(CozyPalette.ink)
                .textSelection(.enabled)
            if let decidedOn = record.decidedOn, let checkOn = record.checkOn {
                Text("\(decidedOn)에 정함, \(checkOn)에 확인").font(Typography.body).foregroundStyle(.secondary)
            }
            if !record.dateNotes.isEmpty {
                Text(record.dateNotes.joined(separator: ", ")).font(Typography.caption).foregroundStyle(.secondary)
            }
            if !record.isRedacted {
                HStack(spacing: Spacing.sm) {
                    if record.hasResult {
                        Button("결과 다시 적기") { onOpenForm(.result(record)) }
                    } else {
                        Button("결과 적기") { onOpenForm(.result(record)) }.buttonStyle(.borderedProminent)
                    }
                    Button("수정") { onOpenForm(.correct(record)) }
                    Button("복사") { onExport(record.id) }
                    Button("가림", role: .destructive) { onOpenForm(.redact(record)) }
                        .help("이 기록의 내용을 모두 지웁니다. 되돌릴 수 없습니다")
                }
            }
        }
    }

    private var plan: some View {
        panel("정한 순서") {
            tasks(.first)
            tasks(.later)
            tasks(.never)
            pair("기준", record.values(.criterion))
            pair("정한 사람", record.values(.decider))
        }
    }

    private var outcome: some View {
        panel("실제") {
            if record.kept == nil {
                Text("아직 적은 결과가 없어요.").font(Typography.body).foregroundStyle(.secondary)
            }
            pair("지킴", record.values(.kept))
            pair("어떻게 됐나", record.values(.actual))
            pair("미룬 일", record.values(.delayed))
            pair("정할 때 숫자", record.values(.metric))
            pair("결과 숫자", record.values(.resultMetric))
            if record.kept != nil {
                let evidence = record.values(.evidence)
                pair("근거", evidence.isEmpty ? ["본인 기록"] : evidence)
            }
        }
    }

    private func panel<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        ListPanel {
            VStack(alignment: .leading, spacing: Spacing.md) {
                Text(title).font(Typography.sectionTitle).foregroundStyle(CozyPalette.ink)
                content()
            }
            .padding(Spacing.lg)
        }
    }

    @ViewBuilder
    private func tasks(_ field: PriorityField) -> some View {
        pair(field.rawValue, record.values(field))
    }

    @ViewBuilder
    private func pair(_ label: String, _ values: [String]) -> some View {
        if !values.isEmpty {
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(label).font(Typography.caption).foregroundStyle(.secondary)
                ForEach(Array(values.enumerated()), id: \.offset) { _, value in
                    Text(value).font(Typography.body).foregroundStyle(CozyPalette.ink).textSelection(.enabled)
                }
            }
        }
    }

    private func lines(_ title: String, _ values: [String]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(title).font(Typography.sectionTitle).foregroundStyle(CozyPalette.ink)
            ForEach(Array(values.enumerated()), id: \.offset) { _, value in
                Text(value).font(Typography.body).foregroundStyle(.secondary).textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 서버의 UTC 시각을 한국 시각 `2026-12-29 12:00` 으로 쓴다.
private func deliveryTimestamp(_ value: String) -> String {
    guard let date = deliveryDate(value) else { return value }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(identifier: "Asia/Seoul")
    formatter.dateFormat = "yyyy-MM-dd HH:mm"
    return formatter.string(from: date)
}
