import Foundation

/// 마스코트가 말하는 순간. 순간마다 소리 후보를 여럿 두어 매번 같은 말을 하지 않게 한다.
public enum MascotMoment: String, CaseIterable, Sendable {
    case approval
    case trouble
    case briefingTodo
    case briefingClear
    case cheer
    case lots
    case dayDone
    case reply
    case commandPrompt
    case thinking
    case slow
    case chatter
}

/// 한 마디 — 우사기 소리와, 괄호로 덧붙이는 뜻.
///
/// 원작 우사기는 "우라", "야하", "하아?" 같은 소리만 낸다. 소리만으로는 무슨 일인지 알 수 없으므로
/// 뜻은 괄호에 따로 적는다. 소리가 캐릭터를, 괄호가 정보를 맡는다.
public struct MascotQuip: Equatable, Sendable {
    public let sound: String
    /// 고정된 뜻. 승인 제목처럼 그때그때 달라지는 정보는 `mascotSay` 에 따로 넘긴다.
    public let aside: String?

    public init(_ sound: String, _ aside: String? = nil) {
        self.sound = sound
        self.aside = aside
    }
}

/// 순간별 후보. 문구를 바꿀 때는 이 표만 고친다.
public let mascotQuips: [MascotMoment: [MascotQuip]] = [
    .approval: [MascotQuip("야하!!"), MascotQuip("야하~!"), MascotQuip("우라!")],
    .trouble: [MascotQuip("하아…?"), MascotQuip("하아?!"), MascotQuip("후엥…")],
    .briefingTodo: [MascotQuip("우라!"), MascotQuip("하아?"), MascotQuip("야하!")],
    .briefingClear: [
        MascotQuip("푸루루루~", "밀린 거 없어"), MascotQuip("야하~", "오늘 한가해"),
        MascotQuip("우라~", "깨끗해"),
    ],
    .cheer: [
        MascotQuip("야하!!", "하나 끝!"), MascotQuip("푸루루루루!", "끝냈다"),
        MascotQuip("우라라라!", "해치웠어"),
    ],
    .lots: [MascotQuip("하아…?", "할 거 많다…"), MascotQuip("우라…", "하나씩 하자")],
    .dayDone: [MascotQuip("야하~!!", "오늘 다 끝!"), MascotQuip("푸루루루~!", "퇴근각")],
    .reply: [MascotQuip("우라!"), MascotQuip("야하!")],
    .thinking: [MascotQuip("푸루루…", "생각 중"), MascotQuip("우라…", "알아보는 중"), MascotQuip("후음…", "잠깐만")],
    .slow: [MascotQuip("후엥…", "답이 안 와 — 콘솔에서 봐 줘")],
    .commandPrompt: [
        MascotQuip("우라?", "뭐 시킬 거야?"), MascotQuip("야하?", "뭐 해 줄까?"),
        MascotQuip("푸루루?", "아무 말이나 해"),
    ],
    .chatter: [
        MascotQuip("푸루루루루…"), MascotQuip("우라…", "심심해"), MascotQuip("야하~", "간식 시간 아냐?"),
        MascotQuip("후음…", "조용하다"), MascotQuip("하아~", "졸려"),
    ],
]

/// `random`(0..<1)으로 후보 하나를 고른다. 난수를 밖에서 받아 테스트가 고정할 수 있다.
public func mascotQuip(_ moment: MascotMoment, random: Double) -> MascotQuip {
    let candidates = mascotQuips[moment] ?? []
    guard !candidates.isEmpty else {
        return MascotQuip("…")
    }
    let index = min(candidates.count - 1, max(0, Int(random * Double(candidates.count))))
    return candidates[index]
}

/// 한 줄로 편다 — `소리 (뜻)`. 뜻은 넘긴 정보가 있으면 그것을, 없으면 후보의 고정 뜻을 쓴다.
public func mascotSay(_ quip: MascotQuip, _ info: String? = nil) -> String {
    let trimmed = info?.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let aside = (trimmed?.isEmpty == false ? trimmed : nil) ?? quip.aside else {
        return quip.sound
    }
    return "\(quip.sound) (\(aside))"
}

/// 먼저 말 거는 하루 상한. 자주 말해 방해된다는 이유로 한 번 껐던 기능이라(#1073) 적게 둔다.
public let mascotTalkDailyMax = 5
/// 말을 걸려고 시도한 뒤 다음 시도까지의 간격. 실패한 요청을 갱신마다 되풀이하지 않게도 막는다.
public let mascotTalkMinGapSeconds: TimeInterval = 180
public let mascotAwaySeconds: TimeInterval = 15 * 60
/// 끝났을 때 알릴 만큼 오래 걸린 실행. 서버 `generate-mascot-chatter.usecase.ts` 의 LONG_RUN_MS 와 같은 값.
/// 2026-12-30 실측으로 5분은 하루 1~2건, 3분은 대부분 PR 리뷰라 하루 5건을 넘는다.
public let mascotLongRunSeconds: TimeInterval = 5 * 60

/// 끝났을 때 먼저 알려 줄 만큼 오래 걸린 실행인가.
public func mascotIsLongRun(_ run: ConsoleRun) -> Bool {
    guard let startedAt = officeParseIsoDate(run.startedAt),
          let finishedAt = run.finishedAt.flatMap(officeParseIsoDate) else {
        return false
    }
    return finishedAt.timeIntervalSince(startedAt) >= mascotLongRunSeconds
}

/// 자리를 비우기 시작한 시각. 이미 기록했으면 그대로 둔다.
///
/// 맥이 잠들면 앱도 멈추고, 깨우는 입력이 유휴 시간을 0 으로 되돌린다. 그래서 유휴 시간만 보면 덮개를 닫고
/// 다녀온 경우를 놓친다. 1분마다 하던 확인이 15분 넘게 끊겼으면 그동안 비운 것으로 본다.
public func mascotAwaySince(
    current: Date?, lastCheckedAt: Date?, userIdleSeconds: TimeInterval, now: Date
) -> Date? {
    if let current {
        return current
    }
    if userIdleSeconds >= mascotAwaySeconds {
        return now.addingTimeInterval(-userIdleSeconds)
    }
    if let lastCheckedAt, now.timeIntervalSince(lastCheckedAt) >= mascotAwaySeconds {
        return lastCheckedAt
    }
    return nil
}

/// 조회 시작 시각. 자리를 비우기 직전에 이미 알린 일을 복귀 요약에서 또 말하지 않도록 늦은 쪽을 쓴다.
public func mascotTalkSince(awaySince: Date?, reportedUntil: Date) -> Date {
    max(awaySince ?? reportedUntil, reportedUntil)
}

/// 응답은 요청 전에 끝난 실행만 소비한다. 서버는 요청을 받은 순간의 실행을 조회하므로, 모델 답을 기다리는
/// 동안 도착한 종료 이벤트는 다음 알림으로 남겨야 한다.
public func mascotUnreportedFinishedCount(currentCount: Int, countAtRequest: Int) -> Int {
    max(0, currentCount - countAtRequest)
}

/// 같은 일을 다시 말해 볼지. 화면에 띄웠거나 말할 거리가 없었으면 끝이고, 모델까지 갔다가 실패했으면 같은
/// 실패를 되풀이하지 않도록 접는다. 서버에 닿지 못했거나(`transportFailed`) 조회가 실패했거나(`CONTEXT_FAILED`),
/// 응답은 왔는데 더 급한 말풍선 때문에 못 띄웠으면(사유 없음) 다시 시도한다.
public func mascotShouldRetryTalk(reason: String?, transportFailed: Bool, shown: Bool) -> Bool {
    if shown {
        return false
    }
    if transportFailed {
        return true
    }
    return reason == nil || reason == "CONTEXT_FAILED"
}

/// 말할 계기를 고르는 데 필요한, 현재 시점의 관찰값.
public struct MascotTalkState {
    public var lastAttemptAt: Date?
    public var userIdleSeconds: TimeInterval
    public var awaySince: Date?
    public var finishedSinceLastTalk: Int
    public var talkedToday: Int

    public init(
        lastAttemptAt: Date?, userIdleSeconds: TimeInterval, awaySince: Date?,
        finishedSinceLastTalk: Int, talkedToday: Int
    ) {
        self.lastAttemptAt = lastAttemptAt
        self.userIdleSeconds = userIdleSeconds
        self.awaySince = awaySince
        self.finishedSinceLastTalk = finishedSinceLastTalk
        self.talkedToday = talkedToday
    }
}

/// 돌아왔을 때와 오래 걸린 일이 끝났을 때만 말한다. 둘 다면 복귀 요약이 끝난 일까지 담으므로 복귀가 먼저다.
public func mascotNextTalkTrigger(state: MascotTalkState, now: Date, calendar: Calendar) -> MascotTalkTrigger? {
    let hour = calendar.component(.hour, from: now)
    guard hour >= officeArrivalHour, hour < officeDepartureHour,
          state.talkedToday < mascotTalkDailyMax, state.userIdleSeconds < mascotAwaySeconds,
          state.lastAttemptAt.map({ now.timeIntervalSince($0) >= mascotTalkMinGapSeconds }) ?? true else {
        return nil
    }
    // 자리 비움은 유휴가 15분을 넘어야 기록되고, 유휴 시간은 입력이 있어야만 줄어든다. 그래서 기록이 남아
    // 있는데 지금 유휴가 15분 미만이면 그사이 입력이 있었다는 뜻 — 곧 돌아온 것이다.
    if state.awaySince != nil {
        return .returning
    }
    return state.finishedSinceLastTalk > 0 ? .events : nil
}

/// 답장을 본문과 서명으로 나눈다.
///
/// 이대리 답의 마지막 줄은 `_이대리 (진행 현황 조회) · 실행 #9086_` 또는 연속 처리일 때
/// `_이대리 연속 처리 — A → B · 실행 #1, #2_` 서명이다(백엔드 `dispatch-reply.util.ts`). 본문과 같은
/// 크기로 섞어 두면 어디까지가 답인지 흐려지므로 떼어 작게 보인다.
///
/// **이 두 형식만 서명으로 본다.** 대화 응답·추가 입력 요청처럼 서명 없는 답도 오는데, 그 답이 기울임
/// 문단(`_주의 사항_`)으로 끝날 때 양 끝 밑줄만 보고 떼면 본문 마지막 문단이 작게 분리되거나, 한 줄짜리
/// 답은 본문이 통째로 비어 버린다.
public func mascotSplitReply(_ text: String) -> (body: String, signature: String?) {
    var lines = text.components(separatedBy: "\n")
    while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty {
        lines.removeLast()
    }
    guard let last = lines.last?.trimmingCharacters(in: .whitespaces),
          last.range(of: #"^_이대리 .+ · 실행 #\d+(, #\d+)*_$"#, options: .regularExpression) != nil
    else {
        return (lines.joined(separator: "\n"), nil)
    }
    lines.removeLast()
    let body = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    return (body, String(last.dropFirst().dropLast()))
}

/// 평소 몸짓 사이 간격(초). 15~35초 사이에서 고른다 — 너무 잦으면 산만하고, 너무 드물면 멈춘 그림처럼 보인다.
public func mascotFidgetDelay(random: Double) -> TimeInterval {
    15 + 20 * min(1, max(0, random))
}

/// 쉴 때 평소 몸짓 대신 가끔 추는 짧은 춤. 몸짓이 15~35초마다라 각 6% 면 대략 5~10분에 한 번씩
/// 돌 깎기나 우나나나 춤이 나온다. 선택된 공연의 소리와 동작을 함께 재생한다.
public func mascotFidgetDance(random: Double) -> MascotSoundEvent? {
    if random < 0.06 { return .ideide }
    if random < 0.12 { return .una }
    return nil
}

/// 지시를 보낸 뒤 답을 기다리는 최대 시간. 넘으면 "생각 중" 을 내리고 늦는다고 말한다.
public let mascotThinkingTimeoutSeconds: TimeInterval = 15 * 60
