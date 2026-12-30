import AppKit
import Combine
import ConsoleCore
import CoreGraphics
import SwiftUI

/// 스토어의 사건을 짧은 말풍선으로 바꾸고, 상시 패널의 타이머를 소유한다.
@MainActor final class MascotController: ObservableObject {
    // 값이 같으면 다시 쓰지 않는다. `@Published` 는 같은 값을 써도 화면을 다시 그리게 하는데,
    // 스토어는 SSE·30초 재동기화마다 바뀌므로 상시 창이 그때마다 다시 그려진다.
    @Published private(set) var walking = false
    @Published private(set) var sleeping = false
    @Published private(set) var walkingLeft = false
    @Published private(set) var cursorTilt: Double = 0
    @Published private(set) var workdayText: String?
    @Published private(set) var showWorkdayLabel = false
    private var lastCompletionMinute: Int?
    private var lastDoneSoundAt: Date?
    /// 커서를 스칠 때마다 울리면 시끄럽다 — 30초에 한 번.
    private var lastHoverSoundAt: Date?
    /// 하는 일 소리는 완료 소리처럼 10분에 한 번 — 예약 실행이 돌 때마다 울리지 않게.
    private var lastActivitySoundAt: Date?
    private var lastPerformanceAt: Date?
    /// 먼저 말 걸기 — 이 시각 뒤에 끝난 일만 다음 알림에 싣는다.
    private var talkReportedUntil = Date()
    private var lastTalkAttemptAt: Date?
    private var lastTalkCheckAt: Date?
    private var awaySince: Date?
    private var longRunsFinished = 0
    private var talkRequestActive = false
    /// 우사기에게 직접 시킨 실행. 답장이 결과를 알려 주므로 먼저 말 걸기에서 뺀다. 최근 것만 둔다.
    private var mascotRunIds: [String] = []
    private var performanceIndex = 0
    /// 랩·돌 깎기를 하는 중인가. 현재 몸짓(`flourish`)과 따로 둔다 — 클릭 등으로 몸짓이 바뀌어도
    /// 노래는 계속 나오므로, 몸짓만 보고서는 공연이 끝났는지 알 수 없다.
    private var performing = false
    private var lastInteractionAt = Date()
    private var lastWorkdayCheck: Date?
    private var pendingOffWorkDay: String?
    private var walkTimer: Timer?
    private var nextWalkTimer: Timer?
    private var pointerTimer: Timer?
    private var hoverTimer: Timer?
    private var hovered = false
    private var clickTimes: [Date] = []
    private var petSamples: [MascotPetSample] = []
    private var ignoreClicksUntil = Date.distantPast
    private var clickTimer: Timer?
    private var throwTimer: Timer?
    private var workdayConfiguration: WorkdayConfiguration?
    private var workdayWarningShown = false
    private let sounds = MascotSoundPlayer.shared
    @Published private(set) var mood: MascotMood = .idle
    @Published private(set) var blinking = false
    @Published private(set) var bubble: MascotBubble?
    @Published private(set) var commandInputOpen = false
    /// 보낸 지시의 답을 기다리는 중. 화면은 작업 자세·통통 튀기·점 세 개로 "돌고 있다" 를 보인다.
    @Published private(set) var thinking = false
    /// 한 번 재생하는 몸짓 그림(`happy`·`poke`). 짧게 켜졌다 꺼진다.
    @Published private(set) var flourish: MascotPose?
    /// 지금 하는 일의 소품 그림. 없으면 nil.
    @Published private(set) var activity: MascotPose?
    /// 머리 위 배지 숫자 — 돌고 있는 이대리 실행.
    @Published private(set) var busyCount = 0
    /// 클릭으로 연 진행 목록. 다시 누르거나 [닫기], 45초 뒤 닫힌다.
    private var statusOpen = false
    private var statusTimer: Timer?
    private var flourishTimer: Timer?
    private var thinkingSince: Date?
    private var thinkingDoneSince: Date?
    /// "생각 중" 말풍선 문구. 보낼 때 한 번 고른다.
    private var thinkingLine = ""
    private var fidgetTimer: Timer?
    /// 기다리는 동안만 5초마다 다시 본다 — 답 없이 끝나는 유예(20초)·상한(15분)은 시간이 지나야 판정된다.
    private var thinkingTimer: Timer?
    /// 화면이 한 번 재생할 몸짓. `id` 가 바뀔 때마다 재생한다(같은 몸짓을 연달아 줄 수 있게).
    @Published private(set) var motion = MascotMotion(kind: .hop, id: 0)
    /// 지시 입력창의 안내 문구. 열 때마다 한 번 고른다.
    @Published private(set) var commandPrompt = mascotSay(mascotQuip(.commandPrompt, random: 0))

    private func setMood(_ value: MascotMood) {
        if mood != value {
            mood = value
        }
    }

    private func setBubble(_ value: MascotBubble?) {
        if bubble != value {
            bubble = value
        }
    }

    /// 그림 자세. 지시를 기다리는 동안은 쉬는 중이어도 작업 자세로 보인다(승인·실패가 우선).
    var displayMood: MascotMood {
        thinking && mood == .idle ? .working : mood
    }

    /// 답장 말풍선이 열려 있는가 — 열려 있는 동안 쪽지를 읽는 그림을 쓴다.
    var isReading: Bool {
        if case .reply = bubble {
            return true
        }
        return false
    }

    /// 기쁨 춤을 보이는 시간. 4장 반복 춤이라 1.2초면 한 바퀴도 못 돌고 끝나 눈에 안 띈다 — 두 바퀴 남짓.
    private let mascotHappySeconds: TimeInterval = 2

    /// 한 번 몸짓 그림을 잠깐 띄운다.
    func flourish(_ pose: MascotPose, seconds: TimeInterval) {
        // 다른 몸짓이 공연을 덮으면 노래도 같이 끝낸다.
        if performing { stopPerformance() }
        flourish = pose
        flourishTimer?.invalidate()
        flourishTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
            // 몸짓이 끝나면 공연도 끝난 것이다 — 남겨 두면 걷기가 계속 막힌다.
            Task { @MainActor [weak self] in self?.flourish = nil; self?.performing = false }
        }
    }

    func play(_ kind: MascotMotion.Kind) {
        motion = MascotMotion(kind: kind, id: motion.id + 1)
    }

    /// 같은 내용에는 같은 소리를 고른다. 말풍선은 재동기화마다 다시 그려지는데, 그때마다 새로 뽑으면
    /// 보고 있는 문구가 깜빡이며 바뀐다. 프로세스 안에서만 같으면 되므로 `hashValue` 로 충분하다.
    private func steadyRandom(_ key: String) -> Double {
        Double(UInt(bitPattern: key.hashValue) % 1000) / 1000
    }

    let panel = MascotPanel()
    private let store: ConsoleStore
    private let client: ConsoleClient
    private var subscriptions: Set<AnyCancellable> = []
    private var minuteTimer: Timer?
    private var graceTimer: Timer?
    private var blinkTimer: Timer?
    private var blinkEndTimer: Timer?
    private var briefingTimer: Timer?
    private var reactionTimer: Timer?
    private var replyTimer: Timer?
    private var refreshQueued = false
    private var dismissedApprovalIds: Set<String> = []
    private var submittedApprovalId: String?
    /// 지금 승인 말풍선에 띄운 카드와 처음 띄운 시각. [승인] 지연(`mascotApprovalArmed`)의 기준.
    private var approvalShown: (id: String, at: Date)?
    private var approvalArmTimer: Timer?
    private var briefingBubble: MascotBubble?
    private var reactionBubble: MascotBubble?
    private var replyBubble: MascotBubble?
    private var conversationTurns: [MascotTurn] = []
    private var lastMascotCommand: (text: String, sentAt: Date)?
    /// 마스코트가 보낸 지시의 id. 답장(`command.answered`)을 이 id 로만 받는다.
    private var mascotCommandId: UUID?
    private var failedNoticeCommandId: UUID?
    private var dismissedFailureIds: Set<UUID> = []
    private var reactionLedger: MascotReactionLedger
    private let reactionFile: URL
    private let briefingSlotKey = "mascotLastBriefingSlot"

    init(store: ConsoleStore, client: ConsoleClient) {
        self.store = store
        self.client = client
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("IdaeriConsole", isDirectory: true)
        reactionFile = support.appendingPathComponent("mascot-reactions.json")
        if let data = try? Data(contentsOf: reactionFile),
           let ledger = try? JSONDecoder().decode(MascotReactionLedger.self, from: data) {
            reactionLedger = ledger
        } else {
            reactionLedger = MascotReactionLedger()
        }
        panel.contentView = NSHostingView(rootView: MascotView(controller: self))
        panel.pointerMoved = { [weak self] point in self?.pointerMoved(point) }
        store.objectWillChange.sink { [weak self] _ in
            // willChange 시점에는 값이 아직 이전 상태다. 다음 runloop 에서 한 번만 다시 읽는다.
            DispatchQueue.main.async { self?.queueRefresh() }
        }.store(in: &subscriptions)
        store.eventStream.sink { [weak self] event in
            DispatchQueue.main.async { self?.receive(event) }
        }.store(in: &subscriptions)
        NotificationCenter.default.publisher(for: .idaeriOpenMascotCommand).sink { [weak self] _ in
            DispatchQueue.main.async { self?.openCommandInput() }
        }.store(in: &subscriptions)
    }

    func show() {
        panel.orderFrontRegardless()
        refresh()
        minuteTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refresh() }
        }
        loadWorkday()
        updateWorkday(now: Date())
        scheduleBlink()
        scheduleFidget()
    }

    private func pointerMoved(_ point: NSPoint) {
        guard hovered, panel.isVisible else { petSamples.removeAll(); return }
        let now = Date()
        petSamples = petSamples.filter { now.timeIntervalSince($0.at) <= 1.5 }
        petSamples.append(MascotPetSample(at: now, x: point.x))
        if mascotWasPetted(samples: petSamples, now: now) {
            petSamples.removeAll()
            lastInteractionAt = now
            flourish(.petted, seconds: 1.8)
            sounds.play(.petted)
        }
    }

    func clicked(count: Int) {
        let now = Date()
        guard now >= ignoreClicksUntil else { return }
        lastInteractionAt = now
        if sleeping { sleeping = false; flourish(.poke, seconds: 0.8); sounds.play(.poke) }
        clickTimes = clickTimes.filter { now.timeIntervalSince($0) <= 2 }
        clickTimes.append(now)
        if mascotWasRapidClicked(clicks: clickTimes, now: now) {
            clickTimes.removeAll()
            clickTimer?.invalidate()
            closeStatus()
            closeCommandInput()
            ignoreClicksUntil = now.addingTimeInterval(3)
            flourish(Bool.random() ? .stick : .angry, seconds: 1.8)
            sounds.play(.angry)
            return
        }
        clickTimer?.invalidate()
        if count == 2 {
            openCommandInput()
        } else if count == 1 {
            clickTimer = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: false) { [weak self] _ in
                Task { @MainActor [weak self] in self?.poke() }
            }
        }
    }

    func throwPanel(velocity: CGVector) {
        guard mascotShouldThrow(velocity: velocity), let screen = panel.screen else { return }
        stopWalk()
        throwTimer?.invalidate()
        let origin = panel.frame.origin
        let size = panel.frame.size
        let bounds = screen.visibleFrame
        let start = Date()
        let duration: TimeInterval = 0.8
        throwTimer = Timer.scheduledTimer(withTimeInterval: 1 / 60, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.panel.isVisible else { self.throwTimer?.invalidate(); self.throwTimer = nil; return }
                let elapsed = Date().timeIntervalSince(start)
                let point = mascotThrowPosition(origin: origin, velocity: velocity, elapsed: elapsed,
                    duration: duration, visibleFrame: bounds, panelSize: size)
                self.panel.setFrameOrigin(point)
                if elapsed >= duration {
                    self.throwTimer?.invalidate(); self.throwTimer = nil
                    self.panel.saveFrame(usingName: "IdaeriMascotPanel")
                    self.flourish(.landing, seconds: 0.5)
                    self.sounds.play(.landing)
                }
            }
        }
    }

    private var workdayURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("IdaeriConsole/workday.json")
    }

    private func loadWorkday() {
        guard let data = try? Data(contentsOf: workdayURL) else {
            workdayConfiguration = nil
            workdayText = nil
            return
        }
        do {
            workdayConfiguration = try JSONDecoder().decode(WorkdayConfiguration.self, from: data)
        } catch {
            workdayConfiguration = nil
            workdayText = nil
            if !workdayWarningShown {
                workdayWarningShown = true
                showTransient(.reaction("퇴근 시계 설정이 이상해. 우클릭 → 퇴근 시계 보기로 열어서 고쳐 줘."), duration: 8)
            }
        }
    }

    func showWorkday() {
        loadWorkday()
        // 기본값 파일은 연봉 0원이라 형식상 유효하다 — 그대로 닫아도 다음에 다시 열어 줘야 한다.
        guard let wage = workdayConfiguration?.dailyWage, wage > 0 else {
            openWorkdaySettings()
            return
        }
        updateWorkday(now: Date())
        showTransient(.reaction(workdayText ?? "오늘은 쉬는 날!"), duration: 8)
    }

    /// 설정이 없으면 기본값 파일을 만들고, 있든 없든 텍스트 편집기로 열어 준다. 형식이 틀린 파일은 덮어쓰지 않는다.
    private func openWorkdaySettings() {
        let url = workdayURL
        let created = !FileManager.default.fileExists(atPath: url.path)
        if created {
            do {
                try FileManager.default.createDirectory(
                    at: url.deletingLastPathComponent(), withIntermediateDirectories: true
                )
                try Data(workdayTemplateJSON.utf8).write(to: url)
            } catch {
                showTransient(.reaction("퇴근 시계 설정 파일을 못 만들었어."), duration: 8)
                return
            }
        }
        let text = if created || workdayConfiguration?.dailyWage == 0 {
            "퇴근 시계 설정을 열었어! annualSalary 에 연봉(원)을 적고 저장한 뒤 다시 「퇴근 시계 보기」를 눌러 줘."
        } else {
            "설정 형식이 맞지 않아. 열어 둔 파일에서 시간(09:00 꼴)과 연봉을 확인해 줘."
        }
        let failed = "편집기를 못 열었어. 이 파일을 직접 열어 줘: \(url.path)"
        guard let editor = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.TextEdit") else {
            showTransient(.reaction(NSWorkspace.shared.open(url) ? text : failed), duration: 12)
            return
        }
        NSWorkspace.shared.open([url], withApplicationAt: editor, configuration: NSWorkspace.OpenConfiguration()) {
            [weak self] _, error in
            Task { @MainActor [weak self] in self?.showTransient(.reaction(error == nil ? text : failed), duration: 12) }
        }
    }

    private func updateWorkday(now: Date) {
        guard let config = workdayConfiguration else { return }
        let status = workdayStatus(now: now, calendar: .current, configuration: config)
        workdayText = workdayLabel(status)
        let day = Self.dayString(now: now)
        let previous = lastWorkdayCheck.map { workdayStatus(now: $0, calendar: .current, configuration: config) }
        lastWorkdayCheck = now
        if status.isWorkday && status.isAfterWork && previous?.isWorkday == true && previous?.isAfterWork == false &&
            UserDefaults.standard.string(forKey: "mascotOffWorkDay") != day {
            pendingOffWorkDay = day
        }
        if pendingOffWorkDay == day && !hasPriorityBubble {
            pendingOffWorkDay = nil
            UserDefaults.standard.set(day, forKey: "mascotOffWorkDay")
            flourish(.cheer, seconds: 1.8)
            sounds.play(.offWork)
            showTransient(.reaction("야하~"), duration: 3)
        }
    }

    private func updateSleep(now: Date) {
        let systemIdle = CGEventSource.secondsSinceLastEventType(
            .combinedSessionState, eventType: CGEventType(rawValue: ~0)!
        )
        let eligible = systemIdle >= 600 && bubble == nil &&
            mascotShouldSleep(lastActivity: lastInteractionAt, now: now, mood: mood, hovering: hovered)
        if sleeping != eligible {
            sleeping = eligible
            if eligible { sounds.play(.sleeping) }
        }
        if mood == .failed || mood == .awaitingApproval { stopWalk() }
    }

    func hoverChanged(_ inside: Bool) {
        hovered = inside
        hoverTimer?.invalidate()
        showWorkdayLabel = false
        if inside {
            stopWalk()
            if sleeping {
                sleeping = false
                flourish(.poke, seconds: 0.8)
                sounds.play(.poke)
            } else if lastHoverSoundAt.map({ Date().timeIntervalSince($0) >= 30 }) ?? true,
                      sounds.playIfQuiet(.hover) != nil {
                lastHoverSoundAt = Date()
            }
            lastInteractionAt = Date()
            hoverTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: false) { [weak self] _ in
                Task { @MainActor [weak self] in self?.showWorkdayLabel = true }
            }
        }
    }

    /// 끝난 일마다 응원은 하되(같은 분엔 한 번), 소리는 10분에 한 번만 — 예약 실행까지 매번 울리면 시끄럽다.
    private func celebrateCompletion() {
        let now = Date()
        let minute = Int(now.timeIntervalSince1970 / 60)
        guard minute != lastCompletionMinute else { return }
        lastCompletionMinute = minute
        guard !hasPriorityBubble else { return }
        flourish(.cheer, seconds: 1.8)
        if lastDoneSoundAt.map({ now.timeIntervalSince($0) >= 600 }) ?? true {
            lastDoneSoundAt = now
            sounds.play(.done)
        }
        showTransient(.reaction("야하~"), duration: 3)
    }

    func snack() { flourish(.eating, seconds: 1.8); sounds.play(.eating) }
    /// 우클릭 「랩 해줘!」 — 전곡. 소리가 없거나 꺼져 있으면 짧게 춤만 춘다.
    func rap() { perform(.rapLong) }
    /// 우클릭 「돌 깎아!」·「우나나나!」.
    func carve() { perform(.ideide) }
    func una() { perform(.una) }

    /// 승인·실패 자세나 우선 말풍선을 가리면 안 되는 때.
    private var mustNotPerform: Bool {
        mood == .awaitingApproval || mood == .failed || hasPriorityBubble
    }

    private func stopPerformance() {
        performing = false
        for event in [MascotSoundEvent.rap, .rapLong, .ideide, .una] { sounds.stop(event) }
    }

    /// 혼자 심심할 때 랩과 이데이데를 번갈아 한다. 소리 길이만큼 춤을 이어 간다.
    private func perform(_ event: MascotSoundEvent) {
        guard !mustNotPerform else { return }
        stopWalk()
        lastPerformanceAt = Date()
        let pose: MascotPose = switch event {
        case .ideide: .carve
        case .una: .una
        default: .rap
        }
        // 몸짓을 먼저 바꾼다 — `flourish` 가 이전 공연 소리를 끄므로, 새 소리는 그 뒤에 튼다.
        flourish(pose, seconds: 4)
        if let duration = sounds.play(event) { flourish(pose, seconds: duration) }
        performing = true
    }

    /// 몸짓은 승인·실패 자세보다 먼저 그려진다(`mascotPose`). 1~2초 몸짓은 괜찮지만 랩 전곡은 45초라,
    /// 그동안 승인 요청이 가려지고 노래도 계속된다 — 승인·실패·우선 말풍선이 생기면 바로 멈춘다.
    private func interruptPerformanceIfNeeded() {
        // 춤 동작이 승인·실패 자세를 가리지 않도록 함께 끝낸다.
        guard mustNotPerform, performing || [.rap, .carve, .una].contains(flourish) else { return }
        if performing { stopPerformance() }
        if [.rap, .carve, .una].contains(flourish) {
            flourishTimer?.invalidate()
            flourish = nil
        }
    }

    private func updateBoredom(now: Date) {
        let userIdle = CGEventSource.secondsSinceLastEventType(
            .combinedSessionState, eventType: CGEventType(rawValue: ~0)!
        )
        guard panel.isVisible, bubble == nil, flourish == nil, !walking, !sleeping, !hovered,
              mascotShouldPerform(lastInteraction: lastInteractionAt, lastPerformance: lastPerformanceAt,
                                  userIdleSeconds: userIdle, mood: mood, now: now) else { return }
        // 랩 → 돌 깎기 → 우나나나 춤을 돌아가며 한다.
        let repertoire: [MascotSoundEvent] = [.rap, .ideide, .una]
        perform(repertoire[performanceIndex % repertoire.count])
        performanceIndex += 1
    }

    func shout() { flourish(.shout, seconds: 1.8); sounds.play(.shout) }
    var walkingEnabled: Bool { UserDefaults.standard.object(forKey: "mascotWalkingEnabled") as? Bool ?? true }
    func toggleWalking() {
        UserDefaults.standard.set(!walkingEnabled, forKey: "mascotWalkingEnabled")
        stopWalk()
        scheduleWalk()
    }
    var soundEnabled: Bool { sounds.isEnabled }
    func toggleSound() { sounds.isEnabled.toggle() }

    /// 걷는 간격. 3~8분이면 돌아다닌다는 느낌이 거의 없어 1~3분으로 둔다.
    private func scheduleWalk(after delay: TimeInterval = .random(in: 60...180)) {
        nextWalkTimer?.invalidate()
        nextWalkTimer = nil
        guard walkingEnabled, panel.isVisible else { return }
        nextWalkTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) {
            [weak self] _ in Task { @MainActor [weak self] in self?.beginWalk() }
        }
    }

    private func beginWalk() {
        nextWalkTimer = nil
        guard panel.isVisible, walkingEnabled, mood == .idle, bubble == nil, !hovered, !sleeping, flourish == nil, !performing,
              let screen = panel.screen else { scheduleWalk(after: 20); return }  // 말풍선·호버로 막혔으면 곧 다시 본다
        let bounds = screen.visibleFrame
        let start = panel.frame.origin
        let direction: CGFloat = Bool.random() ? 1 : -1
        let target = min(max(start.x + direction * CGFloat.random(in: 60...240), bounds.minX), bounds.maxX - panel.frame.width)
        walkingLeft = target < start.x
        walking = true
        // 걷기(1.5~6초)가 발소리(약 3초)보다 길면 조용히 걷게 된다 — 멈출 때까지 반복한다.
        sounds.play(.walking, loops: true)
        let started = Date()
        let duration = abs(target - start.x) / 40
        walkTimer?.invalidate()
        walkTimer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.panel.isVisible, self.mood == .idle, !self.hovered, self.bubble == nil else {
                    self.stopWalk(); return
                }
                let fraction = min(1, Date().timeIntervalSince(started) / max(duration, 0.01))
                self.panel.setFrameOrigin(NSPoint(x: start.x + (target - start.x) * fraction, y: start.y))
                if fraction >= 1 { self.stopWalk() }
            }
        }
    }

    private func stopWalk() {
        walkTimer?.invalidate()
        walkTimer = nil
        // 발소리 파일이 걸음보다 길 수 있다 — 멈추면 같이 끊는다.
        // 왼쪽으로 걸을 때만 그림을 뒤집는다 — 안 되돌리면 이후 모든 그림이 좌우 반전된 채 남는다(물음표가 왼쪽에).
        if walking { walking = false; walkingLeft = false; sounds.stop(.walking); scheduleWalk() }
    }

    /// 패널이 안 보이면 커서 추적·걷기 예약을 멈춘다(`startPointerTracking`). 앱 숨김(Cmd+H)에서 돌아오면
    /// `show()` 를 다시 거치지 않으므로, 갱신 때마다 보이는데 멈춰 있으면 다시 켠다.
    private func resumeMotionIfVisible() {
        guard pointerTimer == nil, panel.isVisible else { return }
        startPointerTracking()
        // 켜자마자(또는 숨김에서 돌아오자마자) 한 번 걷는 모습을 보인다.
        scheduleWalk(after: 30)
    }

    private func startPointerTracking() {
        pointerTimer?.invalidate()
        pointerTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.panel.isVisible else {
                    self.pointerTimer?.invalidate()
                    self.pointerTimer = nil
                    self.cursorTilt = 0
                    self.stopWalk()
                    self.nextWalkTimer?.invalidate()
                    self.nextWalkTimer = nil
                    return
                }
                guard self.mood == .idle, !self.walking, !self.sleeping else {
                    self.cursorTilt = 0; return
                }
                let mouse = NSEvent.mouseLocation
                let center = NSPoint(x: self.panel.frame.midX, y: self.panel.frame.minY + 60)
                let dx = mouse.x - center.x
                let dy = mouse.y - center.y
                let tilt = hypot(dx, dy) <= 300 ? max(-4, min(4, dx / 75)) : 0
                if self.cursorTilt != tilt { self.cursorTilt = tilt }
            }
        }
    }

    /// 평소 몸짓. 가만히 눈만 깜빡이면 멈춘 그림처럼 보여, 15~35초마다 한 번 무언가 한다.
    /// 말풍선이 떠 있거나 승인·실패 자세일 때는 쉰다 — 읽는 중에 움직이면 방해가 된다.
    private func scheduleFidget() {
        fidgetTimer?.invalidate()
        fidgetTimer = Timer.scheduledTimer(
            withTimeInterval: mascotFidgetDelay(random: .random(in: 0..<1)), repeats: false
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                // 쉴 때 가끔은 몸짓 대신 돌 깎기·우나나나 공연을 한다. 걷기·졸기·공연·몸짓 중이면 넘긴다.
                if self.panel.isVisible, !NSApp.isHidden, self.bubble == nil, self.mood == .idle,
                   !self.walking, !self.sleeping, !self.hovered, self.flourish == nil, !self.performing,
                   let dance = mascotFidgetDance(random: .random(in: 0..<1)) {
                    self.perform(dance)
                } else if self.bubble == nil, self.mood == .idle || self.mood == .working {
                    let kinds: [MascotMotion.Kind] = self.mood == .working
                        ? [.hop, .sway] : [.lookAround, .hop, .sway, .lookAround]
                    self.play(kinds.randomElement() ?? .sway)
                }
                self.scheduleFidget()
            }
        }
    }

    /// 캐릭터를 한 번 눌렀을 때 — 진행 목록을 펴고 접는다.
    func poke() {
        play(.squish)
        flourish(.poke, seconds: 0.8)
        sounds.play(.poke)
        statusOpen ? closeStatus() : openStatus()
    }

    /// 끌어 올리는 순간 한 번 놀란다. 착지 소리(`landing`)와 짝이다.
    func dragStarted() {
        lastInteractionAt = Date()
        sounds.playIfQuiet(.dangle)
    }

    private func playActivitySound(_ pose: MascotPose?, now: Date) {
        guard let event = pose.flatMap(mascotActivitySound),
              lastActivitySoundAt.map({ now.timeIntervalSince($0) >= 600 }) ?? true,
              sounds.playIfQuiet(event, now: now) != nil else { return }
        lastActivitySoundAt = now
    }

    func openStatus() {
        statusOpen = true
        statusTimer?.invalidate()
        statusTimer = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
            Task { @MainActor [weak self] in self?.closeStatus() }
        }
        refreshBubble()
    }

    /// 할 일 줄의 버튼. 재시도는 대시보드 [재시도]와 같은 `AppRootView.retryRun` 경로를 탄다.
    func perform(_ action: MascotTodoRow.Action) {
        switch action {
        case .openDashboard:
            showDashboard()
        case let .retry(runId):
            NotificationCenter.default.post(name: .idaeriMascotRetry, object: nil, userInfo: ["runId": runId])
        case let .openURL(raw):
            if let url = URL(string: raw) {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func closeStatus() {
        statusOpen = false
        statusTimer?.invalidate()
        refreshBubble()
    }

    func showBriefingNow() {
        guard let briefing = store.briefing else { return }
        showTransient(.briefing(voicedBriefingLines(briefing)), duration: 20)
    }

    /// 진행 목록 머리 — 브리핑(할 일 한 줄 + 연속 기록). 같은 내용엔 같은 소리.
    private func statusHeader() -> [String] {
        guard let briefing = store.briefing else {
            return []
        }
        var lines = mascotBriefingLines(briefing: briefing)
        if !lines.isEmpty {
            let key = lines[0]
            lines[0] = briefing.todos.isEmpty
                ? mascotSay(mascotQuip(.briefingClear, random: steadyRandom(key)))
                : mascotSay(mascotQuip(.briefingTodo, random: steadyRandom(key)), key)
        }
        return lines
    }

    /// 브리핑 첫 줄(할 일)에 우사기 소리를 입힌다. 연속 기록 줄은 그대로 둔다.
    private func voicedBriefingLines(_ briefing: ConsoleBriefing) -> [String] {
        var lines = mascotBriefingLines(briefing: briefing)
        guard !lines.isEmpty else {
            return lines
        }
        let random = Double.random(in: 0..<1)
        lines[0] = briefing.todos.isEmpty
            ? mascotSay(mascotQuip(.briefingClear, random: random))
            : mascotSay(mascotQuip(.briefingTodo, random: random), lines[0])
        return lines
    }

    func openCommandInput() {
        // 할 일 목록은 생각 중·답장보다 먼저 그려진다. 열린 채 지시를 보내면 진행 표시와 답이 목록에
        // 가려지므로, 지시 입력을 여는 순간 목록을 닫는다.
        if statusOpen {
            closeStatus()
        }
        closeChatter()
        commandPrompt = mascotSay(mascotQuip(.commandPrompt, random: .random(in: 0..<1)))
        play(.hop)
        commandInputOpen = true
        panel.setCommandInputActive(true)
        panel.makeKey()
        refreshBubble()
    }

    func sendCommand(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return
        }
        beginWaitingForAnswer(text: trimmed)
        NotificationCenter.default.post(name: .idaeriMascotCommand, object: nil, userInfo: ["text": trimmed])
        bindMascotCommandId()
        closeCommandInput()
    }

    private func beginWaitingForAnswer(text: String) {
        closeChatter()
        let now = Date()
        conversationTurns = mascotAppendTurn(
            conversationTurns, MascotTurn(role: .user, text: text, at: now), now: now
        )
        lastMascotCommand = (text, Date())
        mascotCommandId = nil
        thinking = true
        sounds.play(.thinking)
        thinkingSince = Date()
        thinkingDoneSince = nil
        thinkingLine = mascotSay(mascotQuip(.thinking, random: .random(in: 0..<1)))
        thinkingTimer?.invalidate()
        thinkingTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.queueRefresh() }
        }
        replyBubble = nil
        replyTimer?.invalidate()
        failedNoticeCommandId = nil
    }

    func closeCommandInput() {
        guard commandInputOpen else {
            return
        }
        commandInputOpen = false
        panel.setCommandInputActive(false)
        panel.resignKey()
        refreshBubble()
    }

    func closeReply() {
        replyBubble = nil
        replyTimer?.invalidate()
        panel.setCommandInputActive(false)
        panel.resignKey()
        refreshBubble()
    }

    func beginReplyTyping() {
        panel.setCommandInputActive(true)
        panel.makeKey()
    }

    /// 답장 칸에서 포커스가 빠졌다. 지시 입력창이 열려 있으면 그쪽이 입력 상태를 쥐고 있으므로 둔다.
    func endReplyTyping() {
        guard !commandInputOpen else {
            return
        }
        panel.setCommandInputActive(false)
    }

    func sendReply(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return
        }
        sendCommand(trimmed)
        panel.setCommandInputActive(false)
        panel.resignKey()
    }

    func clearNotice() {
        if store.approvalNotice != nil {
            store.setApprovalNotice(nil)
        } else if let failedNoticeCommandId {
            dismissedFailureIds.insert(failedNoticeCommandId)
            self.failedNoticeCommandId = nil
        }
        queueRefresh()
    }

    func approve(id: String) {
        guard submittedApprovalId != id,
              store.approvals.contains(where: { $0.id == id }) else { return }
        submittedApprovalId = id
        setBubble(nil)
        NotificationCenter.default.post(name: .idaeriMascotApprove, object: nil, userInfo: ["id": id])
        // 승인 처리는 메인 창의 `AppRootView` 가 받는다. 그쪽이 통지를 놓치면 카드가 감춰지지도
        // 실패 안내가 뜨지도 않아 `submittedApprovalId` 가 풀리지 않고, 말풍선이 영영 빈 채로
        // 남는다 — 승인 버튼 무반응(`try?` 은폐) 사고와 같은 모양이다. 1초 안에 접수 흔적
        // (카드 감춤 또는 실패 안내)이 없으면 놓친 것으로 보고 이유를 말한다.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, self.submittedApprovalId == id, self.store.approvalNotice == nil,
                  self.store.approvals.contains(where: { $0.id == id })
            else {
                return
            }
            self.submittedApprovalId = nil
            self.store.setApprovalNotice("승인 요청이 접수되지 않았습니다. 콘솔 창에서 다시 시도하세요.")
            self.queueRefresh()
        }
        queueRefresh()
    }

    func showDashboard() {
        NotificationCenter.default.post(name: .idaeriShowDashboard, object: nil)
    }

    func dismissApproval(id: String) {
        dismissedApprovalIds.insert(id)
        refreshBubble()
    }

    private func queueRefresh() {
        guard !refreshQueued else { return }
        refreshQueued = true
        DispatchQueue.main.async { [weak self] in
            self?.refreshQueued = false
            self?.refresh()
        }
    }

    private func refresh() {
        let now = Date()
        let todos = store.briefing?.todos ?? []
        let previousMood = mood
        setMood(mascotMood(approvals: store.approvals, runs: store.runs, todos: todos, now: now))
        if mood == .failed, previousMood != .failed {
            sounds.play(.failed)
            play(.shake)
            showTransient(
                .reaction(mascotSay(mascotQuip(.trouble, random: .random(in: 0..<1)), "엎어진 일 있어")),
                duration: 8
            )
        }
        if mood != .idle && mood != .working && blinking {
            blinking = false
        }
        if let submittedApprovalId,
           !store.approvals.contains(where: { $0.id == submittedApprovalId }) || store.approvalNotice != nil {
            self.submittedApprovalId = nil
        }
        let nextActivity = mascotActivity(runs: store.runs, agents: store.agents, now: now)
        if activity != nextActivity {
            activity = nextActivity
            playActivitySound(nextActivity, now: now)
        }
        let nextBusy = mascotBusyCount(runs: store.runs, now: now)
        if busyCount != nextBusy {
            busyCount = nextBusy
        }
        scheduleGraceRecheck(now: now)
        refreshCommandResult()
        updateWorkday(now: now)
        updateSleep(now: now)
        updateBoredom(now: now)
        maybeTalk(now: now)
        resumeMotionIfVisible()
        refreshBubble()
    }

    /// 돌아왔거나 오래 걸린 일이 끝났으면 서버가 만든 한 마디를 받아 말한다. 혼잣말·할 일 재촉은 하지 않는다(#1073).
    private func maybeTalk(now: Date) {
        let userIdleSeconds = CGEventSource.secondsSinceLastEventType(
            .combinedSessionState, eventType: CGEventType(rawValue: ~0)!
        )
        awaySince = mascotAwaySince(
            current: awaySince, lastCheckedAt: lastTalkCheckAt, userIdleSeconds: userIdleSeconds, now: now
        )
        lastTalkCheckAt = now
        guard panel.isVisible, !talkRequestActive, canShowTalk, !performing else {
            return
        }
        let dayPrefix = "talk:\(Self.dayString(now: now)):"
        let state = MascotTalkState(
            lastAttemptAt: lastTalkAttemptAt, userIdleSeconds: userIdleSeconds, awaySince: awaySince,
            finishedSinceLastTalk: longRunsFinished,
            talkedToday: reactionLedger.fired.keys.filter { $0.hasPrefix(dayPrefix) }.count
        )
        guard let trigger = mascotNextTalkTrigger(state: state, now: now, calendar: .current) else {
            return
        }
        lastTalkAttemptAt = now
        talkRequestActive = true
        let since = mascotTalkSince(awaySince: awaySince, reportedUntil: talkReportedUntil)
        let excludeRunIds = mascotRunIds
        let countAtRequest = longRunsFinished
        Task { [weak self] in
            guard let self else { return }
            let line = try? await self.client.postMascotChatter(
                trigger: trigger, since: since, until: now, excludeRunIds: excludeRunIds
            )
            self.talkRequestActive = false
            let shown = self.presentTalk(line)
            guard !mascotShouldRetryTalk(reason: line?.reason, transportFailed: line == nil, shown: shown) else {
                return
            }
            // 서버도 이 시각(until) 전에 끝난 일만 읽었다. 답을 기다리는 동안 끝난 일은 다음 알림의 몫이다.
            self.talkReportedUntil = now
            self.longRunsFinished = mascotUnreportedFinishedCount(
                currentCount: self.longRunsFinished, countAtRequest: countAtRequest
            )
            if trigger == .returning {
                self.awaySince = nil
            }
        }
    }

    private var canShowTalk: Bool {
        bubble == nil && !hasPriorityBubble
    }

    /// 받은 한 마디를 띄우고, 띄웠는지를 돌려준다. 하루 횟수는 실제로 띄운 것만 센다.
    private func presentTalk(_ line: MascotChatterLine?) -> Bool {
        guard canShowTalk, let line, let text = line.line, !text.isEmpty else {
            return false
        }
        showTransient(.chatter(
            sound: mascotQuip(.chatter, random: .random(in: 0..<1)).sound, line: text,
            suggestion: line.suggestion, asks: line.asks, showDashboard: line.hasEvents
        ), duration: 30)
        guard bubble == reactionBubble else {
            return false
        }
        play(.hop)
        let now = Date()
        if reactionLedger.fireDaily(
            prefix: "talk", max: mascotTalkDailyMax, chance: 1, random: 0, now: now, calendar: .current
        ) {
            saveReactionLedger(now: now)
        }
        conversationTurns = mascotAppendTurn(
            conversationTurns, MascotTurn(role: .usagi, text: text, at: now), now: now
        )
        if let chatterId = line.chatterId {
            // 기억 저장은 되물었을 때 쓰는 보조 정보라 실패해도 말풍선은 그대로 둔다.
            Task { try? await self.client.postMascotChatterShown(chatterId: chatterId) }
        }
        return true
    }

    func acceptChatter(_ suggestion: MascotChatterSuggestion) {
        closeChatter()
        beginWaitingForAnswer(text: suggestion.displayName)
        NotificationCenter.default.post(
            name: .idaeriMascotAcceptSuggestion, object: nil,
            userInfo: ["agentType": suggestion.agentType, "displayName": suggestion.displayName]
        )
        bindMascotCommandId()
        closeCommandInput()
    }

    func declineChatter(_ suggestion: MascotChatterSuggestion) {
        let now = Date()
        if reactionLedger.fireOnce("declined:\(suggestion.agentType):\(Self.dayString(now: now))", now: now) {
            saveReactionLedger(now: now)
        }
        closeChatter()
    }

    func closeChatter() {
        guard case .chatter = reactionBubble else {
            return
        }
        reactionBubble = nil
        reactionTimer?.invalidate()
        refreshBubble()
    }

    /// 보낸 지시가 store 에 올라간 id 를 잡아 둔다. 통지는 `AppRootView` 가 받아 기록을 만들므로
    /// 보낸 직후에 못 찾으면 다음 갱신에서 다시 찾는다.
    private func bindMascotCommandId() {
        guard mascotCommandId == nil, let lastMascotCommand else {
            return
        }
        mascotCommandId = store.pendingCommands.last(where: {
            $0.text == lastMascotCommand.text && $0.sentAt >= lastMascotCommand.sentAt
        })?.id
    }

    /// 직접 시킨 지시에 묶인 실행을 기억한다. 이어서 처리한 실행(부모가 직접 시킨 실행)도 같은 답장에 담긴다.
    private func rememberMascotRun(finished run: ConsoleRun? = nil) {
        bindMascotCommandId()
        let bound = store.pendingCommands.first(where: { $0.id == mascotCommandId })?.boundRunId
        let chained = run.flatMap { run in
            run.parentId.flatMap { $0 == bound || mascotRunIds.contains($0) ? run.id : nil }
        }
        for id in [bound, chained].compactMap({ $0 }) where !mascotRunIds.contains(id) {
            mascotRunIds = Array((mascotRunIds + [id]).suffix(20))
        }
    }

    /// 보낸 지시가 실패했는지를 그 지시 한 건의 기록(`pendingCommands`)에서 읽는다.
    ///
    /// 답장은 여기서 읽지 않는다 — worker 가 도는 지시는 `run.finished` 가 먼저 와 기록이 `.done`
    /// 이 되고, 뒤이은 `command.answered` 는 phase 를 바꾸지 않는다(`ConsoleStore.markCommand`).
    /// 게다가 `.done` 기록은 5초 정리 루프가 지운다. 그래서 답장은 이벤트로 받는다(`receive`).
    private func refreshCommandResult() {
        rememberMascotRun()
        refreshThinking()
        guard let mascotCommandId,
              let command = store.pendingCommands.first(where: { $0.id == mascotCommandId }),
              command.phase == .failed
        else {
            return
        }
        replyBubble = nil
        replyTimer?.invalidate()
        if !dismissedFailureIds.contains(command.id) {
            failedNoticeCommandId = command.id
        }
    }

    /// "생각 중" 을 언제 내릴지. 답(`command.answered`)이 오면 `showReply` 가 내린다. 여기서는 답 없이
    /// 끝나는 길을 막는다 — 실패, 실행이 끝났는데 답이 안 오는 경우(20초 유예), 너무 오래 걸리는 경우.
    private func refreshThinking() {
        guard thinking else {
            return
        }
        let now = Date()
        let command = mascotCommandId.flatMap { id in store.pendingCommands.first(where: { $0.id == id }) }
        if command?.phase == .failed {
            endThinking()
            return
        }
        if command?.phase == .done || (mascotCommandId != nil && command == nil) {
            let since = thinkingDoneSince ?? now
            thinkingDoneSince = since
            if now.timeIntervalSince(since) >= 20 {
                endThinking()
            }
            return
        }
        if let thinkingSince, now.timeIntervalSince(thinkingSince) >= mascotThinkingTimeoutSeconds {
            endThinking()
            showTransient(.reaction(mascotSay(mascotQuip(.slow, random: 0))), duration: 12)
        }
    }

    private func endThinking() {
        thinkingTimer?.invalidate()
        thinkingTimer = nil
        thinking = false
        thinkingSince = nil
        thinkingDoneSince = nil
    }

    /// 마스코트가 보낸 지시의 답장만 띄운다. 대화 기록이 아니라 지시 id 로 짝을 맞춰야 앞 지시의
    /// 늦은 답이 새 지시의 답으로 보이지 않는다.
    private func showReply(commandId: String, message: String) {
        bindMascotCommandId()
        let reply = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let mascotCommandId, commandId == mascotCommandId.uuidString, !reply.isEmpty else {
            return
        }
        endThinking()
        // 답이 왔는데 할 일 목록이 열려 있으면 답이 가려진다 — 답을 먼저 보인다.
        if statusOpen {
            statusOpen = false
            statusTimer?.invalidate()
        }
        let parts = mascotSplitReply(reply)
        let now = Date()
        let history = mascotLiveTurns(conversationTurns, now: now)
        conversationTurns = mascotAppendTurn(
            history, MascotTurn(role: .usagi, text: parts.body, at: now), now: now
        )
        replyBubble = .reply(
            sound: mascotQuip(.reply, random: .random(in: 0..<1)).sound,
            body: parts.body,
            signature: parts.signature,
            history: Array(history.suffix(4))
        )
        // 깡충 한 번으로는 눈길이 닿기 전에 끝난다. 두 번 뛰고, 답장은 [닫기]를 누를 때까지 남긴다 —
        // 30초 뒤 사라지면 자리를 비운 사이 온 답을 놓친다.
        play(.hop)
        flourish(.happy, seconds: mascotHappySeconds)
        // 직접 시킨 일의 답은 10분 제한 없이 소리를 낸다.
        lastDoneSoundAt = Date()
        // 쪽지 펴는 소리는 완료 소리가 끝난 뒤에. 앞 답장이 남긴 예약이 다음 완료음 중에 돌아도 끊지 않게 조용할 때만.
        let doneDuration = sounds.play(.done) ?? 0
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in self?.play(.hop) }
        DispatchQueue.main.asyncAfter(deadline: .now() + doneDuration + 0.2) { [weak self] in
            guard let self, self.isReading else { return }
            self.sounds.playIfQuiet(.reading)
        }
        replyTimer?.invalidate()
    }

    /// 브리핑보다 우선하는 말풍선이 지금 떠야 하는가 — `refreshBubble` 의 우선순위와 같은 조건.
    private var hasPriorityBubble: Bool {
        store.approvalNotice != nil
            || failedNoticeCommandId != nil
            || commandInputOpen
            || submittedApprovalId != nil
            || store.approvals.contains { !dismissedApprovalIds.contains($0.id) }
            || replyBubble != nil
            || thinking
            || statusOpen
    }

    private func refreshBubble() {
        // 승인·입력창·진행 목록 등 우선 말풍선은 모두 여기를 지난다 — 공연 중단도 여기서 한 번에.
        interruptPerformanceIfNeeded()
        // 승인 말풍선이 아닌 것을 그리는 동안에는 등장 시각을 지운다. 안내의 [확인]을 누르면 같은
        // 자리에 승인 말풍선이 다시 뜨는데, 옛 시각이 남아 있으면 지연 없이 바로 눌린다.
        if store.approvalNotice != nil || failedNoticeCommandId != nil || commandInputOpen
            || submittedApprovalId != nil
        {
            approvalShown = nil
        }
        if let notice = store.approvalNotice {
            setBubble(.notice(mascotSay(mascotQuip(.trouble, random: steadyRandom(notice)), notice)))
            return
        }
        if let failedNoticeCommandId,
           let failedCommand = store.pendingCommands.first(where: { $0.id == failedNoticeCommandId }) {
            let reason = failedCommand.reason?.trimmingCharacters(in: .whitespacesAndNewlines)
            let detail = reason.flatMap { $0.isEmpty ? nil : $0 } ?? "연결 확인"
            setBubble(.notice(mascotSay(
                mascotQuip(.trouble, random: steadyRandom(detail)), "지시를 못 보냈어 — \(detail)"
            )))
            return
        }
        if commandInputOpen {
            setBubble(.commandInput)
            return
        }
        // 사용자가 직접 연 목록이라 승인 말풍선보다 먼저 보인다. 승인 대기도 목록 맨 위에 있다.
        if statusOpen {
            setBubble(.status(
                header: statusHeader(),
                todos: mascotTodoRows(
                    todos: store.briefing?.todos ?? [], approvals: store.approvals, agents: store.agents,
                    retryingRunIds: store.retryingRunIds, now: Date()
                ),
                busyCount: busyCount,
                notice: store.runRetryNotice
            ))
            return
        }
        // 승인 통지를 보낸 뒤 스토어가 카드를 숨기기 전까지 같은 버튼을 다시 그리지 않는다.
        if submittedApprovalId != nil {
            setBubble(nil)
            return
        }
        let approvals = store.approvals.filter { !dismissedApprovalIds.contains($0.id) }
        if let approval = approvals.first {
            let now = Date()
            if approvalShown?.id != approval.id {
                approvalShown = (approval.id, now)
                sounds.play(.approval)
                play(.hop)
            }
            let shownAt = approvalShown?.at ?? now
            let armed = mascotApprovalArmed(shownAt: shownAt, now: now)
            if !armed {
                scheduleApprovalArm(at: shownAt.addingTimeInterval(mascotApprovalArmDelaySeconds))
            }
            setBubble(.approval(
                id: approval.id,
                headline: mascotSay(
                    mascotQuip(.approval, random: steadyRandom(approval.id)),
                    mascotApprovalHeadline(approval: approval, agents: store.agents)
                ),
                title: approval.title,
                more: approvals.count - 1,
                submitted: submittedApprovalId == approval.id,
                armed: armed
            ))
            return
        }
        approvalShown = nil
        if thinking, replyBubble == nil {
            setBubble(.thinking(thinkingLine))
            return
        }
        setBubble(replyBubble ?? briefingBubble ?? reactionBubble)
    }

    /// [승인]이 눌리기 시작하는 시각에 말풍선을 한 번 다시 그린다.
    private func scheduleApprovalArm(at date: Date) {
        approvalArmTimer?.invalidate()
        approvalArmTimer = Timer.scheduledTimer(
            withTimeInterval: max(0.01, date.timeIntervalSinceNow), repeats: false
        ) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refreshBubble() }
        }
    }

    private func scheduleGraceRecheck(now: Date) {
        graceTimer?.invalidate()
        guard let date = mascotGraceRecheck(runs: store.runs, now: now) else { return }
        graceTimer = Timer.scheduledTimer(withTimeInterval: max(0.01, date.timeIntervalSince(now)), repeats: false) {
            [weak self] _ in Task { @MainActor [weak self] in self?.refresh() }
        }
    }

    private func receive(_ event: ConsoleEvent) {
        if case let .commandAnswered(commandId, message) = event {
            showReply(commandId: commandId, message: message)
        }
        if case let .runFinished(run) = event {
            rememberMascotRun(finished: run)
            if mascotIsLongRun(run), !mascotRunIds.contains(run.id) {
                longRunsFinished += 1
            }
        }
        if case let .runFinished(run) = event, run.status == "SUCCEEDED" {
            celebrateCompletion()
        }
        queueRefresh()
    }

    private static func dayString(now: Date) -> String {
        let formatter = DateFormatter()
        formatter.calendar = .current
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: now)
    }

    private func saveReactionLedger(now: Date) {
        reactionLedger.prune(now: now)
        do {
            try FileManager.default.createDirectory(
                at: reactionFile.deletingLastPathComponent(), withIntermediateDirectories: true
            )
            try JSONEncoder().encode(reactionLedger).write(to: reactionFile, options: .atomic)
        } catch {
            NSLog("마스코트 반응 기록 저장 실패: %@", String(describing: error))
        }
    }

    private func showTransient(_ value: MascotBubble, duration: TimeInterval) {
        switch value {
        case .briefing:
            briefingBubble = value
            briefingTimer?.invalidate()
            briefingTimer = Timer.scheduledTimer(withTimeInterval: duration, repeats: false) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.briefingBubble = nil
                    self?.refreshBubble()
                }
            }
        case .reaction, .chatter:
            reactionBubble = value
            reactionTimer?.invalidate()
            reactionTimer = Timer.scheduledTimer(withTimeInterval: duration, repeats: false) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.reactionBubble = nil
                    self?.refreshBubble()
                }
            }
        case .notice, .commandInput, .status, .approval, .thinking, .reply:
            break
        }
        refreshBubble()
    }

    private func scheduleBlink() {
        blinkTimer?.invalidate()
        blinkTimer = Timer.scheduledTimer(withTimeInterval: Double.random(in: 3.5...6), repeats: false) {
            [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.mood == .idle || self.mood == .working {
                    self.blinking = true
                    self.blinkEndTimer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: false) {
                        [weak self] _ in
                        Task { @MainActor [weak self] in self?.blinking = false }
                    }
                }
                self.scheduleBlink()
            }
        }
    }
}

/// 화면이 재생할 짧은 몸짓.
struct MascotMotion: Equatable {
    enum Kind {
        /// 깡충 — 새 소식(승인·답장·브리핑·칭찬).
        case hop
        /// 부르르 — 실패·할 일 많음.
        case shake
        /// 말랑 눌림 — 클릭.
        case squish
        /// 좌우 둘러보기 — 평소 몸짓.
        case lookAround
        /// 몸 흔들기 — 평소 몸짓.
        case sway
    }

    let kind: Kind
    let id: Int
}
