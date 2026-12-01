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
    runner.expectEqual(MascotSoundEvent.allCases.count, 15, "요구된 소리 이벤트 15개(걷기·랩·우나 포함)")
}
