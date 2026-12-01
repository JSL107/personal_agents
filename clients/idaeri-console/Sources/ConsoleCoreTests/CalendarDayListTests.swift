import Foundation

@testable import ConsoleCore

private func sample(
    id: Int,
    title: String,
    day: String,
    status: ScheduleStatus
) -> ScheduleItem {
    ScheduleItem(
        id: id, title: title, dueDate: "\(day)T00:00:00.000Z",
        linkUrl: nil, memo: nil, status: status
    )
}

/// 날짜별 목록·점 계산(순수 함수)의 검증.
///
/// 이 스위트가 지키는 것은 조판이 아니라 **되돌릴 수 있음** 이다. 치운 항목이 목록에서
/// 빠지면 되돌리기 버튼이 붙을 자리 자체가 없어지고, 그때 백엔드의 `DONE → OPEN` 허용은
/// 앱에서 닿을 수 없는 선언이 된다.
func runCalendarDayListTests(_ t: TestRunner) {
    t.suite("CalendarDayList")

    // 날짜 키는 백엔드 `@db.Date` 표현과 같아야 한다 — 한 자리 월·일에 0 이 안 붙으면
    // `dueDay`(ISO 앞 10자)와 문자열 비교가 전부 어긋나 목록이 통째로 빈다.
    do {
        t.expectEqual(calendarDayKey(year: 2026, month: 9, day: 5), "2026-09-05", "한 자리 월·일에 0 을 채운다")
        t.expectEqual(calendarDayKey(year: 2026, month: 12, day: 31), "2026-12-31", "두 자리 월·일도 그대로")
    }

    // 핵심 회귀. 완료·건너뜀을 걷어내던 동안 완료를 누른 항목은 화면에서 사라졌고,
    // 그래서 앱 안에 되돌릴 입구가 없었다.
    do {
        let items = [
            sample(id: 1, title: "여권", day: "2026-09-30", status: .done),
            sample(id: 2, title: "자동차세", day: "2026-09-30", status: .open),
            sample(id: 3, title: "건강검진", day: "2026-09-30", status: .skipped),
        ]
        let list = daySchedules(items: items, dayKey: "2026-09-30")
        t.expectEqual(list.count, 3, "완료·건너뜀도 목록에 남는다")
        t.expectEqual(list.map { $0.id }, [2, 1, 3], "미완이 위, 치운 것은 받은 순서대로 아래")
    }

    // 묶음 안의 순서는 백엔드가 준 그대로여야 한다(마감일 오름차순). `sorted(by:)` 로
    // 바꾸면 Swift 정렬이 안정이 아니라 같은 상태끼리 순서가 흐트러질 수 있다.
    do {
        let items = [
            sample(id: 1, title: "먼저", day: "2026-09-30", status: .open),
            sample(id: 2, title: "나중", day: "2026-09-30", status: .open),
            sample(id: 3, title: "치운 먼저", day: "2026-09-30", status: .done),
            sample(id: 4, title: "치운 나중", day: "2026-09-30", status: .skipped),
        ]
        let list = daySchedules(items: items, dayKey: "2026-09-30")
        t.expectEqual(list.map { $0.id }, [1, 2, 3, 4], "묶음 안에서는 받은 순서를 유지한다")
    }

    // 다른 날 항목이 섞이면 안 된다.
    do {
        let items = [
            sample(id: 1, title: "그날", day: "2026-09-30", status: .open),
            sample(id: 2, title: "딴날", day: "2026-09-12", status: .open),
            sample(id: 3, title: "딴날 완료", day: "2026-09-05", status: .done),
        ]
        let list = daySchedules(items: items, dayKey: "2026-09-30")
        t.expectEqual(list.map { $0.id }, [1], "선택한 날만 담는다")
    }

    // 치운 항목만 있는 날도 목록은 비지 않는다 — 여기가 비면 되돌릴 입구가 사라진다.
    do {
        let items = [
            sample(id: 1, title: "완료", day: "2026-09-30", status: .done),
            sample(id: 2, title: "진행 중", day: "2026-09-30", status: .inProgress),
            sample(id: 3, title: "후보", day: "2026-09-30", status: .candidate),
            ScheduleItem(
                id: 4, title: "시작일만 해당", dueDate: "2026-10-02T00:00:00.000Z",
                linkUrl: nil, memo: nil, status: .open,
                startDate: "2026-09-30T00:00:00.000Z"
            ),
            ScheduleItem(
                id: 5, title: "같은 날 시작·마감", dueDate: "2026-09-30T00:00:00.000Z",
                linkUrl: nil, memo: nil, status: .open,
                startDate: "2026-09-30T00:00:00.000Z"
            ),
            ScheduleItem(
                id: 6, title: "기한 없는 시작", dueDate: nil,
                linkUrl: nil, memo: nil, status: .open,
                startDate: "2026-09-30T00:00:00.000Z"
            ),
        ]
        let list = daySchedules(items: items, dayKey: "2026-09-30")
        t.expectEqual(list.map { $0.id }, [2, 3, 4, 5, 1], "진행 중·후보·시작일 항목이 미완으로 위")
        t.expectEqual(list.count, 5, "시작일과 마감일이 같아도 한 번만 표시")
        t.expectEqual(list.contains { $0.id == 6 }, false, "기한 없는 항목은 날짜 칸에서 제외")
    }

    do {
        let items = [sample(id: 1, title: "치움", day: "2026-09-05", status: .done)]
        t.expectEqual(daySchedules(items: items, dayKey: "2026-09-05").count, 1, "치운 날도 목록엔 남아 되돌릴 수 있다")
    }

    do {
        let notionRange = ScheduleItem(
            id: 10, title: "문자서비스 점검", dueDate: "2026-12-04", linkUrl: nil,
            memo: nil, status: .open, startDate: "2026-11-25",
            source: "NOTION_TASK", sourceDateKind: "PLAN_PERIOD", category: "WORK"
        )
        t.expectEqual(notionTaskDayLabel(notionRange, dayKey: "2026-11-25"), "시작 · 문자서비스 점검", "기간 시작일에만 시작을 붙인다")
        t.expectEqual(notionTaskDayLabel(notionRange, dayKey: "2026-12-04"), "종료 예정 · 문자서비스 점검", "기간 종료일을 마감으로 단정하지 않는다")
        t.expectEqual(daySchedules(items: [notionRange], dayKey: "2026-11-30").count, 0, "기간 중간 날은 칩을 반복하지 않는다")
        t.expectEqual(notionTaskPeriodLabel(notionRange), "노션 업무 · 2026-11-25 ~ 2026-12-04", "상세에서 전체 기간을 보여 준다")

        let personalPlan = ScheduleItem(
            id: 16, title: "개인으로 옮긴 노션 계획", dueDate: "2026-12-04", linkUrl: nil,
            memo: nil, status: .done, startDate: "2026-11-25",
            source: "NOTION_TASK", sourceDateKind: "PLAN_PERIOD", category: "PERSONAL"
        )
        t.expect(isNotionPlanPeriod(personalPlan), "분류를 개인으로 바꿔도 원본의 계획 기간 의미를 유지한다")
        t.expectEqual(notionTaskDayLabel(personalPlan, dayKey: "2026-12-04"),
            "종료 예정 · 개인으로 옮긴 노션 계획", "개인 분류의 계획 종료일도 마감으로 단정하지 않는다")
        t.expectEqual(notionTaskPeriodLabel(personalPlan), "노션 일정 · 2026-11-25 ~ 2026-12-04",
            "개인 분류의 상세는 노션 업무라고 부르지 않는다")
        t.expectEqual(filterCalendarSchedules([personalPlan], showFinishedNotion: false).count, 1,
            "완료 숨김은 여전히 노션 업무 분류에만 적용한다")

        let single = ScheduleItem(
            id: 11, title: "제출", dueDate: "2026-12-05", linkUrl: nil,
            memo: nil, status: .open, source: "NOTION_TASK",
            sourceDateKind: "PLAN_PERIOD", category: "WORK"
        )
        t.expectEqual(notionTaskDayLabel(single, dayKey: "2026-12-05"), "제출", "단일 날짜에는 기간 단계를 붙이지 않는다")
        t.expectEqual(notionTaskPeriodLabel(single), "노션 업무 · 2026-12-05", "단일 날짜를 상세에 표시한다")

        let otherNotion = ScheduleItem(
            id: 14, title: "실제 마감", dueDate: "2026-12-04", linkUrl: nil,
            memo: nil, status: .open, startDate: "2026-11-25",
            source: "NOTION_TASK", category: "WORK"
        )
        t.expectEqual(notionTaskDayLabel(otherNotion, dayKey: "2026-12-04"), "실제 마감", "계획 기간 표시가 없는 노션 업무에는 종료 예정 라벨을 붙이지 않는다")
        t.expectEqual(notionTaskPeriodLabel(otherNotion), "노션 업무 · 2026-12-04", "원본 날짜 의미가 없으면 상세에도 기간을 추측하지 않는다")

        let oldPayload = Data(#"{"id":15,"title":"기존 서버 일정","status":"OPEN","source":"NOTION_TASK","category":"WORK","dueDate":"2026-12-05"}"#.utf8)
        let decoded = try? JSONDecoder().decode(ScheduleItem.self, from: oldPayload)
        t.expectEqual(decoded?.sourceDateKind, nil, "구버전 서버가 날짜 의미를 내려주지 않아도 디코딩한다")

        let finished = ScheduleItem(
            id: 12, title: "완료된 노션 업무", dueDate: "2026-12-05", linkUrl: nil,
            memo: nil, status: .done, source: "NOTION_TASK", category: "WORK"
        )
        let manual = sample(id: 13, title: "완료한 개인 일정", day: "2026-12-05", status: .done)
        let items = [finished, manual]
        t.expectEqual(filterCalendarSchedules(items, showFinishedNotion: false).map { $0.id }, [13], "완료 노션 업무만 기본 화면에서 숨긴다")
        t.expectEqual(filterCalendarSchedules(items, showFinishedNotion: true).map { $0.id }, [12, 13], "보기 설정으로 완료 노션 업무의 되돌리기 경로를 연다")
    }
}
