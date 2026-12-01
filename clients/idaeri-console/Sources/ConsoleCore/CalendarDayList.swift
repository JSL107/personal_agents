import Foundation

/// 캘린더 화면이 쓰는 날짜별 목록 계산. **뷰에서 떼어 여기 둔다** — 여기 있는 규칙이
/// "완료를 눌러도 되돌릴 수 있다" 를 실제로 지탱하는 자리라서, 뷰 안에 두면 되돌리기가
/// 사라진 것을 그림을 굽기 전까지 아무도 모른다.

/// 백엔드 `@db.Date` 와 같은 표현(`yyyy-MM-dd`)으로 맞춘 날짜 키.
/// `ScheduleItem.dueDay` 가 ISO 문자열 앞 10자를 떼 온 값이라 그것과 그대로 비교된다.
public func calendarDayKey(year: Int, month: Int, day: Int) -> String {
    String(format: "%04d-%02d-%02d", year, month, day)
}

/// 노션에서 수집한 업무 태스크만 달력의 업무 기간 표시 규칙을 따른다.
public func isNotionWorkTask(_ item: ScheduleItem) -> Bool {
    item.source == "NOTION_TASK" && item.scheduleCategory == .work
}

public func isNotionPlanPeriod(_ item: ScheduleItem) -> Bool {
    item.source == "NOTION_TASK" && item.sourceDateKind == "PLAN_PERIOD"
}

/// 완료한 노션 업무는 기본 화면에서 접되, 사용자가 켜면 다시 볼 수 있다.
public func filterCalendarSchedules(_ items: [ScheduleItem], showFinishedNotion: Bool) -> [ScheduleItem] {
    items.filter { item in
        showFinishedNotion || !isNotionWorkTask(item) || !item.status.isClosed
    }
}

/// 기간의 양끝만 이름을 붙인다. 단일 날짜에는 시작·종료라는 추측을 덧붙이지 않는다.
public func notionTaskDayLabel(_ item: ScheduleItem, dayKey: String) -> String {
    guard isNotionPlanPeriod(item), let start = item.startDay, let end = item.dueDay,
          start != end else {
        return item.title
    }
    if dayKey == start {
        return "시작 · \(item.title)"
    }
    if dayKey == end {
        return "종료 예정 · \(item.title)"
    }
    return item.title
}

public func notionTaskPeriodLabel(_ item: ScheduleItem) -> String {
    let sourceLabel = item.scheduleCategory == .work ? "노션 업무" : "노션 일정"
    if isNotionPlanPeriod(item), let start = item.startDay, let end = item.dueDay, start != end {
        return "\(sourceLabel) · \(start) ~ \(end)"
    }
    let day = item.dueDay ?? item.startDay ?? "날짜 없음"
    return "\(sourceLabel) · \(day)"
}

// 월 격자의 점을 찍을지 판정하던 `hasOpenSchedule` 은 2026-09-22 제거했다 — 칸이 점 대신
// 일정 제목을 칩으로 세우게 되면서 호출부가 0개가 됐고, "미완만 센다" 는 그 규칙은 미완을
// 위로 올리는 `daySchedules` 의 정렬이 대신 지탱한다(칸에 칩 하나만 들어가도 남은 일정이
// 먼저 보인다). 안 쓰는 판정을 남겨 두면 다음 사람이 그것도 화면 규칙인 줄 알고 맞춰 고친다.

/// 선택한 날의 목록. **완료·건너뜀도 남기고** 미완을 위로 올린다.
///
/// 치운 항목을 걷어내면 완료를 누른 순간 그 줄이 화면에서 사라져, 잘못 누른 것을 앱 안에서
/// 되살릴 길이 없어진다. 백엔드가 `DONE → OPEN` 전이를 허용하는 이유(`schedule.type.ts` 의
/// `canTransition`)가 정확히 그 오조작을 영구 기록으로 남기지 않기 위함인데, 화면이 그 길을
/// 막고 있으면 선언과 실제가 어긋난다.
///
/// 정렬은 `sorted(by:)` 를 쓰지 않고 두 묶음을 이어 붙인다 — Swift 의 정렬은 안정(stable)이
/// 보장되지 않아 같은 상태끼리의 순서가 흐트러질 수 있다. 백엔드가 이미 마감일 오름차순으로
/// 내려주므로(`schedule.prisma.repository.ts` 의 `orderBy`) 그 순서를 묶음 안에서 그대로 둔다.
public func daySchedules(items: [ScheduleItem], dayKey: String) -> [ScheduleItem] {
    let onDay = items.filter {
        $0.dueDay != nil && ($0.dueDay == dayKey || $0.startDay == dayKey)
    }
    return onDay.filter { !$0.status.isClosed } + onDay.filter { $0.status.isClosed }
}
