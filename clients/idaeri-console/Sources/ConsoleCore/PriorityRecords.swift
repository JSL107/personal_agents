import Foundation

// MARK: - 응답 (priority-record-console.type.ts 와 같은 모양)

public struct PriorityValue: Decodable, Equatable, Sendable {
    public let field: String
    public let values: [String]

    public init(field: String, values: [String]) {
        self.field = field
        self.values = values
    }
}

public struct PriorityEntry: Decodable, Equatable, Sendable {
    public let kind: String
    public let writtenAt: String
    public let lines: [String]

    public init(kind: String, writtenAt: String, lines: [String]) {
        self.kind = kind
        self.writtenAt = writtenAt
        self.lines = lines
    }
}

public struct PriorityRecord: Decodable, Equatable, Identifiable, Sendable {
    public let id: Int
    public let redactedAt: String?
    public let writtenAt: String
    public let approvedAt: String
    public let decidedOn: String?
    public let checkOn: String?
    public let dateNotes: [String]
    public let kept: String?
    public let hasResult: Bool
    public let isOverdue: Bool
    public let original: [String]
    public let current: [PriorityValue]
    public let changes: [String]
    public let entries: [PriorityEntry]

    public init(
        id: Int, redactedAt: String? = nil, writtenAt: String, approvedAt: String,
        decidedOn: String?, checkOn: String?, dateNotes: [String] = [], kept: String? = nil,
        hasResult: Bool = false, isOverdue: Bool = false, original: [String] = [],
        current: [PriorityValue] = [], changes: [String] = [], entries: [PriorityEntry] = []
    ) {
        self.id = id
        self.redactedAt = redactedAt
        self.writtenAt = writtenAt
        self.approvedAt = approvedAt
        self.decidedOn = decidedOn
        self.checkOn = checkOn
        self.dateNotes = dateNotes
        self.kept = kept
        self.hasResult = hasResult
        self.isOverdue = isOverdue
        self.original = original
        self.current = current
        self.changes = changes
        self.entries = entries
    }

    public var isRedacted: Bool { redactedAt != nil }

    public func values(_ field: PriorityField) -> [String] {
        current.first { $0.field == field.rawValue }?.values ?? []
    }

    /// 목록·머리글의 이름. 가린 기록에는 내용이 없다.
    public var title: String {
        if isRedacted { return "가린 기록" }
        return values(.work).first ?? "제목 없음"
    }

    /// 목록에서 한 낱말로 읽히는 지금 상태.
    public var statusLabel: String {
        if isRedacted { return "가림" }
        if hasResult { return kept ?? "" }
        if isOverdue { return "결과 적을 때" }
        return "결과 없음"
    }
}

public struct PriorityProblem: Decodable, Equatable, Sendable {
    public let field: String?
    public let raw: String
    public let message: String

    public init(field: String?, raw: String, message: String) {
        self.field = field
        self.raw = raw
        self.message = message
    }
}

public struct PriorityCard: Decodable, Equatable, Sendable {
    public let previewId: String?
    public let lines: [String]
    public let notice: String?
    public let problems: [PriorityProblem]

    public init(previewId: String?, lines: [String], notice: String? = nil, problems: [PriorityProblem] = []) {
        self.previewId = previewId
        self.lines = lines
        self.notice = notice
        self.problems = problems
    }
}

struct PriorityRecordsEnvelope: Decodable { let data: [PriorityRecord] }
struct PriorityCardEnvelope: Decodable { let data: PriorityCard }
struct PriorityMessage: Decodable { let message: String }
struct PriorityMessageEnvelope: Decodable { let data: PriorityMessage }
struct PriorityExport: Decodable { let markdown: String }
struct PriorityExportEnvelope: Decodable { let data: PriorityExport }

/// 서버가 적어 준 거절 까닭. 상태코드만으로는 다음에 무엇을 할지 알 수 없다.
public struct PriorityRequestError: Error, Equatable {
    public let message: String
    /// 이미 저장된 카드를 취소하려 했다.
    public let isAlreadyApplied: Bool

    public init(message: String, isAlreadyApplied: Bool = false) {
        self.message = message
        self.isAlreadyApplied = isAlreadyApplied
    }
}

public func priorityRequestError(status: Int, body: Data) -> PriorityRequestError {
    switch status {
    case 401, 403:
        return PriorityRequestError(message: "이 탭은 이대리가 실행 중인 컴퓨터에서만 쓸 수 있어요. 토큰 설정도 확인해 주세요.")
    case 400:
        return PriorityRequestError(message: "적은 내용이 너무 길거나 형식이 맞지 않아요. 한 칸에 1,000자까지 적을 수 있어요.")
    default:
        struct Envelope: Decodable { let message: String? }
        let message = (try? JSONDecoder().decode(Envelope.self, from: body))?.message
        return PriorityRequestError(message: message ?? "처리하지 못했어요 (HTTP \(status)).", isAlreadyApplied: status == 409)
    }
}

// MARK: - 양식

/// 양식의 칸. 이름은 서버가 읽는 이름표와 같아야 한다(`PriorityField`, priority-record.type.ts).
public enum PriorityField: String, CaseIterable, Sendable {
    case work = "일"
    case decider = "정한 사람"
    case criterion = "기준"
    case first = "먼저"
    case later = "나중"
    case never = "안 함"
    case decidedOn = "정한 날"
    case checkOn = "확인"
    case metric = "볼 숫자"
    case kept = "지킴"
    case actual = "실제"
    case delayed = "미룬 일"
    case resultMetric = "숫자"
    case evidence = "근거"
    case correctionType = "종류"
    case target = "칸"
    case newValue = "새 값"
    case reason = "이유"

    public static let decision: [PriorityField] = [
        .work, .decider, .criterion, .first, .later, .never, .decidedOn, .checkOn, .metric,
    ]
    public static let result: [PriorityField] = [.kept, .actual, .delayed, .resultMetric, .evidence]

    /// 한 줄을 이루는 작은 칸들의 안내. 하나면 줄 전체가 한 칸이다.
    public var parts: [String] {
        switch self {
        case .work: return ["예: 도서 앱 1월 출시 준비"]
        case .criterion: return ["무엇을 보고 순서를 정했나요"]
        case .first: return ["할 일", "담당 (비우면 나)", "기한 (예: 1월 5일)"]
        case .later, .never: return ["할 일", "이유"]
        case .decidedOn: return ["비우면 오늘 (예: 12월 20일)"]
        case .checkOn: return ["비우면 2주 뒤 (예: 1월 10일)"]
        case .metric: return ["무엇", "지금 값"]
        case .actual: return ["실제로 어떻게 됐나요"]
        case .delayed: return ["미룬 일이 어떻게 됐나요 (비워도 돼요)"]
        case .resultMetric: return ["지금 숫자 (비워도 돼요)"]
        case .evidence: return ["링크 (비우면 본인 기록으로 표시)"]
        case .reason: return ["왜 고치나요"]
        case .decider, .kept, .correctionType, .target, .newValue: return [""]
        }
    }

    /// 고르는 칸의 보기. 빈 배열이면 직접 적는 칸이다.
    public var choices: [String] {
        switch self {
        case .decider: return ["내가 정함", "내가 제안하고 승인받음", "같이 정함", "정해진 것을 받음"]
        case .kept: return ["지킴", "일부", "못 지킴", "모름"]
        case .correctionType: return ["상황이 바뀜", "잘못 적음"]
        default: return []
        }
    }

    /// 여러 줄을 적을 수 있는 칸.
    public var isRepeatable: Bool { [.first, .later, .never].contains(self) }
}

public struct PriorityLine: Encodable, Equatable, Sendable {
    public let field: String
    public let value: String
}

/// 적는 중인 양식. 줄마다 작은 칸(`PriorityField.parts`)의 글자를 든다.
public struct PriorityDraft: Equatable, Sendable {
    private var rows: [PriorityField: [[String]]] = [:]

    public init() {}

    /// 수정 양식 — 고칠 칸을 지금 값으로 채운다.
    public init(prefilling field: PriorityField, from record: PriorityRecord) {
        let filled = record.values(field).map { Self.split($0, into: field.parts.count) }
        if !filled.isEmpty { rows[field] = filled }
    }

    public func rows(_ field: PriorityField) -> [[String]] {
        rows[field] ?? [Self.blankRow(field)]
    }

    public mutating func set(_ text: String, field: PriorityField, row: Int, part: Int) {
        var current = rows(field)
        guard current.indices.contains(row), current[row].indices.contains(part) else { return }
        current[row][part] = text
        rows[field] = current
    }

    public mutating func addRow(_ field: PriorityField) {
        rows[field] = rows(field) + [Self.blankRow(field)]
    }

    public mutating func removeRow(_ field: PriorityField, at index: Int) {
        var current = rows(field)
        guard current.indices.contains(index) else { return }
        current.remove(at: index)
        rows[field] = current.isEmpty ? nil : current
    }

    public var isEmpty: Bool {
        rows.values.joined().joined().allSatisfy { Self.trim($0).isEmpty }
    }

    /// 적은 줄만 서버가 읽는 ` / ` 모양으로 만든다. 빈 줄은 뺀다.
    public func values(_ field: PriorityField) -> [String] {
        rows(field).compactMap { row in
            var parts = row.map(Self.trim)
            while parts.last?.isEmpty == true { parts.removeLast() }
            return parts.isEmpty ? nil : parts.joined(separator: " / ")
        }
    }

    public func lines(_ fields: [PriorityField]) -> [PriorityLine] {
        fields.flatMap { field in
            values(field).map { PriorityLine(field: field.rawValue, value: $0) }
        }
    }

    /// 수정 요청 줄. 새 값은 고른 칸의 줄을 모두 다시 싣는다.
    public func correctionLines(target: PriorityField) -> [PriorityLine] {
        lines([.correctionType])
            + [PriorityLine(field: PriorityField.target.rawValue, value: target.rawValue)]
            + values(target).map { PriorityLine(field: PriorityField.newValue.rawValue, value: $0) }
            + lines([.reason])
    }

    /// 나눠 적는 칸 안에 띄어 쓴 `/` 가 있으면 서버가 다른 작은 칸으로 읽는다. 조용히 밀리지 않게 먼저 막는다.
    /// 둘로 나뉜 칸(할 일 / 이유)은 서버가 첫 구분자에서만 나누므로 뒤 칸은 막지 않는다.
    public func separatorProblems(_ fields: [PriorityField]) -> [PriorityProblem] {
        fields.filter { $0.parts.count > 1 }.flatMap { field in
            rows(field).flatMap { $0.count == 2 ? Array($0.prefix(1)) : $0 }
                .filter { " \($0) ".range(of: #"\s/\s"#, options: .regularExpression) != nil }
                .map { PriorityProblem(field: field.rawValue, raw: $0, message: "앞뒤를 띄운 / 는 쓸 수 없어요. 붙여 쓰거나 쉼표로 바꿔 주세요") }
        }
    }

    private static func blankRow(_ field: PriorityField) -> [String] {
        Array(repeating: "", count: field.parts.count)
    }

    private static func trim(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// 마지막 작은 칸이 나머지를 모두 갖는다 — 이유에 든 ` / ` 를 잃지 않는다.
    private static func split(_ value: String, into count: Int) -> [String] {
        guard count > 1 else { return [value] }
        let pieces = value.components(separatedBy: " / ")
        let head = Array(pieces.prefix(count - 1))
        let tail = pieces.dropFirst(count - 1).joined(separator: " / ")
        let filled = head + [tail]
        return filled + Array(repeating: "", count: max(0, count - filled.count))
    }
}

// MARK: - 요청

struct PriorityCardRequest: Encodable {
    let command: String
    let number: Int?
    let lines: [PriorityLine]
}

func priorityRecordsURL(_ baseURL: URL) -> URL {
    baseURL.appendingPathComponent("v1/console/priority-records")
}

public func buildPriorityCardRequest(
    baseURL: URL, command: String, number: Int?, lines: [PriorityLine]
) throws -> URLRequest {
    var request = URLRequest(url: priorityRecordsURL(baseURL).appendingPathComponent("cards"))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(
        PriorityCardRequest(command: command, number: number, lines: lines)
    )
    return request
}

public func buildPriorityResolveRequest(baseURL: URL, previewId: String, action: String) -> URLRequest {
    let url = priorityRecordsURL(baseURL)
        .appendingPathComponent("cards")
        .appendingPathComponent(previewId)
        .appendingPathComponent(action)
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    return request
}

public func buildPriorityExportRequest(baseURL: URL, number: Int?) -> URLRequest {
    var components = URLComponents(
        url: priorityRecordsURL(baseURL).appendingPathComponent("export"),
        resolvingAgainstBaseURL: false
    )
    if let number {
        components?.queryItems = [URLQueryItem(name: "number", value: String(number))]
    }
    return URLRequest(url: components?.url ?? priorityRecordsURL(baseURL))
}
