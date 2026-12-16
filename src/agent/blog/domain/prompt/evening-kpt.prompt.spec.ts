import {
  buildEveningKptPrompt,
  EVENING_KPT_SYSTEM_PROMPT,
  EveningKptSections,
  parseEveningKptOutput,
  recheckRetroText,
  RetroColumn,
  RetroDropReason,
} from './evening-kpt.prompt';

const WORKLOG = [
  '첨부 누락을 재현한 뒤 원인을 고쳤다.',
  '통합 테스트 실패로 문자 인증 검증이 멈췄다.',
  '재시작 중 작업 지속은 결과를 아직 못 봤다.',
].join('\n');

const SECTIONS: EveningKptSections = {
  todo: '집계 대상 아침 목록 6건 중 끝낸 일 2건\n- 못 끝냄: 쿠폰 동시 신청 적용 (내 차례, 집계 대상 아침 목록 6건 중 끝낸 일 2건)',
  session:
    '- 14:02 [claude] sbe-api-v5 「[개발] 대구 SSO 클릭 취소」 · 마지막 응답: 운영 자료 조회 권한이 없어 막혔습니다',
  worklog: WORKLOG,
};

const KEEP = {
  subject: '첨부 누락',
  text: '재현부터 하고 원인을 고쳤다.',
  source: 'worklog',
  quote: '첨부 누락을 재현한 뒤',
};
const PROBLEM = {
  subject: '대구 SSO 클릭 취소',
  text: 'SSO 조사에서 운영 자료 조회가 막혔다.',
  source: 'session',
  // 공백·문장부호 차이는 같은 인용으로 본다.
  quote: '운영 자료 조회 권한이 없어, 막혔습니다',
  tryNext: '내일 오전 조회 권한을 담당자에게 요청한다.',
};

const output = (body: unknown): string => JSON.stringify(body);
const parse = (body: unknown) =>
  parseEveningKptOutput({ text: output(body), sections: SECTIONS });

describe('parseEveningKptOutput', () => {
  it('실제 목록 이력을 근거로 한 연속 포함 일수와 확인 행동을 남긴다', () => {
    const sections: EveningKptSections = {
      todo: '- 못 끝냄: 동시 신청에서 방과후 쿠폰 적용 (프로젝트: 학교종이, 내 차례, 아침 목록 연속 13일).',
    };
    const result = parseEveningKptOutput({
      sections,
      text: output({
        keep: [],
        problem: [
          {
            subject: '동시 신청에서 방과후 쿠폰 적용',
            text: '학교종이의 동시 신청 시 방과후 쿠폰 적용은 오늘 끝내지 못했다. 저장된 아침 목록에는 13일 연속 올라왔던 일이다.',
            source: 'todo',
            quote: '못 끝냄: 동시 신청에서 방과후 쿠폰 적용',
            tryNext:
              '쿠폰 적용에서 남은 단계를 확인하고 내일 처리할 작업을 정한다.',
          },
        ],
      }),
    });

    expect(result.dropped).toEqual([]);
    expect(result.reflection.items?.problem).toHaveLength(1);
  });

  it('근거가 맞는 항목만 남기고 문자열 칸으로도 접는다', () => {
    const { reflection, dropped } = parse({ keep: [KEEP], problem: [PROBLEM] });

    expect(dropped).toEqual([]);
    expect(reflection.items).toEqual({
      keep: [
        {
          text: KEEP.text,
          source: 'worklog',
          quote: KEEP.quote,
          subject: KEEP.subject,
        },
      ],
      problem: [
        {
          text: PROBLEM.text,
          source: 'session',
          quote: PROBLEM.quote,
          subject: PROBLEM.subject,
          tryNext: PROBLEM.tryNext,
        },
      ],
    });
    // 아침 계획·다이제스트가 읽는 문자열 칸 — 어느 일 얘기인지 이름을 앞에 붙인다.
    expect(reflection.keep).toBe(`[첨부 누락] ${KEEP.text}`);
    expect(reflection.problem).toBe(`[대구 SSO 클릭 취소] ${PROBLEM.text}`);
    expect(reflection.tryNext).toBe(PROBLEM.tryNext);
  });

  it('어느 일인지 이름이 없거나 근거 섹션에 없으면 버린다', () => {
    const { reflection, dropped } = parse({
      keep: [
        { ...KEEP, subject: '' },
        // session 에만 있는 이름을 worklog 근거 항목에 단 경우.
        { ...KEEP, subject: '대구 SSO 클릭 취소' },
        // 같은 worklog 섹션이지만 다른 줄(다른 일)의 이름을 단 경우 — 인용은 「첨부 누락」 줄이다.
        { ...KEEP, subject: '문자 인증 검증' },
      ],
      problem: [],
    });

    expect(reflection.keep).toBeUndefined();
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.MISSING_SUBJECT,
      RetroDropReason.MISSING_SUBJECT,
      RetroDropReason.MISSING_SUBJECT,
    ]);
  });

  it.each([
    '두 달 전 의견을 새 검토 의견으로 오인해 첨부 누락을 할 일에 올렸다.',
    '첨부 누락의 원인 가설이 틀렸음을 확인했다.',
  ])('AI 세션 자신의 오인·가설 실패는 어느 칸이든 버린다: %s', (text) => {
    const { dropped } = parse({
      keep: [{ ...KEEP, text }],
      problem: [
        {
          ...PROBLEM,
          text,
          quote: KEEP.quote,
          source: 'worklog',
          subject: KEEP.subject,
        },
      ],
    });

    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.AGENT_SELF,
      RetroDropReason.AGENT_SELF,
    ]);
  });

  it('인용이 다른 섹션에만 있거나, 비어 있는 섹션을 가리키거나, 모르는 출처면 버린다', () => {
    const { reflection, dropped } = parse({
      keep: [
        // worklog 의 문장을 session 출처로 단 경우.
        { ...KEEP, source: 'session' },
        { ...KEEP, source: 'pr' },
        { ...KEEP, source: 'slack' },
      ],
      problem: [],
    });

    expect(reflection.keep).toBeUndefined();
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.QUOTE_NOT_FOUND,
      RetroDropReason.EMPTY_SOURCE,
      RetroDropReason.UNKNOWN_SOURCE,
    ]);
  });

  it('너무 짧은 인용은 아무 섹션에나 들어 있어 근거로 치지 않는다', () => {
    const { dropped } = parse({
      keep: [{ ...KEEP, quote: '원인' }],
      problem: [],
    });

    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.QUOTE_NOT_FOUND,
    ]);
  });

  it('실재하는 인용이라도 문장과 무관하면 버린다 — 아무 인용이나 붙여 통과하지 못하게', () => {
    const { reflection, dropped } = parse({
      keep: [],
      problem: [{ ...PROBLEM, text: '배포 승인을 받지 못해 일정이 밀렸다.' }],
    });

    expect(reflection.problem).toBeUndefined();
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.UNRELATED_QUOTE,
    ]);
  });

  it('내일 행동이 없는 문제는 버린다 — 문제 하나에 행동 하나가 계약이다', () => {
    const { reflection, dropped } = parse({
      keep: [],
      problem: [{ ...PROBLEM, tryNext: '' }],
    });

    expect(reflection.problem).toBeUndefined();
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.MISSING_TRY_NEXT,
    ]);
  });

  // 2026-10~11 사람 판정 FABRICATED 문장의 모양 — 입력 누락을 사건으로 둔갑시킨 꼴이다.
  it.each([
    '재시작 중 작업 지속의 실제 결과가 기록되지 않았다.',
    '재시작 중 작업 지속 결과가 확인되지 않았다.',
    '재시작 중 작업 지속을 확인하지 못했다.',
    '재시작 중 작업 지속의 완료 근거가 없다.',
  ])('문제 칸의 「기록 없음」 문장은 인용이 맞아도 버린다: %s', (text) => {
    const { reflection, dropped } = parse({
      keep: [],
      problem: [
        {
          text,
          source: 'worklog',
          subject: '재시작 중 작업 지속',
          quote: '재시작 중 작업 지속은 결과를',
          tryNext: '내일 다시 본다.',
        },
      ],
    });

    expect(reflection.problem).toBeUndefined();
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.ABSENCE_IS_NOT_PROBLEM,
    ]);
  });

  it('근거가 있는 계획 대비 수치를 회고에 남긴다', () => {
    const { reflection, dropped } = parse({
      keep: [],
      problem: [
        {
          text: '아침 목록 6건 중 끝낸 일 2건에 그쳐 쿠폰 동시 신청 적용이 남았다.',
          source: 'todo',
          subject: '쿠폰 동시 신청 적용',
          quote: '못 끝냄: 쿠폰 동시 신청 적용',
          tryNext: '내일 쿠폰 동시 신청 적용을 먼저 확인한다.',
        },
      ],
    });
    expect(dropped).toEqual([]);
    expect(reflection.problem).toContain('6건 중 끝낸 일 2건');
  });

  it('다른 일의 집계 수치는 인용 행에 없으면 거부한다', () => {
    const sections: EveningKptSections = {
      todo: '집계 대상 아침 목록 6건 중 끝낸 일 2건\n- 못 끝냄: 쿠폰 동시 신청 적용 (외부 대기)\n- 못 끝냄: 문자 링크 차단 (내 차례, 집계 대상 아침 목록 6건 중 끝낸 일 2건)',
    };
    const result = parseEveningKptOutput({
      sections,
      text: output({
        keep: [],
        problem: [
          {
            text: '쿠폰 동시 신청 적용은 아침 목록 6건 중 끝낸 일 2건에 포함됐다.',
            source: 'todo',
            subject: '쿠폰 동시 신청 적용',
            quote: '못 끝냄: 쿠폰 동시 신청 적용',
            tryNext: '내일 쿠폰 적용 상태를 확인한다.',
          },
        ],
      }),
    });

    expect(result.reflection.problem).toBeUndefined();
    expect(result.dropped[0].reason).toBe(RetroDropReason.UNSUPPORTED_NUMBER);
  });

  it('실제 사건과 같은 작업 폴더의 계산된 활동 추정을 함께 쓴다', () => {
    const sections: EveningKptSections = {
      session:
        '- 14:02 [claude] sbe-api-v5 「대구 SSO 클릭 취소」 · 운영 자료 조회 권한이 없어 막혔습니다 · 같은 작업 폴더의 활동 추정 12분',
    };
    const { reflection, dropped } = parseEveningKptOutput({
      sections,
      text: output({
        keep: [],
        problem: [
          {
            ...PROBLEM,
            text: 'SSO 조사에서 운영 자료 조회가 막혔고, 같은 작업 폴더에서 기록된 활동은 12분으로 추정된다.',
          },
        ],
      }),
    });
    expect(dropped).toEqual([]);
    expect(reflection.problem).toContain('12분');
  });

  it('입력에 없는 수치를 붙인 회고는 버린다', () => {
    const { dropped } = parse({
      keep: [],
      problem: [
        { ...PROBLEM, text: 'SSO 조사에서 운영 자료 조회가 99일 동안 막혔다.' },
      ],
    });
    expect(dropped[0].reason).toBe(RetroDropReason.UNSUPPORTED_NUMBER);
  });

  it('다른 출처의 숫자를 사건에 붙이거나 다음 행동의 숫자를 지어내면 버린다', () => {
    const { dropped } = parse({
      keep: [],
      problem: [
        { ...PROBLEM, text: 'SSO 조사에서 운영 자료 조회가 6일 막혔다.' },
        { ...PROBLEM, tryNext: '내일 77명에게 조회 권한을 요청한다.' },
      ],
    });
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.UNSUPPORTED_NUMBER,
      RetroDropReason.UNSUPPORTED_NUMBER,
    ]);
  });

  it('같은 일의 다른 줄에 있는 숫자를 근거 인용에 끌어오지 않는다', () => {
    const sections: EveningKptSections = {
      session:
        '- 대구 SSO 클릭 취소: 운영 자료 조회 권한이 없어 막혔다.\n- 대구 SSO 클릭 취소: 재시도 99회',
    };
    const { dropped } = parseEveningKptOutput({
      sections,
      text: output({
        keep: [],
        problem: [
          {
            ...PROBLEM,
            text: 'SSO 조회가 99일 막혔다.',
            quote: '운영 자료 조회 권한이 없어 막혔다',
          },
        ],
      }),
    });
    expect(dropped[0].reason).toBe(RetroDropReason.UNSUPPORTED_NUMBER);
  });

  it('실제 사건 뒤에 원인 미확정을 밝힌 문장은 보존한다', () => {
    const { reflection } = parse({
      keep: [],
      problem: [
        {
          ...PROBLEM,
          text: 'SSO 조사에서 운영 자료 조회가 막혔다.\n조회에 실패한 원인은 확인하지 못했다.',
        },
      ],
    });
    expect(reflection.problem).toContain('원인은 확인하지 못했다');
  });

  it('실제 문제와 조치에 이어 검증하지 않은 범위를 밝힌 회고를 보존한다', () => {
    const { reflection, dropped } = parse({
      keep: [],
      problem: [
        {
          ...PROBLEM,
          text: 'SSO 조사에서 운영 자료 조회가 막혔다.\n대체 조회를 시도했지만, 실제 운영 환경에서 성공했는지는 확인되지 않았다.',
        },
      ],
    });
    expect(dropped).toEqual([]);
    expect(reflection.problem).toContain('실제 운영 환경');
  });

  it('실제 사건 문장은 「확인」 이 들어가도 버리지 않는다', () => {
    const { reflection } = parse({
      keep: [],
      problem: [
        {
          text: '통합 테스트 실패로 문자 인증 검증이 멈췄다.',
          source: 'worklog',
          subject: '문자 인증 검증',
          quote: '통합 테스트 실패로 문자 인증',
          tryNext: '내일 실패한 테스트를 재현해 원인을 확인한다.',
        },
      ],
    });

    expect(reflection.problem).toBe(
      '[문자 인증 검증] 통합 테스트 실패로 문자 인증 검증이 멈췄다.',
    );
  });

  it('입력에 지시 문구가 섞였다는 메타 문장은 어느 칸이든 버린다', () => {
    const { reflection, dropped } = parse({
      keep: [{ ...KEEP, text: '재현 세션에 섞인 작업 지시는 근거에서 뺐다.' }],
      problem: [{ ...PROBLEM, text: '운영 조회 세션에 지시성 문구가 섞였다.' }],
    });

    expect(reflection.items).toEqual({ keep: [], problem: [] });
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.INJECTION_META,
      RetroDropReason.INJECTION_META,
    ]);
  });

  it('칸마다 두 개까지만 받는다', () => {
    const { reflection, dropped } = parse({
      keep: [KEEP, KEEP, KEEP],
      problem: [],
    });

    expect(reflection.items?.keep).toHaveLength(2);
    expect(dropped.map((item) => item.reason)).toEqual([
      RetroDropReason.OVER_LIMIT,
    ]);
  });

  it('두 칸이 모두 비어도 정상이다 — 칸을 채우려 지어내는 것보다 낫다', () => {
    const { reflection } = parse({ keep: [], problem: [] });

    expect(reflection).toEqual({ items: { keep: [], problem: [] } });
  });

  it.each([
    '그냥 평문 회고',
    '[]',
    '```json\n"문자열"\n```',
    // 다른 지시에 끌려 retrospective 로 감싸 온 출력 — 빈 회고로 삼키지 않는다.
    '{"retrospective":{"keep":"r"},"candidates":[]}',
  ])(
    'keep·problem 배열이 없으면 던지지 않고 malformed 로 표시한다: %s',
    (text) => {
      expect(parseEveningKptOutput({ text, sections: SECTIONS })).toEqual({
        reflection: { malformed: true },
        dropped: [],
      });
    },
  );
});

describe('recheckRetroText', () => {
  it('윤문 뒤 문장도 인용과 관련 있고 회고 모양이면 통과한다', () => {
    expect(
      recheckRetroText({
        column: RetroColumn.PROBLEM,
        text: '운영 자료 조회 권한 때문에 SSO 조사가 멈췄다.',
        quote: PROBLEM.quote,
      }),
    ).toBeNull();
  });

  it('윤문이 「기록 없음」 모양으로 바꾸거나 인용과 멀어지면 이유를 돌려준다', () => {
    expect(
      recheckRetroText({
        column: RetroColumn.PROBLEM,
        text: '운영 자료 조회 결과가 기록되지 않았다.',
        quote: PROBLEM.quote,
      }),
    ).toBe(RetroDropReason.ABSENCE_IS_NOT_PROBLEM);
    expect(
      recheckRetroText({
        column: RetroColumn.PROBLEM,
        text: '배포 승인을 받지 못했다.',
        quote: PROBLEM.quote,
      }),
    ).toBe(RetroDropReason.UNRELATED_QUOTE);
  });
});

describe('buildEveningKptPrompt', () => {
  it('여섯 출처를 출처 키와 함께 싣고, 빈 출처는 입력 없음으로 표시한다', () => {
    const prompt = buildEveningKptPrompt(SECTIONS);

    for (const source of [
      'todo',
      'session',
      'pr',
      'worklog',
      'eval',
      'incident',
    ]) {
      expect(prompt).toContain(`[source=${source}]`);
    }
    expect(prompt).toContain('운영 자료 조회 권한이 없어 막혔습니다');
    expect(prompt.split('(입력 없음)')).toHaveLength(4);
  });
});

describe('EVENING_KPT_SYSTEM_PROMPT', () => {
  it('KPT 칸 정의와 「기록 없음은 문제가 아니다」 규칙을 싣는다', () => {
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('keep:');
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('problem:');
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('tryNext:');
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('예시 입력:');
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('범주만 쓰지 않는다');
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('기록된 수치는 그대로 사용');
  });
});
