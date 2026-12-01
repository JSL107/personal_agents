import Foundation

/// 백엔드 콘솔 계약(`src/console/domain/console.type.ts`)을 그대로 미러링한 Codable 모델.
/// 콘솔 API 는 읽기·알림 전용이므로 이 타입들에는 부작용을 유발하는 필드가 없다.
/// 계약이 바뀌면 이 파일과 백엔드 SoT 를 함께 갱신해야 한다.

/// 화면에 표시되는 에이전트 상태 6종. rawValue 는 백엔드 enum 문자열과 1:1.
public enum ConsoleAgentState: String, Codable, Sendable {
    /// 완료 — 민트
    case completed = "COMPLETED"
    /// 진행 중 — 노랑
    case inProgress = "IN_PROGRESS"
    /// 승인 대기 — 진한 핑크
    case awaitingApproval = "AWAITING_APPROVAL"
    /// 연동 대기 — 라벤더
    case awaitingIntegration = "AWAITING_INTEGRATION"
    /// 대기 — 흰색
    case waiting = "WAITING"
    /// 실패 — 빨강/코랄
    case failed = "FAILED"
}

/// 부서 그리드의 카드 하나. agent-registry 엔트리 + 파생 상태.
public struct ConsoleAgent: Codable, Identifiable, Equatable, Sendable {
    public let agentType: String
    public let displayName: String
    /// 백엔드 담당자 명부가 소유하는 회사사람형 닉네임. 구버전 서버와의 호환을 위해 옵셔널.
    public let nickname: String?
    /// 실제 Router dispatcher 등록 여부. 구버전 서버에는 필드가 없으므로 옵셔널로 받는다.
    public let canDispatch: Bool?
    public let slashCommands: [String]
    public let description: String
    public let state: ConsoleAgentState
    /// 상태별 말풍선 문구(백엔드가 소유, 앱은 표시만).
    public let bubble: String
    /// 최근 종료 창 안에 끝난 런의 id. 창 밖이거나 기록이 없으면 nil.
    /// "이 완료는 이미 확인했다" 를 기억하는 키로 쓴다(`ConsoleStore.acknowledgeCompletion`).
    /// 종료 시각이 아니라 런 id 인 이유 — 시각은 DB 기록과 SSE 발행이 각각 만들어 어긋난다.
    public let lastFinishedRunId: String?
    /// 소속 부서. 백엔드 사규(`agent-registry/agent-contract.ts` 의 `Department`)가 소유하는
    /// rawValue 문자열이고, 앱은 그 값을 옮겨 담을 뿐 스스로 분류하지 않는다.
    ///
    /// 앱에도 같은 매핑이 하드코딩돼 있었는데, 두 곳이 어긋나면 사람이 조용히 다른 방에 앉는다
    /// — 실제로 백엔드가 리뷰로 배정한 `REVIEW_REPLY_JUDGE` 가 앱에서는 매핑에 없어 내부방에
    /// 앉아 있었다. 응답에 값이 없으면 `.internalOps` 로 떨어지는데, 그때는 전원이 한 방에
    /// 몰려 화면에서 바로 드러난다(조용한 실패가 아니다).
    public let department: String?
    /// 오늘(KST 자정 이후) 성공으로 끝낸 실행 건수. 책상 위 서류 더미 높이가 된다.
    ///
    /// **옵셔널인 이유는 버전 스큐다.** 앱은 한 번 빌드해 두고 쓰는데 서버는 따로 재시작하므로,
    /// 이 필드를 모르는 서버가 응답을 내려도 스냅샷 디코딩 전체가 실패해서는 안 된다. 필수로
    /// 두면 화면이 통째로 안 뜬다 — 서류 더미 하나 때문에 관제 화면을 잃는 것은 균형이 안 맞는다.
    /// 값이 없으면 서류를 안 놓는다(0장).
    public let doneToday: Int?
    /// 이 사람이 맡은 일을 사람 말로 옮긴 한 줄(백엔드 사규의 `job`, 예: "리뷰 답변을 판정한다").
    ///
    /// 이름표는 여섯 자 안팎이라(`답변 판정`) 무슨 일을 하는 사람인지 화면에서 읽히지 않는다.
    /// 백엔드는 이 문장을 스냅샷에 계속 실어 보내고 있었는데 앱이 필드를 갖고 있지 않아 통째로
    /// 버려졌다 — 데이터가 아니라 배선이 빠져 있었다.
    ///
    /// 옵셔널인 이유는 `doneToday` 와 같다(버전 스큐). 이 필드를 모르는 서버가 응답을 내려도
    /// 스냅샷 디코딩 전체가 실패해서는 안 된다.
    public let job: String?

    /// SwiftUI 리스트/그리드 식별자. agentType 이 레지스트리 내에서 유일.
    public var id: String { agentType }

    /// 화면에서 사람으로 부를 이름 — 한글 닉네임이 있으면 그것, 없으면 백엔드 표시명.
    /// 오피스 이름표와 대시보드 카드가 같은 사람을 같은 이름으로 부르게 하는 단일 출처다.
    public var roleName: String { nickname ?? agentRoleLabel(for: agentType) ?? displayName }

    /// 구버전 서버에서는 기존 지시 동작을 유지하고, 새 서버가 명시적으로 막은 카드만 비활성화한다.
    public var canReceiveCommand: Bool { canDispatch ?? true }

    /// 화면이 쓰는 부서. 백엔드 문자열을 앱 enum 으로 옮긴 것뿐이다(판정 아님).
    public var resolvedDepartment: Department { departmentFromRaw(department) }

    /// 일부 값만 바꾼 사본. 지정하지 않은 필드는 그대로 이어진다.
    ///
    /// 이 메서드가 있는 이유는 편의가 아니라 **누락 방지**다. `ConsoleStore` 가 상태를 바꿀 때
    /// 필드를 손으로 다시 나열하고 있었는데, 그러면 새 필드가 늘어날 때 컴파일러가 침묵한 채
    /// 조용히 빠진다(기본값이 있으므로). 부서를 추가할 때 세 곳에서 빠질 수 있었고, 그 경우
    /// 상태가 바뀐 사람이 자기 방에서 내부방으로 순간이동한다.
    public func replacing(
        state: ConsoleAgentState? = nil,
        bubble: String? = nil,
        lastFinishedRunId: String? = nil
    ) -> ConsoleAgent {
        ConsoleAgent(
            agentType: agentType,
            displayName: displayName,
            nickname: nickname,
            canDispatch: canDispatch,
            slashCommands: slashCommands,
            description: description,
            state: state ?? self.state,
            bubble: bubble ?? self.bubble,
            lastFinishedRunId: lastFinishedRunId ?? self.lastFinishedRunId,
            department: department,
            doneToday: doneToday,
            job: job
        )
    }

    public init(
        agentType: String,
        displayName: String,
        nickname: String? = nil,
        canDispatch: Bool? = nil,
        slashCommands: [String],
        description: String,
        state: ConsoleAgentState,
        bubble: String,
        lastFinishedRunId: String? = nil,
        department: String? = nil,
        doneToday: Int? = nil,
        job: String? = nil
    ) {
        self.agentType = agentType
        self.displayName = displayName
        self.nickname = nickname
        self.canDispatch = canDispatch
        self.slashCommands = slashCommands
        self.description = description
        self.state = state
        self.bubble = bubble
        self.lastFinishedRunId = lastFinishedRunId
        self.department = department
        self.doneToday = doneToday
        self.job = job
    }
}

/// 진행/최근 에이전트 실행 한 건. `parentId` 로 체인 계보 추적.
public struct ConsoleRun: Codable, Identifiable, Sendable, Equatable {
    public let id: String
    public let agentType: String
    public let status: String
    public let parentId: String?
    /// 이 실행이 입력으로 읽어 간 다른 직원들(agentType). 시작 순간 회의실에 함께 모인다.
    ///
    /// 출처 실행은 몇 시간 전 것이라 `runs` 에 없을 때가 많아 run id 대신 사람을 싣는다.
    /// 백엔드는 시작·종료 이벤트에만 채우고 스냅샷은 늘 비운다.
    public let participants: [String]
    public let startedAt: String
    public let finishedAt: String?

    public init(
        id: String,
        agentType: String,
        status: String,
        parentId: String?,
        participants: [String] = [],
        startedAt: String,
        finishedAt: String?
    ) {
        self.id = id
        self.agentType = agentType
        self.status = status
        self.parentId = parentId
        self.participants = participants
        self.startedAt = startedAt
        self.finishedAt = finishedAt
    }

    private enum CodingKeys: String, CodingKey {
        case id, agentType, status, parentId, participants, startedAt, finishedAt
    }

    // 이 필드가 없는 백엔드(배포 전 버전)의 이벤트도 읽어야 한다 — 없으면 빈 목록.
    // 여기서 디코딩이 실패하면 그 이벤트 하나가 아니라 스냅샷 전체가 버려진다.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        agentType = try container.decode(String.self, forKey: .agentType)
        status = try container.decode(String.self, forKey: .status)
        parentId = try container.decodeIfPresent(String.self, forKey: .parentId)
        participants = try container.decodeIfPresent([String].self, forKey: .participants) ?? []
        startedAt = try container.decode(String.self, forKey: .startedAt)
        finishedAt = try container.decodeIfPresent(String.self, forKey: .finishedAt)
    }
}

/// PreviewGate 승인 대기 한 건.
public struct ConsoleApproval: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let agentType: String?
    public let title: String
    public let createdAt: String
    /// 만료 시각(ISO 8601). 방치 압력을 TTL 소진 비율로 재기 위해 받는다.
    public let expiresAt: String
    /// 직전 반영이 실패했다면 그 사유. 옵셔널인 이유는 둘이다 — 실패한 적 없는 카드가 대부분이고,
    /// 이 필드를 모르는 옛 서버가 내려도 디코딩이 통째로 깨져서는 안 된다(앱과 서버는 따로 뜬다).
    ///
    /// `approval.failed` 이벤트만으로는 부족해서 받는다. 부팅 중 마감은 서버가 listen 하기 전에
    /// 발행되어 구독자가 없고, 그 구간의 사유는 스냅샷으로만 앱에 닿는다.
    public let failureReason: String?

    public init(
        id: String,
        agentType: String?,
        title: String,
        createdAt: String,
        expiresAt: String,
        failureReason: String? = nil
    ) {
        self.id = id
        self.agentType = agentType
        self.title = title
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.failureReason = failureReason
    }
}

/// 로컬에서 실행 중인 CLI 세션 한 건. source/state 는 백엔드 문자열과 1:1.
///
/// `Equatable` 인 이유는 화면 갱신 조건이다 — 오피스 씬이 세션 목록이 **바뀌었을 때만**
/// 다시 그리려면 같은지 비교할 수 있어야 한다. 없으면 폴링이 돌 때마다 값이 같아도 다시 그린다.
public struct ConsoleSession: Codable, Identifiable, Equatable, Sendable {
    public let sessionId: String
    public let pid: Int
    public let source: String
    public let name: String
    public let cwd: String
    public let state: String
    public let startedAt: String
    public let lastActivityAt: String?

    public var id: String { sessionId }
    public var isActive: Bool { state.caseInsensitiveCompare("active") == .orderedSame }

    public init(
        sessionId: String, pid: Int, source: String, name: String,
        cwd: String, state: String, startedAt: String, lastActivityAt: String?
    ) {
        self.sessionId = sessionId
        self.pid = pid
        self.source = source
        self.name = name
        self.cwd = cwd
        self.state = state
        self.startedAt = startedAt
        self.lastActivityAt = lastActivityAt
    }
}

/// 앱 부팅 시 1콜로 받는 전체 상태 스냅샷.
/// 세션 기억 청소 실태 — 오피스의 로봇청소기·쓰레기통 표현 재료.
/// 서버가 이 필드를 모르는 구버전이면 통째로 없으므로 옵셔널이다.
public struct ConsoleHousekeeping: Codable, Sendable, Equatable {
    /// 마지막 청소 시각(ISO8601). 한 번도 안 돌았으면 nil.
    public let ranAt: String?
    /// 그 회차에 청소기가 실제로 치운 건수.
    public let cleanedCount: Int
    /// 청소 뒤에도 남아 사람이 판단해야 하는 프로젝트 수 = 쓰레기통에 쌓인 것.
    public let pendingProjects: Int

    public init(ranAt: String?, cleanedCount: Int, pendingProjects: Int) {
        self.ranAt = ranAt
        self.cleanedCount = cleanedCount
        self.pendingProjects = pendingProjects
    }
}

public struct ConsoleSnapshot: Codable, Sendable {
    public let agents: [ConsoleAgent]
    public let runs: [ConsoleRun]
    public let approvals: [ConsoleApproval]
    public let sessions: [ConsoleSession]
    public let serverTime: String
    /// 옵셔널인 이유는 `ConsoleAgent.doneToday` 와 같다(버전 스큐).
    public let housekeeping: ConsoleHousekeeping?

    public init(
        agents: [ConsoleAgent],
        runs: [ConsoleRun],
        approvals: [ConsoleApproval],
        sessions: [ConsoleSession],
        serverTime: String,
        housekeeping: ConsoleHousekeeping? = nil
    ) {
        self.agents = agents
        self.runs = runs
        self.approvals = approvals
        self.sessions = sessions
        self.serverTime = serverTime
        self.housekeeping = housekeeping
    }
}

public enum ConsoleTurnRole: Sendable, Equatable {
    case me
    case idaeri
}

public struct ConsoleTurn: Identifiable, Sendable, Equatable {
    public let id: UUID
    public let role: ConsoleTurnRole
    public let text: String
    public let at: Date

    public init(id: UUID = UUID(), role: ConsoleTurnRole, text: String, at: Date) {
        self.id = id
        self.role = role
        self.text = text
        self.at = at
    }
}

/// SSE 로 흘려보내는 증분 이벤트. 앱은 이걸 스냅샷 위에 적용한다.
/// 백엔드는 `{ type, ... }` 형태의 discriminated union 이므로, `type` 필드로 분기해 커스텀 디코딩한다.
public enum ConsoleEvent: Decodable, Sendable {
    case runStarted(ConsoleRun)
    case runFinished(ConsoleRun)
    case approvalOpened(ConsoleApproval)
    case approvalResolved(ConsoleApproval)
    /// 승인은 접수됐는데 반영이 실패했다. 카드는 서버에서 PENDING 으로 남아 다시 누를 수 있다.
    ///
    /// 이 이벤트가 없던 동안 실패의 유일한 표현은 "카드가 다음 스냅샷에 되돌아온다" 였는데,
    /// 화면에서 그것은 **안 눌린 것**과 구분되지 않는다. 그래서 사용자는 다시 누르고, 그 재클릭이
    /// 이미 반영된 단계를 한 번 더 실행한다. `reason` 은 그 오해를 끊기 위한 것이다.
    case approvalFailed(ConsoleApproval, reason: String)
    /// `bubble` 은 서버가 함께 실어 보내는 말풍선 문구다. 옵셔널인 이유는 버전 스큐 —
    /// 앱은 한 번 빌드해 두고 쓰는데 서버는 따로 재시작하므로, 이 필드를 모르는 옛 서버가
    /// 이벤트를 내려도 디코딩이 통째로 실패해서는 안 된다. 값이 없으면 앱은 예전처럼
    /// 스냅샷을 한 번 더 당겨와 문구를 맞춘다.
    case stateChanged(agentType: String, state: ConsoleAgentState, bubble: String?)
    case sessionOpened(ConsoleSession)
    case sessionUpdated(ConsoleSession)
    case sessionClosed(sessionId: String)
    case commandRejected(commandId: String, reason: String)
    case commandInfo(commandId: String, message: String)
    case commandAnswered(commandId: String, message: String)
    /// 일정이 바뀌었다는 신호뿐이다 — 캘린더가 보고 있는 달을 다시 조회한다.
    case scheduleChanged

    private enum CodingKeys: String, CodingKey {
        case type
        case run
        case approval
        case agentType
        case state
        case bubble
        case session
        case sessionId
        case commandId
        case reason
        case message
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        switch type {
        case "run.started":
            self = .runStarted(try container.decode(ConsoleRun.self, forKey: .run))
        case "run.finished":
            self = .runFinished(try container.decode(ConsoleRun.self, forKey: .run))
        case "approval.opened":
            self = .approvalOpened(try container.decode(ConsoleApproval.self, forKey: .approval))
        case "approval.resolved":
            self = .approvalResolved(try container.decode(ConsoleApproval.self, forKey: .approval))
        case "approval.failed":
            self = .approvalFailed(
                try container.decode(ConsoleApproval.self, forKey: .approval),
                reason: try container.decode(String.self, forKey: .reason)
            )
        case "state.changed":
            self = .stateChanged(
                agentType: try container.decode(String.self, forKey: .agentType),
                state: try container.decode(ConsoleAgentState.self, forKey: .state),
                bubble: try container.decodeIfPresent(String.self, forKey: .bubble)
            )
        case "session.opened":
            self = .sessionOpened(try container.decode(ConsoleSession.self, forKey: .session))
        case "session.updated":
            self = .sessionUpdated(try container.decode(ConsoleSession.self, forKey: .session))
        case "session.closed":
            self = .sessionClosed(sessionId: try container.decode(String.self, forKey: .sessionId))
        case "command.rejected":
            self = .commandRejected(
                commandId: try container.decode(String.self, forKey: .commandId),
                reason: try container.decode(String.self, forKey: .reason)
            )
        case "command.info":
            self = .commandInfo(
                commandId: try container.decode(String.self, forKey: .commandId),
                message: try container.decode(String.self, forKey: .message)
            )
        case "schedule.changed":
            self = .scheduleChanged
        case "command.answered":
            self = .commandAnswered(
                commandId: try container.decode(String.self, forKey: .commandId),
                message: try container.decode(String.self, forKey: .message)
            )
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type,
                in: container,
                debugDescription: "알 수 없는 콘솔 이벤트 타입: \(type)"
            )
        }
    }
}

/// 리모컨 지시 요청 body. 백엔드 `POST /v1/console/command` 계약(text + 선택 힌트 + commandId).
public struct CommandRequest: Encodable, Sendable {
    public let text: String
    public let agentTypeHint: String?
    public let commandId: String
    public let persona: String?

    public init(text: String, agentTypeHint: String?, commandId: String, persona: String? = nil) {
        self.text = text
        self.agentTypeHint = agentTypeHint
        self.commandId = commandId
        self.persona = persona
    }
}

/// `POST /v1/console/sessions/:id/inject` 요청 바디.
public struct InjectRequestBody: Codable {
    public let text: String

    public init(text: String) {
        self.text = text
    }
}

/// 알 수 없는 서버 상태는 OPEN 으로 읽어 목록 전체의 디코딩 실패를 막는다.
public enum ScheduleStatus: String, Codable, Sendable {
    case open = "OPEN"
    case inProgress = "IN_PROGRESS"
    case done = "DONE"
    case skipped = "SKIPPED"
    case candidate = "CANDIDATE"

    public init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        self = ScheduleStatus(rawValue: value) ?? .open
    }

    public var isClosed: Bool {
        self == .done || self == .skipped
    }
}

/// 일정의 개인/업무 분류. 서버가 출처 규칙으로 해석한 값을 내려준다(`schedule-category.ts`).
public enum ScheduleCategory: String, Codable, CaseIterable, Sendable {
    case personal = "PERSONAL"
    case work = "WORK"

    public var displayName: String {
        switch self {
        case .personal: return "개인"
        case .work: return "업무"
        }
    }
}

public func filterSchedulesByCategory(_ items: [ScheduleItem], visible: Set<ScheduleCategory>) -> [ScheduleItem] {
    items.filter { item in
        guard let category = item.scheduleCategory else { return true }
        return visible.contains(category)
    }
}

/// 일정("마감·신청·예약") 항목 한 건. 화면에 필요한 필드만 받는다 — Codable 은 없는 키를 무시한다.
public struct ScheduleItem: Codable, Identifiable, Sendable {
    public let id: Int
    public let title: String
    /// 백엔드는 `@db.Date` 를 ISO 문자열로 내보낸다. 날짜만 쓰므로 Date 로 바꾸지 않고
    /// 앞 10자(`yyyy-MM-dd`)만 떼어 쓴다 — 타임존이 끼면 하루가 밀린다.
    public let dueDate: String?
    public let startDate: String?
    public let dueTime: String?
    public let remindAt: String?
    public let startedAt: String?
    public let remindedAt: String?
    /// 출처는 서버에 새 종류가 추가되어도 디코딩할 수 있도록 문자열로 둔다.
    public let source: String?
    /// 노션 원본 날짜의 의미. 구버전 서버는 내려주지 않으므로 선택값으로 둔다.
    public let sourceDateKind: String?
    public let sourceKey: String?
    public let sourceUrl: String?
    public let candidateExpiresAt: String?
    public let deliveryClaimedAt: String?
    public let pendingFollowUpCount: Int?
    public let linkUrl: String?
    public let memo: String?
    public let status: ScheduleStatus
    /// 공휴일 동기화가 넣은 항목인가. **Optional 이어야 한다** — 이 필드를 내려주지 않는
    /// 백엔드(앱만 새로 빌드하고 서버는 그대로인 경우)에 붙으면 자동 합성 Codable 이 키
    /// 없음을 오류로 보고 **디코딩 전체가 실패해 달력이 통째로 빈다.** 비어 있음을 "공휴일
    /// 아님" 으로 읽는 쪽이(`isHolidayDay`) 화면을 살린다.
    public let isHoliday: Bool?
    public let category: String?

    public var scheduleCategory: ScheduleCategory? {
        category.flatMap(ScheduleCategory.init(rawValue:))
    }

    public var dueDay: String? {
        dueDate.map { String($0.prefix(10)) }
    }

    public var startDay: String? {
        startDate.map { String($0.prefix(10)) }
    }

    /// 화면이 읽는 형태. 비어 있으면 공휴일이 아닌 것으로 본다.
    public var isHolidayDay: Bool {
        isHoliday == true
    }

    public init(
        id: Int,
        title: String,
        dueDate: String? = nil,
        linkUrl: String?,
        memo: String?,
        status: ScheduleStatus,
        // 기본값을 두어 기존 호출부(회귀 렌더 표본·테스트)가 그대로 컴파일된다.
        isHoliday: Bool? = nil,
        startDate: String? = nil,
        dueTime: String? = nil,
        remindAt: String? = nil,
        startedAt: String? = nil,
        remindedAt: String? = nil,
        source: String? = nil,
        sourceDateKind: String? = nil,
        sourceKey: String? = nil,
        sourceUrl: String? = nil,
        candidateExpiresAt: String? = nil,
        deliveryClaimedAt: String? = nil,
        pendingFollowUpCount: Int? = nil,
        category: String? = nil
    ) {
        self.id = id
        self.title = title
        self.dueDate = dueDate
        self.linkUrl = linkUrl
        self.memo = memo
        self.status = status
        self.isHoliday = isHoliday
        self.startDate = startDate
        self.dueTime = dueTime
        self.remindAt = remindAt
        self.startedAt = startedAt
        self.remindedAt = remindedAt
        self.source = source
        self.sourceDateKind = sourceDateKind
        self.sourceKey = sourceKey
        self.sourceUrl = sourceUrl
        self.candidateExpiresAt = candidateExpiresAt
        self.deliveryClaimedAt = deliveryClaimedAt
        self.pendingFollowUpCount = pendingFollowUpCount
        self.category = category
    }
}

public enum FollowUpTrigger: String, Codable, Sendable {
    case onDone = "ON_DONE"
    case atTime = "AT_TIME"
}

public struct ScheduleFollowUp: Codable, Identifiable, Sendable {
    public let id: Int
    public let scheduleItemId: Int
    public let recipient: String
    public let topic: String
    public let trigger: FollowUpTrigger
    public let triggerAt: String?
    public let draft: String?
    public let notifiedAt: String?
    public let sentAt: String?
    public let deliveryClaimedAt: String?
}

public struct ScheduleEventPayload: Codable, Sendable {
    public let text: String?
    public let from: String?
    public let to: String?
    public let source: String?
    public let url: String?
    public let title: String?
    public let number: Int?
}

public struct ScheduleEvent: Codable, Identifiable, Sendable {
    public let id: Int
    public let scheduleItemId: Int
    public let kind: String
    public let payload: ScheduleEventPayload
    public let dedupeKey: String?
    public let occurredAt: String
}

public struct ScheduleDetail: Codable, Sendable {
    public let item: ScheduleItem
    public let followUps: [ScheduleFollowUp]
    public let events: [ScheduleEvent]
    public let linkedPullRequests: [ScheduleEvent]
    public let pendingFollowUpCount: Int
}

/// 리모컨 명령의 낙관적 진행 단계.
public enum PendingPhase: String, Sendable, Equatable {
    case sent      // 전송·접수(202) — codex 준비 대기
    case running   // run.started 매칭됨
    case done      // run.finished 매칭됨(곧 제거)
    case answered  // 실행 대신 다음 작업 제안을 받음
    case failed    // 전송 실패 또는 타임아웃
}

/// 전송한 지시의 로컬 추적 항목. SSE run 이벤트로 phase 를 전이한다.
public struct PendingCommand: Identifiable, Sendable, Equatable {
    public let id: UUID
    public let text: String
    public let agentTypeHint: String?
    public var resolvedAgentType: String?
    public var boundRunId: String?
    public let sentAt: Date
    public var phase: PendingPhase
    public var reason: String?

    public init(
        id: UUID,
        text: String,
        agentTypeHint: String?,
        resolvedAgentType: String? = nil,
        boundRunId: String? = nil,
        sentAt: Date,
        phase: PendingPhase,
        reason: String? = nil
    ) {
        self.id = id
        self.text = text
        self.agentTypeHint = agentTypeHint
        self.resolvedAgentType = resolvedAgentType
        self.boundRunId = boundRunId
        self.sentAt = sentAt
        self.phase = phase
        self.reason = reason
    }

    /// 카드 매칭용 — 확정된 agentType 우선, 없으면 최초 힌트.
    public var effectiveAgentType: String? { resolvedAgentType ?? agentTypeHint }
}

/// `GET /v1/console/activity` 의 하루치 실행 집계(KST 날짜 기준).
public struct ConsoleActivityDay: Codable, Equatable, Sendable, Identifiable {
    public let date: String
    public let succeeded: Int
    public let failed: Int
    /// 진행 중이거나 종료 상태가 기록되지 않은 실행.
    public let other: Int

    public var id: String { date }
    public var total: Int { succeeded + failed + other }

    public init(date: String, succeeded: Int, failed: Int, other: Int) {
        self.date = date
        self.succeeded = succeeded
        self.failed = failed
        self.other = other
    }
}

/// 대시보드 "최근 실행" 한 줄.
public struct ConsoleRecentRun: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let agentType: String
    public let status: String
    public let title: String
    public let startedAt: String
    public let finishedAt: String?
    /// 연달아 같은 일·결과로 끝나 한 줄로 묶인 수. 이 필드가 없던 서버에서도 해석이 깨지지
    /// 않게 옵셔널로 받는다 — 해석이 실패하면 대시보드 그래프 전체가 비어 버린다.
    public let count: Int?

    public init(
        id: String, agentType: String, status: String, title: String,
        startedAt: String, finishedAt: String?, count: Int? = nil
    ) {
        self.id = id
        self.agentType = agentType
        self.status = status
        self.title = title
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.count = count
    }
}

/// 대시보드 집계. 스냅샷은 지금 도는 런만 담아 추이·이력은 여기서 따로 받는다.
public struct ConsoleActivity: Codable, Equatable, Sendable {
    public let days: [ConsoleActivityDay]
    public let recentRuns: [ConsoleRecentRun]
    public let serverTime: String

    public init(days: [ConsoleActivityDay], recentRuns: [ConsoleRecentRun], serverTime: String) {
        self.days = days
        self.recentRuns = recentRuns
        self.serverTime = serverTime
    }
}
