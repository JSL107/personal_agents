import Foundation

/// 백엔드 콘솔 API 클라이언트 에러.
public enum ConsoleClientError: Error {
    case badStatus(Int)
    case notHTTP
}

/// 실패 실행 재시도 접수 결과. 거절이면 서버 문구를 그대로 보여 준다(Slack `/retry-run` 과 같은 문장).
public enum RunRetryOutcome: Equatable, Sendable {
    case accepted
    case rejected(String)
}

/// `POST /v1/console/runs/:id/retry` 응답 → 결과. 202 만 접수다. 본문은 `{code, message, data}` 봉투.
public func runRetryOutcome(status: Int, body: Data) -> RunRetryOutcome {
    if status == 202 {
        return .accepted
    }
    struct Envelope: Decodable { let message: String? }
    let message = (try? JSONDecoder().decode(Envelope.self, from: body))?.message
    return .rejected(message ?? "재시도를 접수하지 못했습니다 (HTTP \(status))")
}

public func buildRunRetryRequest(baseURL: URL, runId: Int, token: String?) -> URLRequest {
    let url = baseURL
        .appendingPathComponent("v1/console/runs")
        .appendingPathComponent(String(runId))
        .appendingPathComponent("retry")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    if let token {
        request.setValue(token, forHTTPHeaderField: "x-console-token")
    }
    return request
}

public func buildScheduleListRequest(baseURL: URL, from: String, to: String) -> URLRequest? {
    var components = URLComponents(
        url: baseURL.appendingPathComponent("v1/console/schedules"),
        resolvingAgainstBaseURL: false
    )
    components?.queryItems = [
        URLQueryItem(name: "from", value: from),
        URLQueryItem(name: "to", value: to),
        URLQueryItem(name: "view", value: "tracking"),
    ]
    return components?.url.map { URLRequest(url: $0) }
}

public func buildScheduleUndatedRequest(baseURL: URL) -> URLRequest {
    URLRequest(url: baseURL.appendingPathComponent("v1/console/schedules/undated"))
}

/// 보고서 목록 요청. SUPPRESSED 에는 빈 결과(EMPTY)도 섞이고 PR 리뷰 점검이 절반을 넘으므로,
/// 둘 다 서버가 limit 전에 거르게 한다 — 받은 뒤 거르면 오래된 보고서가 한도에서 밀려난다.
func buildDeliveriesRequest(baseURL: URL, includePrReviews: Bool) -> URLRequest? {
    var components = URLComponents(
        url: baseURL.appendingPathComponent("v1/console/deliveries"),
        resolvingAgainstBaseURL: false
    )
    components?.queryItems = [
        URLQueryItem(name: "status", value: "SUPPRESSED"),
        URLQueryItem(name: "reason", value: "CONSOLE_ROUTE"),
        URLQueryItem(name: "days", value: "14"),
        URLQueryItem(name: "limit", value: "200"),
        URLQueryItem(name: "includePrReviews", value: includePrReviews ? "true" : "false"),
    ]
    return components?.url.map { URLRequest(url: $0) }
}

public func buildScheduleDetailRequest(baseURL: URL, id: Int) -> URLRequest {
    URLRequest(url: baseURL.appendingPathComponent("v1/console/schedules/\(id)"))
}

public func buildScheduleCreateRequest(
    baseURL: URL, title: String, dueDate: String, memo: String?,
    startDate: String?, dueTime: String?, remindAt: String?, category: ScheduleCategory? = nil
) throws -> URLRequest {
    let url = baseURL.appendingPathComponent("v1/console/schedules")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    var body: [String: String] = ["title": title, "dueDate": dueDate]
    if let memo, !memo.isEmpty { body["memo"] = memo }
    if let startDate { body["startDate"] = startDate }
    if let dueTime { body["dueTime"] = dueTime }
    if let remindAt { body["remindAt"] = remindAt }
    if let category { body["category"] = category.rawValue }
    request.httpBody = try JSONEncoder().encode(body)
    return request
}

public func buildSchedulePatchRequest(
    baseURL: URL, id: Int, fields: [String: String?]
) throws -> URLRequest? {
    var components = URLComponents(
        url: baseURL.appendingPathComponent("v1/console/schedules/\(id)"),
        resolvingAgainstBaseURL: false
    )
    components?.queryItems = [URLQueryItem(name: "view", value: "tracking")]
    guard let url = components?.url else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = "PATCH"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: fields.mapValues { $0 as Any? ?? NSNull() })
    return request
}

public func buildFollowUpRequest(
    baseURL: URL, scheduleId: Int, recipient: String, topic: String,
    trigger: FollowUpTrigger, triggerAt: String?
) throws -> URLRequest {
    let url = baseURL.appendingPathComponent("v1/console/schedules/\(scheduleId)/follow-ups")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    var body = ["recipient": recipient, "topic": topic, "trigger": trigger.rawValue]
    if let triggerAt { body["triggerAt"] = triggerAt }
    request.httpBody = try JSONEncoder().encode(body)
    return request
}

public func buildScheduleNoteRequest(baseURL: URL, scheduleId: Int, text: String) throws -> URLRequest {
    let url = baseURL.appendingPathComponent("v1/console/schedules/\(scheduleId)/notes")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(["text": text])
    return request
}

public func buildFollowUpSentRequest(baseURL: URL, id: Int, sentAt: String) throws -> URLRequest {
    let url = baseURL.appendingPathComponent("v1/console/follow-ups/\(id)")
    var request = URLRequest(url: url)
    request.httpMethod = "PATCH"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(["sentAt": sentAt])
    return request
}

/// SSE 버퍼에서 완성된 이벤트를 잘라 디코딩하는 순수 파서.
///
/// 백엔드 `@Sse('stream')` 는 각 이벤트를 `data: <json>\n\n` 로 흘려보낸다. 스트림은 임의
/// 지점에서 쪼개져 도착하므로, 이벤트 구분자(빈 줄 = `\n\n`)가 나타난 완성 블록만 처리하고
/// 나머지는 `buffer` 에 그대로 남긴다. 다음 청크가 이어붙으면 다시 호출해 완성분을 뽑는다.
/// 디코딩 불가한 블록(미지의 타입 등)은 스킵하되 버퍼에서는 소비해 스트림이 막히지 않게 한다.
public func parseSSELine(_ buffer: inout String) -> [ConsoleEvent] {
    var events: [ConsoleEvent] = []
    while let separator = buffer.range(of: "\n\n") {
        let block = String(buffer[buffer.startIndex..<separator.lowerBound])
        buffer.removeSubrange(buffer.startIndex..<separator.upperBound)
        if let event = decodeSSEBlock(block) {
            events.append(event)
        }
    }
    return events
}

/// SSE 바이트 스트림 누적기 — 줄 구분자를 LF 로 정규화해 버퍼에 쌓고, 완성된 이벤트를 뽑는다.
///
/// 스트림을 `bytes.lines` 로 읽으면 안 된다. AsyncLineSequence 는 연속 개행 사이의 빈 줄을
/// 방출하지 않아 SSE 의 이벤트 구분자(`\n\n`)가 통째로 사라지고, 라인만 이어붙이면 버퍼에
/// 구분자가 영영 만들어지지 않아 파서가 한 건도 못 뽑는다(실측).
///
/// 그래서 바이트를 직접 받는데, 그 대가로 `lines` 가 해주던 줄바꿈 정규화도 잃는다.
/// SSE 는 CRLF·CR·LF 를 모두 줄 구분자로 허용하지만 파서는 LF 하나만 보므로 여기서 맞춘다.
/// 네트워크 없이 검증할 수 있도록 순수 상태로 둔다(SSEParserTests).
public struct SSEByteAccumulator {
    private static let lineFeed: UInt8 = 0x0A
    private static let carriageReturn: UInt8 = 0x0D

    private var buffer = ""
    private var line: [UInt8] = []
    private var previousByte: UInt8 = 0

    public init() {}

    /// 바이트 하나를 먹고, 그것으로 완성된 이벤트가 있으면 돌려준다(없으면 빈 배열).
    public mutating func consume(_ byte: UInt8) -> [ConsoleEvent] {
        // CRLF 의 뒤따르는 LF — 앞선 CR 이 이미 줄바꿈으로 처리됐으므로 버린다.
        if byte == Self.lineFeed, previousByte == Self.carriageReturn {
            previousByte = byte
            return []
        }
        previousByte = byte
        let normalized = byte == Self.carriageReturn ? Self.lineFeed : byte
        line.append(normalized)
        guard normalized == Self.lineFeed else {
            return []
        }
        buffer += String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        return parseSSELine(&buffer)
    }
}

/// 한 이벤트 블록(빈 줄로 구분된 라인 묶음)에서 `data:` 라인들의 값을 이어붙여 디코딩한다.
private func decodeSSEBlock(_ block: String) -> ConsoleEvent? {
    var dataLines: [String] = []
    for rawLine in block.split(separator: "\n", omittingEmptySubsequences: false) {
        let line = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : String(rawLine)
        guard line.hasPrefix("data:") else {
            // event:/id:/retry: 필드와 `:` 주석(keep-alive)은 v1 에서 무시.
            continue
        }
        var value = String(line.dropFirst("data:".count))
        if value.hasPrefix(" ") {
            value.removeFirst()
        }
        dataLines.append(value)
    }
    guard !dataLines.isEmpty else {
        return nil
    }
    let payload = dataLines.joined(separator: "\n")
    guard let data = payload.data(using: .utf8) else {
        return nil
    }
    return try? JSONDecoder().decode(ConsoleEvent.self, from: data)
}

/// `POST /v1/console/command` 요청을 구성하는 순수 함수(테스트를 위해 actor 밖).
public func buildCommandRequest(
    baseURL: URL,
    body: CommandRequest,
    token: String?
) throws -> URLRequest {
    let url = baseURL.appendingPathComponent("v1/console/command")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token {
        request.setValue(token, forHTTPHeaderField: "x-console-token")
    }
    request.httpBody = try JSONEncoder().encode(body)
    return request
}

/// `POST /v1/console/sessions/:sessionId/inject` 요청을 구성하는 순수 함수.
public func buildInjectRequest(
    baseURL: URL,
    sessionId: String,
    text: String,
    token: String?
) throws -> URLRequest {
    let url = baseURL
        .appendingPathComponent("v1/console/sessions")
        .appendingPathComponent(sessionId)
        .appendingPathComponent("inject")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token {
        request.setValue(token, forHTTPHeaderField: "x-console-token")
    }
    request.httpBody = try JSONEncoder().encode(InjectRequestBody(text: text))
    return request
}

/// 주입 결과. 백엔드는 실제 전달 시점(다음 Stop)을 관측할 수 없어 "큐잉됨"까지만 안다.
public enum InjectOutcome: Sendable, Equatable {
    case queued
    case failed(reason: String)
}

/// inject 응답 상태코드를 사용자용 결과로 매핑한다(순수).
public func injectOutcome(forStatus status: Int) -> InjectOutcome {
    switch status {
    case 200..<300:
        return .queued
    case 404:
        return .failed(reason: "세션을 찾을 수 없음")
    case 400:
        return .failed(reason: "빈 지시")
    default:
        return .failed(reason: "주입 실패 (\(status))")
    }
}

/// `POST /v1/console/approvals/:id/:action`(action = apply|cancel) 요청을 구성하는 순수 함수.
public func buildApprovalRequest(
    baseURL: URL,
    previewId: String,
    action: String,
    token: String?
) -> URLRequest {
    let url = baseURL
        .appendingPathComponent("v1/console/approvals")
        .appendingPathComponent(previewId)
        .appendingPathComponent(action)
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    // 기본값 60초로는 짧다. 60초에 클라이언트가 먼저 포기하면 두 번 잘못된다 — 첫 클릭은
    // 정상으로 돌고 있는데도 연결 실패로 보고되고, 그 카드를 다시 누르면 백엔드가
    // `ALREADY_APPLYING` 으로 거절해 "이미 처리됐거나 만료" 라는 틀린 안내가 뜬다.
    //
    // **180 은 충분한 값이 아니라 덜 나쁜 값이다.** `ApplyPreviewUsecase` 의 "2분 창" 주석은
    // 실측이 아니다 — 2026-09-23 DB 실측으로 EVENING_CAREER_REFLECT 한 건(preview
    // 66e8c828, payload.prGroups 4개)이 묶음당 7~14분씩 **순차로** 돌았다(agent_run 4760 =
    // 13.9분, 4752 = 7.3분, applier 주석 "순차 실행이어야 한다 — lost update"). 묶음이
    // 여럿이면 apply 한 번이 30분을 넘는다. 그 구간은 어떤 타임아웃 값으로도 못 덮는다 —
    // write 를 202 접수 + SSE `approval.resolved` 통보로 바꾸는 것이 실제 해법이고(백엔드
    // 변경), 이 값은 그때까지의 완충이다. 여기서 숫자만 키우며 멈추지 말 것.
    request.timeoutInterval = 180
    if let token {
        request.setValue(token, forHTTPHeaderField: "x-console-token")
    }
    return request
}

/// 앱이 먼저 포기한 것인가 — 즉 **서버가 처리했는지 알 수 없는** 오류인가.
///
/// 타임아웃은 "실패했다" 가 아니라 "답을 못 들었다" 이다. 승인 반영은 실측 7~14분/묶음이라
/// 이 경우 서버는 대개 아직 돌고 있다. 그때 카드를 되살리면 진행 중인 요청을 다시 누르게 되고,
/// 백엔드가 `ALREADY_APPLYING` 으로 거절해 "이미 처리됐거나 만료" 라는 틀린 안내가 뜬다 —
/// 이 변경이 막으려는 바로 그 경로다. 상태를 받은 실패(4xx·5xx)와는 다르게 다뤄야 한다.
public func isRequestTimeout(_ error: Error) -> Bool {
    return (error as? URLError)?.code == .timedOut
}

/// 콘솔 백엔드에 대한 얇은 클라이언트. 부팅 시 스냅샷 1콜, 이후 SSE 구독 + 리모컨 write(지시/승인/거절).
/// 앱에는 LLM 로직이 없다 — write 는 백엔드에 그대로 위임하고 진행은 SSE 로 받는다.
public actor ConsoleClient {
    private let baseURL: URL
    private let token: String?
    private let session: URLSession

    public init(baseURL: URL, token: String? = nil, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.token = token
        self.session = session
    }

    /// 읽기 요청에도 토큰을 싣는다. 백엔드는 loopback 이면 토큰 없이도 열어 주지만,
    /// 원격 주소로 붙을 때는 이게 없으면 401 이라 화면이 빈 채로 열린다.
    private func authorized(_ request: URLRequest) -> URLRequest {
        guard let token, !token.isEmpty else {
            return request
        }
        var authorizedRequest = request
        authorizedRequest.setValue(token, forHTTPHeaderField: "x-console-token")
        return authorizedRequest
    }

    public func fetchWorkContext() async throws -> ActiveWorkContext? {
        let url = baseURL.appendingPathComponent("v1/console/work-context")
        return try await sendDecoding(authorized(URLRequest(url: url)), as: WorkContextEnvelope.self).data
    }

    public func saveWorkContext(version: Int, document: WorkContextDocument, requestId: String) async throws -> WorkContextSaveResult {
        let request = try buildWorkContextSaveRequest(baseURL: baseURL, version: version, document: document, requestId: requestId)
        return try await sendDecoding(authorized(request), as: WorkContextSaveEnvelope.self).data
    }

    public func fetchWorkContextVersions(before: Int? = nil) async throws -> WorkContextVersionPage {
        let url = baseURL.appendingPathComponent("v1/console/work-context/versions")
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        if let before { components?.queryItems = [URLQueryItem(name: "before", value: String(before))] }
        guard let pageURL = components?.url else { throw ConsoleClientError.notHTTP }
        return try await sendDecoding(authorized(URLRequest(url: pageURL)), as: WorkContextVersionsEnvelope.self).data
    }

    public func fetchWorkContextVersion(_ version: Int) async throws -> ActiveWorkContext? {
        let url = baseURL.appendingPathComponent("v1/console/work-context/versions/\(version)")
        return try await sendDecoding(authorized(URLRequest(url: url)), as: WorkContextEnvelope.self).data
    }

    public func deleteWorkContextVersion(_ version: Int) async throws -> Bool {
        let url = baseURL.appendingPathComponent("v1/console/work-context/versions/\(version)")
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        return try await sendDecoding(authorized(request), as: WorkContextDeleteEnvelope.self).data.deleted
    }

    public func fetchWorkContextReport(date: String) async throws -> WorkContextReport? {
        let request = try buildWorkContextReportRequest(baseURL: baseURL, date: date)
        return try await sendDecoding(authorized(request), as: WorkContextReportEnvelope.self).data
    }

    public func saveWorkCorrection(
        reportListId: Int, itemId: Int, signalRevision: String,
        expectedVersion: Int, requestId: String, choice: WorkCorrectionChoice, note: String?
    ) async throws -> WorkCorrectionResult {
        let request = try buildWorkCorrectionRequest(
            baseURL: baseURL, reportListId: reportListId, itemId: itemId,
            signalRevision: signalRevision, expectedVersion: expectedVersion,
            requestId: requestId, choice: choice, note: note
        )
        return try await sendDecoding(authorized(request), as: WorkCorrectionEnvelope.self).data
    }

    public func deleteWorkCorrections(
        reportListId: Int, itemId: Int, expectedVersion: Int,
        requestId: String, signalRevision: String?
    ) async throws -> WorkCorrectionDeleteResult {
        let request = try buildWorkCorrectionDeleteRequest(
            baseURL: baseURL, reportListId: reportListId, itemId: itemId,
            expectedVersion: expectedVersion, requestId: requestId,
            signalRevision: signalRevision
        )
        return try await sendDecoding(authorized(request), as: WorkCorrectionDeleteEnvelope.self).data
    }

    public func fetchWorkGroupVersion(key: String) async throws -> Int {
        let request = try buildWorkGroupVersionRequest(baseURL: baseURL, key: key)
        let response = try await sendDecoding(authorized(request), as: WorkGroupVersionEnvelope.self)
        return response.data.version
    }

    public func saveWorkGroupDecision(
        reportListId: Int, key: String, members: [WorkGroupDecisionMember],
        choice: WorkGroupDecisionChoice, requestId: String, expectedVersion: Int
    ) async throws -> WorkGroupDecisionResult {
        let request = try buildWorkGroupDecisionRequest(
            baseURL: baseURL, reportListId: reportListId, key: key,
            members: members, choice: choice, requestId: requestId,
            expectedVersion: expectedVersion
        )
        return try await sendDecoding(authorized(request), as: WorkGroupDecisionEnvelope.self).data
    }

    /// `GET /v1/console/snapshot`. REST 응답은 ResponseInterceptor 가 `{code,message,data}` 로
    /// 감싸므로 envelope 에서 `data` 를 꺼낸다.
    public func fetchSnapshot() async throws -> ConsoleSnapshot {
        let url = baseURL.appendingPathComponent("v1/console/snapshot")
        let (data, response) = try await session.data(for: authorized(URLRequest(url: url)))
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ConsoleClientError.badStatus(http.statusCode)
        }
        let envelope = try JSONDecoder().decode(SnapshotEnvelope.self, from: data)
        return envelope.data
    }

    /// `GET /v1/console/briefing`. 대표 브리핑(할 일·연속 기록·퇴근 정산).
    ///
    /// 스냅샷과 따로 부르는 이유는 갱신 주기가 다르기 때문이다 — 스냅샷은 부팅 1회 뒤 SSE
    /// 증분으로 살고, 브리핑은 하루 종일 값이 변한다. 집계가 실패해도 관제 화면은 살아야 해서
    /// 요청 자체를 나눠 둔다.
    public func fetchBriefing() async throws -> ConsoleBriefing {
        let url = baseURL.appendingPathComponent("v1/console/briefing")
        let (data, response) = try await session.data(for: authorized(URLRequest(url: url)))
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ConsoleClientError.badStatus(http.statusCode)
        }
        let envelope = try JSONDecoder().decode(BriefingEnvelope.self, from: data)
        return envelope.data
    }

    /// `GET /v1/console/activity`. 대시보드의 14일 추이·최근 실행 목록.
    /// 집계가 실패해도 관제 화면은 살아야 해서 스냅샷과 요청을 나눈다(브리핑과 같은 이유).
    public func fetchActivity() async throws -> ConsoleActivity {
        let url = baseURL.appendingPathComponent("v1/console/activity")
        let (data, response) = try await session.data(for: authorized(URLRequest(url: url)))
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ConsoleClientError.badStatus(http.statusCode)
        }
        return try JSONDecoder().decode(ActivityEnvelope.self, from: data).data
    }

    /// `GET /v1/console/ledger`. 담당자별 근속·누적·정지 판정.
    /// 집계가 실패해도 관제 화면은 살아야 해서 스냅샷과 요청을 나눈다(브리핑과 같은 이유).
    public func fetchLedger() async throws -> ConsoleLedger {
        let url = baseURL.appendingPathComponent("v1/console/ledger")
        let (data, response) = try await session.data(for: authorized(URLRequest(url: url)))
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ConsoleClientError.badStatus(http.statusCode)
        }
        return try decodeLedgerResponse(data)
    }

    /// `GET /v1/console/schedules`. 캘린더 탭이 열릴 때·상태 변경 직후·`schedule.changed` 를
    /// 받았을 때 부른다 — SSE 는 바뀌었다는 신호만 싣고, 내용은 보고 있는 달을 여기서 다시 받는다.
    public func fetchSchedules(from: String, to: String) async throws -> [ScheduleItem] {
        guard let request = buildScheduleListRequest(baseURL: baseURL, from: from, to: to) else {
            throw ConsoleClientError.notHTTP
        }
        return try await sendDecoding(authorized(request), as: SchedulesEnvelope.self).data
    }

    public func fetchUndated() async throws -> [ScheduleItem] {
        return try await sendDecoding(
            authorized(buildScheduleUndatedRequest(baseURL: baseURL)), as: SchedulesEnvelope.self
        ).data
    }

    public func fetchDetail(id: Int) async throws -> ScheduleDetail {
        return try await sendDecoding(
            authorized(buildScheduleDetailRequest(baseURL: baseURL, id: id)), as: ScheduleDetailEnvelope.self
        ).data
    }

    /// 콘솔로 전달된 보고서를 조회한다. 응답 본문은 공통 `data` 봉투다.
    public func fetchDeliveries(includePrReviews: Bool) async throws -> ListDeliveriesResult {
        guard let request = buildDeliveriesRequest(baseURL: baseURL, includePrReviews: includePrReviews) else {
            throw ConsoleClientError.notHTTP
        }
        let (data, response) = try await session.data(for: authorized(request))
        guard let http = response as? HTTPURLResponse else { throw ConsoleClientError.notHTTP }
        guard (200..<300).contains(http.statusCode) else {
            throw ConsoleClientError.badStatus(http.statusCode)
        }
        return try JSONDecoder().decode(DeliveriesEnvelope.self, from: data).data
    }

    /// `POST /v1/console/schedules`. 캘린더에서 직접 등록한다(Slack 발화와 같은 저장 경로).
    ///
    /// `dueDate` 는 `yyyy-MM-dd` 문자열이다 — Date 를 그대로 실으면 인코더가 UTC 로 찍어
    /// 사용자가 고른 날이 전날로 간다(`scheduleDateKey` 주석). 키를 만드는 책임은 화면에 두고
    /// 여기서는 받은 문자열을 그대로 보낸다.
    ///
    /// 비어 있는 메모는 키째로 뺀다. 빈 문자열을 보내면 백엔드가 그것을 "메모를 지정했다" 로
    /// 받아 저장하고, 상세 패널에 아무것도 없는 메모 줄이 그려진다.
    public func createSchedule(
        title: String, dueDate: String, memo: String?,
        startDate: String? = nil, dueTime: String? = nil, remindAt: String? = nil,
        category: ScheduleCategory? = nil
    ) async throws {
        let request = try buildScheduleCreateRequest(
            baseURL: baseURL, title: title, dueDate: dueDate, memo: memo,
            startDate: startDate, dueTime: dueTime, remindAt: remindAt, category: category
        )
        try await sendExpectingSuccess(authorized(request))
    }

    /// `PATCH /v1/console/schedules/:id`. 완료·건너뜀·되돌리기 공통 경로.
    public func updateSchedule(id: Int, status: ScheduleStatus) async throws {
        _ = try await patchSchedule(id: id, fields: ["status": status.rawValue])
    }

    public func patchSchedule(id: Int, fields: [String: String?]) async throws -> ScheduleItem {
        guard let request = try buildSchedulePatchRequest(baseURL: baseURL, id: id, fields: fields) else {
            throw ConsoleClientError.notHTTP
        }
        return try await sendDecoding(authorized(request), as: ScheduleItemEnvelope.self).data
    }

    public func addFollowUp(
        scheduleId: Int, recipient: String, topic: String,
        trigger: FollowUpTrigger, triggerAt: String? = nil
    ) async throws -> ScheduleFollowUp {
        let request = try buildFollowUpRequest(
            baseURL: baseURL, scheduleId: scheduleId, recipient: recipient,
            topic: topic, trigger: trigger, triggerAt: triggerAt
        )
        return try await sendDecoding(authorized(request), as: ScheduleFollowUpEnvelope.self).data
    }

    public func markFollowUpSent(id: Int) async throws -> ScheduleFollowUp {
        let request = try buildFollowUpSentRequest(
            baseURL: baseURL, id: id, sentAt: ISO8601DateFormatter().string(from: Date())
        )
        return try await sendDecoding(authorized(request), as: ScheduleFollowUpEnvelope.self).data
    }

    public func addNote(scheduleId: Int, text: String) async throws -> ScheduleEvent {
        let request = try buildScheduleNoteRequest(baseURL: baseURL, scheduleId: scheduleId, text: text)
        return try await sendDecoding(authorized(request), as: ScheduleEventEnvelope.self).data
    }

    /// `GET /v1/console/stream` SSE 구독. 라인 스트림을 버퍼에 누적하며 완성 이벤트를 방출한다.
    /// SSE 는 `@RawResponse` 로 래핑을 건너뛰므로 payload 는 `ConsoleEvent` JSON 그대로다.
    /// 스트림이 끊기거나 취소되면 finish 되며, 재연결·재동기화는 호출자(B5 배선)가 관장한다.
    public func events() -> AsyncStream<ConsoleEvent> {
        let url = baseURL.appendingPathComponent("v1/console/stream")
        let session = self.session
        let token = self.token
        return AsyncStream { continuation in
            let task = Task {
                do {
                    var request = URLRequest(url: url)
                    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    if let token, !token.isEmpty {
                        request.setValue(token, forHTTPHeaderField: "x-console-token")
                    }
                    let (bytes, response) = try await session.bytes(for: request)
                    guard
                        let http = response as? HTTPURLResponse,
                        (200..<300).contains(http.statusCode)
                    else {
                        continuation.finish()
                        return
                    }
                    // 바이트를 그대로 넘긴다(이유는 SSEByteAccumulator 주석 참조).
                    var accumulator = SSEByteAccumulator()
                    for try await byte in bytes {
                        for event in accumulator.consume(byte) {
                            continuation.yield(event)
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish()
                }
            }
            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }

    /// `POST /v1/console/command` — 지시. 백엔드는 202 로 접수만 하고 진행은 SSE 로 온다.
    public func postCommand(text: String, agentTypeHint: String?, commandId: String, persona: String? = nil) async throws {
        let request = try buildCommandRequest(
            baseURL: baseURL,
            body: CommandRequest(text: text, agentTypeHint: agentTypeHint, commandId: commandId, persona: persona),
            token: token
        )
        try await sendExpectingSuccess(request)
    }

    /// 검증된 현재 제안만 전용 경로로 수락한다.
    public func postSuggestionAccept(agentType: String, commandId: String?, persona: String? = nil) async throws {
        let request = try buildMascotSuggestionAcceptRequest(
            baseURL: baseURL, agentType: agentType, commandId: commandId, persona: persona, token: token
        )
        try await sendExpectingSuccess(request)
    }

    /// `POST /v1/console/sessions/:id/inject` — 로컬 세션에 작업 주입. 동기 응답으로 결과 확정.
    public func postInject(sessionId: String, text: String) async throws -> InjectOutcome {
        let request = try buildInjectRequest(
            baseURL: baseURL,
            sessionId: sessionId,
            text: text,
            token: token
        )
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        return injectOutcome(forStatus: http.statusCode)
    }

    /// `POST /v1/console/approvals/:id/apply` — 승인.
    public func applyApproval(id: String) async throws {
        try await sendExpectingSuccess(
            buildApprovalRequest(baseURL: baseURL, previewId: id, action: "apply", token: token)
        )
    }

    /// `POST /v1/console/approvals/:id/cancel` — 거절.
    public func cancelApproval(id: String) async throws {
        try await sendExpectingSuccess(
            buildApprovalRequest(baseURL: baseURL, previewId: id, action: "cancel", token: token)
        )
    }

    /// `POST /v1/console/runs/:id/retry` — 실패 실행 재시도. 접수까지만 기다리고 진행은 SSE 로 따라온다.
    public func retryRun(id: Int) async throws -> RunRetryOutcome {
        let (data, response) = try await session.data(
            for: buildRunRetryRequest(baseURL: baseURL, runId: id, token: token)
        )
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        return runRetryOutcome(status: http.statusCode, body: data)
    }

    public func fetchPriorityRecords() async throws -> [PriorityRecord] {
        try await sendPriority(URLRequest(url: priorityRecordsURL(baseURL)), as: PriorityRecordsEnvelope.self).data
    }

    /// 적은 줄로 확인 카드를 만든다. 저장은 `applyPriorityCard` 가 한다.
    public func preparePriorityCard(command: String, number: Int?, lines: [PriorityLine]) async throws -> PriorityCard {
        let request = try buildPriorityCardRequest(baseURL: baseURL, command: command, number: number, lines: lines)
        return try await sendPriority(request, as: PriorityCardEnvelope.self).data
    }

    public func applyPriorityCard(previewId: String) async throws -> String {
        let request = buildPriorityResolveRequest(baseURL: baseURL, previewId: previewId, action: "apply")
        return try await sendPriority(request, as: PriorityMessageEnvelope.self).data.message
    }

    public func cancelPriorityCard(previewId: String) async throws {
        let request = buildPriorityResolveRequest(baseURL: baseURL, previewId: previewId, action: "cancel")
        _ = try await sendPriority(request, as: PriorityMessageEnvelope.self)
    }

    public func exportPriorityRecords(number: Int?) async throws -> String {
        let request = buildPriorityExportRequest(baseURL: baseURL, number: number)
        return try await sendPriority(request, as: PriorityExportEnvelope.self).data.markdown
    }

    /// 거절 까닭이 서버 문구에만 있어 상태코드로 뭉치지 않고 `PriorityRequestError` 로 던진다.
    private func sendPriority<T: Decodable>(_ request: URLRequest, as type: T.Type) async throws -> T {
        let (data, response) = try await session.data(for: authorized(request))
        guard let http = response as? HTTPURLResponse else { throw ConsoleClientError.notHTTP }
        guard (200..<300).contains(http.statusCode) else {
            throw priorityRequestError(status: http.statusCode, body: data)
        }
        return try JSONDecoder().decode(type, from: data)
    }

    private func sendExpectingSuccess(_ request: URLRequest) async throws {
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ConsoleClientError.badStatus(http.statusCode)
        }
    }

    private func sendDecoding<T: Decodable>(_ request: URLRequest, as type: T.Type) async throws -> T {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw ConsoleClientError.notHTTP
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ConsoleClientError.badStatus(http.statusCode)
        }
        return try JSONDecoder().decode(type, from: data)
    }
}

/// REST 응답 봉투. 실제 payload 는 `data` 에 담긴다.
private struct SnapshotEnvelope: Decodable {
    let data: ConsoleSnapshot
}

private struct ActivityEnvelope: Decodable {
    let data: ConsoleActivity
}

private struct BriefingEnvelope: Decodable {
    let data: ConsoleBriefing
}

private struct DeliveriesEnvelope: Decodable {
    let data: ListDeliveriesResult
}

struct SchedulesEnvelope: Decodable {
    let data: [ScheduleItem]
}

private struct ScheduleItemEnvelope: Decodable { let data: ScheduleItem }
struct ScheduleDetailEnvelope: Decodable { let data: ScheduleDetail }
private struct ScheduleFollowUpEnvelope: Decodable { let data: ScheduleFollowUp }
private struct ScheduleEventEnvelope: Decodable { let data: ScheduleEvent }

/// HTTP 상태코드가 없는 실패(연결 불가·시간 초과)를 사용자가 다음 행동을 아는 문장으로 옮긴다.
///
/// 둘을 한 문장으로 뭉치면 안 된다. 연결 불가는 "백엔드를 띄워라" 이고 시간 초과는 "백엔드가
/// 아직 일하는 중이다" 라 다음에 할 일이 정반대다. 뭉쳐 두었더니 정상으로 돌고 있는 승인을
/// 보고 백엔드가 죽은 줄 알고 주소를 확인하러 갔다(2026-09-23, 승인 apply 가 60초를 넘긴 건).
///
/// 판정은 `isRequestTimeout` 이 한다 — 같은 조건을 두 군데 적으면 한쪽만 고쳐질 때
/// 화면이 경로에 따라 다른 말을 한다. 여기가 맡는 것은 문구뿐이다.
///
/// 상태코드가 있는 실패(`ConsoleClientError.badStatus`)는 화면마다 뜻이 달라 여기서 다루지
/// 않는다 — 부르는 쪽이 자기 도메인 문구로 가른다.
///
/// 승인 경로(`AppRootView.resolveApproval`)는 이 함수를 쓰지 않는다. 거기서는 시간 초과가
/// 안내 문구만 다른 것이 아니라 **카드를 감춘 채 두는 다른 동작**이라 catch 앞에서 갈린다.
public func consoleTransportFailureReason(_ error: Error, baseURLLabel: String) -> String {
    guard isRequestTimeout(error) else {
        return "백엔드에 연결하지 못했습니다. 주소(\(baseURLLabel))와 실행 여부를 확인하세요."
    }
    return "백엔드가 제때 응답하지 않았습니다. 처리는 계속되고 있을 수 있으니 잠시 뒤 목록을 확인하세요."
}
