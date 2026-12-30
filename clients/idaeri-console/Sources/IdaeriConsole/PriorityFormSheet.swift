import ConsoleCore
import SwiftUI

enum PriorityFormMode: Identifiable {
    case record
    case result(PriorityRecord)
    case correct(PriorityRecord)
    case redact(PriorityRecord)

    var id: String { "\(command)-\(record?.id ?? 0)" }

    var record: PriorityRecord? {
        switch self {
        case .record: return nil
        case let .result(record), let .correct(record), let .redact(record): return record
        }
    }

    /// 서버 `PriorityCommand` 값.
    var command: String {
        switch self {
        case .record: return "기록"
        case .result: return "결과"
        case .correct: return "수정"
        case .redact: return "가림"
        }
    }

    var title: String {
        switch self {
        case .record: return "새 우선순위 기록"
        case let .result(record): return "\(record.id)번 결과 적기"
        case let .correct(record): return "\(record.id)번 수정"
        case let .redact(record): return "\(record.id)번 가림"
        }
    }

    var isRedact: Bool {
        if case .redact = self { return true }
        return false
    }
}

/// 적기 → 확인 → 적용. 적용을 눌러야 저장된다.
struct PriorityFormSheet: View {
    let client: ConsoleClient
    let mode: PriorityFormMode
    let onFinished: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var draft = PriorityDraft()
    @State private var target: PriorityField?
    @State private var problems: [PriorityProblem] = []
    @State private var notice: String?
    @State private var card: PriorityCard?
    @State private var isBusy = false
    @State private var showCloseConfirmation = false

    var body: some View {
        PriorityFormContent(
            mode: mode, draft: $draft, target: targetSelection, problems: problems,
            notice: notice, card: card, isBusy: isBusy,
            onPrepare: { Task { await prepare() } },
            onApply: { Task { await apply() } },
            onBack: { Task { await discardCard() } },
            onClose: close
        )
        .interactiveDismissDisabled(isBusy || card != nil || !draft.isEmpty)
        .alert("적던 내용을 버릴까요?", isPresented: $showCloseConfirmation) {
            Button("계속 적기", role: .cancel) {}
            Button("버리기", role: .destructive) { dismiss() }
        }
        .task { if mode.isRedact { await prepare() } }
    }

    /// 고칠 칸을 고르면 지금 값으로 채운다. 종류·이유는 남긴다.
    private var targetSelection: Binding<PriorityField?> {
        Binding(get: { target }, set: { field in
            guard let field, field != target, let record = mode.record else { return }
            var next = PriorityDraft(prefilling: field, from: record)
            for kept in [PriorityField.correctionType, .reason] {
                next.set(draft.rows(kept)[0][0], field: kept, row: 0, part: 0)
            }
            target = field
            draft = next
            problems = []
        })
    }

    private var fields: [PriorityField] {
        switch mode {
        case .record: return PriorityField.decision
        case .result: return PriorityField.result
        case .correct: return target.map { [$0] } ?? []
        case .redact: return []
        }
    }

    private func prepare() async {
        problems = draft.separatorProblems(fields)
        notice = nil
        guard problems.isEmpty else {
            notice = "표시한 칸을 고쳐 주세요."
            return
        }
        let lines: [PriorityLine]
        if case .correct = mode {
            guard let target else {
                notice = "고칠 칸을 골라 주세요."
                return
            }
            lines = draft.correctionLines(target: target)
        } else {
            lines = draft.lines(fields)
        }
        isBusy = true
        do {
            let result = try await client.preparePriorityCard(
                command: mode.command, number: mode.record?.id, lines: lines
            )
            problems = result.problems
            notice = result.notice
            card = result.previewId == nil ? nil : result
        } catch {
            notice = priorityFailureText(error)
        }
        isBusy = false
    }

    private func apply() async {
        guard let previewId = card?.previewId else { return }
        isBusy = true
        notice = nil
        do {
            let message = try await client.applyPriorityCard(previewId: previewId)
            onFinished(message)
            dismiss()
        } catch {
            notice = priorityFailureText(error)
        }
        isBusy = false
    }

    /// 확인을 그만두면 서버의 카드 내용도 비운다. 못 비우면 승인 목록에서 옛 내용을 적용할 수 있어 카드를 쥐고 다시 하게 한다.
    private func discardCard() async {
        guard let previewId = card?.previewId else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            try await client.cancelPriorityCard(previewId: previewId)
        } catch let refused as PriorityRequestError where refused.isAlreadyApplied {
            onFinished(refused.message)
            dismiss()
            return
        } catch {
            notice = "확인 카드를 아직 지우지 못했어요. 잠시 뒤 다시 눌러 주세요. 그냥 닫으면 카드가 최대 24시간 승인 목록에 남아요."
            return
        }
        notice = nil
        card = nil
        if mode.isRedact { dismiss() }
    }

    private func close() {
        if draft.isEmpty {
            dismiss()
        } else {
            showCloseConfirmation = true
        }
    }
}

struct PriorityFormContent: View {
    let mode: PriorityFormMode
    @Binding var draft: PriorityDraft
    @Binding var target: PriorityField?
    let problems: [PriorityProblem]
    let notice: String?
    let card: PriorityCard?
    let isBusy: Bool
    let onPrepare: () -> Void
    let onApply: () -> Void
    let onBack: () -> Void
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.lg) {
            Text(card == nil ? mode.title : "이대로 \(mode.isRedact ? "지울까요" : "저장할까요")?")
                .font(.title3.bold()).foregroundStyle(CozyPalette.ink)
            ScrollView {
                VStack(alignment: .leading, spacing: card == nil ? Spacing.lg : Spacing.sm) {
                    if let card {
                        ForEach(Array(card.lines.enumerated()), id: \.offset) { _, line in
                            Text(line).font(Typography.body).foregroundStyle(CozyPalette.ink)
                                .textSelection(.enabled)
                        }
                    } else {
                        form
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.trailing, Spacing.sm)
                .disabled(isBusy)
            }
            if let notice {
                Text(notice).font(Typography.body).foregroundStyle(.red)
            }
            footer
        }
        .padding(Spacing.xl)
        .frame(width: 600, height: mode.isRedact ? 300 : 620)
        .background(CozyPalette.canvas)
    }

    private var footer: some View {
        HStack(spacing: Spacing.sm) {
            if isBusy { ProgressView().controlSize(.small) }
            Spacer()
            if card != nil {
                // 취소·적용이 계속 실패해도 창에 갇히지 않게 한다.
                if notice != nil { Button("닫기", action: onClose) }
                Button(mode.isRedact ? "취소" : "돌아가서 고치기", action: onBack)
                    .keyboardShortcut(.cancelAction)
                if mode.isRedact {
                    Button("내용 지우기", role: .destructive, action: onApply)
                } else {
                    Button("적용", action: onApply)
                        .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                }
            } else {
                Button("닫기", action: onClose).keyboardShortcut(.cancelAction)
                if !mode.isRedact {
                    Button("확인하기", action: onPrepare)
                        .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                }
            }
        }
        .disabled(isBusy)
    }

    @ViewBuilder
    private var form: some View {
        switch mode {
        case .record:
            companyNotice
            editors([.work, .decider, .criterion])
            editors([.first, .later, .never])
            Text("나중과 안 함 가운데 하나는 적어야 해요.").font(Typography.caption).foregroundStyle(.secondary)
            editors([.decidedOn, .checkOn, .metric])
        case .result:
            companyNotice
            editors(PriorityField.result)
        case .correct:
            Text("처음 결정은 지워지지 않고 고친 내용이 뒤에 쌓여요.").font(Typography.body).foregroundStyle(.secondary)
            companyNotice
            editors([.correctionType])
            targetPicker
            if let target { editors([target], problemField: .newValue) }
            editors([.reason])
        case .redact:
            EmptyView()
        }
    }

    private var companyNotice: some View {
        Text("회사 정보는 빼고, 사람은 역할로 적어 주세요").font(Typography.body).foregroundStyle(.secondary)
    }

    private var targetPicker: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("고칠 칸").font(Typography.bodyEmphasis)
            Picker("고칠 칸", selection: $target) {
                Text("고르기").tag(PriorityField?.none)
                ForEach(PriorityField.decision, id: \.self) { Text($0.rawValue).tag(Optional($0)) }
                if mode.record?.kept != nil {
                    Divider()
                    ForEach(PriorityField.result, id: \.self) { Text($0.rawValue).tag(Optional($0)) }
                }
            }
            .labelsHidden().frame(maxWidth: 260, alignment: .leading)
            problemText(.target)
        }
    }

    private func editors(_ fields: [PriorityField], problemField: PriorityField? = nil) -> some View {
        ForEach(fields, id: \.self) { field in
            VStack(alignment: .leading, spacing: Spacing.xs) {
                Text(field.rawValue).font(Typography.bodyEmphasis)
                if field.choices.isEmpty {
                    rows(field)
                } else {
                    choicePicker(field)
                }
                problemText(problemField ?? field)
                // 구분자 검사는 고르기 전의 칸 이름으로 온다.
                if problemField != nil { problemText(field) }
            }
        }
    }

    private func choicePicker(_ field: PriorityField) -> some View {
        Picker(field.rawValue, selection: text(field, row: 0, part: 0)) {
            Text("고르기").tag("")
            ForEach(field.choices, id: \.self) { Text($0).tag($0) }
        }
        .labelsHidden().frame(maxWidth: 260, alignment: .leading)
    }

    @ViewBuilder
    private func rows(_ field: PriorityField) -> some View {
        let current = draft.rows(field)
        ForEach(current.indices, id: \.self) { row in
            HStack(spacing: Spacing.sm) {
                ForEach(field.parts.indices, id: \.self) { part in
                    TextField(field.parts[part], text: text(field, row: row, part: part))
                        .textFieldStyle(.roundedBorder)
                        .accessibilityLabel("\(field.rawValue) \(field.parts[part])")
                        .frame(maxWidth: field == .first && part > 0 ? 130 : .infinity)
                }
                if field.isRepeatable && current.count > 1 {
                    Button { draft.removeRow(field, at: row) } label: { Image(systemName: "minus.circle") }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("\(field.rawValue) \(row + 1)번째 줄 지우기")
                }
            }
        }
        if field.isRepeatable {
            Button { draft.addRow(field) } label: { Label("줄 추가", systemImage: "plus") }
                .buttonStyle(.borderless).font(Typography.caption)
                .accessibilityLabel("\(field.rawValue) 줄 추가")
        }
    }

    private func text(_ field: PriorityField, row: Int, part: Int) -> Binding<String> {
        Binding(
            get: {
                let rows = draft.rows(field)
                guard rows.indices.contains(row), rows[row].indices.contains(part) else { return "" }
                return rows[row][part]
            },
            set: { draft.set($0, field: field, row: row, part: part) }
        )
    }

    @ViewBuilder
    private func problemText(_ field: PriorityField) -> some View {
        ForEach(Array(problems.filter { $0.field == field.rawValue }.enumerated()), id: \.offset) { _, problem in
            Text(problem.raw.isEmpty ? problem.message : "\(problem.raw): \(problem.message)")
                .font(Typography.caption).foregroundStyle(.red)
        }
    }
}
