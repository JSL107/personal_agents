import Foundation

@testable import ConsoleCore

func runMascotInteractionTests(_ runner: TestRunner) {
    runner.suite("Mascot interaction")
    let now = Date(timeIntervalSince1970: 1_000)
    let three = [0, 10, 0, 10, 0].enumerated().map { index, x in
        MascotPetSample(at: now.addingTimeInterval(Double(index) * 0.2 - 1), x: CGFloat(x))
    }
    let four = three + [MascotPetSample(at: now, x: 10)]
    runner.expectEqual(mascotWasPetted(samples: three, now: now), false, "방향 전환 3회는 쓰다듬기가 아니다")
    runner.expectEqual(mascotWasPetted(samples: four, now: now), true, "방향 전환 4회는 쓰다듬기다")
    let old = four.map { MascotPetSample(at: $0.at.addingTimeInterval(-2), x: $0.x) }
    runner.expectEqual(mascotWasPetted(samples: old, now: now), false, "1.5초를 넘은 움직임은 제외한다")

    let fourClicks = (0..<4).map { now.addingTimeInterval(Double($0) * 0.3 - 1.2) }
    runner.expectEqual(mascotWasRapidClicked(clicks: fourClicks, now: now), false, "클릭 4회는 연타가 아니다")
    runner.expectEqual(mascotWasRapidClicked(clicks: fourClicks + [now], now: now), true, "2초 안에 5회는 연타다")
    runner.expectEqual(mascotWasRapidClicked(clicks: fourClicks + [now.addingTimeInterval(-3)], now: now), false,
                       "2초 밖의 클릭은 제외한다")

    let drag = [
        MascotDragSample(at: now.addingTimeInterval(-0.1), position: CGPoint(x: 0, y: 100)),
        MascotDragSample(at: now, position: CGPoint(x: 130, y: 100)),
    ]
    let measuredVelocity = mascotDragVelocity(samples: drag, now: now)?.dx ?? 0
    runner.expect(abs(measuredVelocity - 1_300) < 0.01, "드래그 속도를 시간과 거리로 계산한다")
    runner.expectEqual(mascotDragVelocity(samples: drag, now: now.addingTimeInterval(0.5)), nil,
                       "빠르게 끌다 멈춘 채 놓으면 속도가 없다")
    runner.expectEqual(mascotShouldThrow(velocity: CGVector(dx: 1_300, dy: 0)), true,
                       "임계 속도를 넘으면 던진다")
    runner.expectEqual(mascotShouldThrow(velocity: CGVector(dx: 1_100, dy: 0)), false,
                       "임계 속도보다 느리면 던지지 않는다")

    let frame = CGRect(x: 0, y: 0, width: 300, height: 300)
    let size = CGSize(width: 100, height: 100)
    let origin = CGPoint(x: 190, y: 80)
    let velocity = CGVector(dx: 1_300, dy: 500)
    let bounced = mascotThrowPosition(origin: origin, velocity: velocity, elapsed: 0.2,
                                     duration: 0.8, visibleFrame: frame, panelSize: size)
    runner.expect(bounced.x < 200 && bounced.x >= 0, "화면 가장자리에서 튕긴다")
    runner.expect(bounced.y >= 0 && bounced.y <= 200, "패널이 화면 밖으로 나가지 않는다")
    let landed = mascotThrowPosition(origin: origin, velocity: velocity, elapsed: 0.8,
                                    duration: 0.8, visibleFrame: frame, panelSize: size)
    runner.expectEqual(landed.y, 0, "애니메이션 끝에 화면 아래쪽에 착지한다")

    runner.expectEqual(mascotShouldSleep(lastActivity: now.addingTimeInterval(-600), now: now,
                                         mood: .idle, hovering: false), true, "10분 무활동이면 잠든다")
    runner.expectEqual(mascotShouldSleep(lastActivity: now.addingTimeInterval(-600), now: now,
                                         mood: .awaitingApproval, hovering: false), false,
                       "승인 대기 중에는 잠들지 않는다")
    runner.expectEqual(mascotShouldSleep(lastActivity: now.addingTimeInterval(-600), now: now,
                                         mood: .failed, hovering: false), false, "실패 중에는 잠들지 않는다")
    runner.expectEqual(mascotShouldSleep(lastActivity: now.addingTimeInterval(-600), now: now,
                                         mood: .idle, hovering: true), false, "마우스가 올라와 있으면 잠들지 않는다")
    for pose in [MascotPose.shout, .cheer, .eating, .sleeping, .walking, .petted, .angry, .stick, .landing, .rap, .carve, .una] {
        var next: MascotPose? = pose
        var steps = 0
        while let current = next, current != .idle, steps < 5 {
            next = current.fallback
            steps += 1
        }
        runner.expectEqual(next, .idle, "새 포즈 대체 사슬은 idle 에 닿는다")
    }
    runner.expectEqual(mascotPose(MascotPoseContext(mood: .awaitingApproval, walking: true)), .approval,
                       "승인 대기는 걷기보다 우선")

    let quiet = now.addingTimeInterval(-1_900)
    runner.expectEqual(mascotShouldPerform(lastInteraction: quiet, lastPerformance: nil, userIdleSeconds: 5,
                                           mood: .idle, now: now), true, "30분 넘게 안 만졌고 사람은 컴퓨터를 쓰면 논다")
    runner.expectEqual(mascotShouldPerform(lastInteraction: now.addingTimeInterval(-600), lastPerformance: nil,
                                           userIdleSeconds: 5, mood: .idle, now: now), false, "최근에 만졌으면 놀지 않는다")
    runner.expectEqual(mascotShouldPerform(lastInteraction: quiet, lastPerformance: nil, userIdleSeconds: 120,
                                           mood: .idle, now: now), false, "사람이 자리를 비웠으면 놀지 않는다(졸기 몫)")
    runner.expectEqual(mascotShouldPerform(lastInteraction: quiet, lastPerformance: now.addingTimeInterval(-1_200),
                                           userIdleSeconds: 5, mood: .idle, now: now), false, "한 시간에 한 번만 논다")
    runner.expectEqual(mascotShouldPerform(lastInteraction: quiet, lastPerformance: nil, userIdleSeconds: 5,
                                           mood: .working, now: now), false, "일하는 중엔 놀지 않는다")

    // 춤 안무: 그림 장수와 무관하게 소품이 반응하는 박이 같아야 한다.
    let unaTwo = (0..<4).map { mascotDanceStep(.una, beat: $0, frameCount: 2) }
    runner.expectEqual(unaTwo.map(\.frame), [0, 1, 0, 1], "우나나나 춤은 두 그림을 번갈아 쓴다")
    runner.expectEqual(unaTwo.map(\.accent), [true, false, true, false], "팔 잔상은 「우나」 박에만")
    let unaOne = (0..<4).map { mascotDanceStep(.una, beat: $0, frameCount: 1) }
    runner.expectEqual(unaOne.map(\.frame), [0, 0, 0, 0], "그림이 한 장이면 그 장만 쓴다")
    runner.expectEqual(unaOne.map(\.accent), [true, false, true, false], "그림이 한 장이어도 팔 잔상은 박 순서대로")
    runner.expectEqual((0..<2).map { mascotDanceStep(.carve, beat: $0, frameCount: 1).accent }, [false, true],
                       "돌 깎기 파편은 내리치는 박에만(그림 한 장이어도)")
    runner.expectEqual(mascotDanceStep(.rap, beat: 8, frameCount: 4), mascotDanceStep(.rap, beat: 0, frameCount: 4),
                       "랩 안무는 8박마다 되풀이")
    runner.expectEqual(mascotDanceStep(.happy, beat: 5, frameCount: 4), MascotDanceStep(frame: 1),
                       "춤이 아닌 포즈는 그림만 차례로")
}
