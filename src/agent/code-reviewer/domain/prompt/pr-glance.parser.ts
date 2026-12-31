import { isRecord } from '../../../../common/util/type-guard.util';
import { OutputJsonSchema } from '../../../../model-router/domain/model-router.type';
import {
  PrGlance,
  PrGlanceChange,
  PrGlanceLimitation,
  PrGlanceMismatch,
  PrGlanceRule,
  PrGlanceScene,
  PrGlanceStep,
} from '../pr-glance.type';

export const PR_GLANCE_MAX_SCENES = 2;
export const PR_GLANCE_MAX_STEPS = 5;
export const PR_GLANCE_MAX_RULES = 4;
export const PR_GLANCE_MAX_STILL_NOT = 2;
export const PR_GLANCE_MAX_QUESTIONS = 2;
export const PR_GLANCE_MAX_MISMATCHES = 3;
// 지시문이 말하는 길이보다 넉넉한 상한이다. 넘으면 잘라 코멘트가 무너지지 않게 한다.
const LABEL_MAX_CHARS = 60;
const HEADLINE_MAX_CHARS = 150;
const SENTENCE_MAX_CHARS = 300;

const STRING_SCHEMA: OutputJsonSchema = { type: 'string' };

const objectSchema = (
  properties: Record<string, OutputJsonSchema>,
): OutputJsonSchema => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const arraySchema = (items: OutputJsonSchema): OutputJsonSchema => ({
  type: 'array',
  items,
});

const STEP_SCHEMA = objectSchema({
  emoji: STRING_SCHEMA,
  text: STRING_SCHEMA,
  evidence: STRING_SCHEMA,
});

export const PR_GLANCE_OUTPUT_SCHEMA: OutputJsonSchema = objectSchema({
  change: { type: 'string', enum: Object.values(PrGlanceChange) },
  noneReason: STRING_SCHEMA,
  headline: STRING_SCHEMA,
  scenes: arraySchema(
    objectSchema({
      title: STRING_SCHEMA,
      situation: STRING_SCHEMA,
      before: arraySchema(STEP_SCHEMA),
      after: arraySchema(STEP_SCHEMA),
      beforeUnknown: { type: 'boolean' },
    }),
  ),
  rules: arraySchema(
    objectSchema({
      name: STRING_SCHEMA,
      before: STRING_SCHEMA,
      after: STRING_SCHEMA,
      evidence: STRING_SCHEMA,
    }),
  ),
  stillNot: arraySchema(
    objectSchema({ text: STRING_SCHEMA, evidence: STRING_SCHEMA }),
  ),
  questions: arraySchema(STRING_SCHEMA),
  mismatches: arraySchema(
    objectSchema({
      claim: STRING_SCHEMA,
      actual: STRING_SCHEMA,
      evidence: STRING_SCHEMA,
    }),
  ),
});

interface ReadTextInput {
  value: unknown;
  max: number;
}

// 줄바꿈·제어문자·보이지 않는 서식문자(양방향 제어 등)를 걷어낸다. 표식과 표를 깨는 문자는 싣는 쪽이 막는다.
const readText = ({ value, max }: ReadTextInput): string => {
  if (typeof value !== 'string') {
    throw new Error('한눈에 보기 응답에 문자열이 아닌 칸이 있다');
  }
  const characters = [
    ...value
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ];
  if (characters.length <= max) {
    const text = characters.join('');
    return text;
  }
  const clipped = characters.slice(0, max - 1).join('');
  return `${clipped}…`;
};

// 이모지가 아닌 값은 버린다 — 이 칸으로 글이나 문법이 들어오지 못하게 한다.
const readEmoji = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const [emoji] =
    /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]{0,8}$/u.exec(
      value.trim(),
    ) ?? [''];
  return emoji;
};

const readRecords = (value: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error('한눈에 보기 응답의 목록 형태가 틀렸다');
  }
  return value;
};

const parseSteps = (value: unknown): PrGlanceStep[] => {
  const steps = readRecords(value)
    .map((step) => ({
      emoji: readEmoji(step.emoji),
      text: readText({ value: step.text, max: LABEL_MAX_CHARS }),
      evidence: readText({ value: step.evidence, max: SENTENCE_MAX_CHARS }),
    }))
    .filter(({ text }) => text.length > 0)
    .slice(0, PR_GLANCE_MAX_STEPS);
  return steps;
};

const parseScene = (scene: Record<string, unknown>): PrGlanceScene => {
  const steps = parseSteps(scene.before);
  // 모른다고 해 놓고 채운 이전 장면은 지어낸 것일 수 있어 싣지 않는다.
  const before = scene.beforeUnknown === true ? [] : steps;
  return {
    title: readText({ value: scene.title, max: LABEL_MAX_CHARS }),
    situation: readText({ value: scene.situation, max: LABEL_MAX_CHARS }),
    before,
    after: parseSteps(scene.after),
  };
};

const isDrawable = ({ situation, after }: PrGlanceScene): boolean => {
  const drawable = situation.length > 0 && after.length > 0;
  return drawable;
};

const parseRule = (rule: Record<string, unknown>): PrGlanceRule => ({
  name: readText({ value: rule.name, max: LABEL_MAX_CHARS }),
  before: readText({ value: rule.before, max: SENTENCE_MAX_CHARS }),
  after: readText({ value: rule.after, max: SENTENCE_MAX_CHARS }),
  evidence: readText({ value: rule.evidence, max: SENTENCE_MAX_CHARS }),
});

const parseLimitation = (
  item: Record<string, unknown>,
): PrGlanceLimitation => ({
  text: readText({ value: item.text, max: SENTENCE_MAX_CHARS }),
  evidence: readText({ value: item.evidence, max: SENTENCE_MAX_CHARS }),
});

const parseMismatch = (item: Record<string, unknown>): PrGlanceMismatch => ({
  claim: readText({ value: item.claim, max: SENTENCE_MAX_CHARS }),
  actual: readText({ value: item.actual, max: SENTENCE_MAX_CHARS }),
  evidence: readText({ value: item.evidence, max: SENTENCE_MAX_CHARS }),
});

const parseQuestions = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    throw new Error('한눈에 보기 응답의 목록 형태가 틀렸다');
  }
  const questions = value
    .map((question: unknown) =>
      readText({ value: question, max: SENTENCE_MAX_CHARS }),
    )
    .filter((question) => question.length > 0);
  const shown = questions.slice(0, PR_GLANCE_MAX_QUESTIONS);
  return shown;
};

const readChange = (value: unknown): PrGlanceChange => {
  const change = Object.values(PrGlanceChange).find((item) => item === value);
  if (change === undefined) {
    throw new Error('한눈에 보기 응답의 change 값이 틀렸다');
  }
  return change;
};

// 형태가 틀리거나 보여 줄 내용이 없으면 던진다 — 호출자는 한눈에 보기 없이 위험 지도만 게시한다.
export const parsePrGlance = (text: string): PrGlance => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error('한눈에 보기 응답이 JSON 객체가 아니다');
  }
  const change = readChange(parsed.change);
  const mismatches = readRecords(parsed.mismatches)
    .map(parseMismatch)
    .filter(({ claim, actual }) => claim.length > 0 && actual.length > 0)
    .slice(0, PR_GLANCE_MAX_MISMATCHES);
  const noneReason = readText({
    value: parsed.noneReason,
    max: SENTENCE_MAX_CHARS,
  });
  if (change === PrGlanceChange.NONE) {
    if (noneReason.length === 0) {
      throw new Error('한눈에 보기 응답에 변화 없음의 이유가 없다');
    }
    return {
      change,
      noneReason,
      headline: '',
      scenes: [],
      rules: [],
      stillNot: [],
      questions: [],
      mismatches,
    };
  }
  const headline = readText({
    value: parsed.headline,
    max: HEADLINE_MAX_CHARS,
  });
  const scenes = readRecords(parsed.scenes)
    .map(parseScene)
    .filter(isDrawable)
    .slice(0, PR_GLANCE_MAX_SCENES);
  if (headline.length === 0 || scenes.length === 0) {
    throw new Error('한눈에 보기 응답에 한 줄 요약이나 장면이 없다');
  }
  const rules = readRecords(parsed.rules)
    .map(parseRule)
    .filter(({ name, after }) => name.length > 0 && after.length > 0)
    .slice(0, PR_GLANCE_MAX_RULES);
  const stillNot = readRecords(parsed.stillNot)
    .map(parseLimitation)
    .filter((item) => item.text.length > 0)
    .slice(0, PR_GLANCE_MAX_STILL_NOT);
  return {
    change,
    noneReason: '',
    headline,
    scenes,
    rules,
    stillNot,
    questions: parseQuestions(parsed.questions),
    mismatches,
  };
};
