import CoreGraphics
import Foundation

public struct MascotPetSample: Sendable {
    public let at: Date
    public let x: CGFloat

    public init(at: Date, x: CGFloat) {
        self.at = at
        self.x = x
    }
}

public struct MascotDragSample: Sendable {
    public let at: Date
    public let position: CGPoint

    public init(at: Date, position: CGPoint) {
        self.at = at
        self.position = position
    }
}

public func mascotWasPetted(samples: [MascotPetSample], now: Date) -> Bool {
    let recent = samples.filter { now.timeIntervalSince($0.at) >= 0 && now.timeIntervalSince($0.at) <= 1.5 }
        .sorted { $0.at < $1.at }
    guard recent.count >= 2 else { return false }
    var previousDirection = 0
    var reversals = 0
    for index in 1..<recent.count {
        let delta = recent[index].x - recent[index - 1].x
        guard abs(delta) >= 3 else { continue }
        let direction = delta > 0 ? 1 : -1
        if previousDirection != 0 && direction != previousDirection {
            reversals += 1
        }
        previousDirection = direction
    }
    return reversals >= 4
}

public func mascotWasRapidClicked(clicks: [Date], now: Date) -> Bool {
    let count = clicks.filter { now.timeIntervalSince($0) >= 0 && now.timeIntervalSince($0) <= 2 }.count
    return count >= 5
}

/// 놓는 순간(`now`) 기준 0.15초 안의 움직임만 본다. 끌기 이벤트는 움직일 때만 오므로, 빠르게 끌다
/// 멈춘 채 놓으면 멈추기 전 샘플만 남아 있다 — 그걸로 재면 놓을 때 정지해 있어도 던져진다.
public func mascotDragVelocity(samples: [MascotDragSample], now: Date) -> CGVector? {
    let recent = samples.filter { now.timeIntervalSince($0.at) <= 0.15 }
    guard let last = recent.last else { return nil }
    guard let first = recent.reversed().first(where: { last.at.timeIntervalSince($0.at) >= 0.05 }) else {
        return nil
    }
    let interval = last.at.timeIntervalSince(first.at)
    guard interval > 0 else { return nil }
    return CGVector(
        dx: (last.position.x - first.position.x) / CGFloat(interval),
        dy: (last.position.y - first.position.y) / CGFloat(interval)
    )
}

public func mascotShouldThrow(velocity: CGVector, threshold: CGFloat = 1_200) -> Bool {
    hypot(velocity.dx, velocity.dy) >= threshold
}

/// Panel origin is constrained to the screen's visible frame at every sampled instant.
public func mascotThrowPosition(
    origin: CGPoint, velocity: CGVector, elapsed: TimeInterval, duration: TimeInterval,
    visibleFrame: CGRect, panelSize: CGSize
) -> CGPoint {
    let safeDuration = max(duration, 0.001)
    let time = min(max(elapsed, 0), safeDuration)
    let minX = visibleFrame.minX
    let maxX = max(minX, visibleFrame.maxX - panelSize.width)
    let floorY = visibleFrame.minY
    let maxY = max(floorY, visibleFrame.maxY - panelSize.height)
    let startX = min(max(origin.x, minX), maxX)
    let startY = min(max(origin.y, floorY), maxY)

    let width = maxX - minX
    var x = startX
    if width > 0 {
        let distance = startX - minX + velocity.dx * CGFloat(time)
        let period = width * 2
        let phase = ((distance.truncatingRemainder(dividingBy: period) + period)
            .truncatingRemainder(dividingBy: period))
        x = minX + (phase <= width ? phase : period - phase)
    }

    let durationValue = CGFloat(safeDuration)
    let timeValue = CGFloat(time)
    let fall = (startY + velocity.dy * durationValue - floorY) / (durationValue * durationValue)
    let rawY = startY + velocity.dy * timeValue - fall * timeValue * timeValue
    let y = time >= safeDuration ? floorY : min(max(rawY, floorY), maxY)
    return CGPoint(x: x, y: y)
}

public func mascotShouldSleep(lastActivity: Date, now: Date, mood: MascotMood, hovering: Bool) -> Bool {
    guard mood == .idle, !hovering else { return false }
    return now.timeIntervalSince(lastActivity) >= 600
}

/// 혼자 심심해서 노는가 — 사람은 컴퓨터를 쓰고 있는데(무입력 1분 미만) 우사기는 30분 넘게 아무도
/// 안 만졌고, 마지막으로 논 지 1시간이 지났을 때. 졸기(10분 무입력)와 겹치지 않는다.
public func mascotShouldPerform(
    lastInteraction: Date, lastPerformance: Date?, userIdleSeconds: TimeInterval, mood: MascotMood, now: Date
) -> Bool {
    guard mood == .idle, userIdleSeconds < 60 else { return false }
    guard now.timeIntervalSince(lastInteraction) >= 1_800 else { return false }
    return lastPerformance.map { now.timeIntervalSince($0) >= 3_600 } ?? true
}
