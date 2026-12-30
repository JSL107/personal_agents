import Foundation

@testable import ConsoleCore

func runMascotChatterTests(_ runner: TestRunner) {
    runner.suite("Mascot chatter conversation")
    let now = Date(timeIntervalSinceReferenceDate: 1_000_000)
    let user = MascotTurn(role: .user, text: "안녕", at: now)
    let old = MascotTurn(role: .usagi, text: "옛 답", at: now.addingTimeInterval(-1_801))
    runner.expectEqual(mascotAppendTurn([old], user, now: now), [user], "30분 지난 마지막 turn 은 지운다")
    let recent = MascotTurn(role: .usagi, text: "방금 답", at: now.addingTimeInterval(-1_800))
    runner.expectEqual(mascotAppendTurn([recent], user, now: now), [recent, user], "30분 경계는 유지")
    let turns = (0..<10).map { index in
        MascotTurn(role: .user, text: "\(index)", at: now.addingTimeInterval(Double(index - 10)))
    }
    runner.expectEqual(mascotAppendTurn(turns, user, now: now), Array(turns.dropFirst()) + [user], "최대 10개")
    runner.expectEqual(mascotLiveTurns([recent], now: now), [recent], "30분 경계는 유효")
    runner.expectEqual(mascotLiveTurns([old], now: now), [], "30분 초과는 만료")

    runner.suite("Mascot chatter decoding")
    let withoutSuggestion = try! JSONDecoder().decode(
        MascotChatterLine.self,
        from: Data(#"{"chatterId":null,"line":"오늘도 차근차근 하자","suggestion":null,"asks":false}"#.utf8)
    )
    runner.expectNil(withoutSuggestion.chatterId, "id 없음")
    runner.expectEqual(withoutSuggestion.line, "오늘도 차근차근 하자", "본문")
    runner.expectNil(withoutSuggestion.suggestion, "제안 없음")
    runner.expectEqual(withoutSuggestion.hasEvents, false, "예전 응답에는 끝난 일 없음")
    let withSuggestion = try! JSONDecoder().decode(
        MascotChatterLine.self,
        from: Data(#"{"chatterId":"chatter-1","line":"계획 세울까?","suggestion":{"agentType":"PM","displayName":"PM","reason":"할 일 정리"},"asks":true}"#.utf8)
    )
    runner.expectEqual(withSuggestion.chatterId, "chatter-1", "표시 확인 id")
    runner.expectEqual(withSuggestion.suggestion?.agentType, "PM", "제안 타입")
    runner.expectEqual(withSuggestion.suggestion?.reason, "할 일 정리", "제안 이유")
    runner.expect(withSuggestion.asks, "질문 여부")
    let withEvents = try! JSONDecoder().decode(
        MascotChatterLine.self,
        from: Data(#"{"chatterId":"chatter-2","line":"일이 끝났어","suggestion":null,"asks":false,"hasEvents":true}"#.utf8)
    )
    runner.expect(withEvents.hasEvents, "끝난 일이 있으면 보기 버튼을 띄운다")
    let emptyEvents = try! JSONDecoder().decode(
        MascotChatterLine.self,
        from: Data(#"{"chatterId":null,"line":null,"suggestion":null,"asks":false,"hasEvents":false,"reason":"NOTHING_TO_SAY"}"#.utf8)
    )
    runner.expectEqual(emptyEvents.reason, "NOTHING_TO_SAY", "말할 거리 없음 사유를 읽는다")
    runner.expectNil(withEvents.reason, "정상 응답에는 사유가 없어도 된다")

    runner.suite("Mascot empty events response")
    runner.expectEqual(
        mascotUnreportedFinishedCount(currentCount: 1, countAtRequest: 1), 0,
        "요청 전 내부 실행만 끝났으면 반복 EVENTS를 막는다"
    )
    runner.expectEqual(
        mascotUnreportedFinishedCount(currentCount: 3, countAtRequest: 1), 2,
        "응답을 기다리는 동안 끝난 두 실행은 다음 알림으로 남긴다"
    )

    runner.suite("Mascot shown events response")
    // 실제로 한 마디를 띄운 경우도 같은 규칙 — 요청 때 2건을 보고했고 모델 답을 기다리는 동안 1건이 더
    // 끝났으면, 그 1건은 0 으로 지우지 않고 다음 EVENTS 의 몫으로 남는다.
    runner.expectEqual(
        mascotUnreportedFinishedCount(currentCount: 3, countAtRequest: 2), 1,
        "말한 뒤에도 응답 대기 중 끝난 실행은 남긴다"
    )

    runner.suite("Mascot talk retry")
    runner.expect(!mascotShouldRetryTalk(reason: nil, transportFailed: false, shown: true), "띄웠으면 복귀 계기를 접는다")
    runner.expect(mascotShouldRetryTalk(reason: nil, transportFailed: true, shown: false), "서버에 못 닿으면 다시 시도")
    runner.expect(
        mascotShouldRetryTalk(reason: "CONTEXT_FAILED", transportFailed: false, shown: false), "조회 실패면 다시 시도"
    )
    runner.expect(mascotShouldRetryTalk(reason: nil, transportFailed: false, shown: false), "급한 말풍선에 밀렸으면 다시 시도")
    runner.expect(
        !mascotShouldRetryTalk(reason: "MODEL_FAILED", transportFailed: false, shown: false), "모델 실패는 매분 되풀이하지 않는다"
    )

    runner.expect(
        !mascotShouldRetryTalk(reason: "NOTHING_TO_SAY", transportFailed: false, shown: false), "말할 거리가 없었으면 접는다"
    )

    runner.suite("Mascot talk trigger")
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let officeNow = calendar.date(from: DateComponents(year: 2026, month: 10, day: 21, hour: 12))!
    let quiet = MascotTalkState(
        lastAttemptAt: nil, userIdleSeconds: 0, awaySince: nil, finishedSinceLastTalk: 0, talkedToday: 0
    )
    func trigger(at moment: Date = officeNow, _ change: (inout MascotTalkState) -> Void = { _ in }) -> MascotTalkTrigger? {
        var state = quiet
        change(&state)
        return mascotNextTalkTrigger(state: state, now: moment, calendar: calendar)
    }
    let away = officeNow.addingTimeInterval(-40 * 60)
    runner.expectNil(trigger(), "일이 없으면 혼잣말하지 않는다")
    runner.expectEqual(trigger { $0.finishedSinceLastTalk = 1 }, .events, "오래 걸린 일이 끝나면 말한다")
    runner.expectEqual(
        trigger { $0.awaySince = away; $0.finishedSinceLastTalk = 1 }, .returning, "복귀 요약이 끝난 일을 함께 담는다"
    )
    runner.expectEqual(
        trigger { $0.awaySince = away; $0.userIdleSeconds = 5 * 60 }, .returning, "돌아와 가만히 읽고 있어도 복귀로 본다"
    )
    runner.expectNil(
        trigger { $0.awaySince = away; $0.userIdleSeconds = mascotAwaySeconds }, "자리를 비운 동안 침묵"
    )
    runner.expectNil(
        trigger { $0.finishedSinceLastTalk = 1; $0.talkedToday = mascotTalkDailyMax }, "하루 상한"
    )
    runner.expectNil(
        trigger { $0.awaySince = away; $0.lastAttemptAt = officeNow.addingTimeInterval(-179) }, "직전 시도 3분 미만"
    )
    runner.expectEqual(
        trigger { $0.awaySince = away; $0.lastAttemptAt = officeNow.addingTimeInterval(-180) }, .returning, "3분 경계"
    )
    runner.expectNil(
        trigger(at: officeNow.addingTimeInterval(-4 * 3600)) { $0.finishedSinceLastTalk = 1 }, "근무시간 밖"
    )

    runner.suite("Mascot away")
    func awayStart(current: Date? = nil, checked: TimeInterval?, idle: TimeInterval) -> Date? {
        mascotAwaySince(
            current: current, lastCheckedAt: checked.map { officeNow.addingTimeInterval(-$0) },
            userIdleSeconds: idle, now: officeNow
        )
    }
    runner.expectNil(awayStart(checked: 60, idle: 899), "15분 미만은 비운 것이 아니다")
    runner.expectEqual(awayStart(checked: 60, idle: 900), officeNow.addingTimeInterval(-900), "유휴 15분이면 그때부터")
    runner.expectEqual(
        awayStart(checked: 3600, idle: 1), officeNow.addingTimeInterval(-3600), "맥이 잠들었다 깨면 마지막 확인부터"
    )
    runner.expectNil(awayStart(checked: nil, idle: 1), "앱을 막 켰으면 비운 것이 아니다")
    runner.expectEqual(awayStart(current: away, checked: 60, idle: 1000), away, "이미 적은 시각은 유지")

    runner.suite("Mascot talk since")
    let reported = officeNow.addingTimeInterval(-15 * 60)
    runner.expectEqual(
        mascotTalkSince(awaySince: officeNow.addingTimeInterval(-20 * 60), reportedUntil: reported), reported,
        "비운 뒤 이미 알린 일은 복귀 요약에서 뺀다"
    )
    runner.expectEqual(
        mascotTalkSince(awaySince: officeNow.addingTimeInterval(-600), reportedUntil: reported),
        officeNow.addingTimeInterval(-600), "그 뒤로 비웠으면 비운 때부터"
    )
    runner.expectEqual(mascotTalkSince(awaySince: nil, reportedUntil: reported), reported, "끝난 일 알림은 직전 알림부터")

    runner.suite("Mascot long run")
    func run(finishedAt: String?) -> ConsoleRun {
        ConsoleRun(
            id: "1", agentType: "INVEST", status: "SUCCEEDED", parentId: nil,
            startedAt: "2026-12-30T01:00:00.000Z", finishedAt: finishedAt
        )
    }
    runner.expect(mascotIsLongRun(run(finishedAt: "2026-12-30T01:05:00.000Z")), "5분 걸린 실행")
    runner.expect(!mascotIsLongRun(run(finishedAt: "2026-12-30T01:04:59.000Z")), "5분 미만")
    runner.expect(!mascotIsLongRun(run(finishedAt: nil)), "종료 시각이 없으면 세지 않는다")

    runner.suite("Mascot chatter request")
    let request = try! buildMascotChatterRequest(
        baseURL: URL(string: "http://127.0.0.1:3002")!, trigger: .returning,
        since: Date(timeIntervalSince1970: 0), until: Date(timeIntervalSince1970: 1.25),
        excludeRunIds: ["7"], token: "secret"
    )
    runner.expectEqual(request.httpMethod, "POST", "method")
    runner.expectEqual(request.url?.path, "/v1/console/mascot/chatter", "경로")
    runner.expectEqual(request.value(forHTTPHeaderField: "x-console-token"), "secret", "토큰")
    let body = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
    runner.expectEqual(body["trigger"] as? String, "RETURN", "계기")
    runner.expectEqual(body["since"] as? String, "1970-01-01T00:00:00.000Z", "UTC 시작 시각")
    runner.expectEqual(body["until"] as? String, "1970-01-01T00:00:01.250Z", "끝 시각은 밀리초까지")
    runner.expectEqual(body["excludeRunIds"] as? [String], ["7"], "직접 시킨 실행 제외")
    let shown = buildMascotChatterShownRequest(
        baseURL: URL(string: "http://127.0.0.1:3002")!, chatterId: "chatter-1", token: "secret"
    )
    runner.expectEqual(shown.url?.path, "/v1/console/mascot/chatter/chatter-1/shown", "표시 확인 경로")
    runner.expectEqual(shown.httpMethod, "POST", "표시 확인 method")

    let accept = try! buildMascotSuggestionAcceptRequest(
        baseURL: URL(string: "http://127.0.0.1:3002")!, agentType: "CODE_REVIEWER",
        commandId: "command-1", persona: "USAGI", token: "secret"
    )
    runner.expectEqual(accept.url?.path, "/v1/console/mascot/suggestion/accept", "제안 수락 경로")
    runner.expectEqual(accept.httpMethod, "POST", "제안 수락 method")
    runner.expectEqual(accept.value(forHTTPHeaderField: "x-console-token"), "secret", "제안 수락 토큰")
    let acceptBody = try! JSONDecoder().decode([String: String].self, from: accept.httpBody!)
    runner.expectEqual(acceptBody["agentType"], "CODE_REVIEWER", "제안 타입")
    runner.expectEqual(acceptBody["commandId"], "command-1", "지시 id")
    runner.expectEqual(acceptBody["persona"], "USAGI", "페르소나")


}
