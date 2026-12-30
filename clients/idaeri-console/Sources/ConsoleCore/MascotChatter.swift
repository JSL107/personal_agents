import Foundation

/// 서버가 검증한 제안 후보. 실행 여부는 사용자가 말풍선에서 결정한다.
public struct MascotChatterSuggestion: Decodable, Equatable, Sendable {
    public let agentType: String
    public let displayName: String
    public let reason: String
}

/// `POST /v1/console/mascot/chatter` 의 data payload. 옛 서버에는 hasEvents 가 없다.
public struct MascotChatterLine: Decodable, Equatable, Sendable {
    public let chatterId: String?
    public let line: String?
    public let suggestion: MascotChatterSuggestion?
    public let asks: Bool
    public let hasEvents: Bool
    public let reason: String?

    private enum CodingKeys: String, CodingKey {
        case chatterId, line, suggestion, asks, hasEvents, reason
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        chatterId = try values.decodeIfPresent(String.self, forKey: .chatterId)
        line = try values.decodeIfPresent(String.self, forKey: .line)
        suggestion = try values.decodeIfPresent(MascotChatterSuggestion.self, forKey: .suggestion)
        asks = try values.decode(Bool.self, forKey: .asks)
        hasEvents = try values.decodeIfPresent(Bool.self, forKey: .hasEvents) ?? false
        reason = try values.decodeIfPresent(String.self, forKey: .reason)
    }
}

/// 우사기가 말을 꺼낸 이유. 서버 DTO 의 trigger 값과 일치한다.
public enum MascotTalkTrigger: String, Sendable {
    case events = "EVENTS"
    case returning = "RETURN"
}

/// 답장 말풍선에 보여 줄, 앱 프로세스 안의 최근 대화 한 줄.
public struct MascotTurn: Equatable, Sendable {
    public enum Role: Equatable, Sendable {
        case user
        case usagi
    }

    public let role: Role
    public let text: String
    public let at: Date

    public init(role: Role, text: String, at: Date) {
        self.role = role
        self.text = text
        self.at = at
    }
}

public let mascotConversationTTLSeconds: TimeInterval = 30 * 60
public let mascotConversationMaxTurns = 10

/// 마지막 대화로부터 30분이 지나면 지난 내용을 보여 주지 않는다.
public func mascotLiveTurns(_ turns: [MascotTurn], now: Date) -> [MascotTurn] {
    guard let last = turns.last, now.timeIntervalSince(last.at) <= mascotConversationTTLSeconds else {
        return []
    }
    return turns
}

/// 최근 5왕복만 유지한다. 만료된 대화에는 새 turn 하나부터 다시 쌓는다.
public func mascotAppendTurn(_ turns: [MascotTurn], _ turn: MascotTurn, now: Date) -> [MascotTurn] {
    let live = mascotLiveTurns(turns, now: now)
    return Array((live + [turn]).suffix(mascotConversationMaxTurns))
}

struct MascotSuggestionAcceptBody: Encodable {
    let agentType: String
    let commandId: String?
    let persona: String?
}

public func buildMascotSuggestionAcceptRequest(
    baseURL: URL, agentType: String, commandId: String?, persona: String?, token: String?
) throws -> URLRequest {
    let url = baseURL.appendingPathComponent("v1/console/mascot/suggestion/accept")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token {
        request.setValue(token, forHTTPHeaderField: "x-console-token")
    }
    request.httpBody = try JSONEncoder().encode(
        MascotSuggestionAcceptBody(agentType: agentType, commandId: commandId, persona: persona)
    )
    return request
}

/// REST 공통 봉투의 data 를 디코딩한다.
struct MascotChatterEnvelope: Decodable {
    let data: MascotChatterLine
}

struct MascotChatterRequestBody: Encodable {
    let trigger: String
    let since: String
    let until: String
    let excludeRunIds: [String]
}

/// 말을 꺼낼 계기와 조회 범위(since 이상 until 미만)를 서버에 보낸다. loopback guard 와 token header 는 그대로 따른다.
public func buildMascotChatterRequest(
    baseURL: URL, trigger: MascotTalkTrigger, since: Date, until: Date, excludeRunIds: [String], token: String?
) throws -> URLRequest {
    var request = URLRequest(url: baseURL.appendingPathComponent("v1/console/mascot/chatter"))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let token {
        request.setValue(token, forHTTPHeaderField: "x-console-token")
    }
    // 초 단위로 자르면 직전 범위의 끝과 겹쳐 같은 실행을 두 번 알린다.
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    request.httpBody = try JSONEncoder().encode(MascotChatterRequestBody(
        trigger: trigger.rawValue, since: formatter.string(from: since), until: formatter.string(from: until),
        excludeRunIds: excludeRunIds
    ))
    return request
}

public func buildMascotChatterShownRequest(baseURL: URL, chatterId: String, token: String?) -> URLRequest {
    let url = baseURL.appendingPathComponent("v1/console/mascot/chatter")
        .appendingPathComponent(chatterId).appendingPathComponent("shown")
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    if let token {
        request.setValue(token, forHTTPHeaderField: "x-console-token")
    }
    return request
}
