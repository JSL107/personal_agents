import AVFoundation
import ConsoleCore
import Foundation

@MainActor
final class MascotSoundPlayer {
    static let shared = MascotSoundPlayer()
    static let enabledKey = "mascotSoundEnabled"

    var isEnabled: Bool {
        get { UserDefaults.standard.object(forKey: Self.enabledKey) as? Bool ?? true }
        set {
            UserDefaults.standard.set(newValue, forKey: Self.enabledKey)
            if !newValue {
                stop()
            }
        }
    }

    private var fileCache: [MascotSoundEvent: [URL]] = [:]
    private var lastPlayedAt: [MascotSoundEvent: Date] = [:]
    private var player: AVAudioPlayer?
    private var playingEvent: MascotSoundEvent?

    /// 재생을 시작하면 그 소리의 길이를 돌려준다. 춤처럼 소리 길이만큼 이어지는 동작이 쓴다.
    /// `loops` 면 `stop` 할 때까지 반복한다 — 소리보다 길게 이어지는 걷기가 쓴다.
    @discardableResult
    func play(_ event: MascotSoundEvent, loops: Bool = false, now: Date = Date()) -> TimeInterval? {
        guard isEnabled else {
            return nil
        }
        if let previous = lastPlayedAt[event], now.timeIntervalSince(previous) < 3 {
            return nil
        }
        let files = soundFiles(for: event)
        guard let file = files.randomElement(), let next = try? AVAudioPlayer(contentsOf: file) else {
            return nil
        }
        player?.stop()
        player = next
        next.numberOfLoops = loops ? -1 : 0
        guard next.play() else {
            player = nil
            playingEvent = nil
            return nil
        }
        playingEvent = event
        lastPlayedAt[event] = now
        return next.duration
    }

    /// 다른 소리가 나는 중이면 건너뛴다. 재생기는 한 번에 한 소리라, 손길·하는 일 같은 곁소리가
    /// 실패음·완료음·공연 노래·걷는 발소리를 끊지 않게 한다.
    @discardableResult
    func playIfQuiet(_ event: MascotSoundEvent, now: Date = Date()) -> TimeInterval? {
        guard player?.isPlaying != true else {
            return nil
        }
        return play(event, now: now)
    }

    func stop() {
        player?.stop()
        player = nil
        playingEvent = nil
    }

    /// 그 소리가 아직 나는 중일 때만 끊는다. 걸음을 멈추며 막 시작한 완료·실패 소리까지 끊지 않게.
    func stop(_ event: MascotSoundEvent) {
        guard playingEvent == event else {
            return
        }
        stop()
    }

    private func soundFiles(for event: MascotSoundEvent) -> [URL] {
        if let cached = fileCache[event] {
            return cached
        }
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("IdaeriConsole/mascot/sounds", isDirectory: true)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        let files = mascotSoundFileNames(event: event, availableNames: names)
            .map { folder.appendingPathComponent($0) }
        fileCache[event] = files
        return files
    }
}
