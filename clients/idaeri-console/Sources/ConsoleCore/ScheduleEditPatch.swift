public struct ScheduleEditValues {
    public let title: String
    public let category: ScheduleCategory
    public let dueDay: String?
    public let startDay: String?
    public let dueTime: String?
    public let remindAt: String?

    public init(title: String, category: ScheduleCategory, dueDay: String?, startDay: String?, dueTime: String?, remindAt: String?) {
        self.title = title
        self.category = category
        self.dueDay = dueDay
        self.startDay = startDay
        self.dueTime = dueTime
        self.remindAt = remindAt
    }
}

/// 변경된 필드만 보낸다. 특히 `remindAt` 생략은 신규 시각의 서버 자동 알림 규칙을 유지한다.
public func scheduleEditPatch(original: ScheduleItem, edited: ScheduleEditValues, reminderChanged: Bool) -> [String: String?] {
    var fields: [String: String?] = [:]
    if edited.title != original.title { fields["title"] = edited.title }
    if edited.category != (original.scheduleCategory ?? .personal) { fields["category"] = edited.category.rawValue }
    if let dueDay = edited.dueDay, dueDay != original.dueDay { fields["dueDate"] = dueDay }
    if edited.startDay != original.startDay { fields.updateValue(edited.startDay, forKey: "startDate") }
    if edited.dueTime != original.dueTime { fields.updateValue(edited.dueTime, forKey: "dueTime") }
    if reminderChanged { fields.updateValue(edited.remindAt, forKey: "remindAt") }
    return fields
}

/// 계획 기간의 종료일을 고쳐도 서버가 마감일로 재분류하지 않도록 명시한다.
public func shouldPreservePlanPeriod(original: ScheduleItem, edited: ScheduleEditValues) -> Bool {
    isNotionPlanPeriod(original) && edited.dueDay != original.dueDay
}
