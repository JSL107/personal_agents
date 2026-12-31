import {
  PrGlance,
  PrGlanceChange,
} from '../../agent/code-reviewer/domain/pr-glance.type';
import {
  RiskMap,
  RiskMapLevel,
} from '../../agent/code-reviewer/domain/risk-map.type';
import { IDAERI_REVIEW_MARKER } from './finding-comment.body';
import {
  buildRiskMapCommentBody,
  RISK_MAP_COMMENT_TAG,
} from './risk-map-comment.body';

const map: RiskMap = {
  level: RiskMapLevel.PASS,
  score: 3,
  levelReasons: [],
  startHere: [],
  lowCount: 0,
  overflowCount: 0,
  notes: [],
};
const step = (text: string) => ({ emoji: '🔔', text, evidence: 'src/a.ts:7' });
const base: PrGlance = {
  change: PrGlanceChange.CHANGED,
  noneReason: '',
  headline: '멈춘 작업을 알림으로 안다',
  scenes: [
    {
      title: '멈춤 알림',
      situation: '작업이 멈춘다',
      before: [step('화면을 열어 본다')],
      after: [step('알림을 받는다'), step('답장을 쓴다')],
    },
  ],
  rules: [
    { name: '유효 시간', before: '없음', after: '10분', evidence: 'a:1' },
  ],
  stillNot: [{ text: '승인은 못 한다', evidence: 'a:2' }],
  questions: ['직접 돌아와야 할까요?'],
  mismatches: [{ claim: '5분', actual: '10분', evidence: 'a:3' }],
};
const bodyOf = (overrides: Partial<PrGlance> = {}) =>
  buildRiskMapCommentBody({
    map,
    glance: { ...base, ...overrides },
    prBody: '',
  });

describe('한눈에 보기를 얹은 위험 지도 코멘트', () => {
  it('정한 순서대로 싣고 첫 줄 마커와 끝 표식을 지킨다', () => {
    const body = bodyOf();
    const positions = [
      base.headline,
      '**멈춤 알림**',
      '```mermaid',
      '**달라지는 규칙**',
      '**여전히 안 되는 것**',
      '**리뷰어가 판단할 것**',
      '**본문과 다른 점**',
      '**위험 지도**',
      '위험 점수 3/100',
    ].map((text) => body.indexOf(text));

    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(body.startsWith(IDAERI_REVIEW_MARKER)).toBe(true);
    expect(body.endsWith(RISK_MAP_COMMENT_TAG)).toBe(true);
    expect(body).toContain(
      '  S ==> A(["<b>이후</b>"]) ==> A0["🔔 알림을 받는다"] ==> A1["🔔 답장을 쓴다"]',
    );
  });

  it('근거 줄 번호는 싣지 않는다', () => {
    expect(bodyOf()).not.toContain('src/a.ts:7');
  });

  it('빈 항목은 제목째 뺀다', () => {
    const body = bodyOf({
      rules: [],
      stillNot: [],
      questions: [],
      mismatches: [],
    });

    expect(body).not.toMatch(
      /달라지는 규칙|여전히 안 되는 것|리뷰어가 판단할 것|본문과 다른 점/,
    );
  });

  it('이전을 모르면 확인 못 함으로 그린다', () => {
    const body = bodyOf({ scenes: [{ ...base.scenes[0], before: [] }] });

    expect(body).toContain('B0["확인 못 함"]');
  });

  it('변화 없음이면 이유 한 문장만 싣는다', () => {
    const body = bodyOf({
      change: PrGlanceChange.NONE,
      noneReason: '문서만 바뀐다',
      mismatches: [],
    });

    expect(body).toContain('**사용성·도메인 변화 없음** — 문서만 바뀐다');
    expect(body).not.toContain('mermaid');
  });

  it('긴 문장은 띄어쓰기에서 끊되 끝 낱말 하나만 다음 줄에 남기지 않는다', () => {
    const body = bodyOf({
      scenes: [
        {
          ...base.scenes[0],
          situation: '자리를 비운 사이 에이전트가 오류로 멈춘다',
        },
      ],
    });

    expect(body).toContain(
      'S["자리를 비운 사이<br/>에이전트가 오류로 멈춘다"]',
    );
  });

  it('모델 출력의 HTML·표식·멘션·이슈 번호·주소·표·코드 구분자를 무력화한다', () => {
    const hostile =
      '<img src=x> <!-- idaeri-risk-map --> @octocat #12 https://evil.test | ``` **굵게** [a](b) $x$';
    const body = bodyOf({
      headline: hostile,
      rules: [{ name: hostile, before: hostile, after: hostile, evidence: '' }],
      questions: [hostile],
    });
    const ruleRow = body.split('\n').find((line) => line.includes('&#60;img'));

    expect(body.split(RISK_MAP_COMMENT_TAG)).toHaveLength(2);
    expect(body).not.toContain('<img');
    expect(body).not.toContain('@octocat');
    expect(body).not.toMatch(/\$|&#36;/);
    expect(body).not.toMatch(/#12\b/);
    expect(body).not.toContain('https://evil.test');
    expect(body.match(/```/g)).toHaveLength(2);
    expect(ruleRow).toBeDefined();
    expect(body).toMatch(/^\| [^|]+ \| [^|]+ \| [^|]+ \|$/m);
  });

  it('그림 안에서 따옴표·지시자·코드 울타리로 문법을 빠져나가지 못한다', () => {
    const hostile = '"] --> X["<b> ``` %%{init: {}}%% #quot; click S';
    const body = bodyOf({
      scenes: [
        { ...base.scenes[0], situation: hostile, after: [step(hostile)] },
      ],
    });
    const situation = body.split('\n').find((line) => line.startsWith('  S["'));

    expect(situation?.match(/"/g)).toHaveLength(2);
    expect(body.match(/%%\{/g)).toHaveLength(1);
    expect(body.match(/```/g)).toHaveLength(2);
    expect(situation).not.toContain('#quot;');
  });
});

describe('PR 본문에 이미 전/후 그림이 있을 때', () => {
  const picture = [
    '## 이번 변경 한눈에',
    '```mermaid',
    'flowchart TB',
    '  S["멈춤"] --> B(["<b>이전</b>"]) --> B1["화면을 연다"]',
    '  S ==> A(["<b>이후</b>"]) ==> A1["알림을 받는다"]',
    '```',
  ].join('\n');
  const bodyWith = (prBody: string, overrides: Partial<PrGlance> = {}) =>
    buildRiskMapCommentBody({ map, glance: { ...base, ...overrides }, prBody });

  it('본문에 없는 물음과 다른 점만 싣는다', () => {
    const body = bodyWith(picture);

    expect(body).toContain('**리뷰어가 판단할 것**');
    expect(body).toContain('**본문과 다른 점**');
    expect(body).toContain('**위험 지도**');
    expect(body).not.toContain(base.headline);
    expect(body).not.toMatch(/mermaid|달라지는 규칙|여전히 안 되는 것/);
  });

  it('더할 말이 없으면 위험 지도만 남긴다', () => {
    const body = bodyWith(picture, { questions: [], mismatches: [] });

    expect(body).toBe(buildRiskMapCommentBody({ map, prBody: picture }));
  });

  it('GitHub 웹에서 쓴 본문(CRLF)의 그림도 알아본다', () => {
    expect(bodyWith(picture.replace(/\n/g, '\r\n'))).not.toContain('mermaid');
  });

  it('목록 안에 들여 쓴 그림도 알아본다', () => {
    const nested = `- 변경\n${picture.replace(/^/gm, '    ')}`;

    expect(bodyWith(nested)).not.toContain('mermaid');
  });

  it('봇이 변화 없음으로 봤으면 그 판정을 그대로 싣는다', () => {
    const body = bodyWith(picture, {
      change: PrGlanceChange.NONE,
      noneReason: '문서만 바뀐다',
    });

    expect(body).toContain('**사용성·도메인 변화 없음** — 문서만 바뀐다');
  });

  it.each([
    [
      '구조도',
      '```mermaid\nflowchart LR\n  A["이전 커밋"] --> B["이후 단계"]\n```',
    ],
    ['글로만 쓴 이전·이후', '| <b>이전</b> | <b>이후</b> |'],
    [
      '문장 속 예시 문법',
      '그림은 ```mermaid B["이전"] --> A["이후"]``` 처럼 쓴다.',
    ],
    ['줄 머리의 예시 문법', '```mermaid B["이전"] --> A["이후"]``` 처럼 쓴다.'],
    ['코드로 보여 준 예시 그림', `\`\`\`\`md\n${picture}\n\`\`\`\``],
    ['주석 속 예시 그림', `<!-- ${picture} -->`],
    [
      '두 그림에 나뉜 이전·이후',
      '```mermaid\nA["이전"]\n```\n\n```mermaid\nB["이후"]\n```',
    ],
  ])('%s만 있으면 봇이 그린다', (_, prBody) => {
    expect(bodyWith(prBody)).toBe(bodyWith(''));
  });
});
