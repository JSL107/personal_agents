import Foundation

public enum WorkdayConfigurationError: Error, Equatable {
    case missingFile
    case invalidFormat
}

public struct WorkdayConfiguration: Decodable, Equatable, Sendable {
    public let startMinutes: Int
    public let endMinutes: Int
    public let lunchStartMinutes: Int
    public let lunchEndMinutes: Int
    public let dailyWage: Int
    public let weekdays: [Int]

    private enum CodingKeys: String, CodingKey {
        case start, end, lunchStart, lunchEnd, dailyWage, annualSalary, weekdays
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let start = try values.decode(String.self, forKey: .start)
        let end = try values.decode(String.self, forKey: .end)
        let lunchStart = try values.decode(String.self, forKey: .lunchStart)
        let lunchEnd = try values.decode(String.self, forKey: .lunchEnd)
        // 일급을 모르는 사람이 많아 연봉도 받는다. 둘 다 있으면 일급이 우선이다.
        let annualSalary = try values.decodeIfPresent(Int.self, forKey: .annualSalary)
        guard let dailyWage = try values.decodeIfPresent(Int.self, forKey: .dailyWage)
            ?? annualSalary.map(workdayDailyWage(annualSalary:)) else {
            throw WorkdayConfigurationError.invalidFormat
        }
        let weekdays = try values.decode([Int].self, forKey: .weekdays)
        guard let startMinutes = Self.parseTime(start),
              let endMinutes = Self.parseTime(end),
              let lunchStartMinutes = Self.parseTime(lunchStart),
              let lunchEndMinutes = Self.parseTime(lunchEnd),
              startMinutes < endMinutes,
              lunchStartMinutes >= startMinutes,
              lunchEndMinutes <= endMinutes,
              lunchStartMinutes <= lunchEndMinutes,
              endMinutes - startMinutes > lunchEndMinutes - lunchStartMinutes,
              dailyWage >= 0,
              !weekdays.isEmpty,
              weekdays.allSatisfy({ (1...7).contains($0) }),
              Set(weekdays).count == weekdays.count else {
            throw WorkdayConfigurationError.invalidFormat
        }
        self.startMinutes = startMinutes
        self.endMinutes = endMinutes
        self.lunchStartMinutes = lunchStartMinutes
        self.lunchEndMinutes = lunchEndMinutes
        self.dailyWage = dailyWage
        self.weekdays = weekdays
    }

    private static func parseTime(_ text: String) -> Int? {
        let parts = text.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].count == 2, parts[1].count == 2,
              let hour = Int(parts[0]), let minute = Int(parts[1]),
              (0...23).contains(hour), (0...59).contains(minute) else {
            return nil
        }
        return hour * 60 + minute
    }
}

/// 연봉 → 일급. 1년을 52주 × 주 5일 = 260일로 본다(공휴일은 빼지 않는다).
public func workdayDailyWage(annualSalary: Int) -> Int {
    Int((Double(annualSalary) / 260).rounded())
}

/// 설정 파일이 없을 때 만들어 주는 기본값. 연봉만 채우면 바로 쓸 수 있다.
public let workdayTemplateJSON = """
{
  "start": "09:00",
  "end": "18:00",
  "lunchStart": "12:00",
  "lunchEnd": "13:00",
  "annualSalary": 0,
  "weekdays": [1, 2, 3, 4, 5]
}

"""

public struct WorkdayStatus: Equatable, Sendable {
    public let isWorkday: Bool
    public let isWorking: Bool
    public let isBeforeWork: Bool
    public let isAfterWork: Bool
    public let minutesUntilEnd: Int?
    public let earnedWage: Int
}

/// 파일 읽기는 호출자가 맡고, nil 은 파일 부재로 구분한다.
public func decodeWorkdayConfiguration(_ data: Data?) throws -> WorkdayConfiguration {
    guard let data else {
        throw WorkdayConfigurationError.missingFile
    }
    do {
        return try JSONDecoder().decode(WorkdayConfiguration.self, from: data)
    } catch {
        throw WorkdayConfigurationError.invalidFormat
    }
}

/// 평일 번호는 JSON 의 ISO 기준(월=1, 일=7)으로 해석한다.
public func workdayStatus(
    now: Date, calendar: Calendar, configuration: WorkdayConfiguration
) -> WorkdayStatus {
    let calendarWeekday = calendar.component(.weekday, from: now)
    let isoWeekday = calendarWeekday == 1 ? 7 : calendarWeekday - 1
    guard configuration.weekdays.contains(isoWeekday) else {
        return WorkdayStatus(
            isWorkday: false, isWorking: false, isBeforeWork: false, isAfterWork: false,
            minutesUntilEnd: nil, earnedWage: 0
        )
    }

    let parts = calendar.dateComponents([.hour, .minute], from: now)
    let nowMinutes = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    let isBeforeWork = nowMinutes < configuration.startMinutes
    let isAfterWork = nowMinutes >= configuration.endMinutes
    let atLunch = nowMinutes >= configuration.lunchStartMinutes
        && nowMinutes < configuration.lunchEndMinutes
    let isWorking = !isBeforeWork && !isAfterWork && !atLunch
    let totalMinutes = configuration.endMinutes - configuration.startMinutes
        - (configuration.lunchEndMinutes - configuration.lunchStartMinutes)
    let elapsedBeforeLunch = max(0, min(nowMinutes, configuration.lunchStartMinutes)
        - configuration.startMinutes)
    let elapsedAfterLunch = max(0, min(nowMinutes, configuration.endMinutes)
        - configuration.lunchEndMinutes)
    let elapsedMinutes = elapsedBeforeLunch + elapsedAfterLunch
    let wagePerMinute = configuration.dailyWage / totalMinutes
    let wageRemainder = configuration.dailyWage % totalMinutes
    let earnedWage = wagePerMinute * elapsedMinutes
        + (wageRemainder * elapsedMinutes + totalMinutes / 2) / totalMinutes

    return WorkdayStatus(
        isWorkday: true, isWorking: isWorking, isBeforeWork: isBeforeWork,
        isAfterWork: isAfterWork,
        minutesUntilEnd: max(0, configuration.endMinutes - nowMinutes), earnedWage: earnedWage
    )
}

public func workdayLabel(_ status: WorkdayStatus) -> String {
    guard status.isWorkday else {
        return "오늘은 쉬는 날"
    }
    let formatter = NumberFormatter()
    formatter.numberStyle = .decimal
    formatter.locale = Locale(identifier: "ko_KR")
    let amount = formatter.string(from: NSNumber(value: status.earnedWage)) ?? "\(status.earnedWage)"
    if status.isAfterWork {
        return "오늘은 끝! · 오늘 \(amount)원"
    }
    if status.isBeforeWork {
        return "출근 전 · 오늘 \(amount)원"
    }
    let minutes = status.minutesUntilEnd ?? 0
    return "퇴근까지 \(minutes / 60)시간 \(minutes % 60)분 · 오늘 \(amount)원"
}
