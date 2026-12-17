import Foundation

public struct WorkContextEntry: Codable, Equatable, Sendable {
    public var text: String
    public var scope: String?
    public var source: String?
    public var approvedAt: String?

    public init(text: String, scope: String? = nil, source: String? = nil, approvedAt: String? = nil) {
        self.text = text
        self.scope = scope
        self.source = source
        self.approvedAt = approvedAt
    }
}

public struct WorkContextRule: Codable, Equatable, Sendable {
    public let scope: String
    public let scopeKey: String?
    public let signal: String
    public let effect: String
    public let exceptions: [String]
    public let expiresAt: String?

    public init(
        scope: String, scopeKey: String?, signal: String, effect: String,
        exceptions: [String] = [], expiresAt: String? = nil
    ) {
        self.scope = scope
        self.scopeKey = scopeKey
        self.signal = signal
        self.effect = effect
        self.exceptions = exceptions
        self.expiresAt = expiresAt
    }

    enum CodingKeys: String, CodingKey { case scope, scopeKey, signal, effect, exceptions, expiresAt }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(scope, forKey: .scope)
        try container.encode(scopeKey, forKey: .scopeKey)
        try container.encode(signal, forKey: .signal)
        try container.encode(effect, forKey: .effect)
        try container.encode(exceptions, forKey: .exceptions)
        try container.encode(expiresAt, forKey: .expiresAt)
    }
}

public func normalizedWorkContextRepository(_ input: String) -> String? {
    let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = value.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 2 else { return nil }
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")
    for part in parts {
        if part.isEmpty || part == "." || part == ".." { return nil }
        if part.unicodeScalars.contains(where: { !allowed.contains($0) }) { return nil }
    }
    return value
}

public struct WorkContextDocument: Codable, Equatable, Sendable {
    public var entries: [WorkContextEntry]
    public var rules: [WorkContextRule]

    public init(entries: [WorkContextEntry] = [], rules: [WorkContextRule] = []) {
        self.entries = entries
        self.rules = rules
    }
}

public struct ActiveWorkContext: Codable, Equatable, Sendable {
    public let version: Int
    public let document: WorkContextDocument
}

public struct WorkContextSaveResult: Decodable, Sendable {
    public let status: String
    public let version: Int?
}

public struct WorkContextVersionSummary: Decodable, Sendable {
    public let version: Int
    public let createdAt: String
}

public struct WorkContextVersionPage: Decodable, Sendable {
    public let items: [WorkContextVersionSummary]
    public let nextBefore: Int?
}

public enum WorkCorrectionChoice: String, Codable, CaseIterable, Sendable {
    case myTurn = "MY_TURN"
    case waitingOthers = "WAITING_OTHERS"
    case notMine = "NOT_MINE"
}

public struct WorkContextReportItem: Decodable, Identifiable, Sendable {
    public let scheduleItemId: Int
    public let title: String
    public let url: String?
    public let turn: String
    public let signalRevision: String?
    public let expectedVersion: Int
    public let latestChoice: WorkCorrectionChoice?
    public let note: String?
    public let groupKey: String?
    public let groupKind: String?

    public var id: Int { scheduleItemId }
}

public struct WorkContextGroupCandidate: Identifiable, Sendable {
    public let key: String
    public let members: [WorkContextReportItem]
    public var id: String { key }
}

public func workContextGroupCandidates(_ items: [WorkContextReportItem]) -> [WorkContextGroupCandidate] {
    var grouped: [String: [WorkContextReportItem]] = [:]
    var order: [String] = []
    for item in items where item.groupKind == "CANDIDATE" {
        guard let key = item.groupKey else { continue }
        if grouped[key] == nil { order.append(key) }
        grouped[key, default: []].append(item)
    }
    return order.compactMap { key in
        guard let members = grouped[key], members.count >= 2 else { return nil }
        return WorkContextGroupCandidate(key: key, members: members)
    }
}

public enum WorkGroupDecisionChoice: String, Codable, Sendable {
    case confirmed = "CONFIRMED"
    case separate = "SEPARATE"
}

public struct WorkGroupDecisionMember: Codable, Equatable, Sendable {
    public let scheduleItemId: Int
    public let signalRevision: String

    public init(scheduleItemId: Int, signalRevision: String) {
        self.scheduleItemId = scheduleItemId
        self.signalRevision = signalRevision
    }
}

public func workGroupDecisionMembers(_ candidate: WorkContextGroupCandidate) -> [WorkGroupDecisionMember]? {
    let sorted = candidate.members.sorted { $0.scheduleItemId < $1.scheduleItemId }
    var members: [WorkGroupDecisionMember] = []
    for item in sorted {
        guard let revision = item.signalRevision,
              revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            return nil
        }
        members.append(WorkGroupDecisionMember(scheduleItemId: item.scheduleItemId, signalRevision: revision))
    }
    let key = "schedule:" + sorted.map { String($0.scheduleItemId) }.joined(separator: ",")
    guard key == candidate.key else { return nil }
    return members
}

public struct WorkGroupVersionResult: Decodable, Sendable { public let version: Int }
public struct WorkGroupDecisionResult: Decodable, Sendable {
    public let status: String
    public let version: Int?
}

public struct WorkContextReport: Decodable, Sendable {
    public let reportListId: Int
    public let kstDate: String
    public let items: [WorkContextReportItem]
}

public struct WorkCorrectionResult: Decodable, Sendable {
    public let status: String
    public let version: Int?
}

public struct WorkCorrectionDeleteResult: Decodable, Sendable {
    public let status: String
    public let version: Int?
    public let scope: String
}

public func mergeWorkCorrectionDrafts(
    saved: [Int: String], current: [Int: String], latest: [Int: String],
    submittedItemId: Int? = nil
) -> [Int: String] {
    var merged = latest
    for (itemId, text) in current where text != saved[itemId, default: ""] && itemId != submittedItemId {
        merged[itemId] = text
    }
    return merged
}

struct WorkContextEnvelope: Decodable { let data: ActiveWorkContext? }
struct WorkContextSaveEnvelope: Decodable { let data: WorkContextSaveResult }
struct WorkContextVersionsEnvelope: Decodable { let data: WorkContextVersionPage }
struct WorkContextDeleteResult: Decodable { let deleted: Bool }
struct WorkContextDeleteEnvelope: Decodable { let data: WorkContextDeleteResult }
struct WorkContextReportEnvelope: Decodable { let data: WorkContextReport? }
struct WorkCorrectionEnvelope: Decodable { let data: WorkCorrectionResult }
struct WorkCorrectionDeleteEnvelope: Decodable { let data: WorkCorrectionDeleteResult }
struct WorkGroupVersionEnvelope: Decodable { let data: WorkGroupVersionResult }
struct WorkGroupDecisionEnvelope: Decodable { let data: WorkGroupDecisionResult }

public func buildWorkGroupVersionRequest(baseURL: URL, key: String) throws -> URLRequest {
    var components = URLComponents(
        url: baseURL.appendingPathComponent("v1/console/work-context/reports/group-version"),
        resolvingAgainstBaseURL: false
    )
    components?.queryItems = [URLQueryItem(name: "key", value: key)]
    guard let url = components?.url else { throw ConsoleClientError.notHTTP }
    return URLRequest(url: url)
}

public func buildWorkGroupDecisionRequest(
    baseURL: URL, reportListId: Int, key: String, members: [WorkGroupDecisionMember],
    choice: WorkGroupDecisionChoice, requestId: String, expectedVersion: Int
) throws -> URLRequest {
    struct Body: Encodable {
        let key: String
        let members: [WorkGroupDecisionMember]
        let choice: WorkGroupDecisionChoice
        let requestId: String
        let expectedVersion: Int
    }
    let url = baseURL.appendingPathComponent("v1/console/work-context/reports/\(reportListId)/groups")
    var request = URLRequest(url: url)
    request.httpMethod = "PUT"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(Body(
        key: key, members: members, choice: choice,
        requestId: requestId, expectedVersion: expectedVersion
    ))
    return request
}

public func buildWorkCorrectionDeleteRequest(
    baseURL: URL, reportListId: Int, itemId: Int, expectedVersion: Int,
    requestId: String, signalRevision: String?
) throws -> URLRequest {
    struct Body: Encodable {
        let expectedVersion: Int
        let requestId: String
        let signalRevision: String?

        enum CodingKeys: String, CodingKey { case expectedVersion, requestId, signalRevision }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(expectedVersion, forKey: .expectedVersion)
            try container.encode(requestId, forKey: .requestId)
            try container.encode(signalRevision, forKey: .signalRevision)
        }
    }
    let url = baseURL.appendingPathComponent(
        "v1/console/work-context/reports/\(reportListId)/items/\(itemId)/corrections"
    )
    var request = URLRequest(url: url)
    request.httpMethod = "DELETE"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(Body(
        expectedVersion: expectedVersion, requestId: requestId,
        signalRevision: signalRevision
    ))
    return request
}

public func buildWorkContextReportRequest(baseURL: URL, date: String) throws -> URLRequest {
    var components = URLComponents(
        url: baseURL.appendingPathComponent("v1/console/work-context/reports"),
        resolvingAgainstBaseURL: false
    )
    components?.queryItems = [URLQueryItem(name: "date", value: date)]
    guard let url = components?.url else { throw ConsoleClientError.notHTTP }
    return URLRequest(url: url)
}

public func buildWorkCorrectionRequest(
    baseURL: URL, reportListId: Int, itemId: Int, signalRevision: String,
    expectedVersion: Int, requestId: String, choice: WorkCorrectionChoice, note: String?
) throws -> URLRequest {
    struct Body: Encodable {
        let signalRevision: String
        let expectedVersion: Int
        let requestId: String
        let choice: WorkCorrectionChoice
        let note: String?

        enum CodingKeys: String, CodingKey {
            case signalRevision, expectedVersion, requestId, choice, note
        }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(signalRevision, forKey: .signalRevision)
            try container.encode(expectedVersion, forKey: .expectedVersion)
            try container.encode(requestId, forKey: .requestId)
            try container.encode(choice, forKey: .choice)
            try container.encode(note, forKey: .note)
        }
    }
    let url = baseURL.appendingPathComponent(
        "v1/console/work-context/reports/\(reportListId)/items/\(itemId)"
    )
    var request = URLRequest(url: url)
    request.httpMethod = "PUT"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(Body(
        signalRevision: signalRevision, expectedVersion: expectedVersion,
        requestId: requestId, choice: choice, note: note
    ))
    return request
}

public func buildWorkContextSaveRequest(baseURL: URL, version: Int, document: WorkContextDocument, requestId: String) throws -> URLRequest {
    struct Body: Encodable { let baseVersion: Int; let document: WorkContextDocument; let requestId: String }
    var request = URLRequest(url: baseURL.appendingPathComponent("v1/console/work-context"))
    request.httpMethod = "PUT"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(Body(baseVersion: version, document: document, requestId: requestId))
    return request
}
