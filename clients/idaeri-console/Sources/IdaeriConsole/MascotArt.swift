import AppKit
import ConsoleCore
import SwiftUI

/// 사용자 그림은 공개 저장소에 두지 않고 앱 지원 폴더에서만 읽는다.
/// 포즈별 파일은 앱 실행 중 바꾸지 않는다는 계약이라 첫 접근 결과를 기억한다(없음도 기억한다).
private var mascotFrameCache: [MascotPose: [NSImage]] = [:]

/// 한 장(`<포즈>.png`)이 있으면 그것을, 없으면 `<포즈>_1.png`, `_2.png`… 를 이어지는 데까지 읽는다.
/// 여러 장이면 화면이 차례로 넘기며 움직이는 그림으로 보인다. 아무것도 없으면 빈 배열.
func mascotFrames(_ pose: MascotPose) -> [NSImage] {
    if let cached = mascotFrameCache[pose] {
        return cached
    }
    let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("IdaeriConsole/mascot", isDirectory: true)
    var frames: [NSImage] = []
    if let single = NSImage(contentsOf: folder.appendingPathComponent("\(pose.rawValue).png")) {
        frames = [single]
    } else {
        // 12장이면 초당 6장 기준 2초 — 반복 동작에 넉넉하다.
        for index in 1...12 {
            guard let frame = NSImage(contentsOf: folder.appendingPathComponent("\(pose.rawValue)_\(index).png")) else {
                break
            }
            frames.append(frame)
        }
    }
    mascotFrameCache[pose] = frames
    return frames
}

private var mascotPropCache: [String: NSImage?] = [:]

/// 포즈 밖의 소품 그림(돌 깎기 옆 보석 `gem_1`·`gem_2`). 포즈 그림과 같은 폴더·같은 계약(첫 결과를 기억).
func mascotPropImage(_ name: String) -> NSImage? {
    if let cached = mascotPropCache[name] {
        return cached
    }
    let url = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("IdaeriConsole/mascot/\(name).png")
    let image = NSImage(contentsOf: url)
    mascotPropCache[name] = image
    return image
}

/// 그릴 그림을 대체 사슬(`MascotPose.fallback`)을 따라 찾는다. 깜빡임 그림이 없으면 쉼이 아니라
/// 깜빡이기 전 자세(`blinkBase`)로 물러선다 — 작업 중에 깜빡이는 순간 쉼 그림이 섞이지 않게.
func mascotResolvedFrames(_ pose: MascotPose, blinkBase: MascotPose) -> (pose: MascotPose, frames: [NSImage]) {
    var current: MascotPose? = pose
    while let candidate = current {
        let frames = mascotFrames(candidate)
        if !frames.isEmpty {
            return (candidate, frames)
        }
        current = candidate == .blink ? blinkBase : candidate.fallback
    }
    return (pose, [])
}

/// 포즈별 넘김 속도(초당 장 수). 고민·작업은 차분히, 만세는 빠르게.
func mascotFramesPerSecond(_ pose: MascotPose) -> Double {
    switch pose {
    case .shout, .cheer, .angry, .landing, .poke:
        return 8
    case .walking:
        return 6
    case .eating, .petted:
        return 5
    case .sleeping:
        return 2
    case .una:
        // 엉덩이를 빠르게 씰룩인다 — 원본은 잔상이 겹칠 만큼 빠르다.
        return 4
    case .carve:
        // 이데이데 한 덩어리(4.64초)에 곡괭이질 여덟 번.
        return 8 / 4.64
    case .rap:
        // 한 박 0.41초 — 148화 춤 장면에서 잰 박자 간격(RESEARCH-usagi-korean.md §18-8).
        return 1 / 0.41
    case .happy:
        // 춤 4장 — 초당 6장이면 한 바퀴 0.67초, 2초 동안 세 바퀴.
        return 6
    case .working, .dangle, .planning, .reviewing, .evaluating, .counting, .writing, .fixing:
        return 6
    case .thinking, .reading, .hover:
        return 4
    case .idle, .blink, .approval, .failed:
        return 3
    }
}

/// 교체할 그림이 없을 때도 승인과 실패를 구별할 수 있도록 간단한 토끼와 배지를 그린다.
struct MascotPlaceholder: View {
    let mood: MascotMood
    let blinking: Bool

    private var badge: String? {
        switch mood {
        case .idle: return nil
        case .working: return "⋯"
        case .awaitingApproval: return "!"
        case .failed: return "×"
        }
    }

    var body: some View {
        ZStack {
            Ellipse().fill(Color(red: 0.97, green: 0.89, blue: 0.73))
                .frame(width: 20, height: 52).rotationEffect(.degrees(-12)).offset(x: -15, y: -26)
            Ellipse().fill(Color(red: 0.97, green: 0.89, blue: 0.73))
                .frame(width: 20, height: 52).rotationEffect(.degrees(12)).offset(x: 15, y: -26)
            Ellipse().fill(Color(red: 0.99, green: 0.94, blue: 0.83))
                .frame(width: 72, height: 66).offset(y: 12)
            HStack(spacing: 22) {
                Capsule().fill(Color.brown).frame(width: 5, height: blinking ? 2 : 7)
                Capsule().fill(Color.brown).frame(width: 5, height: blinking ? 2 : 7)
            }.offset(y: 7)
            HStack(spacing: 42) {
                Circle().fill(Color.pink.opacity(0.65)).frame(width: 9, height: 9)
                Circle().fill(Color.pink.opacity(0.65)).frame(width: 9, height: 9)
            }.offset(y: 18)
            if let badge {
                Text(badge)
                    .font(.system(size: 18, weight: .bold))
                    .foregroundColor(.white)
                    .frame(width: 28, height: 28)
                    .background(mood == .failed ? Color.red : Color.orange, in: Circle())
                    .offset(x: 35, y: -30)
            }
        }
        .frame(width: MascotPanel.characterSide, height: MascotPanel.characterSide)
    }
}

/// 랩 춤 한 박. 그림 생성기는 뛰거나 기운 자세를 그리면 몸 형태가 흐트러져, 그림은 네 장
/// (1 입 벌림, 2 입 닫음, 3 팔 벌림, 4 뒷모습)만 두고 앉기·점프·기울기·엉덩이 흔들기는 여기서 준다.
struct MascotDanceStep: Equatable {
    var frame: Int
    var angle: Double = 0
    var lift: CGFloat = 0
    var squash: CGFloat = 1
}

/// 원작 극장판 랩 장면의 순서: 앉았다가 팔 벌려 뛰고, 착지해 좌우로 까딱이며 「야하」, 뒤돌아 엉덩이 흔들기.
let mascotRapChoreography: [MascotDanceStep] = [
    MascotDanceStep(frame: 1, squash: 0.86),
    MascotDanceStep(frame: 2, lift: -26),
    MascotDanceStep(frame: 0, squash: 0.92),
    MascotDanceStep(frame: 0, angle: -10, lift: -5),
    MascotDanceStep(frame: 1, angle: 10),
    MascotDanceStep(frame: 0, angle: -10, lift: -5),
    MascotDanceStep(frame: 3, angle: 9),
    MascotDanceStep(frame: 3, angle: -9),
]

/// 돌 깎기(293화 이데이데): 1 들어 올림, 2 내리치기. 내리칠 때 오른쪽으로 몸을 싣는다.
let mascotCarveChoreography: [MascotDanceStep] = [
    MascotDanceStep(frame: 0, angle: -3, lift: -3),
    MascotDanceStep(frame: 1, angle: 8, squash: 0.95),
]

/// 노란 옷 엉덩이춤(148화 파자마 파티 「우나나나 우나」): 1 엉덩이 빼며 꼬리 휙(입 벌림), 2 똑바로.
let mascotUnaChoreography: [MascotDanceStep] = [
    MascotDanceStep(frame: 0, angle: -7, lift: -2),
    MascotDanceStep(frame: 1, angle: 2),
    MascotDanceStep(frame: 0, angle: -7, lift: -2),
    MascotDanceStep(frame: 1, angle: 5, squash: 0.95),
]

/// `beat` 번째 박의 동작. 춤 포즈가 아니면 그림만 차례로 넘긴다. 그림이 네 장보다 적으면 있는 것으로 돌려 쓴다.
func mascotDanceStep(_ pose: MascotPose, beat: Int, frameCount: Int) -> MascotDanceStep {
    let table = switch pose {
    case .rap: mascotRapChoreography
    case .carve: mascotCarveChoreography
    case .una: mascotUnaChoreography
    default: [MascotDanceStep]()
    }
    guard !table.isEmpty, frameCount > 0 else { return MascotDanceStep(frame: beat % max(frameCount, 1)) }
    var step = table[beat % table.count]
    step.frame %= frameCount
    return step
}
