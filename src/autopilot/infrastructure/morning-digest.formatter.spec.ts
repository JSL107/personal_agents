import { AuthorTurnReason } from '../../github/domain/author-pr-signals.type';
import { MorningTodoLine } from '../../schedule/application/build-morning-todos.usecase';
import {
  DatedScheduleItemRecord,
  ScheduleSource,
  ScheduleStatus,
} from '../../schedule/domain/schedule.type';
import { buildScheduleItemRecord } from '../../schedule/domain/schedule-item.fixture';
import { WorkGroupKind } from '../../schedule/domain/work-group';
import {
  buildMorningScheduleSections,
  formatMorningDetail,
  formatMorningDigest,
  MorningDigestInput,
} from './morning-digest.formatter';

const todoLine = ({
  title,
  dayCount = 1,
  detail = null,
  reason = null,
  waitingOn = [],
}: {
  title: string;
  dayCount?: number;
  detail?: string | null;
  reason?: AuthorTurnReason | null;
  waitingOn?: string[];
}): MorningTodoLine => ({
  title,
  url: null,
  dayCount,
  detail,
  reason,
  waitingOn,
});

// 정리 거리(시작 안 한 일·기한 지난 노션 카드)는 월요일 아침에만 싣는다. base 의 11/4 는 수요일이다.
const MONDAY = '2026-11-02';

const numberedTodos = (count: number): MorningTodoLine[] =>
  Array.from({ length: count }, (_, index) =>
    todoLine({ title: `일${index}`, reason: 'CI 실패' }),
  );

const sectionsOf = (
  overrides: Partial<MorningDigestInput['todoSections']> = {},
): MorningDigestInput['todoSections'] => ({
  loadFailed: false,
  today: [],
  waiting: [],
  unstarted: [],
  stalled: [],
  backlogCount: 0,
  ...overrides,
});

const base = (
  overrides: Partial<MorningDigestInput> = {},
): MorningDigestInput => ({
  firedAtKst: '2026-11-04',
  approvalLabels: [],
  incidents: [],
  resolvedIncidents: [],
  postings: null,
  invest: null,
  todos: [],
  todoSections: {
    loadFailed: false,
    today: [],
    waiting: [],
    unstarted: [],
    stalled: [],
    backlogCount: 0,
  },
  planFailure: null,
  schedules: [],
  upcomingSchedules: [],
  overdueNotionSchedules: [],
  tracking: [],
  asset: null,
  study: null,
  portfolio: null,
  ...overrides,
});

describe('formatMorningDigest', () => {
  it('업무 노트를 읽지 못해 확인이 필요한 이유를 표시한다', () => {
    const unknown = todoLine({ title: '업무', detail: '업무 노트 확인 실패' });
    const output = formatMorningDigest(
      base({ todoSections: sectionsOf({ unknown: [unknown] }) }),
    );
    expect(output).toContain('업무 노트 확인 실패');
  });
  it('사용자가 내 차례로 정정한 항목은 확인 필요가 아닌 내 할 일로 표시한다', () => {
    const corrected = {
      ...todoLine({ title: '직접 정정한 일' }),
      corrected: true as const,
    };
    const output = formatMorningDigest(
      base({ todoSections: sectionsOf({ today: [corrected] }) }),
    );
    expect(output).toContain('내 할 일 (직접 정정)');
  });
  it('같은 일 후보에서 원본 PR과 각 차례를 모두 보여 준다', () => {
    const group: MorningTodoLine = {
      ...todoLine({ title: '쿠폰', reason: 'CI 실패' }),
      groupKind: WorkGroupKind.CANDIDATE,
      members: [
        {
          title: '운영',
          url: 'https://github.com/a/b/pull/1603',
          turn: 'MY_TURN' as const,
          reason: 'CI 실패' as const,
        },
        {
          title: '개발',
          url: 'https://github.com/a/b/pull/1604',
          turn: 'WAITING_OTHERS' as const,
          reason: '리뷰 대기' as const,
        },
      ],
    };
    const output = formatMorningDigest(
      base({ todoSections: sectionsOf({ today: [group] }) }),
    );
    expect(output).toContain('같은 일인지 확인 필요');
    expect(output).toContain('https://github.com/a/b/pull/1603');
    expect(output).toContain('https://github.com/a/b/pull/1604');
    expect(output).toContain('답 기다림');
  });
  it('차례가 불확실한 일은 확인 필요 칸에 싣고 초과 건수도 표시한다', () => {
    const unknown = Array.from({ length: 5 }, (_, index) =>
      todoLine({ title: `확인${index}` }),
    );
    const input = base({ todoSections: sectionsOf({ unknown }) });
    const main = formatMorningDigest(input);
    expect(main).toContain('확인 필요');
    expect(main).toContain('확인0');
    expect(main).toContain('외 2개');
    expect(formatMorningDetail(input)).toContain('확인4');
  });
  it('머리줄에 먼저 할 일을 쓰고 칸을 순서대로 낸다', () => {
    expect(
      formatMorningDigest(
        base({
          todoSections: {
            loadFailed: false,
            today: [
              {
                ...todoLine({
                  title: '상벌점 입장 링크 확인',
                  reason: '승인됨',
                }),
                url: 'https://g/1',
              },
              todoLine({
                title: '공지 첨부파일 저장 오류 고치기',
                dayCount: 3,
                reason: 'CI 실패',
              }),
            ],
            waiting: [],
            unstarted: [],
            stalled: [],
            backlogCount: 0,
          },
          incidents: [{ label: '포트폴리오 사이트 발행 실패', dayCount: 2 }],
          resolvedIncidents: ['아침신문'],
          schedules: ['• 14:00 팀 회의'],
          invest: { buyCount: 2, sellCount: 1 },
        }),
      ),
    ).toBe(
      [
        '☀️ *11/4(수) 아침* · 먼저 <https://g/1|상벌점 입장 링크 확인> → 머지만 하면 끝 · 🔴 장애: 포트폴리오 사이트 발행 실패',
        '',
        '*그다음 할 것*',
        '• 공지 첨부파일 저장 오류 고치기 → CI 고치기',
        '',
        '*어제 장애*',
        '• 포트폴리오 사이트 발행 실패 (2일째)',
        '• 아침신문, 지금은 복구됨',
        '',
        '*오늘 날짜 잡힌 일*',
        '• 14:00 팀 회의',
        '',
        '*그 밖에*',
        '• 투자: 오늘 시가 매수 2, 매도 1 예정',
      ].join('\n'),
    );
  });
  it('실패와 빈 계획을 구분한다', () => {
    const failed = formatMorningDigest(
      base({ todos: null, planFailure: '시간 초과' }),
    );
    expect(failed).toContain('*지금 내가 할 것*\n• 지금 내 차례인 일이 없어요');
    expect(failed).toContain('*어제 장애*\n• 오늘 계획 생성 실패');
    expect(formatMorningDigest(base())).toContain(
      '• 지금 내 차례인 일이 없어요',
    );
    expect(formatMorningDigest(base())).not.toContain('*어제 장애*');
  });
  it('업무 노트를 쓰지 못한 경우 보고에 이유를 표시한다', () => {
    const result = formatMorningDigest(
      base({
        workContextNotice:
          '업무 노트를 읽지 못해 이번 계획에 반영하지 못했습니다.',
      }),
    );
    expect(result).toContain(
      '업무 노트를 읽지 못해 이번 계획에 반영하지 못했습니다.',
    );
  });
  it('첫 건은 머리줄에, 그다음 3건만 본문에 싣고 나머지는 건수로 접는다', () => {
    const text = formatMorningDigest(
      base({ todoSections: sectionsOf({ today: numberedTodos(7) }) }),
    );
    expect(text.split('\n')[0]).toContain('먼저 일0 → CI 고치기');
    expect(text).toContain(
      '*그다음 할 것*\n• 일1 → CI 고치기\n• 일2 → CI 고치기\n• 일3 → CI 고치기\n• 외 3개 (목록은 댓글에)',
    );
    expect(text).not.toContain('• 일4');
    expect(text).not.toContain('• 일0');
  });

  it('할 일이 4건이면 본문에 다 실려 접는 줄이 없다', () => {
    const text = formatMorningDigest(
      base({ todoSections: sectionsOf({ today: numberedTodos(4) }) }),
    );
    expect(text).toContain('• 일3 → CI 고치기');
    expect(text).not.toContain('외 ');
    expect(text).not.toContain('목록은 댓글에');
  });

  it('끝내기 쉬운 순으로 온 할 일은 사유마다 다음 행동으로 적는다', () => {
    const text = formatMorningDigest(
      base({
        todoSections: sectionsOf({
          today: [
            todoLine({ title: '충돌', reason: '충돌 있음' }),
            todoLine({ title: '승인', reason: '승인됨' }),
            todoLine({ title: '미관측' }),
          ],
        }),
      }),
    );
    expect(text.split('\n')[0]).toContain('먼저 충돌 → 충돌 풀기');
    expect(text).toContain('• 승인 → 머지만 하면 끝');
    expect(text).toContain('• 미관측 → 상태 확인 필요');
    expect(text).not.toContain('일째, ');
  });

  it('판정 못 한 일은 머리줄 「먼저」로 세우지 않고 본문 첫 줄부터 싣는다', () => {
    const text = formatMorningDigest(
      base({
        todoSections: sectionsOf({
          today: [
            todoLine({ title: '미관측' }),
            todoLine({ title: '노션 카드' }),
          ],
        }),
      }),
    );
    expect(text.split('\n')[0]).not.toContain('먼저');
    expect(text).toContain(
      '*지금 내가 할 것*\n• 미관측 → 상태 확인 필요\n• 노션 카드 → 상태 확인 필요',
    );
  });

  it('첫 줄에는 가장 급한 장애 이름을 쓰고 계획 실패도 장애로 센다', () => {
    expect(
      formatMorningDigest(
        base({
          incidents: [{ label: '공고 수집 멈춤', dayCount: null }],
          approvalLabels: ['블로그 후보'],
          postings: [{ company: 'A', title: '개발자' }],
        }),
      ),
    ).toContain(
      '☀️ *11/4(수) 아침* · 🔴 장애: 공고 수집 멈춤 · ✋ 승인 1 · 공고 1',
    );
    expect(
      formatMorningDigest(base({ todos: null, planFailure: '시간 초과' })),
    ).toContain('☀️ *11/4(수) 아침* · 🔴 장애: 오늘 계획 생성 실패');
  });
  it('장애가 없으면 첫 승인 이름이나 공고 회사명을 첫 줄에 쓴다', () => {
    expect(
      formatMorningDigest(base({ approvalLabels: ['블로그 후보'] })).split(
        '\n',
      )[0],
    ).toContain('✋ 승인 1 (블로그 후보)');
    expect(
      formatMorningDigest(
        base({ postings: [{ company: '하마랩', title: '개발자' }] }),
      ).split('\n')[0],
    ).toContain('공고 1: 하마랩');
  });
  it('빈 칸은 그리지 않고 공고의 외 N은 회사 수로 센다', () => {
    const text = formatMorningDigest(
      base({
        postings: [
          { company: 'A', title: '1' },
          { company: 'A', title: '2' },
          { company: 'B', title: '3' },
          { company: 'C', title: '4' },
        ],
      }),
    );
    expect(text).toContain('A · B 외 1');
    expect(text).not.toContain('*어제 장애*');
    expect(text).not.toContain('*오늘 날짜 잡힌 일*');
    expect(text).not.toContain('*이번 주 정리*');
    expect(text).not.toContain('*다가오는 마감*');
  });
  it('다가오는 마감과 자산은 지정된 칸에 한 줄씩 싣는다', () => {
    const text = formatMorningDigest(
      base({
        upcomingSchedules: ['• 11/7(토) 이력서 제출 (D-3)'],
        asset: '140만원 · 매입가 대비 +25%',
      }),
    );
    expect(text).toContain('*다가오는 마감*\n• 11/7(토) 이력서 제출 (D-3)');
    expect(text).toContain('*그 밖에*\n• 자산: 140만원 · 매입가 대비 +25%');
  });

  it('업무 추적 줄은 그 밖에 칸 맨 앞에 붙는다', () => {
    const text = formatMorningDigest(
      base({
        tracking: ['새 후보 2건'],
        asset: '1,000원',
      }),
    );
    expect(text).toContain('*그 밖에*\n• 새 후보 2건\n• 자산: 1,000원');
    expect(text).not.toContain('진행 중 1건');
  });

  it('남 답 기다리는 일은 3줄까지만 쓰고 0개면 칸을 뺀다', () => {
    const waiting = Array.from({ length: 5 }, (_, index) =>
      todoLine({ title: `대기 ${index}` }),
    );
    const text = formatMorningDigest(
      base({ todoSections: sectionsOf({ waiting }) }),
    );
    expect(text).toContain(
      '*남 답 기다리는 것 5개*\n• 대기 0 → 답 기다림\n• 대기 1 → 답 기다림\n• 대기 2 → 답 기다림\n• 외 2개 (목록은 댓글에)',
    );
    expect(text).not.toContain('• 대기 3');
    expect(formatMorningDigest(base())).not.toContain('남 답 기다리는 것');
  });

  it('기다리는 리뷰어가 있으면 이름과 기간을 붙이고 단순 리뷰 대기는 기간을 뺀다', () => {
    const text = formatMorningDigest(
      base({
        todoSections: sectionsOf({
          waiting: [
            todoLine({
              title: '리뷰',
              detail: '리뷰 요청 후 3일째 답 없음',
              waitingOn: ['kim', 'lee'],
            }),
            todoLine({ title: '이름 모름', detail: '리뷰 대기' }),
          ],
        }),
      }),
    );
    expect(text).toContain(
      '• 리뷰 → kim·lee 답 기다림 (리뷰 요청 후 3일째 답 없음)',
    );
    expect(text).toContain('• 이름 모름 → 답 기다림');
    expect(text).not.toContain('(리뷰 대기)');
  });

  it('월요일에는 시작 안 한 일을 수만 표시하고 0개면 줄을 뺀다', () => {
    const text = formatMorningDigest(
      base({
        firedAtKst: MONDAY,
        todoSections: {
          loadFailed: false,
          today: [],
          waiting: [],
          unstarted: [todoLine({ title: '첫째' }), todoLine({ title: '둘째' })],
          stalled: [],
          backlogCount: 0,
        },
      }),
    );
    expect(text).toContain('• 시작 안 한 일 2개 (목록은 댓글에)');
    expect(text).not.toContain('• 첫째');
    expect(formatMorningDigest(base({ firedAtKst: MONDAY }))).not.toContain(
      '시작 안 한 일',
    );
  });

  it('월요일이 아니면 시작 안 한 일·기한 지난 노션 카드를 본문·댓글 어디에도 싣지 않는다', () => {
    const input = base({
      todoSections: sectionsOf({
        unstarted: [todoLine({ title: '첫째' })],
        backlogCount: 9,
      }),
      overdueNotionSchedules: ['• 낡은 카드 (30일 지남)'],
    });
    const text = formatMorningDigest(input);
    const detail = formatMorningDetail(input);
    expect(text).not.toContain('시작 안 한 일');
    expect(text).not.toContain('노션 카드');
    expect(detail).not.toContain('시작 안 한 일');
    expect(detail).not.toContain('낡은 카드');
  });

  it('멈춘 일은 수만 쓰고, 시작 안 한 일 수에는 백로그 건수도 더한다', () => {
    const text = formatMorningDigest(
      base({
        firedAtKst: MONDAY,
        todoSections: {
          loadFailed: false,
          today: [],
          waiting: [],
          unstarted: [todoLine({ title: '진행 중 카드' })],
          stalled: [todoLine({ title: '오래된 초안' })],
          backlogCount: 11,
        },
      }),
    );
    expect(text).toContain(
      '• 멈춘 일 1개 · 시작 안 한 일 12개 (목록은 댓글에)',
    );
    expect(text).not.toContain('오래된 초안');
  });

  it('저장소 실패는 불러오기 실패만 쓰고 PM 장애로 세지 않는다', () => {
    const text = formatMorningDigest(
      base({
        todoSections: {
          loadFailed: true,
          today: [],
          waiting: [],
          unstarted: [],
          stalled: [],
          backlogCount: 0,
        },
      }),
    );
    expect(text).toContain(
      '*지금 내가 할 것*\n• 오늘 할 일을 불러오지 못했어요',
    );
    expect(text).not.toContain('오늘 계획 생성 실패');
    expect(text).not.toContain('*어제 장애*');
  });

  it('일수는 어디에도 적지 않는다', () => {
    const text = formatMorningDigest(
      base({
        todoSections: sectionsOf({
          today: [todoLine({ title: '오래된 일', dayCount: 9 })],
          waiting: [todoLine({ title: '리뷰', dayCount: 5 })],
        }),
      }),
    );
    expect(text).not.toContain('9일째');
    expect(text).not.toContain('5일째');
  });

  it('같은 업무는 머리줄과 본문에 겹쳐 나오지 않고 각 칸에 한 번만 나타난다', () => {
    const text = formatMorningDigest(
      base({
        todoSections: sectionsOf({
          today: [todoLine({ title: '첫 일' }), todoLine({ title: '둘째 일' })],
          waiting: [todoLine({ title: '상대 차례' })],
          unstarted: [todoLine({ title: '시작 전' })],
        }),
      }),
    );
    expect(text.match(/첫 일/g)).toHaveLength(1);
    expect(text.match(/• 둘째 일/g)).toHaveLength(1);
    expect(text.match(/• 상대 차례/g)).toHaveLength(1);
    expect(text).not.toContain('• 시작 전');
  });

  it('월요일에는 기한 지난 노션 카드를 건수만 이번 주 정리 칸에 싣는다', () => {
    const text = formatMorningDigest(
      base({
        firedAtKst: MONDAY,
        overdueNotionSchedules: ['• 낡은 카드 (30일 지남)', '• 또 낡음'],
      }),
    );
    expect(text).toContain(
      '*이번 주 정리*\n• 기한 지난 노션 카드 2개 (목록은 댓글에)',
    );
    expect(text).not.toContain('낡은 카드');
  });
});

describe('formatMorningDetail', () => {
  it('지금 내가 할 것 전체는 본문에 다 안 실릴 때(5건부터)만 싣는다', () => {
    const four = formatMorningDetail(
      base({ todoSections: sectionsOf({ today: numberedTodos(4) }) }),
    );
    expect(four).not.toContain('지금 내가 할 것 전체');
    const five = formatMorningDetail(
      base({ todoSections: sectionsOf({ today: numberedTodos(5) }) }),
    );
    expect(five).toContain(
      '*지금 내가 할 것 전체*\n• 일0 → CI 고치기\n• 일1 → CI 고치기\n• 일2 → CI 고치기\n• 일3 → CI 고치기\n• 일4 → CI 고치기',
    );
  });

  it('남 답 기다리는 것은 본문 상한을 넘을 때만 전체를 싣는다', () => {
    const waiting = (count: number) =>
      formatMorningDetail(
        base({
          todoSections: sectionsOf({
            waiting: Array.from({ length: count }, (_, index) =>
              todoLine({ title: `대기${index}`, waitingOn: ['kim'] }),
            ),
          }),
        }),
      );
    expect(waiting(3)).toBe('');
    expect(waiting(4)).toContain(
      '*남 답 기다리는 것 전체*\n• 대기0 → kim 답 기다림',
    );
    expect(waiting(4)).toContain('• 대기3 → kim 답 기다림');
  });

  it('월요일에는 멈춘 일·시작 안 한 일·기한 지난 노션 카드를 목록으로 싣는다', () => {
    const text = formatMorningDetail(
      base({
        firedAtKst: MONDAY,
        todoSections: sectionsOf({
          stalled: [
            todoLine({ title: '오래된 초안', detail: '20일째 움직임 없음' }),
          ],
          unstarted: [todoLine({ title: '시작 전 카드' })],
          backlogCount: 4,
        }),
        overdueNotionSchedules: ['• 낡은 카드 (30일 지남)'],
      }),
    );
    expect(text).toContain('*멈춘 일*\n• 오래된 초안 (20일째 움직임 없음)');
    expect(text).toContain(
      '*시작 안 한 일*\n• 시작 전 카드\n• 시작 전 백로그 4건',
    );
    expect(text).toContain('*기한 지난 노션 카드*');
    expect(text).toContain('• 낡은 카드 (30일 지남)');
    expect(text).not.toContain('일째, ');
  });
});

describe('buildMorningScheduleSections', () => {
  const today = new Date('2026-11-04T00:00:00Z');
  const windowEnd = new Date('2026-11-11T00:00:00Z');
  const dated = (
    overrides: Partial<DatedScheduleItemRecord>,
  ): DatedScheduleItemRecord =>
    ({
      ...buildScheduleItemRecord({ status: ScheduleStatus.OPEN }),
      dueDate: today,
      ...overrides,
    }) as DatedScheduleItemRecord;

  it('에이전트 예약 점검은 빼고 기한 지난 노션 카드는 정리 거리로 나눈다', () => {
    const sections = buildMorningScheduleSections({
      items: [
        dated({ id: 1, title: '직접 잡은 일', source: ScheduleSource.MANUAL }),
        dated({
          id: 2,
          title: '에이전트 점검',
          source: ScheduleSource.CLAUDE_SESSION,
        }),
        dated({
          id: 3,
          title: '클라우드 점검',
          source: ScheduleSource.CLAUDE_CLOUD,
        }),
        dated({
          id: 4,
          title: '낡은 카드',
          source: ScheduleSource.NOTION_TASK,
          dueDate: new Date('2026-10-20T00:00:00Z'),
        }),
        dated({
          id: 5,
          title: '오늘 마감 카드',
          source: ScheduleSource.NOTION_TASK,
        }),
      ],
      today,
      windowEnd,
    });

    expect(sections.today.join('\n')).toContain('직접 잡은 일');
    expect(sections.today.join('\n')).toContain('오늘 마감 카드');
    expect(sections.today.join('\n')).not.toContain('점검');
    expect(sections.today.join('\n')).not.toContain('낡은 카드');
    expect(sections.overdueNotion).toEqual(['• 낡은 카드 (15일 지남)']);
    expect(sections.upcoming).toEqual([]);
  });

  it('다가오는 마감에서도 에이전트 점검은 뺀다', () => {
    const sections = buildMorningScheduleSections({
      items: [
        dated({
          id: 1,
          title: '다음 주 제출',
          source: ScheduleSource.MANUAL,
          dueDate: new Date('2026-11-07T00:00:00Z'),
        }),
        dated({
          id: 2,
          title: '다음 주 점검',
          source: ScheduleSource.CLAUDE_SESSION,
          dueDate: new Date('2026-11-07T00:00:00Z'),
        }),
      ],
      today,
      windowEnd,
    });
    expect(sections.upcoming).toHaveLength(1);
    expect(sections.upcoming[0]).toContain('다음 주 제출');
    expect(sections.upcoming[0]).toContain('(D-3)');
  });
});
