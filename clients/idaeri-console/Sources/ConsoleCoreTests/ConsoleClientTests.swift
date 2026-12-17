import Foundation

@testable import ConsoleCore

/// POST 요청 빌더가 method/헤더/경로/body 를 계약대로 만드는지 검증(네트워크 없이 순수 함수).
func runConsoleClientTests(_ t: TestRunner) {
    t.suite("ConsoleClient")

    let base = URL(string: "http://127.0.0.1:3002")!
    let contextJSON = """
    {"data":{"version":2,"document":{"entries":[{"text":"내 역할","source":"직접 확인"}],"rules":[{"scope":"GLOBAL","scopeKey":null,"signal":"ALWAYS","effect":"MINE","exceptions":[],"expiresAt":null}]}}}
    """.data(using: .utf8)!
    let context = try! JSONDecoder().decode(WorkContextEnvelope.self, from: contextJSON).data!
    let contextRequest = try! buildWorkContextSaveRequest(baseURL: base, version: context.version, document: context.document, requestId: "save-1")
    let contextBody = try! JSONSerialization.jsonObject(with: contextRequest.httpBody!) as! [String: Any]
    let contextDocument = contextBody["document"] as! [String: Any]
    let contextRules = contextDocument["rules"] as! [[String: Any]]
    t.expectEqual(contextRequest.httpMethod, "PUT", "업무 노트 저장 method")
    t.expectEqual(contextBody["baseVersion"] as? Int, 2, "업무 노트 버전 전송")
    t.expectEqual(contextBody["requestId"] as? String, "save-1", "업무 노트 재시도 식별자")
    t.expectEqual(contextRules[0]["scopeKey"] is NSNull, true, "규칙 범위 null 보존")
    t.expectEqual(contextRules[0]["expiresAt"] is NSNull, true, "규칙 만료일 null 보존")
    t.expectEqual(normalizedWorkContextRepository(" schoolbell-e/api "), "schoolbell-e/api", "GitHub 저장소 형식 정규화")
    t.expectNil(normalizedWorkContextRepository("https://github.com/schoolbell-e/api"), "URL을 저장소 범위로 오인하지 않음")
    t.expectNil(normalizedWorkContextRepository("schoolbell-e/api/other"), "저장소 범위의 추가 경로 거절")
    t.expectNil(normalizedWorkContextRepository("schoolbell-e/잘못된이름"), "저장소 범위의 허용되지 않은 문자 거절")
    let existingRule = WorkContextRule(
        scope: "REPOSITORY", scopeKey: "schoolbell-e/api",
        signal: "AUTHORED_BY_OWNER", effect: "MINE",
        exceptions: ["schedule:17"], expiresAt: "2026-12-31T00:00:00Z"
    )
    let preservedRule = try! JSONDecoder().decode(WorkContextRule.self, from: JSONEncoder().encode(existingRule))
    t.expectEqual(preservedRule, existingRule, "기존 조건·예외·만료일을 저장/재조회할 때 보존")
    t.expectNil(contextBody["ownerUserId"], "사용자 ID는 서버 설정 사용")
    let reportJSON = """
    {"data":{"reportListId":9,"kstDate":"2026-12-16","items":[{"scheduleItemId":17,"title":"PR 17","url":"https://github.com/a/b/pull/17","turn":"UNKNOWN","signalRevision":null,"expectedVersion":0,"latestChoice":null,"note":null}]}}
    """.data(using: .utf8)!
    let report = try! JSONDecoder().decode(WorkContextReportEnvelope.self, from: reportJSON).data!
    t.expectEqual(report.items[0].signalRevision, nil, "관측되지 않은 신호는 정정 불가")
    let reportRequest = try! buildWorkContextReportRequest(baseURL: base, date: "2026-12-16")
    t.expectEqual(reportRequest.url?.absoluteString, "http://127.0.0.1:3002/v1/console/work-context/reports?date=2026-12-16", "보고 날짜 조회")
    let correctionRequest = try! buildWorkCorrectionRequest(
        baseURL: base, reportListId: 9, itemId: 17, signalRevision: "revision-1",
        expectedVersion: 0, requestId: "correction-1", choice: .notMine, note: "내 담당 아님"
    )
    let correctionBody = try! JSONSerialization.jsonObject(with: correctionRequest.httpBody!) as! [String: Any]
    t.expectEqual(correctionRequest.httpMethod, "PUT", "항목 정정 method")
    t.expectEqual(correctionRequest.url?.absoluteString, "http://127.0.0.1:3002/v1/console/work-context/reports/9/items/17", "항목 정정 경로")
    t.expectEqual(correctionBody["choice"] as? String, "NOT_MINE", "내 일 아님 선택")
    t.expectEqual(correctionBody["signalRevision"] as? String, "revision-1", "신호 판본 전송")
    t.expectEqual(correctionBody["requestId"] as? String, "correction-1", "정정 재시도 식별자")
    t.expectNil(correctionBody["ownerUserId"], "정정 사용자 ID는 서버가 결정")
    let noNoteRequest = try! buildWorkCorrectionRequest(
        baseURL: base, reportListId: 9, itemId: 17, signalRevision: "revision-1",
        expectedVersion: 0, requestId: "correction-2", choice: .myTurn, note: nil
    )
    let noNoteBody = try! JSONSerialization.jsonObject(with: noNoteRequest.httpBody!) as! [String: Any]
    t.expectEqual(noNoteBody["note"] is NSNull, true, "메모 없음은 JSON null")
    let deleteCorrectionRequest = try! buildWorkCorrectionDeleteRequest(
        baseURL: base, reportListId: 9, itemId: 17,
        expectedVersion: 3, requestId: "delete-1", signalRevision: nil
    )
    let deleteCorrectionBody = try! JSONSerialization.jsonObject(with: deleteCorrectionRequest.httpBody!) as! [String: Any]
    t.expectEqual(deleteCorrectionRequest.httpMethod, "DELETE", "정정 이력 삭제 method")
    t.expectEqual(deleteCorrectionRequest.url?.absoluteString,
                  "http://127.0.0.1:3002/v1/console/work-context/reports/9/items/17/corrections",
                  "정정 이력 삭제 경로")
    t.expectEqual(deleteCorrectionBody["expectedVersion"] as? Int, 3, "정정 이력 버전 전송")
    t.expectEqual(deleteCorrectionBody["requestId"] as? String, "delete-1", "삭제 재시도 식별자")
    t.expectEqual(deleteCorrectionBody["signalRevision"] is NSNull, true, "신호 미확인은 JSON null")
    t.expectNil(deleteCorrectionBody["ownerUserId"], "삭제 사용자 ID는 서버가 결정")
    let deleteCorrectionResponse = """
    {"data":{"status":"APPLIED","version":4,"scope":"ALL_ITEM_CORRECTIONS"}}
    """.data(using: .utf8)!
    let decodedDeletion = try! JSONDecoder().decode(WorkCorrectionDeleteEnvelope.self, from: deleteCorrectionResponse).data
    t.expectEqual(decodedDeletion.scope, "ALL_ITEM_CORRECTIONS", "서버가 확인한 삭제 범위")
    let revision = String(repeating: "a", count: 64)
    let candidateJSON = """
    {"data":{"reportListId":9,"kstDate":"2026-12-16","items":[
      {"scheduleItemId":18,"title":"운영 PR","url":"https://github.com/a/b/pull/18","turn":"WAITING_OTHERS","signalRevision":"\(revision)","expectedVersion":0,"latestChoice":null,"note":null,"groupKey":"schedule:17,18","groupKind":"CANDIDATE"},
      {"scheduleItemId":17,"title":"개발 PR","url":"https://github.com/a/b/pull/17","turn":"MY_TURN","signalRevision":"\(revision)","expectedVersion":0,"latestChoice":null,"note":null,"groupKey":"schedule:17,18","groupKind":"CANDIDATE"}
    ]}}
    """.data(using: .utf8)!
    let candidateReport = try! JSONDecoder().decode(WorkContextReportEnvelope.self, from: candidateJSON).data!
    let candidates = workContextGroupCandidates(candidateReport.items)
    t.expectEqual(candidates.count, 1, "같은 후보의 원본 두 개를 묶음")
    let members = workGroupDecisionMembers(candidates[0])!
    t.expectEqual(members.map(\.scheduleItemId), [17, 18], "결정 요청 원본을 안정적인 순서로 정렬")
    let groupVersionRequest = try! buildWorkGroupVersionRequest(baseURL: base, key: candidates[0].key)
    let groupVersionQuery = URLComponents(url: groupVersionRequest.url!, resolvingAgainstBaseURL: false)?.queryItems
    t.expectEqual(groupVersionQuery?.first?.value, "schedule:17,18", "그룹 키를 쿼리 항목으로 인코딩")
    let groupRequest = try! buildWorkGroupDecisionRequest(
        baseURL: base, reportListId: 9, key: candidates[0].key,
        members: members, choice: .confirmed, requestId: "group-1", expectedVersion: 2
    )
    let groupBody = try! JSONSerialization.jsonObject(with: groupRequest.httpBody!) as! [String: Any]
    t.expectEqual(groupRequest.httpMethod, "PUT", "같은 일 결정 method")
    t.expectEqual(groupRequest.url?.absoluteString,
                  "http://127.0.0.1:3002/v1/console/work-context/reports/9/groups",
                  "같은 일 결정 경로")
    t.expectEqual(groupBody["choice"] as? String, "CONFIRMED", "같은 일 연결 선택")
    t.expectEqual(groupBody["requestId"] as? String, "group-1", "응답 유실 시 같은 UUID 재전송")
    t.expectEqual(groupBody["expectedVersion"] as? Int, 2, "조회한 그룹 판본 전송")
    t.expectEqual((groupBody["members"] as? [[String: Any]])?.count, 2, "PR 원본 모두 전송")
    let invalidReportJSON = String(data: candidateJSON, encoding: .utf8)!.replacingOccurrences(
        of: "\"signalRevision\":\"\(revision)\"",
        with: "\"signalRevision\":null"
    ).data(using: .utf8)!
    let invalidCandidates = workContextGroupCandidates(
        try! JSONDecoder().decode(WorkContextReportEnvelope.self, from: invalidReportJSON).data!.items
    )
    t.expectNil(workGroupDecisionMembers(invalidCandidates[0]), "판본 없는 원본이 있으면 결정 불가")
    let mergedDrafts = mergeWorkCorrectionDrafts(
        saved: [1: "원래 메모", 2: ""],
        current: [1: "원래 메모", 2: "미제출 메모", 3: "사라진 항목 메모"],
        latest: [1: "서버 수정", 2: ""], submittedItemId: nil
    )
    t.expectEqual(mergedDrafts[1], "서버 수정", "변경하지 않은 메모는 서버 최신값")
    t.expectEqual(mergedDrafts[2], "미제출 메모", "다른 항목의 미제출 메모 보존")
    t.expectEqual(mergedDrafts[3], "사라진 항목 메모", "목록에서 사라진 항목 메모 보존")
    let afterSubmit = mergeWorkCorrectionDrafts(
        saved: [1: ""], current: [1: "방금 제출"],
        latest: [1: "서버에 저장됨"], submittedItemId: 1
    )
    t.expectEqual(afterSubmit[1], "서버에 저장됨", "제출한 항목은 서버 재조회 결과 적용")
    let listEnvelope = """
    {"code":"SUCCESS","message":"ok","data":[{"id":1,"title":"업무","dueDate":null,"status":"WHATEVER"}]}
    """.data(using: .utf8)!
    let decodedList = try! JSONDecoder().decode(SchedulesEnvelope.self, from: listEnvelope)
    t.expectEqual(decodedList.data.count, 1, "실제 목록 응답 data 봉투")
    t.expectEqual(decodedList.data[0].status, .open, "봉투 안 모르는 상태 복구")
    let detailEnvelope = """
    {"code":"SUCCESS","message":"ok","data":{"item":{"id":1,"title":"업무","dueDate":null,"status":"OPEN"},"followUps":[],"events":[],"linkedPullRequests":[],"pendingFollowUpCount":0}}
    """.data(using: .utf8)!
    let decodedDetail = try! JSONDecoder().decode(ScheduleDetailEnvelope.self, from: detailEnvelope)
    t.expectEqual(decodedDetail.data.item.id, 1, "실제 상세 응답 data 봉투")
    let createRequest = try! buildScheduleCreateRequest(
        baseURL: base, title: "배포", dueDate: "2026-11-07", memo: "",
        startDate: "2026-11-04", dueTime: "15:30", remindAt: "2026-11-07T05:30:00Z"
    )
    t.expectEqual(createRequest.httpMethod, "POST", "업무 등록 method")
    t.expectEqual(
        createRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/schedules",
        "업무 등록 경로"
    )
    let createBody = try! JSONSerialization.jsonObject(with: createRequest.httpBody!) as! [String: String]
    t.expectEqual(createBody["startDate"], "2026-11-04", "업무 시작일 본문")
    t.expectEqual(createBody["dueTime"], "15:30", "업무 마감 시각 본문")
    t.expectEqual(createBody["remindAt"], "2026-11-07T05:30:00Z", "업무 알림 시각 본문")
    t.expectNil(createBody["memo"], "빈 메모는 등록 본문에서 제외")

    let scheduleList = buildScheduleListRequest(baseURL: base, from: "2026-11-01", to: "2026-11-30")!
    t.expectEqual(scheduleList.httpMethod, "GET", "월 일정 조회 method")
    let undatedRequest = buildScheduleUndatedRequest(baseURL: base)
    t.expectEqual(undatedRequest.httpMethod, "GET", "기한 없음 조회 method")
    t.expectEqual(
        undatedRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/schedules/undated",
        "기한 없음 조회 경로"
    )
    let detailRequest = buildScheduleDetailRequest(baseURL: base, id: 12)
    t.expectEqual(detailRequest.httpMethod, "GET", "업무 상세 method")
    t.expectEqual(
        detailRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/schedules/12",
        "업무 상세 경로"
    )
    t.expectEqual(
        scheduleList.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/schedules?from=2026-11-01&to=2026-11-30&view=tracking",
        "월 일정 조회는 tracking 투영"
    )
    let schedulePatch = try! buildSchedulePatchRequest(
        baseURL: base, id: 12,
        fields: ["status": "IN_PROGRESS", "remindAt": nil]
    )!
    t.expectEqual(schedulePatch.httpMethod, "PATCH", "업무 편집 method")
    t.expectEqual(
        schedulePatch.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/schedules/12?view=tracking",
        "업무 편집 응답도 tracking 투영"
    )
    let patchBody = try! JSONSerialization.jsonObject(with: schedulePatch.httpBody!) as! [String: Any]
    t.expectEqual(patchBody["status"] as? String, "IN_PROGRESS", "업무 상태 본문")
    t.expectEqual(patchBody["remindAt"] is NSNull, true, "알림 해제는 JSON null")

    let followUpRequest = try! buildFollowUpRequest(
        baseURL: base, scheduleId: 12, recipient: "PM", topic: "배포 공유",
        trigger: .onDone, triggerAt: nil
    )
    t.expectEqual(followUpRequest.httpMethod, "POST", "연락할 일 method")
    t.expectEqual(
        followUpRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/schedules/12/follow-ups",
        "연락할 일 경로"
    )
    let followUpBody = try! JSONSerialization.jsonObject(with: followUpRequest.httpBody!) as! [String: String]
    t.expectEqual(followUpBody["trigger"], "ON_DONE", "연락할 일 trigger")
    t.expectEqual(followUpBody["topic"], "배포 공유", "연락할 일 topic")

    let noteRequest = try! buildScheduleNoteRequest(baseURL: base, scheduleId: 12, text: "확인 끝")
    t.expectEqual(noteRequest.httpMethod, "POST", "메모 method")
    t.expectEqual(
        noteRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/schedules/12/notes",
        "메모 경로"
    )
    let noteBody = try! JSONSerialization.jsonObject(with: noteRequest.httpBody!) as! [String: String]
    t.expectEqual(noteBody["text"], "확인 끝", "메모 본문")
    let sentRequest = try! buildFollowUpSentRequest(
        baseURL: base, id: 7, sentAt: "2026-11-04T12:00:00Z"
    )
    t.expectEqual(sentRequest.httpMethod, "PATCH", "보냄 표시 method")
    t.expectEqual(
        sentRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/follow-ups/7",
        "보냄 표시 경로"
    )
    let sentBody = try! JSONSerialization.jsonObject(with: sentRequest.httpBody!) as! [String: String]
    t.expectEqual(sentBody["sentAt"], "2026-11-04T12:00:00Z", "보냄 표시 본문")

    // command: POST + JSON body + 토큰 헤더
    let commandRequest = try! buildCommandRequest(
        baseURL: base,
        body: CommandRequest(text: "오늘 계획", agentTypeHint: "PM", commandId: "command-123"),
        token: "secret"
    )
    t.expectEqual(commandRequest.httpMethod, "POST", "command method")
    t.expectEqual(
        commandRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/command",
        "command 경로"
    )
    t.expectEqual(
        commandRequest.value(forHTTPHeaderField: "Content-Type"),
        "application/json",
        "command content-type"
    )
    t.expectEqual(
        commandRequest.value(forHTTPHeaderField: "x-console-token"),
        "secret",
        "command 토큰 헤더"
    )
    let decoded = try! JSONDecoder().decode(
        CommandRequestEcho.self,
        from: commandRequest.httpBody ?? Data()
    )
    t.expectEqual(decoded.text, "오늘 계획", "command body text")
    t.expectEqual(decoded.agentTypeHint, "PM", "command body hint")
    t.expectEqual(decoded.commandId, "command-123", "command body commandId")
    t.expectNil(decoded.persona, "기존 command 에 persona 없음")

    let mascotRequest = try! buildCommandRequest(
        baseURL: base,
        body: CommandRequest(text: "안녕", agentTypeHint: nil, commandId: "command-mascot", persona: "USAGI"),
        token: nil
    )
    let mascotBody = try! JSONDecoder().decode(
        CommandRequestEcho.self,
        from: mascotRequest.httpBody ?? Data()
    )
    t.expectEqual(mascotBody.persona, "USAGI", "마스코트 command persona")

    // 토큰 미설정이면 헤더 없음
    let noToken = try! buildCommandRequest(
        baseURL: base,
        body: CommandRequest(text: "x", agentTypeHint: nil, commandId: "command-456"),
        token: nil
    )
    t.expectNil(noToken.value(forHTTPHeaderField: "x-console-token"), "토큰 미설정 시 헤더 없음")

    // approval: 경로에 action 반영
    let applyRequest = buildApprovalRequest(baseURL: base, previewId: "p1", action: "apply", token: nil)
    t.expectEqual(applyRequest.httpMethod, "POST", "apply method")
    t.expectEqual(
        applyRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/approvals/p1/apply",
        "apply 경로"
    )
    // 승인 반영은 백엔드가 codex·Notion 을 왕복해 2분까지 걸린다. 기본 60초로 두면 정상
    // 처리 중인 요청을 클라이언트가 먼저 포기한다.
    t.expectEqual(applyRequest.timeoutInterval, 180, "apply 타임아웃 여유")

    // 타임아웃은 "답을 못 들었다" 이고 서버는 계속 돌고 있을 수 있다 — 상태를 받은 실패와
    // 같게 다루면 아직 진행 중인 카드를 되살려 재클릭을 부른다.
    t.expectEqual(isRequestTimeout(URLError(.timedOut)), true, "타임아웃 식별")
    t.expectEqual(isRequestTimeout(URLError(.cannotConnectToHost)), false, "연결 실패는 타임아웃이 아니다")
    t.expectEqual(isRequestTimeout(ConsoleClientError.badStatus(412)), false, "상태를 받은 실패는 타임아웃이 아니다")

    let cancelRequest = buildApprovalRequest(baseURL: base, previewId: "p2", action: "cancel", token: nil)
    t.expectEqual(
        cancelRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/approvals/p2/cancel",
        "cancel 경로"
    )

    // inject: POST + JSON body + 경로에 sessionId
    let injectRequest = try! buildInjectRequest(
        baseURL: base,
        sessionId: "sess-1",
        text: "테스트 고쳐",
        token: "secret"
    )
    t.expectEqual(injectRequest.httpMethod, "POST", "inject method")
    t.expectEqual(
        injectRequest.url?.absoluteString,
        "http://127.0.0.1:3002/v1/console/sessions/sess-1/inject",
        "inject 경로"
    )
    t.expectEqual(
        injectRequest.value(forHTTPHeaderField: "x-console-token"),
        "secret",
        "inject 토큰 헤더"
    )
    let injectEcho = try! JSONDecoder().decode(
        InjectBodyEcho.self,
        from: injectRequest.httpBody ?? Data()
    )
    t.expectEqual(injectEcho.text, "테스트 고쳐", "inject body text")

    // 상태코드 → 결과 매핑
    t.expectEqual(injectOutcome(forStatus: 202), .queued, "202 = queued")
    t.expectEqual(
        injectOutcome(forStatus: 404),
        .failed(reason: "세션을 찾을 수 없음"),
        "404 매핑"
    )
    t.expectEqual(
        injectOutcome(forStatus: 400),
        .failed(reason: "빈 지시"),
        "400 매핑"
    )
}

/// 테스트 전용 — 인코딩된 body 를 되읽기 위한 미러 타입.
private struct CommandRequestEcho: Decodable {
    let text: String
    let agentTypeHint: String?
    let commandId: String
    let persona: String?
}

private struct InjectBodyEcho: Decodable {
    let text: String
}
