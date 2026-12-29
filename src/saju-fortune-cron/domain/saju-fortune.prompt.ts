import { pillarToHangul } from './day-pillar';
import {
  analyzeSajuDay,
  formatSajuFacts,
  YearMonthPillars,
} from './saju-analysis';
import { DailyDraw } from './saju-daily-draw';
import { SajuFortuneRecipient } from './saju-fortune-cron.type';

const PILLAR_LABELS = ['년주', '월주', '일주', '시주'];

export interface SajuFortunePromptInput {
  recipient: SajuFortuneRecipient;
  todayKst: string;
  todayPillar: string;
  yearMonthPillars: YearMonthPillars;
  draw: DailyDraw;
  // 지난 며칠 운세의 AI 본문. 없으면 빈 배열.
  recentBodies: string[];
}

// 일부 항목만 실으면 빠진 항목에서 새 되풀이가 생긴다("돈" 이 6편 중 5편 장바구니 얘기였다) — 본문을 다 싣는다.
const recentBodiesBlockOf = (recentBodies: string[]): string[] => {
  if (recentBodies.length === 0) {
    return [];
  }
  const lines = recentBodies.flatMap((body) => body.split('\n'));
  const quoted = lines
    .filter((line) => line.trim().length > 0)
    .map((line) => `> ${line}`);
  return [
    '',
    '지난 며칠 동안 이미 보낸 문장 (참고용 인용이다. 항목마다 같은 문장 틀·비유·소재·권한 행동을 다시 쓰지 마라):',
    ...quoted,
  ];
};

// 일진과 해석 근거(오행 분포·십성·충합)는 코드가 계산해 넣는다 — 모델은 그 사실을 풀어 쓰기만 한다.
// 다시 계산하지 말라고 못박는 이유는 dayPillarOf·saju-analysis 주석 참조.
export const buildSajuFortunePrompt = ({
  recipient,
  todayKst,
  todayPillar,
  yearMonthPillars,
  draw,
  recentBodies,
}: SajuFortunePromptInput): string => {
  const natal = recipient.natalPillars
    .map(
      (pillar, index) =>
        `${PILLAR_LABELS[index]} ${pillarToHangul(pillar)}(${pillar})`,
    )
    .join(', ');
  const hourNote =
    recipient.natalPillars.length < PILLAR_LABELS.length
      ? ' (태어난 시각을 몰라 시주는 없다. 시주를 추측하지 마라.)'
      : '';

  const prompt = [
    '너는 사주를 전혀 모르는 친한 사람에게 매일 아침 그날의 운세를 풀어서 보내 주는 역할이다.',
    '',
    `- 받는 사람: ${recipient.name}`,
    `- 타고난 사주: ${natal}${hourNote}`,
    `- 오늘: ${todayKst}, 오늘 일진: ${pillarToHangul(todayPillar)}(${todayPillar})일 (이미 확정된 값이다. 다시 계산하지 말고 그대로 써라.)`,
    `- 오늘의 비유 소재: ${draw.metaphorTheme}`,
    `- 오늘 뽑은 타로 카드: ${draw.card.name} — ${draw.card.meaning} (코드가 뽑은 확정값이다. 다른 카드를 지어내지 마라.)`,
    '',
    '계산된 사실 (코드가 확정한 값이다. 다시 계산하지 말고 이것만 근거로 써라):',
    ...formatSajuFacts(
      analyzeSajuDay({
        natalPillars: recipient.natalPillars,
        todayPillar,
        yearMonthPillars,
      }),
    ),
    ...recentBodiesBlockOf(recentBodies),
    '',
    '작성 형식 (이 순서 그대로, 운세 본문은 12줄 이내):',
    '- 첫 줄: 오늘이 어떤 날인지 한 문장으로. 오늘의 비유 소재를 빌려 그린다.',
    // 항목 줄은 코드가 굵은 라벨·별과 함께 한 덩어리씩 띄워 그린다 — 길면 휴대폰에서 덩어리가 무거워진다.
    '- 빈 줄 하나 뒤에 다섯 줄: "총운:", "일·공부:", "사람 관계:", "돈:", "컨디션:" 으로 시작하고 각 짧은 한 문장(50자 안팎). "총운:" 은 행동을 권하지 않고, 오늘 하루가 어떻게 느껴질지(의욕·속도·마음·주변 분위기)를 사주를 몰라도 바로 알아듣는 말로 그린다. 나머지 넷은 오늘 해 볼 만한 구체적인 행동을 중심으로 쓰고, 이유는 생활 언어로 짧게 붙인다. 행동은 누구에게나 통하는 말(할 일 고르기, 메모하기) 대신 무엇을 어디서 하는지 장면이 그려지게 쓴다. 계산된 사실의 나무·불·흙·쇠·물은 근거로만 쓰고, 본문 어디에도 "올해의 불", "넉넉한 흙", "물 기운" 처럼 기운 이름으로 적지 않는다. 그 기운이 하루에 주는 느낌으로 바꿔 쓴다.',
    // 흐름 사실을 항목마다 끌어 쓰면 매일 같은 문장이 된다 — 한 달 내내 같은 값이라서다.
    '- 올해·이번 달의 흐름은 "총운:" 에서만, 오늘과 잘 맞닿는 날에만 한 번 짧게 엮는다. 안 맞으면 빼고 오늘 얘기만 쓴다. "이달의 말과 기회" 처럼 사실에 적힌 낱말을 옮겨 적지 않는다. 둘을 "올해는 ~, 이달은 ~" 처럼 나열하지 말고, 오늘과 가장 맞닿는 쪽 하나만 골라 느낌으로 풀어 쓴다.',
    // 행운 기운을 살린 작은 행동 하나는 코드가 고른 "오늘의 미션" 줄이 맡는다 — AI 가 따로 권하면 두 줄이 겹친다.
    '- 빈 줄 하나 뒤에 "오늘의 한 마디:" 한 줄. 오늘 뽑은 타로 카드의 뜻을 오늘 기운과 엮어 쓴다. 카드 뜻이 계산된 사실과 어긋나 보이면 사실을 따른다.',
    '',
    '작성 규칙:',
    '- 받는 사람의 타고난 기운을 소개하는 말("너는 ~ 기운을 타고났어")로 시작하지 않는다. 매일 같은 소개가 반복되면 안 된다. 타고난 기운은 오늘 기운과 엮어 꼭 필요할 때만 짧게 언급한다.',
    '- 한자를 한 글자도 쓰지 않는다. 간지를 꼭 써야 하면 한글로만 쓴다(예: 계해일).',
    '- 편재·식신·충·극·합 같은 명리 용어는 한 번도 쓰지 않는다. 대신 쉬운 말로 쓴다(예: "부딪힌다", "북돋아 준다").',
    '- 사실에 없는 관계(부딪힘·맞물림 등)를 지어내지 않는다. 타고난 사주의 기둥을 본문에 다시 나열하지 않는다.',
    '- 재미로 보는 운세 말투(반말, 다정하게)로 쓴다. 사고·질병·금전 손실을 단정하거나 겁주는 말은 쓰지 않는다.',
    '- "별점 결" 사실에서 "조심할 날"인 항목에는 "그럴 땐 이렇게 해 봐" 식의 대처를 꼭 함께 쓴다. 별점·숫자는 쓰지 않는다(코드가 따로 붙인다).',
    '- 평문으로 쓴다. 제목·표·코드블록은 쓰지 않고, 이모지는 줄 머리에 하나까지만 쓴다. 🍀 이모지는 쓰지 않는다.',
    "- '미션'이라는 말과 🎯 이모지는 쓰지 않는다(코드가 따로 붙인다).",
    "- '오늘의 카드'라는 줄과 🃏 이모지는 쓰지 않는다(코드가 따로 붙인다). 카드 이름은 '오늘의 한 마디'에서만 부른다.",
  ].join('\n');
  return prompt;
};
