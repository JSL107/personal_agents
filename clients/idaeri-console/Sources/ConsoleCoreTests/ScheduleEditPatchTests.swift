import Foundation
@testable import ConsoleCore

func runScheduleEditPatchTests(_ t: TestRunner) {
    t.suite("ScheduleEditPatch")
    let original = ScheduleItem(id: 1, title: "일정", dueDate: "2026-12-10", linkUrl: nil,
        memo: nil, status: .open, startDate: "2026-12-09", dueTime: nil,
        remindAt: nil, category: "WORK")
    let unchanged = ScheduleEditValues(title: "일정", category: .work, dueDay: "2026-12-10",
        startDay: "2026-12-09", dueTime: nil, remindAt: nil)
    t.expectEqual(scheduleEditPatch(original: original, edited: unchanged, reminderChanged: false).count,
        0, "변경이 없으면 PATCH 필드를 보내지 않는다")

    let newTime = ScheduleEditValues(title: "일정", category: .work, dueDay: "2026-12-10",
        startDay: "2026-12-09", dueTime: "10:43", remindAt: nil)
    let timePatch = scheduleEditPatch(original: original, edited: newTime, reminderChanged: false)
    t.expectEqual(timePatch.count, 1, "새 시각만 바꾸면 알림 필드는 생략한다")
    t.expectEqual(timePatch["dueTime"] ?? nil, "10:43", "새 시각을 보낸다")

    let cleared = ScheduleEditValues(title: "일정", category: .work, dueDay: "2026-12-10",
        startDay: nil, dueTime: nil, remindAt: nil)
    let clearPatch = scheduleEditPatch(original: original, edited: cleared, reminderChanged: false)
    t.expectEqual(clearPatch.count, 1, "시작일 제거만 PATCH에 담는다")
    let request = try! buildSchedulePatchRequest(baseURL: URL(string: "http://localhost")!,
        id: original.id, fields: clearPatch)!
    let body = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
    t.expect(body["startDate"] is NSNull, "시작일 제거를 JSON null로 보낸다")
}
