import Foundation

public enum MascotSoundEvent: String, CaseIterable, Sendable {
    case done
    case shout
    case cheer
    case petted
    case angry
    case landing
    case eating
    case approval
    case failed
    case offWork
    case walking
    /// 심심할 때 짧은 랩. `rapLong` 은 직접 「랩 해줘!」를 눌렀을 때의 전곡, `ideide` 는 노동요.
    case rap
    case rapLong
    case ideide
    /// 노란 옷 엉덩이춤의 「우나나나 우나」.
    case una
}

private let mascotSoundExtensions: Set<String> = ["m4a", "mp3", "wav", "aiff"]

/// 이벤트 이름 그대로인 파일과 양의 정수 접미사 변형만 채택한다.
public func mascotSoundFileNames(event: MascotSoundEvent, availableNames: [String]) -> [String] {
    availableNames.filter { name in
        let url = URL(fileURLWithPath: name)
        guard mascotSoundExtensions.contains(url.pathExtension.lowercased()) else {
            return false
        }
        let stem = url.deletingPathExtension().lastPathComponent
        if stem == event.rawValue {
            return true
        }
        let prefix = event.rawValue + "_"
        guard stem.hasPrefix(prefix) else {
            return false
        }
        let suffix = stem.dropFirst(prefix.count)
        guard let variant = Int(suffix), variant > 0 else {
            return false
        }
        return String(variant) == suffix
    }.sorted()
}
