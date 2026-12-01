import ConsoleCore
import Foundation
import SwiftUI

/// 시트가 열릴 때 받은 일정으로 편집 초안을 만들고, 닫힐 때 초안을 폐기한다.
struct ScheduleEditSheet: View {
    let item: ScheduleItem
    let client: ConsoleClient
    let onCancel: () -> Void
    let onSaved: (ScheduleItem) async -> Void

    @State private var title: String
    @State private var category: ScheduleCategory
    @State private var hasDueDate: Bool
    @State private var dueDate: Date
    @State private var hasStartDate: Bool
    @State private var startDate: Date
    @State private var dueTime: String
    @State private var hasReminder: Bool
    @State private var remindAt: Date
    @State private var isSaving = false
    @State private var failure: String?

    init(item: ScheduleItem, client: ConsoleClient, onCancel: @escaping () -> Void,
         onSaved: @escaping (ScheduleItem) async -> Void) {
        self.item = item
        self.client = client
        self.onCancel = onCancel
        self.onSaved = onSaved
        _title = State(initialValue: item.title)
        _category = State(initialValue: item.scheduleCategory ?? .personal)
        _hasDueDate = State(initialValue: item.dueDay != nil)
        _dueDate = State(initialValue: item.dueDay.flatMap { scheduleDate(fromKey: $0) } ?? Date())
        _hasStartDate = State(initialValue: item.startDay != nil)
        _startDate = State(initialValue: item.startDay.flatMap { scheduleDate(fromKey: $0) } ?? Date())
        _dueTime = State(initialValue: item.dueTime ?? "")
        _hasReminder = State(initialValue: item.remindAt != nil)
        _remindAt = State(initialValue: Self.parseReminder(item.remindAt) ?? Date())
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            Text("일정 편집").font(Typography.sectionTitle)
            TextField("일정 이름", text: $title)
                .textFieldStyle(.roundedBorder)
            let excess = scheduleFieldOverflow(title, limit: ScheduleFieldLimit.title)
            if excess > 0 {
                Text("\(excess)자 줄여 주세요 (최대 \(ScheduleFieldLimit.title)자)")
                    .font(Typography.captionSmall).foregroundStyle(.red)
            }
            if !item.isHolidayDay {
                Picker("분류", selection: $category) {
                    ForEach(ScheduleCategory.allCases, id: \.self) { value in
                        Text(value.displayName).tag(value)
                    }
                }
                .pickerStyle(.segmented)
            }
            if item.dueDay == nil {
                Toggle(isNotionPlanPeriod(item) ? "종료 예정일 지정" : "마감일 지정", isOn: $hasDueDate)
            }
            if hasDueDate {
                DatePicker(isNotionPlanPeriod(item) ? "종료 예정일" : "마감일",
                           selection: $dueDate, displayedComponents: .date)
                    .datePickerStyle(.stepperField)
            }
            Toggle("시작일 지정", isOn: $hasStartDate)
            if hasStartDate {
                DatePicker("시작일", selection: $startDate, displayedComponents: .date)
                    .datePickerStyle(.stepperField)
            }
            if invalidDateOrder {
                Text(isNotionPlanPeriod(item)
                     ? "시작일은 종료 예정일보다 늦을 수 없습니다."
                     : "시작일은 마감일보다 늦을 수 없습니다.")
                    .font(Typography.caption).foregroundStyle(.red)
            }
            TextField(isNotionPlanPeriod(item) ? "종료 예정 시각 · 선택 (HH:mm)" : "마감 시각 · 선택 (HH:mm)",
                      text: $dueTime)
                .textFieldStyle(.roundedBorder)
            Toggle("알림 시각 지정", isOn: $hasReminder)
            if hasReminder {
                DatePicker("알림 시각", selection: $remindAt).datePickerStyle(.stepperField)
            }
            if let failure {
                Text(failure).font(Typography.caption).foregroundStyle(.red)
            }
            HStack {
                Spacer()
                Button("취소", action: onCancel).disabled(isSaving)
                Button(isSaving ? "저장 중…" : "변경사항 저장") {
                    Task { await saveChanges() }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(isSaving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || excess > 0 || (!dueTime.isEmpty && !isValidTime(dueTime))
                    || invalidDateOrder)
            }
        }
        .disabled(isSaving)
        .padding(Spacing.xl)
        .frame(width: Layout.sheetMinWidth + 60)
        .background(CozyPalette.canvas)
        .interactiveDismissDisabled(isSaving)
    }

    private var invalidDateOrder: Bool {
        hasStartDate && hasDueDate && scheduleDateKey(startDate) > scheduleDateKey(dueDate)
    }

    private func saveChanges() async {
        guard !isSaving else { return }
        let editedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let editedDueDay = hasDueDate ? scheduleDateKey(dueDate) : nil
        let editedStartDay = hasStartDate ? scheduleDateKey(startDate) : nil
        let editedDueTime = dueTime.trimmingCharacters(in: .whitespacesAndNewlines)
        let currentReminder = Self.parseReminder(item.remindAt)
        let reminderChanged = hasReminder != (currentReminder != nil)
            || (hasReminder && currentReminder.map { abs($0.timeIntervalSince(remindAt)) >= 1 } == true)
        let edited = ScheduleEditValues(title: editedTitle, category: category,
            dueDay: editedDueDay, startDay: editedStartDay,
            dueTime: editedDueTime.isEmpty ? nil : editedDueTime,
            remindAt: hasReminder ? Self.offsetDate(remindAt) : nil)
        let fields = scheduleEditPatch(original: item, edited: edited, reminderChanged: reminderChanged)
        if fields.isEmpty {
            onCancel()
            return
        }
        isSaving = true
        defer { isSaving = false }
        do {
            let changed = try await client.patchSchedule(id: item.id, fields: fields,
                preservePlanPeriod: shouldPreservePlanPeriod(original: item, edited: edited))
            await onSaved(changed)
        } catch {
            failure = failureReason(error)
        }
    }

    private func failureReason(_ error: Error) -> String {
        if case let ConsoleClientError.badStatus(status) = error {
            if status == 404 { return "백엔드가 옛 버전인지 확인하세요." }
            return "저장하지 못했습니다 (HTTP \(status))."
        }
        return "백엔드에 연결하지 못했습니다."
    }

    private func isValidTime(_ value: String) -> Bool {
        let pieces = value.split(separator: ":", omittingEmptySubsequences: false)
        guard pieces.count == 2, pieces[0].count == 2, pieces[1].count == 2,
              let hour = Int(pieces[0]), let minute = Int(pieces[1]) else { return false }
        return (0...23).contains(hour) && (0...59).contains(minute)
    }

    private static func parseReminder(_ raw: String?) -> Date? {
        guard let raw else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: raw) ?? ISO8601DateFormatter().date(from: raw)
    }

    private static func offsetDate(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = .current
        return formatter.string(from: date)
    }
}
