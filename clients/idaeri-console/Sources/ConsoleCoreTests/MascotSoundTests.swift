import ConsoleCore

func runMascotSoundTests(_ runner: TestRunner) {
    runner.suite("MascotSound")
    let files = [
        "done.m4a", "done_1.mp3", "done_2.wav", "done_3.aiff", "done_0.wav",
        "done_01.wav", "done_extra.wav", "done_4.txt", "done2.mp3", "shout.wav",
    ]
    runner.expectEqual(
        mascotSoundFileNames(event: .done, availableNames: files),
        ["done.m4a", "done_1.mp3", "done_2.wav", "done_3.aiff"],
        "기본 파일과 번호 변형만 해석한다"
    )
    runner.expectEqual(mascotSoundFileNames(event: .angry, availableNames: files), [], "파일이 없으면 빈 결과")
    runner.expectEqual(MascotSoundEvent.allCases.count, 27, "소리 이벤트 27개(손길·상태 전환·하는 일 12개 포함)")
    let activityPairs: [(MascotPose, MascotSoundEvent)] = [
        (.planning, .planning), (.reviewing, .reviewing), (.evaluating, .evaluating),
        (.counting, .counting), (.writing, .writing), (.fixing, .fixing),
    ]
    for (pose, event) in activityPairs {
        runner.expectEqual(mascotActivitySound(pose), event, "\(pose) 그림에는 \(event) 소리")
    }
    runner.expectEqual(mascotActivitySound(.idle), nil, "소품 그림이 아니면 소리 없음")
    runner.expectEqual(mascotActivitySound(.working), nil, "부서를 모르는 작업 자세는 소리 없음")
}
