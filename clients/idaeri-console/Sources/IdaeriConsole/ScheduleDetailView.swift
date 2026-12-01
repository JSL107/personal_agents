import AppKit
import ConsoleCore
import SwiftUI

/// 날짜 목록과 기한 없음 목록이 함께 쓰는 업무 상세 영역.
struct ScheduleDetailView: View {
    let item: ScheduleItem
    let client: ConsoleClient
    let onChanged: () async -> Void
    let onDueDateChanged: (String) async -> Void

    @State private var detail: ScheduleDetail?
    @State private var currentItem: ScheduleItem?
    @State private var detailLoadGeneration = 0
    @State private var editSession: ScheduleEditSession?
    @State private var showingNoteEditor = false
    @State private var showingFollowUpEditor = false
    @State private var failure: String?
    @State private var recipient = ""
    @State private var topic = ""
    @State private var trigger: FollowUpTrigger = .onDone
    @State private var triggerAt = Date()
    @State private var note = ""

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.md) {
            if let failure {
                Text(failure).font(Typography.caption).foregroundStyle(.red)
            }
            if let detail {
                Button("일정 편집") {
                    editSession = ScheduleEditSession(item: currentItem ?? detail.item)
                }
                if !detail.followUps.isEmpty { followUps(detail.followUps) }
                if !detail.linkedPullRequests.isEmpty { linkedPullRequests(detail.linkedPullRequests) }
                if !detail.events.isEmpty { timeline(detail.events) }
            } else if failure != nil {
                Button("다시 불러오기") { Task { await load() } }
            } else {
                ProgressView("상세를 불러오는 중입니다")
            }
            Button(showingNoteEditor ? "메모 접기" : "＋ 메모 남기기") {
                showingNoteEditor.toggle()
            }
            if showingNoteEditor { noteEditor }
            Button(showingFollowUpEditor ? "연락할 일 접기" : "＋ 연락할 일 추가") {
                showingFollowUpEditor.toggle()
            }
            if showingFollowUpEditor { followUpEditor }
        }
        .task(id: item.id) { await load() }
        .sheet(item: $editSession) { session in
            ScheduleEditSheet(item: session.item, client: client, onCancel: {
                editSession = nil
            }, onSaved: { changed in
                detailLoadGeneration += 1
                currentItem = changed
                editSession = nil
                if let dayKey = changed.dueDay, dayKey != session.item.dueDay {
                    await onDueDateChanged(dayKey)
                } else {
                    await onChanged()
                }
                await load()
            })
        }
    }

    private func followUps(_ items: [ScheduleFollowUp]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("📣 연락할 일").font(Typography.captionEmphasis)
            ForEach(items) { followUp in
                VStack(alignment: .leading, spacing: Spacing.xs) {
                    Text("\(followUp.recipient) · \(followUp.topic)")
                        .font(Typography.caption)
                    Text(followUp.trigger == .onDone ? "완료할 때" : "정해진 시각")
                        .font(Typography.captionSmall).foregroundStyle(.secondary)
                    if let draft = followUp.draft, !draft.isEmpty {
                        DisclosureGroup("초안 보기") {
                            Text(draft).font(Typography.caption).textSelection(.enabled)
                            Button("복사") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(draft, forType: .string) }
                                .buttonStyle(.plain)
                        }
                    }
                    if followUp.sentAt == nil {
                        Button("보냄 표시") {
                            Task {
                                await perform {
                                    _ = try await client.markFollowUpSent(id: followUp.id)
                                }
                            }
                        }
                    } else {
                        Text("보냄").font(Typography.captionSmall).foregroundStyle(.secondary)
                    }
                }
                .padding(Spacing.xs)
            }
        }
    }

    private func linkedPullRequests(_ events: [ScheduleEvent]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("연결된 PR").font(Typography.captionEmphasis)
            ForEach(events) { event in
                if let rawURL = event.payload.url, let url = safeScheduleLinkURL(rawURL) {
                    Link(event.payload.title ?? rawURL, destination: url)
                        .font(Typography.caption)
                } else {
                    Text(event.payload.title ?? "PR 연결").font(Typography.caption)
                }
            }
        }
    }

    private func timeline(_ events: [ScheduleEvent]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("타임라인").font(Typography.captionEmphasis)
            ForEach(events) { event in
                HStack(alignment: .top, spacing: Spacing.xs) {
                    Text(String(event.occurredAt.prefix(10)))
                        .foregroundStyle(.secondary)
                    Text(eventLabel(event))
                }
                .font(Typography.captionSmall)
            }
        }
    }

    private func eventLabel(_ event: ScheduleEvent) -> String {
        switch event.kind {
        case "CREATED": return "업무 등록"
        case "STATUS_CHANGED": return "상태 변경 \(event.payload.from ?? "") → \(event.payload.to ?? "")"
        case "NOTE": return event.payload.text ?? "메모"
        case "PR_LINKED": return "PR 연결"
        case "PR_MERGED": return "PR 머지"
        case "REMINDED": return "알림"
        case "FOLLOW_UP_NOTIFIED": return "연락할 일 알림"
        default: return event.kind
        }
    }

    private var noteEditor: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("메모 남기기").font(Typography.captionEmphasis)
            HStack {
                TextField("한 줄 메모", text: $note)
                    .textFieldStyle(.roundedBorder)
                Button("추가") {
                    Task {
                        await perform {
                            _ = try await client.addNote(scheduleId: item.id, text: note.trimmingCharacters(in: .whitespacesAndNewlines))
                            note = ""
                        }
                    }
                }
                .disabled(note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || scheduleFieldOverflow(note, limit: ScheduleFieldLimit.note) > 0)
            }
            overflowNotice(note, limit: ScheduleFieldLimit.note)
        }
    }

    private var followUpEditor: some View {
        VStack(alignment: .leading, spacing: Spacing.xs) {
            Text("연락할 일 추가").font(Typography.captionEmphasis)
            TextField("받는 사람", text: $recipient).textFieldStyle(.roundedBorder)
            overflowNotice(recipient, limit: ScheduleFieldLimit.recipient)
            TextField("알릴 내용", text: $topic).textFieldStyle(.roundedBorder)
            overflowNotice(topic, limit: ScheduleFieldLimit.topic)
            Picker("언제", selection: $trigger) {
                Text("완료할 때").tag(FollowUpTrigger.onDone)
                Text("정해진 시각").tag(FollowUpTrigger.atTime)
            }
            if trigger == .atTime {
                DatePicker("알릴 시각", selection: $triggerAt).datePickerStyle(.stepperField)
            }
            Button("연락할 일 추가") {
                Task {
                    await perform {
                        _ = try await client.addFollowUp(scheduleId: item.id,
                            recipient: recipient.trimmingCharacters(in: .whitespacesAndNewlines),
                            topic: topic.trimmingCharacters(in: .whitespacesAndNewlines),
                            trigger: trigger,
                            triggerAt: trigger == .atTime ? Self.offsetDate(triggerAt) : nil)
                        recipient = ""
                        topic = ""
                    }
                }
            }
            .disabled(recipient.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || topic.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || scheduleFieldOverflow(recipient, limit: ScheduleFieldLimit.recipient) > 0
                || scheduleFieldOverflow(topic, limit: ScheduleFieldLimit.topic) > 0)
        }
    }

    @ViewBuilder
    private func overflowNotice(_ value: String, limit: Int) -> some View {
        let excess = scheduleFieldOverflow(value, limit: limit)
        if excess > 0 {
            Text("\(excess)자 줄여 주세요 (최대 \(limit)자)")
                .font(Typography.captionSmall).foregroundStyle(.red)
        }
    }

    private func load() async {
        detailLoadGeneration += 1
        let generation = detailLoadGeneration
        do {
            let found = try await client.fetchDetail(id: item.id)
            guard generation == detailLoadGeneration else { return }
            detail = found
            currentItem = found.item
            failure = nil
        } catch {
            guard generation == detailLoadGeneration else { return }
            failure = failureReason(error)
        }
    }

    private func perform(_ operation: () async throws -> Void) async {
        do {
            try await operation()
            failure = nil
            await load()
            await onChanged()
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

    private static func offsetDate(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = .current
        return formatter.string(from: date)
    }
}

private struct ScheduleEditSession: Identifiable {
    let id = UUID()
    let item: ScheduleItem
}
