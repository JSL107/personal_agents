import ConsoleCore
import SwiftUI

private struct PendingWorkContextSave {
    let id: String
    let version: Int
    let document: WorkContextDocument
}

private struct PendingWorkCorrection {
    let id: String
    let reportListId: Int
    let itemId: Int
    let signalRevision: String
    let expectedVersion: Int
    let choice: WorkCorrectionChoice
    let note: String?
}

private struct PendingCorrectionDelete {
    let id: String
    let reportListId: Int
    let itemId: Int
    let expectedVersion: Int
    let signalRevision: String?
}

private struct PendingWorkGroupDecision {
    let id: String
    let reportListId: Int
    let key: String
    let members: [WorkGroupDecisionMember]
    let choice: WorkGroupDecisionChoice
    let expectedVersion: Int
}

struct WorkContextView: View {
    let client: ConsoleClient
    @Binding var hasChanges: Bool
    @Binding var isSaving: Bool
    private let isPreview: Bool
    @State private var document = WorkContextDocument()
    @State private var version = 0
    @State private var isLoading = true
    @State private var message: String?
    @State private var versions: [WorkContextVersionSummary] = []
    @State private var nextBefore: Int?
    @State private var isLoadingMore = false
    @State private var versionToRestore: Int?
    @State private var versionToDelete: Int?
    @State private var showRestoreConfirmation = false
    @State private var showDeleteConfirmation = false
    @State private var pendingSave: PendingWorkContextSave?
    @State private var noteHasChanges = false
    @State private var report: WorkContextReport?
    @State private var reportMessage: String?
    @State private var reportLoading = false
    @State private var correctingItemId: Int?
    @State private var correctionNotes: [Int: String] = [:]
    @State private var savedCorrectionNotes: [Int: String] = [:]
    @State private var correctionTitles: [Int: String] = [:]
    @State private var pendingCorrections: [Int: PendingWorkCorrection] = [:]
    @State private var pendingCorrectionDeletes: [Int: PendingCorrectionDelete] = [:]
    @State private var correctionDeleteTarget: PendingCorrectionDelete?
    @State private var showCorrectionDeleteConfirmation = false
    @State private var pendingGroupDecisions: [String: PendingWorkGroupDecision] = [:]
    @State private var decidingGroupKey: String?
    @State private var newRuleScope = "GLOBAL"
    @State private var newRuleRepository = ""
    @State private var newRuleEffect = "MINE"
    @State private var isRuleExpanded = false

    init(client: ConsoleClient, hasChanges: Binding<Bool>, isSaving: Binding<Bool>, preview: Bool = false) {
        self.client = client
        self._hasChanges = hasChanges
        self._isSaving = isSaving
        self.isPreview = preview
        self._isLoading = State(initialValue: !preview)
        self._isRuleExpanded = State(initialValue: preview)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.lg) {
            HStack {
                Text("업무 맥락 노트").font(.title2.bold()).foregroundStyle(CozyPalette.ink)
                Spacer()
                Button("변경사항 저장") { Task { await save() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(isLoading || isSaving || (!noteHasChanges && pendingSave == nil))
            }
            Text("역할과 책임, 함께 일하는 사람, 리뷰 방식을 기록해 주세요. 이대리가 보고를 작성할 때 참고합니다.")
                .foregroundStyle(.secondary)
            if let message {
                Text(message).foregroundStyle(.secondary)
            }
            if isLoading {
                ProgressView("업무 노트를 불러오는 중입니다")
                if message != nil {
                    Button("다시 불러오기") { Task { await load() } }
                }
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: Spacing.md) {
                        Text("나의 업무 맥락").font(Typography.sectionTitle)
                        if document.entries.isEmpty {
                            VStack(alignment: .leading, spacing: Spacing.sm) {
                                Text("아직 작성한 업무 노트가 없습니다.")
                                    .font(Typography.bodyEmphasis)
                                Text("예: 맡은 프로젝트와 역할, 동료의 담당 업무, 리뷰를 요청하는 방식")
                                    .font(Typography.body).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(Spacing.lg)
                            .background(CozyPalette.surface, in: RoundedRectangle(cornerRadius: Radius.panel))
                        }
                        ForEach(document.entries.indices, id: \.self) { index in
                            HStack(alignment: .top) {
                                TextEditor(text: textBinding(index))
                                    .font(Typography.editorBody)
                                    .frame(minHeight: Layout.editorMinHeight)
                                    .overlay(RoundedRectangle(cornerRadius: Radius.control).stroke(CozyPalette.outline.opacity(0.3)))
                                Button("삭제") {
                                    document.entries.remove(at: index)
                                    noteHasChanges = true
                                    updateHasChanges()
                                }
                            }
                            if let source = document.entries[index].source {
                                Text("출처: \(source)").font(Typography.caption).foregroundStyle(.secondary)
                            }
                            if document.entries[index].scope?.hasPrefix("agent-run:") == true {
                                Text("특정 보고에 대한 의견이라 일반 업무 맥락에는 사용하지 않습니다.")
                                    .font(Typography.caption).foregroundStyle(.secondary)
                                Button("일반 업무 맥락으로 사용") {
                                    document.entries[index].scope = nil
                                    noteHasChanges = true
                                    updateHasChanges()
                                }
                            }
                        }
                        Button { document.entries.append(WorkContextEntry(text: "")); noteHasChanges = true; updateHasChanges() } label: {
                            Label("항목 추가", systemImage: "plus")
                        }
                        Divider().padding(.vertical, Spacing.sm)
                        DisclosureGroup("업무 판정 기준 (\(document.rules.count)개)", isExpanded: $isRuleExpanded) {
                            ruleSection
                        }
                        DisclosureGroup("이전 내용") {
                            if versions.filter({ $0.version != version }).isEmpty {
                                Text("보관된 이전 내용이 없습니다.").foregroundStyle(.secondary)
                            }
                            ForEach(versions.filter({ $0.version != version }), id: \.version) { previous in
                                HStack {
                                    Text("버전 \(previous.version)")
                                    Spacer()
                                    Button("내용 불러오기") {
                                        versionToRestore = previous.version
                                        showRestoreConfirmation = true
                                    }
                                    Button("이력 삭제") {
                                        versionToDelete = previous.version
                                        showDeleteConfirmation = true
                                    }
                                }
                            }
                            if nextBefore != nil {
                                Button("이전 이력 더 보기") { Task { await loadMoreVersions() } }
                                    .disabled(isLoadingMore)
                            }
                        }
                        DisclosureGroup("오늘 아침 보고 항목 정정") {
                            reportSection
                        }
                    }
                }
                .disabled(isSaving)
            }
        }
        .frame(maxWidth: 840, maxHeight: .infinity, alignment: .topLeading)
        .padding(Spacing.xl)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(CozyPalette.canvas)
        .task {
            if !isPreview { await load() }
        }
        .alert("이전 내용을 불러올까요?", isPresented: $showRestoreConfirmation) {
            Button("취소", role: .cancel) { versionToRestore = nil }
            Button("불러오기") {
                if let previous = versionToRestore { Task { await restoreVersion(previous) } }
                versionToRestore = nil
            }
        } message: {
            Text("지금 편집 중인 내용은 이전 내용으로 바뀝니다. 불러온 내용은 저장하기 전까지 적용되지 않습니다.")
        }
        .alert("이전 이력을 삭제할까요?", isPresented: $showDeleteConfirmation) {
            Button("취소", role: .cancel) { versionToDelete = nil }
            Button("삭제", role: .destructive) { Task { await deleteVersion() } }
        } message: {
            Text("이 버전과 이를 바탕으로 만든 미적용 제안의 내용이 삭제됩니다. 현재 노트와 다른 버전의 내용, Slack에 이미 보낸 메시지는 유지됩니다.")
        }
        .alert("이 항목의 정정 이력을 삭제할까요?", isPresented: $showCorrectionDeleteConfirmation) {
            Button("취소", role: .cancel) { correctionDeleteTarget = nil }
            Button("정정 이력 삭제", role: .destructive) {
                if let target = correctionDeleteTarget {
                    Task { await deleteCorrections(target) }
                }
                correctionDeleteTarget = nil
            }
        } message: {
            Text("이 항목의 모든 정정 선택과 이유가 지워집니다. 현재 해당 항목은 확인 필요로 바뀔 수 있고 다른 항목은 유지됩니다. 이미 Slack으로 보낸 메시지는 남습니다.")
        }
    }

    @ViewBuilder
    private var ruleSection: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            Text("이 기준은 누구의 일인지 판단할 때 사용합니다. 내 차례와 승인 대기는 확인된 PR 상태에 따라 따로 판단합니다.")
                .font(Typography.body).foregroundStyle(.secondary)
            if document.rules.isEmpty {
                Text("저장된 판정 기준이 없습니다.").foregroundStyle(.secondary)
            }
            ForEach(document.rules.indices, id: \.self) { index in
                let rule = document.rules[index]
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    Text("\(ruleScopeLabel(rule)) · \(ruleSignalLabel(rule.signal)) → \(ruleEffectLabel(rule.effect))")
                    if !rule.exceptions.isEmpty {
                        Text("예외 항목: \(rule.exceptions.joined(separator: ", "))")
                            .font(Typography.caption).foregroundStyle(.secondary)
                    }
                    if let expiry = rule.expiresAt {
                        Text("만료: \(expiry)").font(Typography.caption).foregroundStyle(.secondary)
                    }
                    if rule.signal != "ALWAYS" {
                        Text("현재 아침 목록에서는 이 작성자·배정 신호를 판정에 사용하지 않습니다. 이 기준은 보존되지만 적용되지 않습니다.")
                            .font(Typography.caption).foregroundStyle(.secondary)
                    }
                    Button("이 기준 삭제") {
                        document.rules.remove(at: index)
                        noteHasChanges = true
                        updateHasChanges()
                    }
                }
                .padding(.vertical, Spacing.sm)
            }
            Divider()
            Text("새 기준 추가").font(.headline)
            VStack(alignment: .leading, spacing: Spacing.sm) {
                Text("적용 범위").font(Typography.bodyEmphasis)
                Picker("적용 범위", selection: $newRuleScope) {
                    Text("모든 업무").tag("GLOBAL")
                    Text("특정 GitHub 저장소").tag("REPOSITORY")
                }
                .labelsHidden()
                .frame(maxWidth: 320, alignment: .leading)
            }
            if newRuleScope == "REPOSITORY" {
                TextField("저장소 (예: schoolbell-e/api)", text: $newRuleRepository)
                if normalizedWorkContextRepository(newRuleRepository) == nil {
                    Text("GitHub 저장소를 owner/repo 형식으로 입력해 주세요.")
                        .font(Typography.caption).foregroundStyle(.secondary)
                }
            }
            VStack(alignment: .leading, spacing: Spacing.sm) {
                Text("업무 소유").font(Typography.bodyEmphasis)
                Picker("업무 소유", selection: $newRuleEffect) {
                    Text("내 일").tag("MINE")
                    Text("내 일 아님").tag("NOT_MINE")
                }
                .labelsHidden()
                .frame(maxWidth: 320, alignment: .leading)
            }
            Text("새 기준은 범위에 있는 항목에 항상 적용됩니다. 작성자·배정 여부는 현재 아침 목록에서 확인하지 않아 새 조건으로 추가할 수 없습니다.")
                .font(Typography.caption).foregroundStyle(.secondary)
            Button("기준 추가") { addRule() }
                .disabled(newRuleScope == "REPOSITORY" && normalizedWorkContextRepository(newRuleRepository) == nil)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Spacing.lg)
    }

    private func ruleScopeLabel(_ rule: WorkContextRule) -> String {
        switch rule.scope {
        case "GLOBAL": "모든 업무"
        case "REPOSITORY": "GitHub 저장소 \(rule.scopeKey ?? "범위 미지정")"
        case "PROJECT": "프로젝트 \(rule.scopeKey ?? "범위 미지정")"
        default: "알 수 없는 범위"
        }
    }

    private func ruleSignalLabel(_ signal: String) -> String {
        switch signal {
        case "ALWAYS": "항상"
        case "AUTHORED_BY_OWNER": "내가 작성한 항목일 때"
        case "ASSIGNED_TO_OWNER": "나에게 배정된 항목일 때"
        default: "알 수 없는 조건"
        }
    }

    private func ruleEffectLabel(_ effect: String) -> String {
        switch effect {
        case "MINE": "내 일"
        case "NOT_MINE": "내 일 아님"
        default: "알 수 없는 판정"
        }
    }

    private func addRule() {
        let scopeKey: String?
        if newRuleScope == "REPOSITORY" {
            guard let repository = normalizedWorkContextRepository(newRuleRepository) else { return }
            scopeKey = repository
        } else {
            scopeKey = nil
        }
        document.rules.append(WorkContextRule(
            scope: newRuleScope, scopeKey: scopeKey, signal: "ALWAYS", effect: newRuleEffect
        ))
        newRuleRepository = ""
        noteHasChanges = true
        updateHasChanges()
    }

    private func textBinding(_ index: Int) -> Binding<String> {
        Binding(get: {
            guard document.entries.indices.contains(index) else { return "" }
            return document.entries[index].text
        }, set: { text in
            guard document.entries.indices.contains(index) else { return }
            document.entries[index].text = text
            document.entries[index].source = nil
            document.entries[index].approvedAt = nil
            noteHasChanges = true
            updateHasChanges()
        })
    }

    private func load() async {
        message = nil
        do {
            if let current = try await client.fetchWorkContext() {
                document = current.document
                version = current.version
            }
            let page = try await client.fetchWorkContextVersions()
            versions = page.items
            nextBefore = page.nextBefore
            isLoading = false
            noteHasChanges = false
            updateHasChanges()
            await loadReport()
        } catch {
            message = "업무 노트를 불러오지 못했습니다. 연결 상태를 확인해 주세요."
        }
    }

    @ViewBuilder
    private var reportSection: some View {
        if reportLoading {
            ProgressView("저장된 아침 목록을 불러오는 중입니다")
        } else if let report {
            Text("\(report.kstDate) 저장된 아침 목록")
                .font(Typography.caption).foregroundStyle(.secondary)
            Text("정정은 수집된 일정과 GitHub 상태에 연결됩니다. Slack 대화의 변경은 자동으로 확인하지 못합니다.")
                .font(Typography.caption).foregroundStyle(.secondary)
            ForEach(workContextGroupCandidates(report.items)) { candidate in
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    Text("같은 일인지 확인 필요").font(.headline)
                    ForEach(candidate.members) { member in
                        HStack {
                            if let urlText = member.url,
                               let url = URL(string: urlText),
                               ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                                Link(member.title, destination: url)
                            } else {
                                Text(member.title)
                            }
                            Text(choiceLabel(member.latestChoice) ?? turnLabel(member.turn))
                                .font(Typography.caption).foregroundStyle(.secondary)
                        }
                    }
                    HStack {
                        Button("같은 일로 연결") {
                            Task { await decideGroup(candidate, reportListId: report.reportListId, choice: .confirmed) }
                        }
                        Button("별개 일") {
                            Task { await decideGroup(candidate, reportListId: report.reportListId, choice: .separate) }
                        }
                    }
                    .disabled(workGroupDecisionMembers(candidate) == nil || isSaving || reportLoading)
                    if decidingGroupKey == candidate.key {
                        ProgressView("연결 여부를 저장하는 중입니다")
                    }
                    if workGroupDecisionMembers(candidate) == nil {
                        Text("원본 PR의 상태 판본을 모두 확인하지 못해 연결 여부를 결정할 수 없습니다.")
                            .font(Typography.caption).foregroundStyle(.secondary)
                    }
                    Text("연결해도 PR 원본은 그대로 남고, 확인한 묶음은 저녁 집계에도 반영됩니다.")
                        .font(Typography.caption).foregroundStyle(.secondary)
                }
                .padding(.vertical, Spacing.sm)
            }
            if report.items.isEmpty {
                Text("이날 저장된 아침 항목이 없습니다.").foregroundStyle(.secondary)
            }
            ForEach(report.items) { item in
                VStack(alignment: .leading, spacing: Spacing.sm) {
                    if let urlText = item.url,
                       let url = URL(string: urlText),
                       ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                        Link(item.title, destination: url)
                    } else {
                        Text(item.title)
                    }
                    Text("현재 기록: \(choiceLabel(item.latestChoice) ?? turnLabel(item.turn))")
                        .font(Typography.caption).foregroundStyle(.secondary)
                    TextField("정정 이유 (선택)", text: Binding(
                        get: { correctionNotes[item.id] ?? "" },
                        set: { correctionNotes[item.id] = $0; updateHasChanges() }
                    ))
                    HStack {
                        ForEach(WorkCorrectionChoice.allCases, id: \.self) { choice in
                            Button(choiceLabel(choice) ?? "") {
                                Task { await correct(item: item, reportListId: report.reportListId, choice: choice) }
                            }
                            .disabled(item.signalRevision == nil || correctingItemId != nil || isSaving || reportLoading)
                        }
                        Button("정정 이력 삭제", role: .destructive) {
                            confirmCorrectionDelete(item: item, reportListId: report.reportListId)
                        }
                        .disabled(item.expectedVersion == 0 || correctingItemId != nil || isSaving || reportLoading)
                    }
                    if item.expectedVersion == 0 {
                        Text("이 항목에 저장된 정정 이력이 없습니다.")
                            .font(Typography.caption).foregroundStyle(.secondary)
                    }
                    if item.signalRevision == nil {
                        Text("현재 연결된 PR 상태를 확인하지 못해 정정할 수 없습니다. 다음 보고에서 다시 확인해 주세요.")
                            .font(Typography.caption).foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, Spacing.sm)
            }
        } else {
            Text("오늘 저장된 아침 목록이 없습니다.").foregroundStyle(.secondary)
        }
        ForEach(pendingGroupDecisions.keys.sorted(), id: \.self) { key in
            if let pending = pendingGroupDecisions[key] {
                let choice = pending.choice == .confirmed ? "같은 일로 연결" : "별개 일"
                let itemIds = pending.members.map { "#\($0.scheduleItemId)" }.joined(separator: ", ")
                HStack {
                    Text("결과 미확인: \(choice) · 항목 \(itemIds)")
                        .font(Typography.caption).foregroundStyle(.secondary)
                    Button("같은 요청으로 확인") {
                        Task { await retryGroupDecision(pending) }
                    }
                    .disabled(isSaving || reportLoading)
                }
            }
        }
        let visibleIds = Set(report?.items.map(\.id) ?? [])
        let orphanedIds = correctionNotes.keys.filter {
            !visibleIds.contains($0) && correctionNotes[$0] != savedCorrectionNotes[$0, default: ""]
        }.sorted()
        ForEach(orphanedIds, id: \.self) { itemId in
            VStack(alignment: .leading, spacing: Spacing.sm) {
                Text("현재 목록에서 사라진 항목: \(correctionTitles[itemId] ?? "#\(itemId)")")
                    .font(Typography.caption).foregroundStyle(.secondary)
                Text("이 메모는 전송할 수 없습니다. 필요한 내용을 복사한 뒤 지워 주세요.")
                    .font(Typography.caption).foregroundStyle(.secondary)
                TextField("미제출 정정 메모", text: Binding(
                    get: { correctionNotes[itemId] ?? "" },
                    set: { correctionNotes[itemId] = $0; updateHasChanges() }
                ))
            }
        }
        if let reportMessage {
            Text(reportMessage).font(Typography.caption).foregroundStyle(.secondary)
        }
        Button("목록 새로고침") { Task { await loadReport() } }
            .disabled(reportLoading || correctingItemId != nil || isSaving)
    }

    private func choiceLabel(_ choice: WorkCorrectionChoice?) -> String? {
        switch choice {
        case .myTurn: "내 차례"
        case .waitingOthers: "남 차례"
        case .notMine: "내 일 아님"
        case nil: nil
        }
    }

    private func turnLabel(_ turn: String) -> String {
        switch turn {
        case "MY_TURN": "내 차례"
        case "WAITING_OTHERS": "남 차례"
        default: "확인 필요"
        }
    }

    private func decideGroup(
        _ candidate: WorkContextGroupCandidate, reportListId: Int,
        choice: WorkGroupDecisionChoice
    ) async {
        guard !isSaving, !reportLoading else { return }
        if let pending = pendingGroupDecisions[candidate.key] {
            if pending.choice == choice {
                await retryGroupDecision(pending)
            } else {
                reportMessage = "앞선 연결·분리 요청의 결과를 먼저 확인해 주세요."
            }
            return
        }
        guard let members = workGroupDecisionMembers(candidate) else {
            reportMessage = "원본 PR의 상태 판본을 확인한 뒤 다시 시도해 주세요."
            return
        }
        isSaving = true
        decidingGroupKey = candidate.key
        defer { isSaving = false; decidingGroupKey = nil }
        do {
            let expectedVersion = try await client.fetchWorkGroupVersion(key: candidate.key)
            let pending = PendingWorkGroupDecision(
                id: UUID().uuidString, reportListId: reportListId,
                key: candidate.key, members: members, choice: choice,
                expectedVersion: expectedVersion
            )
            pendingGroupDecisions[candidate.key] = pending
            updateHasChanges()
            await sendGroupDecision(pending)
        } catch {
            reportMessage = "같은 일 결정의 현재 판본을 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 눌러 주세요."
        }
    }

    private func retryGroupDecision(_ pending: PendingWorkGroupDecision) async {
        guard !isSaving, !reportLoading else { return }
        isSaving = true
        decidingGroupKey = pending.key
        defer { isSaving = false; decidingGroupKey = nil }
        await sendGroupDecision(pending)
    }

    private func sendGroupDecision(_ pending: PendingWorkGroupDecision) async {
        do {
            let result = try await client.saveWorkGroupDecision(
                reportListId: pending.reportListId, key: pending.key,
                members: pending.members, choice: pending.choice,
                requestId: pending.id, expectedVersion: pending.expectedVersion
            )
            let refreshed = await loadReport()
            if !refreshed {
                reportMessage = "결정 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해 주세요."
                return
            }
            pendingGroupDecisions[pending.key] = nil
            updateHasChanges()
            if result.status == "APPLIED" {
                reportMessage = pending.choice == .confirmed
                    ? "같은 일로 연결했습니다. 원본 PR은 모두 유지됩니다."
                    : "별개 일로 표시했습니다."
            } else if result.status == "STALE" {
                reportMessage = "그동안 PR 상태나 묶음이 바뀌었습니다. 최신 목록을 확인해 주세요."
            } else {
                reportMessage = "같은 일 결정 요청이 충돌했습니다. 최신 목록을 확인해 주세요."
            }
        } catch {
            reportMessage = "결정 내용을 저장하거나 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해 주세요."
            updateHasChanges()
        }
    }

    private func todayKst() -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.timeZone = TimeZone(identifier: "Asia/Seoul")
        formatter.locale = Locale(identifier: "en_US_POSIX")
        return formatter.string(from: Date())
    }

    private func updateHasChanges() {
        let correctionHasChanges = correctionNotes.contains { itemId, text in
            text != savedCorrectionNotes[itemId, default: ""]
        }
        hasChanges = noteHasChanges || correctionHasChanges || !pendingCorrections.isEmpty || !pendingCorrectionDeletes.isEmpty || !pendingGroupDecisions.isEmpty
    }

    @discardableResult
    private func loadReport(submittedItemId: Int? = nil) async -> Bool {
        guard !reportLoading else { return false }
        reportLoading = true
        defer { reportLoading = false }
        do {
            let latest = try await client.fetchWorkContextReport(date: todayKst())
            let latestSavedNotes = Dictionary(uniqueKeysWithValues: (latest?.items ?? []).map {
                ($0.id, $0.note ?? "")
            })
            let mergedNotes = mergeWorkCorrectionDrafts(
                saved: savedCorrectionNotes, current: correctionNotes,
                latest: latestSavedNotes, submittedItemId: submittedItemId
            )
            for item in latest?.items ?? [] {
                correctionTitles[item.id] = item.title
            }
            report = latest
            savedCorrectionNotes = latestSavedNotes
            correctionNotes = mergedNotes
            updateHasChanges()
            reportMessage = nil
            return true
        } catch {
            reportMessage = "아침 보고 항목을 불러오지 못했습니다. 연결 상태를 확인해 주세요."
            return false
        }
    }

    private func correct(item: WorkContextReportItem, reportListId: Int, choice: WorkCorrectionChoice) async {
        guard correctingItemId == nil, !isSaving, !reportLoading,
              let revision = item.signalRevision else { return }
        let note = correctionNotes[item.id]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedNote = note?.isEmpty == true ? nil : note
        let pending: PendingWorkCorrection
        if let previous = pendingCorrections[item.id],
           previous.reportListId == reportListId,
           previous.signalRevision == revision,
           previous.expectedVersion == item.expectedVersion,
           previous.choice == choice,
           previous.note == normalizedNote {
            pending = previous
        } else {
            pending = PendingWorkCorrection(
                id: UUID().uuidString, reportListId: reportListId, itemId: item.id,
                signalRevision: revision, expectedVersion: item.expectedVersion,
                choice: choice, note: normalizedNote
            )
        }
        pendingCorrections[item.id] = pending
        updateHasChanges()
        correctingItemId = item.id
        isSaving = true
        defer { correctingItemId = nil; isSaving = false }
        do {
            let result = try await client.saveWorkCorrection(
                reportListId: pending.reportListId, itemId: pending.itemId,
                signalRevision: pending.signalRevision, expectedVersion: pending.expectedVersion,
                requestId: pending.id, choice: pending.choice, note: pending.note
            )
            let refreshed = await loadReport(submittedItemId: result.status == "APPLIED" ? item.id : nil)
            if refreshed {
                reportMessage = result.status == "APPLIED"
                    ? "이 항목의 정정을 저장했습니다."
                    : "그동안 보고 항목이 바뀌었습니다. 최신 목록을 확인해 주세요."
                pendingCorrections[item.id] = nil
                updateHasChanges()
            } else {
                reportMessage = "정정 결과를 확인하지 못했습니다. 같은 선택을 다시 누르거나 목록을 새로고침해 주세요."
            }
        } catch {
            reportMessage = "정정을 저장하거나 결과를 확인하지 못했습니다. 같은 선택을 다시 누르면 저장 결과를 확인합니다."
            updateHasChanges()
        }
    }

    private func confirmCorrectionDelete(item: WorkContextReportItem, reportListId: Int) {
        guard item.expectedVersion > 0, !isSaving, !reportLoading else { return }
        let target: PendingCorrectionDelete
        if let previous = pendingCorrectionDeletes[item.id],
           previous.reportListId == reportListId,
           previous.expectedVersion == item.expectedVersion,
           previous.signalRevision == item.signalRevision {
            target = previous
        } else {
            target = PendingCorrectionDelete(
                id: UUID().uuidString, reportListId: reportListId,
                itemId: item.id, expectedVersion: item.expectedVersion,
                signalRevision: item.signalRevision
            )
        }
        correctionDeleteTarget = target
        showCorrectionDeleteConfirmation = true
    }

    private func deleteCorrections(_ target: PendingCorrectionDelete) async {
        guard !isSaving, !reportLoading else {
            reportMessage = "목록이 갱신 중입니다. 다시 눌러 주세요."
            return
        }
        pendingCorrectionDeletes[target.itemId] = target
        updateHasChanges()
        isSaving = true
        defer { isSaving = false }
        do {
            let result = try await client.deleteWorkCorrections(
                reportListId: target.reportListId, itemId: target.itemId,
                expectedVersion: target.expectedVersion, requestId: target.id,
                signalRevision: target.signalRevision
            )
            guard result.scope == "ALL_ITEM_CORRECTIONS" else {
                reportMessage = "삭제 범위를 확인하지 못했습니다. 목록을 확인해 주세요."
                return
            }
            let refreshed = await loadReport()
            if !refreshed {
                reportMessage = "삭제 결과를 확인하지 못했습니다. 같은 항목에서 다시 눌러 결과를 확인해 주세요."
                return
            }
            pendingCorrectionDeletes[target.itemId] = nil
            if result.status == "APPLIED" {
                pendingCorrections[target.itemId] = nil
                reportMessage = "이 항목의 정정 이력을 삭제했습니다."
            } else if result.status == "STALE" {
                reportMessage = "그동안 항목이 바뀌었습니다. 최신 목록을 확인해 주세요."
            } else {
                reportMessage = "삭제 요청이 다른 요청과 충돌했습니다. 최신 목록을 확인해 주세요."
            }
            updateHasChanges()
        } catch {
            reportMessage = "정정 이력을 삭제하거나 결과를 확인하지 못했습니다. 같은 항목에서 다시 누르면 같은 요청으로 확인합니다."
            updateHasChanges()
        }
    }

    private func save() async {
        guard !isSaving, noteHasChanges || pendingSave != nil else { return }
        let pending: PendingWorkContextSave
        if let previous = pendingSave, previous.version == version, previous.document == document {
            pending = previous
        } else {
            pending = PendingWorkContextSave(id: UUID().uuidString, version: version, document: document)
        }
        pendingSave = pending
        isSaving = true
        defer { isSaving = false }
        do {
            let result = try await client.saveWorkContext(version: pending.version, document: pending.document, requestId: pending.id)
            if result.status == "APPLIED", let savedVersion = result.version {
                let currentResult: ActiveWorkContext?
                do {
                    currentResult = try await client.fetchWorkContext()
                } catch {
                    message = "저장은 완료됐지만 현재 노트를 확인하지 못했습니다. 다시 저장을 눌러 확인해 주세요."
                    return
                }
                guard let current = currentResult else {
                    message = "저장은 완료됐지만 현재 노트를 확인하지 못했습니다. 다시 저장을 눌러 확인해 주세요."
                    return
                }
                document = current.document
                version = current.version
                noteHasChanges = false
                updateHasChanges()
                pendingSave = nil
                message = current.version == savedVersion
                    ? "업무 노트를 저장했습니다."
                    : "저장한 뒤 다른 변경이 있어 최신 노트를 불러왔습니다."
                await refreshVersions()
            } else if result.status == "STALE" {
                message = "다른 곳에서 노트가 바뀌었습니다. 작성한 내용을 복사한 뒤 화면을 다시 열어 확인해 주세요."
            } else {
                message = "업무 노트를 저장하지 못했습니다."
            }
        } catch {
            message = "업무 노트를 저장하지 못했습니다. 연결 상태와 내용의 길이를 확인해 주세요."
        }
    }

    private func refreshVersions() async {
        do {
            let page = try await client.fetchWorkContextVersions()
            versions = page.items
            nextBefore = page.nextBefore
        }
        catch { message = "노트는 저장했지만 이전 이력을 불러오지 못했습니다." }
    }

    private func loadMoreVersions() async {
        guard let before = nextBefore, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        do {
            let page = try await client.fetchWorkContextVersions(before: before)
            versions.append(contentsOf: page.items)
            nextBefore = page.nextBefore
        } catch {
            message = "이전 이력을 더 불러오지 못했습니다."
        }
    }

    private func restoreVersion(_ target: Int) async {
        guard !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            guard let previous = try await client.fetchWorkContextVersion(target) else {
                message = "이전 이력을 찾을 수 없습니다."
                return
            }
            document = previous.document
            noteHasChanges = true
            updateHasChanges()
            message = "이전 내용을 불러왔습니다. 확인한 뒤 저장해 주세요."
        } catch {
            message = "이전 내용을 불러오지 못했습니다."
        }
    }

    private func deleteVersion() async {
        guard let target = versionToDelete, !isSaving else { return }
        versionToDelete = nil
        isSaving = true
        defer { isSaving = false }
        do {
            if try await client.deleteWorkContextVersion(target) {
                versions.removeAll { $0.version == target }
                message = "이전 이력을 삭제했습니다."
            } else {
                message = "이 이력은 삭제할 수 없습니다."
            }
        } catch {
            message = "이력을 삭제하지 못했습니다."
        }
    }
}
