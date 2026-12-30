import Foundation

@testable import ConsoleCore

func runPriorityRecordsTests(_ t: TestRunner) {
    t.suite("PriorityRecords")
    let base = URL(string: "http://127.0.0.1:3002")!

    var draft = PriorityDraft()
    t.expectEqual(draft.isEmpty, true, "처음에는 빈 양식")
    draft.set("도서 앱 출시 ", field: .work, row: 0, part: 0)
    draft.set("검색 고치기", field: .first, row: 0, part: 0)
    draft.set("1월 5일", field: .first, row: 0, part: 2)
    draft.addRow(.first)
    draft.set("책장", field: .later, row: 0, part: 0)
    draft.set("급하지 않음", field: .later, row: 0, part: 1)
    t.expectEqual(draft.values(.work), ["도서 앱 출시"], "앞뒤 빈칸은 뺀다")
    t.expectEqual(draft.values(.first), ["검색 고치기 /  / 1월 5일"], "빈 담당 자리를 지키고 빈 줄은 뺀다")
    t.expectEqual(draft.values(.later), ["책장 / 급하지 않음"], "할 일과 이유를 잇는다")
    t.expectEqual(draft.lines([.work, .never, .later]).map(\.field), ["일", "나중"], "적은 칸만 보낸다")
    t.expectEqual(draft.separatorProblems(PriorityField.decision), [], "구분자가 없으면 문제없음")

    draft.set("책장 / 표지", field: .later, row: 0, part: 0)
    t.expectEqual(draft.separatorProblems(PriorityField.decision).map(\.field), ["나중"], "나눠 적는 칸의 띄어 쓴 / 를 막는다")
    draft.set("https://example.com/a", field: .later, row: 0, part: 0)
    t.expectEqual(draft.separatorProblems(PriorityField.decision), [], "링크 속 / 는 괜찮다")
    draft.removeRow(.later, at: 0)
    t.expectEqual(draft.rows(.later), [["", ""]], "마지막 줄을 지워도 빈 줄 하나가 남는다")

    let json = """
    {"data":[{"id":3,"redactedAt":null,"writtenAt":"2026-12-29T03:00:00.000Z","approvedAt":"2026-12-29T03:01:00.000Z",
    "decidedOn":"2026-12-29","checkOn":"2027-01-12","dateNotes":[],"kept":null,"hasResult":false,"isOverdue":true,
    "original":["일: 도서 앱"],"current":[{"field":"일","values":["도서 앱"]},{"field":"먼저","values":["검색 / 나 / 없음","알림 / 나 / 2027-01-05"]},{"field":"나중","values":["책장 / 급하지 않음 / 다음 달"]}],
    "changes":[],"entries":[]}]}
    """.data(using: .utf8)!
    let record = try! JSONDecoder().decode(PriorityRecordsEnvelope.self, from: json).data[0]
    t.expectEqual(record.title, "도서 앱", "지금 값의 일을 이름으로 쓴다")
    t.expectEqual(record.statusLabel, "결과 적을 때", "확인 날짜가 지나면 알린다")

    let first = PriorityDraft(prefilling: .first, from: record)
    t.expectEqual(first.rows(.first).count, 2, "수정할 칸을 지금 값으로 채운다")
    t.expectEqual(first.values(.first), ["검색 / 나 / 없음", "알림 / 나 / 2027-01-05"], "채운 값은 그대로 돌아온다")
    let later = PriorityDraft(prefilling: .later, from: record)
    t.expectEqual(later.rows(.later), [["책장", "급하지 않음 / 다음 달"]], "이유에 든 / 를 잃지 않는다")
    t.expectEqual(later.separatorProblems([.later]), [], "이유에 든 / 는 막지 않는다")
    t.expectEqual(later.values(.later), ["책장 / 급하지 않음 / 다음 달"], "이유에 든 / 를 그대로 보낸다")
    var due = first
    due.set("1월 5일 / 오전", field: .first, row: 0, part: 2)
    t.expectEqual(due.separatorProblems([.first]).map(\.field), ["먼저"], "셋으로 나뉜 칸은 마지막 칸도 막는다")

    var correction = first
    correction.set("잘못 적음", field: .correctionType, row: 0, part: 0)
    correction.set("기한을 잘못 봄", field: .reason, row: 0, part: 0)
    t.expectEqual(correction.correctionLines(target: .first).map(\.field), ["종류", "칸", "새 값", "새 값", "이유"], "수정은 줄을 모두 다시 싣는다")

    let request = try! buildPriorityCardRequest(baseURL: base, command: "결과", number: 3, lines: [PriorityLine(field: "지킴", value: "일부")])
    let body = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
    t.expectEqual(request.httpMethod, "POST", "카드 만들기 method")
    t.expectEqual(request.url?.path, "/v1/console/priority-records/cards", "카드 만들기 경로")
    t.expectEqual(body["number"] as? Int, 3, "기록 번호")
    t.expectEqual((body["lines"] as? [[String: String]])?.first?["value"], "일부", "적은 줄")
    t.expectEqual(buildPriorityResolveRequest(baseURL: base, previewId: "p1", action: "apply").url?.path, "/v1/console/priority-records/cards/p1/apply", "적용 경로")
    t.expectEqual(buildPriorityExportRequest(baseURL: base, number: 3).url?.query, "number=3", "한 건 내보내기")
    t.expectNil(buildPriorityExportRequest(baseURL: base, number: nil).url?.query, "전체 내보내기")

    let failure = priorityRequestError(status: 412, body: #"{"message":"가린 기록이에요"}"#.data(using: .utf8)!)
    t.expectEqual(failure.message, "가린 기록이에요", "서버 문구를 그대로 보여 준다")
    t.expectEqual(failure.isAlreadyApplied, false, "다른 거절은 저장된 것으로 보지 않는다")
    t.expectEqual(priorityRequestError(status: 409, body: Data()).isAlreadyApplied, true, "409 는 이미 저장된 카드다")
}
