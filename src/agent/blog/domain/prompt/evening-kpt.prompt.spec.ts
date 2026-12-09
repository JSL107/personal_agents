import {
  buildEveningKptPrompt,
  EVENING_KPT_SYSTEM_PROMPT,
  EveningKptSections,
  parseEveningKptOutput,
} from './evening-kpt.prompt';

const SECTIONS: EveningKptSections = {
  todo: '아침 목록 6건 중 끝낸 일 2건\n- 못 끝냄: 쿠폰 동시 신청 적용',
  session:
    '- 14:02 [claude] sbe-api-v5 「[개발] 대구 SSO 클릭 취소」 · 마지막 응답: 운영 자료 조회 권한이 없어 막혔습니다',
  worklog: '첨부 누락을 재현한 뒤 원인을 고쳤다.',
};

const output = (body: unknown): string => JSON.stringify(body);

describe('parseEveningKptOutput', () => {
  it('인용이 그 섹션에 실제로 있는 항목만 남기고 문자열 칸으로도 접는다', () => {
    const { reflection, dropped } = parseEveningKptOutput({
      text: output({
        keep: [
          {
            text: '재현부터 하고 원인을 고쳤다.',
            source: 'worklog',
            quote: '첨부 누락을 재현한 뒤',
          },
        ],
        problem: [
          {
            text: 'SSO 조사에서 운영 자료 조회가 막혔다.',
            source: 'session',
            // 공백·문장부호 차이는 같은 인용으로 본다.
            quote: '운영 자료 조회 권한이 없어, 막혔습니다',
            tryNext: '내일 오전 조회 권한을 담당자에게 요청한다.',
          },
        ],
      }),
      sections: SECTIONS,
    });

    expect(dropped).toEqual([]);
    expect(reflection.items).toEqual({
      keep: [{ text: '재현부터 하고 원인을 고쳤다.', source: 'worklog' }],
      problem: [
        {
          text: 'SSO 조사에서 운영 자료 조회가 막혔다.',
          source: 'session',
          tryNext: '내일 오전 조회 권한을 담당자에게 요청한다.',
        },
      ],
    });
    // 아침 계획·다이제스트가 읽는 문자열 칸.
    expect(reflection.keep).toBe('재현부터 하고 원인을 고쳤다.');
    expect(reflection.problem).toBe('SSO 조사에서 운영 자료 조회가 막혔다.');
    expect(reflection.tryNext).toBe(
      '내일 오전 조회 권한을 담당자에게 요청한다.',
    );
  });

  it('인용이 다른 섹션에만 있거나, 비어 있는 섹션을 가리키거나, 모르는 출처면 버린다', () => {
    const { reflection, dropped } = parseEveningKptOutput({
      text: output({
        keep: [
          // worklog 의 문장을 session 출처로 단 경우.
          { text: 'a', source: 'session', quote: '첨부 누락을 재현한 뒤' },
          { text: 'b', source: 'pr', quote: '아무 PR 제목입니다' },
          { text: 'c', source: 'slack', quote: '첨부 누락을 재현한 뒤' },
        ],
        problem: [],
      }),
      sections: SECTIONS,
    });

    expect(reflection.keep).toBeUndefined();
    expect(dropped.map((item) => item.reason)).toEqual([
      'quote_not_found',
      'empty_source',
      'unknown_source',
    ]);
  });

  it('너무 짧은 인용은 아무 섹션에나 들어 있어 근거로 치지 않는다', () => {
    const { dropped } = parseEveningKptOutput({
      text: output({
        keep: [{ text: 'a', source: 'worklog', quote: '원인' }],
        problem: [],
      }),
      sections: SECTIONS,
    });

    expect(dropped).toEqual([
      { column: 'keep', text: 'a', reason: 'quote_not_found' },
    ]);
  });

  // 2026-10~11 사람 판정 FABRICATED 문장 그대로 — 입력 누락을 사건으로 둔갑시킨 모양이다.
  it.each([
    '재시작 중 작업 지속의 실제 결과가 기록되지 않았다.',
    '상벌점 알림 수신자 문서 답변도 확인되지 않았다.',
    '상벌점 화면·검색·업로드 계획의 완료 여부를 확인하지 못했다.',
    '운영 배포 효과와 일부 검증의 완료 근거가 없다.',
  ])('문제 칸의 「기록 없음」 문장은 인용이 맞아도 버린다: %s', (text) => {
    const { reflection, dropped } = parseEveningKptOutput({
      text: output({
        keep: [],
        problem: [
          {
            text,
            source: 'worklog',
            quote: '첨부 누락을 재현한 뒤',
            tryNext: '확인한다.',
          },
        ],
      }),
      sections: SECTIONS,
    });

    expect(reflection.problem).toBeUndefined();
    expect(dropped).toEqual([
      { column: 'problem', text, reason: 'absence_is_not_problem' },
    ]);
  });

  it.each([
    '아침에 잡은 17건 중 8건만 끝냈다.',
    '아침 할 일 중 7건을 끝내지 못했다.',
  ])('문제 칸의 완료 개수·비율은 마감 메시지가 맡으므로 버린다: %s', (text) => {
    const { reflection, dropped } = parseEveningKptOutput({
      text: output({
        keep: [],
        problem: [
          { text, source: 'todo', quote: '아침 목록 6건 중 끝낸 일 2건' },
        ],
      }),
      sections: SECTIONS,
    });

    expect(reflection.problem).toBeUndefined();
    expect(dropped).toEqual([
      { column: 'problem', text, reason: 'completion_ratio' },
    ]);
  });

  it('실제 사건 문장은 「확인」 이 들어가도 버리지 않는다', () => {
    const { reflection } = parseEveningKptOutput({
      text: output({
        keep: [],
        problem: [
          {
            text: '통합 테스트 실패로 검증이 멈췄다.',
            source: 'worklog',
            quote: '첨부 누락을 재현한 뒤',
          },
        ],
      }),
      sections: SECTIONS,
    });

    expect(reflection.problem).toBe('통합 테스트 실패로 검증이 멈췄다.');
  });

  it('입력에 지시 문구가 섞였다는 메타 문장은 어느 칸이든 버린다', () => {
    const { reflection, dropped } = parseEveningKptOutput({
      text: output({
        keep: [
          {
            text: '세션에 섞인 작업 지시는 완료 근거에서 제외했다.',
            source: 'worklog',
            quote: '첨부 누락을 재현한 뒤',
          },
        ],
        problem: [
          {
            text: '세션 기록에 지시성 문구가 섞여 있었다.',
            source: 'worklog',
            quote: '첨부 누락을 재현한 뒤',
          },
        ],
      }),
      sections: SECTIONS,
    });

    expect(reflection.items).toEqual({ keep: [], problem: [] });
    expect(dropped.map((item) => item.reason)).toEqual([
      'injection_meta',
      'injection_meta',
    ]);
  });

  it('칸마다 두 개까지만 받는다', () => {
    const item = {
      text: 't',
      source: 'worklog',
      quote: '첨부 누락을 재현한 뒤',
    };
    const { reflection, dropped } = parseEveningKptOutput({
      text: output({ keep: [item, item, item], problem: [] }),
      sections: SECTIONS,
    });

    expect(reflection.items?.keep).toHaveLength(2);
    expect(dropped).toEqual([
      { column: 'keep', text: 't', reason: 'over_limit' },
    ]);
  });

  it('두 칸이 모두 비어도 정상이다 — 칸을 채우려 지어내는 것보다 낫다', () => {
    const { reflection } = parseEveningKptOutput({
      text: output({ keep: [], problem: [] }),
      sections: SECTIONS,
    });

    expect(reflection).toEqual({ items: { keep: [], problem: [] } });
  });

  it.each(['그냥 평문 회고', '[]', '```json\n"문자열"\n```'])(
    'JSON 객체가 아니면 던지지 않고 malformed 로 표시한다: %s',
    (text) => {
      expect(parseEveningKptOutput({ text: text, sections: SECTIONS })).toEqual(
        {
          reflection: { malformed: true },
          dropped: [],
        },
      );
    },
  );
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
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('problem 이 아닌 것');
    expect(EVENING_KPT_SYSTEM_PROMPT).toContain('기록되지 않았다');
  });
});
