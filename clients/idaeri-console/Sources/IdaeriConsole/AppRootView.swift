import ConsoleCore
import SwiftUI

// 백엔드의 보관된 작업 제안과 앱의 제안 카드를 같은 30분에 만료시킨다.
private let answeredCommandTTL: TimeInterval = 30 * 60

/// 콘솔 루트. 공유 ConsoleStore 의 연결(스냅샷+SSE+백오프)을 소유하고,
/// 캘린더·대시보드·보고서·에이전트 탭을 전환한다. 모든 탭이 같은 store 를 관측한다.
struct AppRootView: View {
    let client: ConsoleClient
    let baseURLLabel: String

    @ObservedObject var store: ConsoleStore
    @State private var status: ConnectionStatus = .connecting
    /// 마지막으로 스냅샷을 다시 받은 시각. 상태 변경이 몰릴 때 요청 폭주를 막는 최소 간격 기준.
    @State private var lastResyncAt: Date?
    /// 마지막으로 원장을 받은 시각. 원장은 하루 단위로만 바뀌는데 `agent_run` 전량을 훑으므로
    /// 30초 재동기화마다 부르지 않는다.
    @State private var lastLedgerAt: Date?
    /// 첫 화면은 캘린더다(2026-09-18 결정) — 마감·신청·예약을 Slack 에 등록한 뒤 이 화면에서
    /// 확인하는 것이 목표라, 앱을 열자마자 그 확인이 보여야 한다.
    @State private var tab: ConsoleTab = .calendar
    @State private var workContextHasChanges = false
    @State private var workContextIsSaving = false
    @State private var priorityIsEditing = false
    @State private var pendingTab: ConsoleTab?
    @State private var showDiscardConfirmation = false

    private var tabSelection: Binding<ConsoleTab> {
        Binding(get: { tab }, set: { selected in
            if tab == .workContext && workContextIsSaving { return }
            if tab == .priority && priorityIsEditing { return }
            if tab == .workContext && selected != tab && workContextHasChanges {
                pendingTab = selected
                showDiscardConfirmation = true
            } else {
                tab = selected
            }
        })
    }

    var body: some View {
        VStack(spacing: 0) {
            ConsoleHeaderView(tab: tabSelection, status: status)
                .disabled(workContextIsSaving)

            switch tab {
            case .calendar:
                CalendarView(store: store, client: client, baseURLLabel: baseURLLabel, connection: status)
            case .dashboard:
                DashboardView(
                    store: store,
                    status: status,
                    baseURLLabel: baseURLLabel,
                    onApprove: approve,
                    onReject: reject,
                    onInject: inject,
                    onRetryRun: retryRun,
                    onShowAgents: { tabSelection.wrappedValue = .agents }
                )
            case .reports:
                ReportsView(client: client)
            case .workContext:
                WorkContextView(client: client, hasChanges: $workContextHasChanges, isSaving: $workContextIsSaving)
            case .priority:
                PriorityRecordsView(client: client, isEditing: $priorityIsEditing)
            case .agents:
                AgentStatusView(
                    store: store,
                    status: status,
                    baseURLLabel: baseURLLabel,
                    onSend: { text, agentTypeHint in sendCommand(text: text, agentTypeHint: agentTypeHint) },
                    onApprove: approve,
                    onReject: reject,
                    onRetryRun: retryRun
                )
            }
        }
        .background(CozyPalette.canvas)
        .frame(minWidth: Layout.windowMinWidth, minHeight: Layout.windowMinHeight)
        .alert("저장하지 않은 변경이 있습니다", isPresented: $showDiscardConfirmation) {
            Button("계속 편집", role: .cancel) { pendingTab = nil }
            Button("변경 버리고 이동", role: .destructive) {
                workContextHasChanges = false
                if let pendingTab { tab = pendingTab }
                pendingTab = nil
            }
        } message: {
            Text("다른 화면으로 이동하면 저장하지 않은 업무 노트·정정 메모와 결과를 확인하지 못한 정정·삭제·연결 요청이 사라집니다.")
        }
        .onReceive(NotificationCenter.default.publisher(for: .idaeriMascotCommand)) { notification in
            guard let text = notification.userInfo?["text"] as? String else {
                return
            }
            sendCommand(text: text, agentTypeHint: nil, persona: "USAGI")
        }
        .onReceive(NotificationCenter.default.publisher(for: .idaeriMascotAcceptSuggestion)) { notification in
            guard let agentType = notification.userInfo?["agentType"] as? String,
                  let displayName = notification.userInfo?["displayName"] as? String
            else {
                return
            }
            acceptSuggestion(agentType: agentType, displayName: displayName)
        }
        .onReceive(NotificationCenter.default.publisher(for: .idaeriMascotRetry)) { notification in
            guard let runId = notification.userInfo?["runId"] as? Int else {
                return
            }
            retryRun(id: runId)
        }
        .onReceive(NotificationCenter.default.publisher(for: .idaeriMascotApprove)) { notification in
            guard let id = notification.userInfo?["id"] as? String else {
                return
            }
            approve(id: id)
        }
        .onReceive(NotificationCenter.default.publisher(for: .idaeriShowDashboard)) { _ in
            tabSelection.wrappedValue = .dashboard
        }
        // 담당자 목록이 바뀌면 그들의 현재 포즈를 미리 준비한다. 준비(디스크 읽기 + 알파 경계
        // 탐색)는 장당 32ms 라 여러 명이면 그만큼이 렌더 스레드에서 돌고 그동안 창이 멈춘다.
        // 상태를 먼저 아는 곳은 여기(`store`)이므로, 화면이 그것을 그리기 전에 준비를 시작한다.
        // 두 탭이 같은 캐시를 보므로 탭마다 걸지 않고 공통 부모인 여기에 한 번만 둔다.
        //
        // **첫 스냅샷도 이 한 줄이 잡는다.** 빈 목록에서 값이 실리는 것 자체가 변화이기 때문이다.
        // 한때 `.task` 의 `await connect()` 뒤에 "첫 스냅샷 직후 한 번 더" 를 두었는데, 그
        // `connect()` 는 스트림을 계속 듣는 무한 루프라(`while !Task.isCancelled`) 그 줄은
        // 영원히 실행되지 않는 죽은 코드였다 — 리뷰가 잡아 걷어냈다.
        //
        // ⚠️ **이 줄이 사라지면 워밍이 조용히 죽고, 어느 게이트도 알려주지 않는다.** 화면은
        // 똑같이 나오고 준비가 렌더 스레드로 되돌아가 느려질 뿐이다. `--prewarm-check` 는
        // `prewarmCozyCharacters` 와 요청 생성을 직접 불러 확인하므로 이 **배선**은 밟지 않는다.
        // `ConsoleStore` 는 `ConsoleCore` 에 있어 `SpriteLoader`(IdaeriConsole)를 부를 수 없다.
        // 그래서 이 배선은 여기서 유지한다. 옮길 때 워밍이 어디서 시작되는지 확인할 것.
        .onChange(of: store.agents) { agents in
            SpriteLoader.prewarmCozyCharacters(cozyDashboardPrewarmRequests(for: agents))
        }
        .task {
            startPendingJanitor()
            startSnapshotResync()
            await connect()
        }
    }

    // MARK: - 리모컨 write

    /// 지시 전송 — 낙관적 pending 후 POST, 실패 시 롤백 표시.
    func sendCommand(text: String, agentTypeHint: String?, persona: String? = nil) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return
        }
        let id = store.enqueueCommand(text: trimmed, agentTypeHint: agentTypeHint)
        Task {
            do {
                try await client.postCommand(
                    text: trimmed,
                    agentTypeHint: agentTypeHint,
                    commandId: id.uuidString,
                    persona: persona
                )
            } catch {
                await MainActor.run { store.markCommandFailed(id: id) }
            }
        }
    }

    func acceptSuggestion(agentType: String, displayName: String) {
        let id = store.enqueueCommand(text: displayName, agentTypeHint: agentType)
        Task {
            do {
                try await client.postSuggestionAccept(
                    agentType: agentType, commandId: id.uuidString, persona: "USAGI"
                )
            } catch {
                await MainActor.run { store.markCommandFailed(id: id) }
            }
        }
    }

    func approve(id: String) {
        resolveApproval(id: id, action: "승인") { try await client.applyApproval(id: id) }
    }

    func reject(id: String) {
        resolveApproval(id: id, action: "거절") { try await client.cancelApproval(id: id) }
    }

    /// 승인/거절 공통 경로. 누른 즉시 카드를 감추고, 성공하면 그대로 걷어낸다.
    /// 실패하면 사유를 화면에 남기고 정본을 다시 받은 뒤 감춤을 푼다.
    /// 실패의 상당수는 화면이 낡아 생긴 것(TTL 만료된 카드를 누름)이라 재동기화가 곧 정정이다.
    ///
    /// **누른 즉시 감추는 이유**는 백엔드 왕복이 길어서다(승인 반영은 codex·Notion 왕복).
    /// 화면이 그대로면 안 눌린 줄 알고 다시 누르게 되는데, 그 두 번째 클릭은 백엔드가
    /// `ALREADY_APPLYING` 으로 거절하고 여기서는 "이미 처리됐거나 만료된 요청" 으로 읽힌다 —
    /// 실제로는 첫 클릭이 정상으로 돌고 있는데도 실패한 것처럼 보였다.
    private func resolveApproval(
        id: String,
        action: String,
        perform: @escaping () async throws -> Void
    ) {
        store.beginResolvingApproval(id: id)
        Task {
            do {
                try await perform()
                await MainActor.run {
                    store.resolveApprovalLocally(id: id)
                    store.setApprovalNotice(nil)
                }
            } catch {
                // **타임아웃은 실패가 아니다.** 앱이 먼저 포기했을 뿐 서버의 apply 는 계속 돈다
                // (실측 7~14분/묶음, 묶음이 여럿이면 30분 초과). 그 카드를 되살리면 아직 돌고
                // 있는 요청을 다시 누르게 되고 `ALREADY_APPLYING` 이 뜬다 — 이 변경이 막으려는
                // 바로 그 경로가 180초 뒤에 되살아난다. 그래서 감춘 채 두고 SSE
                // `approval.resolved` 나 다음 스냅샷이 카드를 걷어가기를 기다린다.
                let isStillRunning = isRequestTimeout(error)
                await MainActor.run {
                    store.setApprovalNotice(
                        isStillRunning
                            ? "\(action) 처리가 길어지고 있습니다 — 서버에서 계속 진행 중입니다. 끝나면 목록에서 사라집니다."
                            : "\(action) 실패 — \(approvalFailureReason(error))"
                    )
                }
                // 정본을 **먼저** 받고 그다음 감춤을 푼다. 순서를 뒤집으면 이미 처리됐거나
                // 만료된 카드가 버튼과 함께 잠깐 돌아왔다가 사라진다. 재동기화 뒤에도 카드가
                // 남아 있으면(백엔드가 죽어 조회 자체가 실패한 경우 포함) 버튼이 되살아나
                // 다시 누를 수 있다.
                await resyncSnapshot()
                if !isStillRunning {
                    await MainActor.run { store.endResolvingApproval(id: id) }
                }
            }
        }
    }

    /// write 실패를 사용자가 다음에 뭘 해야 할지 아는 문장으로 옮긴다.
    private func approvalFailureReason(_ error: Error) -> String {
        guard case let ConsoleClientError.badStatus(status) = error else {
            return "백엔드에 연결하지 못했습니다. 주소(\(baseURLLabel))와 실행 여부를 확인하세요."
        }
        switch status {
        case 404, 409, 412:
            return "이미 처리됐거나 만료된 요청입니다. 목록을 새로 고쳤습니다."
        case 401, 403:
            return "콘솔 write 권한이 거부됐습니다(토큰/loopback 확인)."
        case 503:
            return "백엔드에 CONSOLE_OWNER_SLACK_USER_ID 가 설정되지 않았습니다."
        default:
            return "백엔드 오류 (HTTP \(status))."
        }
    }

    /// 실패 실행 재시도. 승인처럼 누른 즉시 버튼을 잠그고, 접수(202)면 잠근 채 둔다 — 진행은
    /// SSE run 이벤트로 보이고, 다음 브리핑이 그 대상을 빼면 잠금이 풀린다.
    func retryRun(id: Int) {
        store.beginRetryingRun(id: id)
        Task {
            let notice: String?
            do {
                switch try await client.retryRun(id: id) {
                case .accepted:
                    notice = nil
                case let .rejected(message):
                    notice = message
                }
            } catch {
                notice = "재시도 실패 — 백엔드에 연결하지 못했습니다. 주소(\(baseURLLabel))와 실행 여부를 확인하세요."
            }
            if let notice {
                await MainActor.run { store.failRetryingRun(id: id, notice: notice) }
            }
        }
    }

    func inject(sessionId: String, text: String) async throws -> InjectOutcome {
        try await client.postInject(sessionId: sessionId, text: text)
    }

    /// pending 유지보수 루프 — 타임아웃 강등 + 완료건 정리. 뷰 lifetime 동안 5초 주기.
    private func startPendingJanitor() {
        Task { @MainActor in
            while !Task.isCancelled {
                store.expireStalePendings()
                for command in store.pendingCommands where command.phase == .done {
                    store.removeCommand(id: command.id)
                }
                for command in store.pendingCommands
                    where command.phase == .answered
                    && Date().timeIntervalSince(command.sentAt) >= answeredCommandTTL
                {
                    store.removeCommand(id: command.id)
                }
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
    }

    /// 스냅샷 재동기화 루프.
    /// 승인 카드는 TTL(30분)이 지나면 서버 목록에서 즉시 빠지지만 `approval.resolved` 는
    /// preview-sweeper cron 이 돌 때만 발행된다. 그 공백 동안 SSE 만 보는 화면은 이미 죽은
    /// 카드를 계속 들고 있게 되므로, 주기적으로 서버 상태를 정본으로 다시 싣는다.
    private func startSnapshotResync() {
        Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 30_000_000_000)
                if Task.isCancelled {
                    return
                }
                await resyncSnapshot()
            }
        }
    }

    /// 서버 스냅샷을 정본으로 화면 상태를 교체한다. 실패하면 다음 주기에 다시 시도한다.
    private func resyncSnapshot() async {
        guard let snapshot = try? await client.fetchSnapshot() else {
            return
        }
        await MainActor.run { store.apply(snapshot: snapshot) }
        lastResyncAt = Date()
        await resyncBriefing()
        await resyncActivity()
        await resyncLedger()
    }

    /// 대시보드 추이·최근 실행. 브리핑과 같은 이유로 실패는 조용히 넘긴다.
    private func resyncActivity() async {
        guard let activity = try? await client.fetchActivity() else {
            return
        }
        await MainActor.run { store.apply(activity: activity) }
    }

    /// 담당자 이력·정지 판정. 실패하면 조용히 넘기고 다음 주기에 다시 시도한다 — 성공 시각만
    /// 기록하므로 실패가 10분 간격을 잡아먹지 않는다.
    private func resyncLedger() async {
        if let lastLedgerAt, Date().timeIntervalSince(lastLedgerAt) < 600 {
            return
        }
        guard let ledger = try? await client.fetchLedger() else {
            return
        }
        await MainActor.run { store.apply(ledger: ledger) }
        lastLedgerAt = Date()
    }

    /// 대표 브리핑을 받아 화면에 얹는다. 실패하면 조용히 넘긴다 — 집계가 없다고 관제가
    /// 멈추면 장식이 본체를 죽이는 셈이다.
    private func resyncBriefing() async {
        guard let briefing = try? await client.fetchBriefing() else {
            return
        }
        await MainActor.run { store.apply(briefing: briefing) }
    }

    /// 상태가 바뀐 직후 스냅샷을 한 번 더 받는다.
    ///
    /// **말풍선 문구 때문은 더 이상 아니다** — `state.changed` 가 문구를 함께 싣고 오므로
    /// 그 값은 이벤트만으로 즉시 맞는다. 그래도 이 조회를 남기는 이유는 이벤트가 원리상
    /// 못 담는 값들이 있어서다.
    ///
    /// - **집계 상태**: 이벤트는 **런 한 건**의 상태를 싣지만 화면의 상태는 **그 사람 전체**의
    ///   집계다(`deriveAgentState` — 열린 승인 > 활성 런 > 마지막 종료). 같은 사람의 두 런 중
    ///   하나만 끝나거나 승인이 열린 채 새 런이 시작되면 이벤트와 집계가 갈리고, 이 조회가
    ///   그것을 정정한다.
    /// - **오늘 성공 건수**(`doneToday`, 책상 위 서류 더미) 와 **대표 브리핑**(실패 건수·할 일):
    ///   둘 다 스냅샷·브리핑 응답에만 있다.
    ///
    /// 체인 실행처럼 상태 변경이 몰릴 때 요청이 폭주하지 않도록 최소 간격을 둔다. 그 간격에
    /// 걸려 조회를 건너뛰어도 문구만은 이벤트가 실어 온 값으로 이미 맞다.
    private func resyncAfterStateChange(_ event: ConsoleEvent) async {
        // 런이 끝나면 들고 있는 원장은 낡았다. 정지였던 사람이 방금 일을 마쳤으면 미종료 런
        // 필터가 풀려 옛 `stalled=true` 가 되살아난다. 그렇다고 앱이 정지를 풀면 안 된다 —
        // 정지는 **자율** 실행 기준이라 수동 실행이 끝나도 그대로일 수 있고, 앱은 그 런의
        // 계기를 모른다. 10분 간격만 풀어 다음 재동기화에서 서버가 다시 판정하게 한다.
        if case .runFinished = event {
            lastLedgerAt = nil
        }
        // 승인이 열리거나 닫히면 할 일 보드의 첫 줄이 바로 바뀌어야 한다. 30초 주기를
        // 기다리면 방금 누른 결재가 보드에 그대로 남아 "안 눌린 것" 처럼 보인다.
        if case .approvalOpened = event {
            await resyncBriefing()
        }
        if case .approvalFailed = event {
            // 반영이 실패해 카드가 되돌아왔다 — 보드 첫 줄이 다시 승인 대기여야 한다.
            // 카드를 걷어가는 `approvalResolved` 와 달리 스냅샷까지 당길 필요는 없다.
            // 서버는 그 행을 PENDING 으로 그대로 두었고, 이벤트가 카드를 이미 실어 왔다.
            await resyncBriefing()
        }
        if case .approvalResolved = event {
            // 브리핑만으로는 부족하다 — 승인이 열린 동안 억제한 `IN_PROGRESS` 는 재발행되지
            // 않으므로(`ConsoleStore.hasOpenApproval`), 카드가 닫힐 때 정본을 다시 받아야
            // 그 사람의 상태가 돌아온다. `resyncSnapshot` 은 끝에서 브리핑도 함께 갱신한다.
            await resyncSnapshot()
            return
        }
        guard case .stateChanged = event else {
            return
        }
        if let lastResyncAt, Date().timeIntervalSince(lastResyncAt) < 2 {
            return
        }
        await resyncSnapshot()
    }

    private func connect() async {
        var backoffSeconds: UInt64 = 1
        while !Task.isCancelled {
            do {
                let snapshot = try await client.fetchSnapshot()
                store.apply(snapshot: snapshot)
                status = .live
                await resyncBriefing()
                // 첫 연결에서도 받는다. 주기 재동기화(30초)나 상태 변경을 기다리면 서버가 조용한
                // 동안 대시보드 그래프가 "불러오는 중" 으로 남는다.
                await resyncActivity()
                await resyncLedger()
                backoffSeconds = 1
                for await event in await client.events() {
                    store.apply(event: event)
                    await resyncAfterStateChange(event)
                }
            } catch {
                // 아래 백오프 후 재시도
            }
            if Task.isCancelled {
                return
            }
            status = .reconnecting
            try? await Task.sleep(nanoseconds: backoffSeconds * 1_000_000_000)
            backoffSeconds = min(backoffSeconds * 2, 30)
        }
    }
}
