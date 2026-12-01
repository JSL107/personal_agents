import CoreGraphics

/// 랩 춤 한 박. 그림 생성기는 뛰거나 기운 자세를 그리면 몸 형태가 흐트러져, 그림은 네 장
/// (1 입 벌림, 2 입 닫음, 3 팔 벌림, 4 뒷모습)만 두고 앉기·점프·기울기·엉덩이 흔들기는 여기서 준다.
public struct MascotDanceStep: Equatable, Sendable {
    public var frame: Int
    public var angle: Double = 0
    public var lift: CGFloat = 0
    public var squash: CGFloat = 1
    /// 소품이 반응하는 박(돌 깎기 보석 파편, 우나나나 팔 잔상). 그림 번호로 판단하면 그림이 한 장일 때
    /// 모든 박이 0번이 되어 매 박 반응한다 — 박 순서에 붙여 둔다.
    public var accent = false

    public init(frame: Int, angle: Double = 0, lift: CGFloat = 0, squash: CGFloat = 1, accent: Bool = false) {
        self.frame = frame
        self.angle = angle
        self.lift = lift
        self.squash = squash
        self.accent = accent
    }
}

/// 원작 극장판 랩 장면의 순서: 앉았다가 팔 벌려 뛰고, 착지해 좌우로 까딱이며 「야하」, 뒤돌아 엉덩이 흔들기.
public let mascotRapChoreography: [MascotDanceStep] = [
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
public let mascotCarveChoreography: [MascotDanceStep] = [
    MascotDanceStep(frame: 0, angle: -3, lift: -3),
    MascotDanceStep(frame: 1, angle: 8, squash: 0.95, accent: true),
]

/// 노란 옷 엉덩이춤(148화 파자마 파티 「우나나나 우나」): 1 엉덩이 빼며 꼬리 휙(입 벌림), 2 똑바로.
public let mascotUnaChoreography: [MascotDanceStep] = [
    MascotDanceStep(frame: 0, angle: -7, lift: -2, accent: true),
    MascotDanceStep(frame: 1, angle: 2),
    MascotDanceStep(frame: 0, angle: -7, lift: -2, accent: true),
    MascotDanceStep(frame: 1, angle: 5, squash: 0.95),
]

/// `beat` 번째 박의 동작. 춤 포즈가 아니면 그림만 차례로 넘긴다. 그림이 네 장보다 적으면 있는 것으로 돌려 쓴다.
public func mascotDanceStep(_ pose: MascotPose, beat: Int, frameCount: Int) -> MascotDanceStep {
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
