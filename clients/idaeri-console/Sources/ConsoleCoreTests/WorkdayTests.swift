import Foundation

@testable import ConsoleCore

func runWorkdayTests(_ t: TestRunner) {
    t.suite("Workday")
    let valid = """
    {"start":"09:00","end":"18:00","lunchStart":"12:00","lunchEnd":"13:00","dailyWage":100000,"weekdays":[1,2,3,4,5]}
    """
    let configuration: WorkdayConfiguration
    do {
        configuration = try decodeWorkdayConfiguration(Data(valid.utf8))
    } catch {
        t.fail("유효한 workday.json 디코드: \(error)")
        return
    }
    t.expectEqual(configuration.startMinutes, 540, "09:00 디코드")
    t.expectEqual(configuration.endMinutes, 1080, "18:00 디코드")
    t.expectEqual(configuration.weekdays, [1, 2, 3, 4, 5], "ISO 요일 디코드")
    let annual = valid.replacingOccurrences(of: "\"dailyWage\":100000", with: "\"annualSalary\":50000000")
    t.expectEqual((try? decodeWorkdayConfiguration(Data(annual.utf8)))?.dailyWage, 192_308, "연봉은 260일로 나눠 일급으로 쓴다")
    let both = valid.replacingOccurrences(of: "\"dailyWage\":100000", with: "\"dailyWage\":100000,\"annualSalary\":50000000")
    t.expectEqual((try? decodeWorkdayConfiguration(Data(both.utf8)))?.dailyWage, 100_000, "둘 다 있으면 일급이 우선")
    t.expectEqual((try? decodeWorkdayConfiguration(Data(workdayTemplateJSON.utf8)))?.dailyWage, 0, "기본값 파일은 그대로 읽힌다")

    do {
        _ = try decodeWorkdayConfiguration(nil)
        t.fail("파일 부재를 별도 오류로 구분")
    } catch let error as WorkdayConfigurationError {
        t.expectEqual(error, .missingFile, "파일 부재 오류")
    } catch {
        t.fail("파일 부재의 잘못된 오류: \(error)")
    }
    for invalid in [
        "{}",
        valid.replacingOccurrences(of: "09:00", with: "9:00"),
        valid.replacingOccurrences(of: "18:00", with: "08:00"),
        valid.replacingOccurrences(of: "13:00", with: "19:00"),
        valid.replacingOccurrences(of: "100000", with: "-1"),
        valid.replacingOccurrences(of: "\"dailyWage\":100000,", with: ""),
        valid.replacingOccurrences(of: "[1,2,3,4,5]", with: "[1,1]"),
    ] {
        do {
            _ = try decodeWorkdayConfiguration(Data(invalid.utf8))
            t.fail("잘못된 설정을 거부해야 함: \(invalid)")
        } catch let error as WorkdayConfigurationError {
            t.expectEqual(error, .invalidFormat, "잘못된 설정 오류")
        } catch {
            t.fail("잘못된 설정의 오류 종류: \(error)")
        }
    }

    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
    func at(_ day: Int, _ hour: Int, _ minute: Int) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 11, day: day, hour: hour, minute: minute))!
    }

    let before = workdayStatus(now: at(30, 8, 59), calendar: calendar, configuration: configuration)
    t.expectEqual(before.earnedWage, 0, "근무 전 임금 0원")
    t.expect(before.isBeforeWork && !before.isWorking, "근무 전 상태")
    t.expectEqual(before.minutesUntilEnd, 541, "근무 전 퇴근까지 남은 시간")

    let firstMinute = workdayStatus(now: at(30, 9, 1), calendar: calendar, configuration: configuration)
    t.expect(firstMinute.isWorking, "근무 중 상태")
    t.expectEqual(firstMinute.earnedWage, 208, "근무 첫 분의 금액 반올림")

    let lunch = workdayStatus(now: at(30, 12, 30), calendar: calendar, configuration: configuration)
    t.expect(!lunch.isWorking, "점심시간에는 근무 중이 아님")
    t.expectEqual(lunch.earnedWage, 37_500, "점심시간에는 금액이 멈춤")
    t.expectEqual(lunch.minutesUntilEnd, 330, "점심 중에도 퇴근까지 남은 시간 표시")

    let afternoon = workdayStatus(now: at(30, 16, 45), calendar: calendar, configuration: configuration)
    t.expectEqual(afternoon.earnedWage, 84_375, "점심을 제외한 경과 분 비율")
    t.expectEqual(afternoon.minutesUntilEnd, 75, "남은 시간")
    t.expectEqual(workdayLabel(afternoon), "퇴근까지 1시간 15분 · 오늘 84,375원", "꼬리표 문구와 쉼표")

    let after = workdayStatus(now: at(30, 18, 0), calendar: calendar, configuration: configuration)
    t.expect(after.isAfterWork && !after.isWorking, "퇴근 시각 상태")
    t.expectEqual(after.earnedWage, 100_000, "퇴근 후 하루치 임금")
    t.expectEqual(workdayLabel(after), "오늘은 끝! · 오늘 100,000원", "퇴근 후 꼬리표")

    let holiday = workdayStatus(now: at(29, 15, 0), calendar: calendar, configuration: configuration)
    t.expect(!holiday.isWorkday, "일요일은 쉬는 날")
    t.expectEqual(holiday.earnedWage, 0, "쉬는 날 금액 없음")
    t.expectEqual(holiday.minutesUntilEnd, nil, "쉬는 날 남은 시간 없음")
    t.expectEqual(workdayLabel(holiday), "오늘은 쉬는 날", "쉬는 날 꼬리표")

    let oddWage = valid.replacingOccurrences(of: "100000", with: "101")
    let oddConfiguration = try! decodeWorkdayConfiguration(Data(oddWage.utf8))
    let middle = workdayStatus(now: at(30, 9, 40), calendar: calendar, configuration: oddConfiguration)
    t.expectEqual(middle.earnedWage, 8, "8.416원을 원 단위로 반올림")
    let tieWage = valid.replacingOccurrences(of: "100000", with: "6")
    let tieConfiguration = try! decodeWorkdayConfiguration(Data(tieWage.utf8))
    let halfWon = workdayStatus(now: at(30, 9, 40), calendar: calendar, configuration: tieConfiguration)
    t.expectEqual(halfWon.earnedWage, 1, "0.5원을 1원으로 반올림")
}
