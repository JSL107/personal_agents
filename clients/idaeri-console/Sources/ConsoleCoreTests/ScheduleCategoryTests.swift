import Foundation
@testable import ConsoleCore

func runScheduleCategoryTests(_ t: TestRunner) {
    t.suite("ScheduleCategory")
    let items = [
        ScheduleItem(id: 1, title: "개인", linkUrl: nil, memo: nil, status: .open, category: "PERSONAL"),
        ScheduleItem(id: 2, title: "업무", linkUrl: nil, memo: nil, status: .open, category: "WORK"),
        ScheduleItem(id: 3, title: "공휴일", linkUrl: nil, memo: nil, status: .open, isHoliday: true),
        ScheduleItem(id: 4, title: "새 분류", linkUrl: nil, memo: nil, status: .open, category: "FUTURE"),
    ]
    t.expectEqual(filterSchedulesByCategory(items, visible: [.work]).map { $0.id }, [2, 3, 4], "업무만 선택해도 공휴일과 미지 분류를 남긴다")
    t.expectEqual(filterSchedulesByCategory(items, visible: [.personal]).map { $0.id }, [1, 3, 4], "개인만 선택한다")
    let old = #"{"id":5,"title":"이전 서버","dueDate":null,"status":"OPEN"}"#.data(using: .utf8)!
    let decoded = try! JSONDecoder().decode(ScheduleItem.self, from: old)
    t.expectNil(decoded.category, "이전 서버는 category 없이 디코딩된다")
    let newer = #"{"id":6,"title":"업무","dueDate":null,"status":"OPEN","category":"WORK"}"#.data(using: .utf8)!
    let decodedNew = try! JSONDecoder().decode(ScheduleItem.self, from: newer)
    t.expectEqual(decodedNew.scheduleCategory, .work, "분류를 디코딩한다")
    let request = try! buildScheduleCreateRequest(baseURL: URL(string: "http://localhost")!, title: "업무", dueDate: "2026-12-01", memo: "", startDate: nil, dueTime: nil, remindAt: nil, category: .work)
    let body = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: String]
    t.expectEqual(body["category"], "WORK", "등록 본문에 분류를 넣는다")
}
