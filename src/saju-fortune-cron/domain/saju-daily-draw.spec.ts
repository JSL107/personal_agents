import { addDaysTo } from '../../common/util/kst-date.util';
import { DailyDraw, drawDailyOf, METAPHOR_THEMES } from './saju-daily-draw';
import { CARD_ART_STYLES } from './saju-fortune-card';

const START = '2026-12-30';

const drawsOf = ({
  slackUserId,
  days,
}: {
  slackUserId: string;
  days: number;
}): DailyDraw[] =>
  Array.from({ length: days }, (_, offset) =>
    drawDailyOf({ slackUserId, fortuneDate: addDaysTo(START, offset) }),
  );

describe('drawDailyOf', () => {
  it('같은 사람·날짜면 항상 같은 값이다', () => {
    const input = { slackUserId: 'U1', fortuneDate: START };

    expect(drawDailyOf(input)).toEqual(drawDailyOf(input));
  });

  it('어느 날부터 세도 78일 동안 같은 카드가 나오지 않는다', () => {
    const titles = drawsOf({ slackUserId: 'U1', days: 200 }).map(
      ({ card }) => card.title,
    );

    for (let from = 0; from + 78 <= titles.length; from += 1) {
      expect(new Set(titles.slice(from, from + 78)).size).toBe(78);
    }
  });

  it('비유 소재는 소재 수만큼의 날에 한 번씩 나온다', () => {
    const draws = drawsOf({ slackUserId: 'U1', days: METAPHOR_THEMES.length });

    expect(new Set(draws.map(({ metaphorTheme }) => metaphorTheme)).size).toBe(
      METAPHOR_THEMES.length,
    );
  });

  it('그림풍은 이틀 연속 같지 않고, 요일에 묶이지 않으며, 같은 카드가 돌아오면 달라진다', () => {
    const draws = drawsOf({ slackUserId: 'U1', days: 200 });
    const styles = draws.map(({ artStyle }) => artStyle);

    for (let day = 1; day < styles.length; day += 1) {
      expect(styles[day]).not.toBe(styles[day - 1]);
    }
    const sameWeekday = styles.filter((_, day) => day % 7 === 0);
    expect(new Set(sameWeekday).size).toBe(CARD_ART_STYLES.length);
    for (let day = 78; day < styles.length; day += 1) {
      expect(styles[day]).not.toBe(styles[day - 78]);
    }
  });

  it('사람마다 카드 순서가 다르다', () => {
    const titlesOf = (slackUserId: string): string[] =>
      drawsOf({ slackUserId, days: 14 }).map(({ card }) => card.title);

    expect(titlesOf('U1')).not.toEqual(titlesOf('U2'));
  });
});
