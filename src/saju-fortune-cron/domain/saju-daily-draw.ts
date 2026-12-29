import { createHash } from 'node:crypto';

import { CARD_ART_STYLES } from './saju-fortune-card';
import { dayIndexOf } from './saju-mission';
import { TAROT_DECK, TarotCard } from './saju-tarot-deck';

// 날마다 돌아가는 비유 소재. 소재를 주지 않으면 모델이 매일 같은 자연 비유("단단한 쇠 기운",
// "흐르는 물")로 시작해 받는 사람에게 같은 글로 읽혔다.
export const METAPHOR_THEMES = [
  '날씨와 하늘',
  '여행길',
  '요리와 부엌',
  '운동 경기',
  '음악과 노래',
  '정원 가꾸기',
  '바다와 항해',
  '책과 이야기',
  '시장과 가게',
  '산책길',
  '게임 한 판',
  '계절의 변화',
  '사진 찍기',
  '기차와 정거장',
  '목공방',
  '빵 굽기',
  '캠핑과 모닥불',
  '연극 무대',
  '퍼즐 맞추기',
  '옷장과 옷차림',
  '편지와 우체통',
  '등산',
  '별 보는 밤',
  '집 안 정리',
] as const;

export interface DailyDraw {
  card: TarotCard;
  artStyle: string;
  metaphorTheme: string;
}

export interface DailyDrawInput {
  slackUserId: string;
  // 'YYYY-MM-DD'(KST).
  fortuneDate: string;
}

interface PersonalPickInput<T> extends DailyDrawInput {
  items: readonly T[];
  keyOf: (item: T) => string;
}

const hashOf = (value: string): string => {
  const hash = createHash('sha256').update(value).digest('hex');
  return hash;
};

// 사람마다 다르게 섞은 순서를 하루 한 칸씩 돈다 — 한 바퀴를 다 돌기 전에는 같은 것이 나오지 않고,
// 기록을 조회하지 않아도 같은 사람·날짜면 항상 같은 값이라 재시도해도 바뀌지 않는다.
const pickPersonal = <T>({
  items,
  keyOf,
  slackUserId,
  fortuneDate,
}: PersonalPickInput<T>): T => {
  const shuffled = items
    .map((item) => ({ item, order: hashOf(`${slackUserId}:${keyOf(item)}`) }))
    .sort((left, right) => left.order.localeCompare(right.order));
  const { item } = shuffled[dayIndexOf(fortuneDate) % shuffled.length];
  return item;
};

// 그림풍은 7가지라 그대로 돌리면 요일마다 같은 풍이 된다 — 한 바퀴마다 한 칸씩 더 민다.
const pickArtStyle = ({ slackUserId, fortuneDate }: DailyDrawInput): string => {
  const dayIndex = dayIndexOf(fortuneDate);
  const lap = Math.floor(dayIndex / CARD_ART_STYLES.length);
  const personalOffset = parseInt(hashOf(slackUserId).slice(0, 8), 16);
  const styleIndex = (dayIndex + lap + personalOffset) % CARD_ART_STYLES.length;
  return CARD_ART_STYLES[styleIndex];
};

export const drawDailyOf = ({
  slackUserId,
  fortuneDate,
}: DailyDrawInput): DailyDraw => {
  const draw: DailyDraw = {
    card: pickPersonal({
      items: TAROT_DECK,
      keyOf: ({ title }) => title,
      slackUserId,
      fortuneDate,
    }),
    artStyle: pickArtStyle({ slackUserId, fortuneDate }),
    metaphorTheme: pickPersonal({
      items: METAPHOR_THEMES,
      keyOf: (theme) => theme,
      slackUserId,
      fortuneDate,
    }),
  };
  return draw;
};
