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

    // 기존 알림이 있는 일정에 처음 시각을 추가할 때 PATCH가 알림을 덮어쓰지 않아야 한다.
    let remindedOriginal = ScheduleItem(id: 2, title: "일정", dueDate: "2026-12-10", linkUrl: nil,
        memo: nil, status: .open, startDate: "2026-12-09", dueTime: nil,
        remindAt: "2026-12-10T08:00:00+09:00", category: "WORK")
    let remindedNewTime = ScheduleEditValues(title: "일정", category: .work, dueDay: "2026-12-10",
        startDay: "2026-12-09", dueTime: "10:43", remindAt: remindedOriginal.remindAt)
    let remindedTimePatch = scheduleEditPatch(original: remindedOriginal, edited: remindedNewTime,
        reminderChanged: false)
    let remindedRequest = try! buildSchedulePatchRequest(baseURL: URL(string: "http://localhost")!,
        id: remindedOriginal.id, fields: remindedTimePatch)!
    let remindedBody = try! JSONSerialization.jsonObject(with: remindedRequest.httpBody!) as! [String: Any]
    t.expectEqual(remindedBody["dueTime"] as? String, "10:43", "기존 알림이 있어도 새 시각을 보낸다")
    t.expect(remindedBody["remindAt"] == nil, "변경하지 않은 기존 알림은 null이나 새 값으로 보내지 않는다")

    let cleared = ScheduleEditValues(title: "일정", category: .work, dueDay: "2026-12-10",
        startDay: nil, dueTime: nil, remindAt: nil)
    let clearPatch = scheduleEditPatch(original: original, edited: cleared, reminderChanged: false)
    t.expectEqual(clearPatch.count, 1, "시작일 제거만 PATCH에 담는다")
    let request = try! buildSchedulePatchRequest(baseURL: URL(string: "http://localhost")!,
        id: original.id, fields: clearPatch)!
    let body = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
    t.expect(body["startDate"] is NSNull, "시작일 제거를 JSON null로 보낸다")
    t.expect(body["preservePlanPeriod"] == nil, "일반 일정에는 계획 기간 보존 옵션을 보내지 않는다")

    let plan = ScheduleItem(id: 3, title: "노션 계획", dueDate: "2026-12-10", linkUrl: nil,
        memo: nil, status: .open, startDate: "2026-12-09", source: "NOTION_TASK",
        sourceDateKind: "PLAN_PERIOD", category: "WORK")
    let changedEnd = ScheduleEditValues(title: plan.title, category: .work, dueDay: "2026-12-12",
        startDay: "2026-12-09", dueTime: nil, remindAt: nil)
    let planPatch = scheduleEditPatch(original: plan, edited: changedEnd, reminderChanged: false)
    let preserve = shouldPreservePlanPeriod(original: plan, edited: changedEnd)
    t.expect(preserve, "노션 계획 기간의 종료일을 바꾸면 기간 의미를 보존한다")
    let planRequest = try! buildSchedulePatchRequest(baseURL: URL(string: "http://localhost")!,
        id: plan.id, fields: planPatch, preservePlanPeriod: preserve)!
    let planBody = try! JSONSerialization.jsonObject(with: planRequest.httpBody!) as! [String: Any]
    t.expectEqual(planBody["dueDate"] as? String, "2026-12-12", "바뀐 종료일을 보낸다")
    t.expect(planBody["preservePlanPeriod"] as? Bool == true, "계획 기간 보존 옵션을 JSON Boolean true로 보낸다")

    let unchangedEnd = ScheduleEditValues(title: "이름 변경", category: .work, dueDay: "2026-12-10",
        startDay: "2026-12-09", dueTime: nil, remindAt: nil)
    t.expect(!shouldPreservePlanPeriod(original: plan, edited: unchangedEnd),
        "종료일이 그대로면 계획 기간 보존 옵션을 보내지 않는다")
    t.expect(!shouldPreservePlanPeriod(original: original, edited: changedEnd),
        "일반 일정의 마감일 변경에는 계획 기간 옵션을 보내지 않는다")

    let personalPlan = ScheduleItem(id: 4, title: "개인 노션 계획", dueDate: "2026-12-10", linkUrl: nil,
        memo: nil, status: .open, startDate: "2026-12-09", source: "NOTION_TASK",
        sourceDateKind: "PLAN_PERIOD", category: "PERSONAL")
    let personalChangedEnd = ScheduleEditValues(title: personalPlan.title, category: .personal,
        dueDay: "2026-12-12", startDay: "2026-12-09", dueTime: nil, remindAt: nil)
    let personalPreserve = shouldPreservePlanPeriod(original: personalPlan, edited: personalChangedEnd)
    t.expect(personalPreserve, "개인 분류로 바뀐 노션 계획도 종료일 편집 시 기간을 보존한다")
    let personalRequest = try! buildSchedulePatchRequest(baseURL: URL(string: "http://localhost")!,
        id: personalPlan.id, fields: scheduleEditPatch(original: personalPlan, edited: personalChangedEnd,
            reminderChanged: false), preservePlanPeriod: personalPreserve)!
    let personalBody = try! JSONSerialization.jsonObject(with: personalRequest.httpBody!) as! [String: Any]
    t.expect(personalBody["preservePlanPeriod"] as? Bool == true,
        "개인 분류의 노션 계획에도 JSON Boolean 보존 옵션을 전송한다")
}
