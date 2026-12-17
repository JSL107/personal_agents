import { WorkGroupKind } from '../../schedule/domain/work-group';
import {
  EveningDigestInput,
  formatEveningDigest,
  formatEveningDoneDetail,
} from './evening-digest.formatter';

const base = (
  overrides: Partial<EveningDigestInput> = {},
): EveningDigestInput => ({
  firedAtKst: '2026-11-04',
  mergedPrCount: 4,
  keep: null,
  problem: null,
  tryNext: null,
  retroFailure: null,
  invest: null,
  carriedApprovalCount: 0,
  incidents: [],
  ...overrides,
});

describe('formatEveningDigest', () => {
  it('조회 경고가 있어도 그 밖에를 맨 아래에 둔다', () => {
    const text = formatEveningDigest(
      base({ evidenceNotice: '조회 경고', carriedApprovalCount: 2 }),
    );
    expect(text.indexOf('조회 경고')).toBeLessThan(text.indexOf('*그 밖에*'));
    expect(text.endsWith('• 승인 대기 2장')).toBe(true);
  });

  it('spec 예시의 한 일, 못 한 일, 숫자를 그대로 낸다', () => {
    const text = formatEveningDigest({
      ...base(),
      todoSummary: {
        loadFailed: false,
        hasMorningList: true,
        done: [
          {
            title: '작업 현황 정리',
            url: null,
            detail: null,
            outsideMorningList: false,
            project: '노션',
          },
          {
            title: '학교 관리자 화면',
            url: null,
            detail: null,
            outsideMorningList: false,
            project: 'sbe-web',
          },
        ],
        extraMergedPrCount: 0,
        notDone: [
          {
            title: '알림 설정 화면 고치기',
            url: null,
            detail: '충돌 풀기',
            outsideMorningList: false,
            project: 'sbe-web',
          },
          {
            title: '공지 첨부파일 저장 오류',
            url: null,
            detail: '답 기다림',
            outsideMorningList: false,
            project: 'sbe-web',
          },
          {
            title: '상벌점 입장 링크',
            url: null,
            detail: '답 기다림',
            outsideMorningList: false,
            project: 'sbe-web',
          },
        ],
        ratio: { done: 2, total: 3 },
        waiting: {
          count: 2,
          atLeast: false,
          longest: '리뷰 요청 후 3일째 답 없음',
        },
        backlog: { myTurn: 1, waiting: 2, unknown: 0 },
      },
    } as EveningDigestInput);
    expect(text).toContain(
      '*한 일 2건* (전체 목록은 댓글에)\n• 노션 1건: 작업 현황 정리\n• sbe-web 1건: 학교 관리자 화면',
    );
    expect(text).toContain(
      '*못 한 일*\n• 알림 설정 화면 고치기 → 충돌 풀기\n• 공지 첨부파일 저장 오류 → 답 기다림\n• 상벌점 입장 링크 → 답 기다림',
    );
    expect(text).toContain(
      '*숫자로 보면*\n• 집계 대상 아침 할 일 3개 중 2개 끝냄 (67%)\n• 남을 기다린 일 2개, 가장 긴 것은 리뷰 요청 후 3일째 답 없음\n• 밀린 일 3개: 내 차례 1개, 남 기다림 2개, 확인 못 함 0개',
    );
    expect(text).not.toContain('• PR 4건 머지');
  });
  const doneSummary = (
    done: { title: string; outsideMorningList: boolean; project?: string }[],
  ): NonNullable<EveningDigestInput['todoSummary']> => ({
    loadFailed: false,
    hasMorningList: true,
    done: done.map((line) => ({
      project: 'repo-a',
      ...line,
      url: null,
      detail: null,
    })),
    extraMergedPrCount: 0,
    notDone: [],
    ratio: null,
    waiting: null,
    backlog: null,
  });
  it('확인 전인 같은 일 후보가 완료율에서 빠졌음을 알린다', () => {
    const text = formatEveningDigest({
      ...base(),
      todoSummary: { ...doneSummary([]), hasUnconfirmedGroups: true },
    });
    expect(text).toContain('같은 일인지 확인 중인 항목은 완료율에서 제외');
  });
  it('한 일은 저장소별로 묶어 건수와 첫 제목만 쓰고 머지 PR 줄이 먼저 온다', () => {
    const projects = ['a', 'a', 'a', 'b', 'b', 'c'];
    const text = formatEveningDigest({
      ...base(),
      todoSummary: {
        ...doneSummary(
          projects.map((project, index) => ({
            title: `업무 ${index + 1}`,
            outsideMorningList: false,
            project,
          })),
        ),
        extraMergedPrCount: 2,
      },
    });
    expect(text).toContain(
      '*한 일 6건* (전체 목록은 댓글에)\n• 할 일과 연결 안 된 머지 PR 2건\n• a 3건: 업무 1 외\n• b 2건: 업무 4 외\n• c 1건: 업무 6',
    );
    expect(text).not.toContain('업무 2');
  });
  it('묶음은 건수 많은 순으로 4개까지만 쓰고 나머지는 그 밖에 N건으로 접는다', () => {
    const projects = ['p1', 'p1', 'p1', 'p2', 'p2', 'p3', 'p4', 'p5', 'p6'];
    const text = formatEveningDigest({
      ...base(),
      todoSummary: doneSummary(
        projects.map((project, index) => ({
          title: `업무 ${index + 1}`,
          outsideMorningList: false,
          project,
        })),
      ),
    });
    expect(text).toContain(
      '*한 일 9건* (전체 목록은 댓글에)\n• p1 3건: 업무 1 외\n• p2 2건: 업무 4 외\n• p3 1건: 업무 6\n• p4 1건: 업무 7\n• 그 밖에 2건',
    );
    expect(text).not.toContain('p5');
    expect(text).not.toContain('p6');
  });
  it('묶음이 4개 이하면 그 밖에 줄을 내지 않고 PR 조회 실패도 맨 앞에 알린다', () => {
    const text = formatEveningDigest({
      ...base(),
      mergedPrCount: null,
      todoSummary: doneSummary([
        { title: '안 1', outsideMorningList: false },
        { title: '밖 1', outsideMorningList: true, project: 'repo-b' },
      ]),
    });
    expect(text).toContain(
      '*한 일 2건* (전체 목록은 댓글에)\n• 머지한 PR을 확인하지 못했어요\n• repo-a 1건: 안 1\n• repo-b 1건: 밖 1',
    );
    expect(text).not.toContain('그 밖에');
    expect(text).not.toContain('아침 목록 밖');
  });
  it('이름 표에 있는 저장소는 사람이 읽는 이름으로, 없는 저장소는 그대로 쓴다', () => {
    const text = formatEveningDigest({
      ...base(),
      todoSummary: doneSummary([
        {
          title: '알림 정리',
          outsideMorningList: false,
          project: 'sbe-spinoff-workspace',
        },
        { title: '새 일', outsideMorningList: false, project: 'new-repo' },
      ]),
    });
    expect(text).toContain('• 상벌점·스핀오프 1건: 알림 정리');
    expect(text).toContain('• new-repo 1건: 새 일');
  });
});

describe('formatEveningDoneDetail', () => {
  it('본문 한도를 넘긴 미완료 그룹도 댓글에 모든 원본 링크를 보존한다', () => {
    const plain = Array.from({ length: 5 }, (_, index) => ({
      title: `일 ${index}`,
      url: null,
      detail: null,
      outsideMorningList: false,
      project: 'api',
    }));
    const summary: NonNullable<EveningDigestInput['todoSummary']> = {
      loadFailed: false,
      hasMorningList: true,
      done: [],
      extraMergedPrCount: 0,
      notDone: [
        ...plain,
        {
          title: '쿠폰',
          url: null,
          detail: null,
          outsideMorningList: false,
          project: 'api',
          groupKind: WorkGroupKind.CONFIRMED,
          members: [
            {
              title: '개발',
              url: 'https://github.com/acme/api/pull/1603',
              completed: false,
              turn: 'MY_TURN',
            },
            {
              title: '운영',
              url: 'https://github.com/acme/api/pull/1604',
              completed: false,
              turn: 'WAITING_OTHERS',
            },
          ],
        },
      ],
      ratio: null,
      waiting: null,
      backlog: null,
    };
    expect(formatEveningDigest(base({ todoSummary: summary }))).toContain(
      '전체 목록은 댓글에',
    );
    const detail = formatEveningDoneDetail(summary);
    expect(detail).toContain('*못 한 일 전체*');
    expect(detail).toContain('https://github.com/acme/api/pull/1603');
    expect(detail).toContain('https://github.com/acme/api/pull/1604');
    expect(detail).toContain('→ 내 할 일');
    expect(detail).toContain('→ 답 기다림');
  });
  it('답 대기와 확인 필요 그룹이 본문 한도를 넘으면 댓글에 원본을 보존한다', () => {
    const groups = Array.from({ length: 6 }, (_, index) => ({
      title: `그룹 ${index}`,
      url: null,
      detail: null,
      outsideMorningList: false,
      project: 'api',
      groupKind: WorkGroupKind.CONFIRMED as const,
      members: [
        {
          title: 'PR',
          url: `https://github.com/acme/api/pull/${index + 1}`,
          completed: false,
          turn: 'WAITING_OTHERS' as const,
        },
      ],
    }));
    const summary: NonNullable<EveningDigestInput['todoSummary']> = {
      loadFailed: false,
      hasMorningList: true,
      done: [],
      extraMergedPrCount: 0,
      notDone: [],
      waitingGroups: groups,
      unknownGroups: groups,
      ratio: null,
      waiting: null,
      backlog: null,
    };
    const main = formatEveningDigest(base({ todoSummary: summary }));
    expect(main).toContain('외 1개 (전체 목록은 댓글에)');
    expect(main).not.toContain('https://github.com/acme/api/pull/6');
    const detail = formatEveningDoneDetail(summary);
    expect(detail).toContain('*답 기다리는 일 전체*');
    expect(detail).toContain('*확인 필요한 일 전체*');
    expect(detail).toContain('https://github.com/acme/api/pull/6');
  });
  it('확정 그룹의 두 PR 링크와 완료 상태를 모두 보여 준다', () => {
    const summary: NonNullable<EveningDigestInput['todoSummary']> = {
      loadFailed: false,
      hasMorningList: true,
      done: [
        {
          title: '쿠폰 적용',
          url: null,
          detail: null,
          outsideMorningList: false,
          project: 'api',
          groupKind: WorkGroupKind.CONFIRMED,
          members: [
            {
              title: '개발',
              url: 'https://github.com/acme/api/pull/1603',
              completed: true,
              turn: 'MY_TURN',
            },
            {
              title: '운영',
              url: 'https://github.com/acme/api/pull/1604',
              completed: true,
              turn: 'WAITING_OTHERS',
            },
          ],
        },
      ],
      extraMergedPrCount: 0,
      notDone: [],
      ratio: { done: 1, total: 1 },
      waiting: null,
      backlog: null,
    };
    const text = formatEveningDoneDetail(summary);
    expect(text).toContain('https://github.com/acme/api/pull/1603');
    expect(text).toContain('https://github.com/acme/api/pull/1604');
    expect(text).toContain('→ 완료');
  });

  it('후보 그룹은 확인 필요와 원본별 상태를 보여 준다', () => {
    const summary: NonNullable<EveningDigestInput['todoSummary']> = {
      loadFailed: false,
      hasMorningList: true,
      done: [],
      extraMergedPrCount: 0,
      notDone: [
        {
          title: '쿠폰 적용',
          url: null,
          detail: null,
          outsideMorningList: false,
          project: 'api',
          groupKind: WorkGroupKind.CANDIDATE,
          members: [
            {
              title: '개발',
              url: 'https://github.com/acme/api/pull/1603',
              completed: true,
              turn: 'MY_TURN',
            },
            {
              title: '운영',
              url: 'https://github.com/acme/api/pull/1604',
              completed: false,
              turn: 'WAITING_OTHERS',
            },
          ],
        },
      ],
      ratio: null,
      waiting: null,
      backlog: null,
    };
    const text = formatEveningDigest(base({ todoSummary: summary }));
    expect(text).toContain('같은 일인지 확인 필요');
    expect(text).toContain('https://github.com/acme/api/pull/1603');
    expect(text).toContain('https://github.com/acme/api/pull/1604');
    expect(text).toContain('→ 답 기다림');
  });
  it('승인 대기 그룹의 두 원본을 못 한 일과 분리해 보여 준다', () => {
    const summary: NonNullable<EveningDigestInput['todoSummary']> = {
      loadFailed: false,
      hasMorningList: true,
      done: [],
      extraMergedPrCount: 0,
      notDone: [],
      waitingGroups: [
        {
          title: '쿠폰 적용',
          url: null,
          detail: null,
          outsideMorningList: false,
          project: 'api',
          groupKind: WorkGroupKind.CONFIRMED,
          members: [
            {
              title: '개발',
              url: 'https://github.com/acme/api/pull/1603',
              completed: false,
              turn: 'WAITING_OTHERS',
            },
            {
              title: '운영',
              url: 'https://github.com/acme/api/pull/1604',
              completed: false,
              turn: 'WAITING_OTHERS',
            },
          ],
        },
      ],
      ratio: null,
      waiting: { count: 1, atLeast: false, longest: null },
      backlog: null,
    };
    const text = formatEveningDigest(base({ todoSummary: summary }));
    expect(text).toContain('*답 기다리는 일*');
    expect(text).toContain('https://github.com/acme/api/pull/1603');
    expect(text).toContain('https://github.com/acme/api/pull/1604');
    expect(text).not.toContain('*못 한 일*');
  });
  it('차례를 확인하지 못한 그룹의 원본 링크와 상태를 보존한다', () => {
    const summary: NonNullable<EveningDigestInput['todoSummary']> = {
      loadFailed: false,
      hasMorningList: true,
      done: [],
      extraMergedPrCount: 0,
      notDone: [],
      unknownGroups: [
        {
          title: '쿠폰',
          url: null,
          detail: null,
          outsideMorningList: false,
          project: 'api',
          groupKind: WorkGroupKind.CANDIDATE,
          members: [
            {
              title: '개발',
              url: 'https://github.com/acme/api/pull/1603',
              completed: false,
              turn: 'UNKNOWN',
            },
            {
              title: '운영',
              url: 'https://github.com/acme/api/pull/1604',
              completed: false,
              turn: 'UNKNOWN',
            },
          ],
        },
      ],
      ratio: null,
      waiting: null,
      backlog: null,
    };
    const text = formatEveningDigest(base({ todoSummary: summary }));
    expect(text).toContain('*확인 필요한 일*');
    expect(text).toContain('https://github.com/acme/api/pull/1603');
    expect(text).toContain('https://github.com/acme/api/pull/1604');
    expect(text).toContain('→ 확인 필요');
  });
  const summaryOf = (
    done: { title: string; outsideMorningList: boolean }[],
    overrides: Partial<NonNullable<EveningDigestInput['todoSummary']>> = {},
  ): NonNullable<EveningDigestInput['todoSummary']> => ({
    loadFailed: false,
    hasMorningList: true,
    done: done.map((line) => ({
      ...line,
      project: 'repo-a',
      url: null,
      detail: null,
    })),
    extraMergedPrCount: 0,
    notDone: [],
    ratio: null,
    waiting: null,
    backlog: null,
    ...overrides,
  });
  it('아침 목록 밖 일은 줄마다 꼬리 대신 소제목 한 줄 아래에 모은다', () => {
    const text = formatEveningDoneDetail(
      summaryOf([
        { title: '밖 1', outsideMorningList: true },
        { title: '안 1', outsideMorningList: false },
        { title: '밖 2', outsideMorningList: true },
      ]),
    );
    expect(text).toBe('*한 일 전체*\n• 안 1\n_아침 목록 밖_\n• 밖 1\n• 밖 2');
    expect(text).not.toContain('(아침 목록 밖)');
  });
  it('한 일이 전부 아침 목록 밖이면 소제목은 한 번만 나온다', () => {
    const text = formatEveningDoneDetail(
      summaryOf(
        Array.from({ length: 5 }, (_, index) => ({
          title: `밖 ${index + 1}`,
          outsideMorningList: true,
        })),
      ),
    );
    expect(text.split('아침 목록 밖')).toHaveLength(2);
    expect(text).toContain('*한 일 전체*\n_아침 목록 밖_\n• 밖 1');
  });
  it('전체 목록은 줄 수를 자르지 않는다', () => {
    const text = formatEveningDoneDetail(
      summaryOf([
        ...Array.from({ length: 5 }, (_, index) => ({
          title: `안 ${index + 1}`,
          outsideMorningList: false,
        })),
        ...Array.from({ length: 4 }, (_, index) => ({
          title: `밖 ${index + 1}`,
          outsideMorningList: true,
        })),
      ]),
    );
    expect(text).toContain('• 안 5\n_아침 목록 밖_\n• 밖 1');
    expect(text).toContain('• 밖 4');
    expect(text).not.toContain('• 외 ');
  });
  it('한 일이 없거나 조회에 실패하면 빈 문자열이다', () => {
    expect(formatEveningDoneDetail(undefined)).toBe('');
    expect(formatEveningDoneDetail(summaryOf([]))).toBe('');
    expect(
      formatEveningDoneDetail(
        summaryOf([{ title: '안 1', outsideMorningList: false }], {
          loadFailed: true,
        }),
      ),
    ).toBe('');
  });
});

describe('formatEveningDigest (조회 실패·회고)', () => {
  it('조회 실패면 기존 PR 줄을 복원하고 목록 숫자를 쓰지 않는다', () => {
    const text = formatEveningDigest({
      ...base(),
      todoSummary: {
        loadFailed: true,
        hasMorningList: false,
        done: [],
        extraMergedPrCount: 0,
        notDone: [],
        ratio: null,
        waiting: null,
        backlog: null,
      },
    });
    expect(text).toContain('*한 일*\n• PR 4건 머지');
    expect(text).not.toContain('*숫자로 보면*');
  });
  it('업무는 읽혔고 머지 PR 조회만 실패하면 빈 한 일에도 실패를 알린다', () => {
    const text = formatEveningDigest(
      base({
        mergedPrCount: null,
        todoSummary: {
          loadFailed: false,
          hasMorningList: false,
          done: [],
          extraMergedPrCount: 0,
          notDone: [],
          ratio: null,
          waiting: null,
          backlog: null,
        },
      }),
    );

    expect(text).toContain('*한 일*\n• 머지한 PR을 확인하지 못했어요');
  });
  it('미관측 대기는 이상으로 쓰고 빈 항목은 숨긴다', () => {
    const text = formatEveningDigest({
      ...base(),
      todoSummary: {
        loadFailed: false,
        hasMorningList: false,
        done: [],
        extraMergedPrCount: 0,
        notDone: [],
        ratio: null,
        waiting: { count: 2, atLeast: true, longest: null },
        backlog: { myTurn: 0, waiting: 2, unknown: 0 },
      },
    });
    expect(text).toContain('• 남을 기다린 일 2개 이상');
    expect(text).not.toContain('*못 한 일*');
    expect(text).not.toContain('*한 일*');
  });
  it('한 일과 회고를 순서대로 낸다', () => {
    expect(
      formatEveningDigest(
        base({
          keep: '원인을 오전에 찾아 같은 날 고쳤다.',
          problem: '리뷰 요청이 늦어 답이 내일로 밀렸다.',
          tryNext: '리뷰 요청은 오전에 먼저 보낸다.',
        }),
      ),
    ).toBe(
      [
        '🌙 *11/4(수) 마감*',
        '',
        '*한 일*',
        '• PR 4건 머지',
        '',
        '*회고*',
        '• 잘한 점: 원인을 오전에 찾아 같은 날 고쳤다.',
        '• 아쉬운 점: 리뷰 요청이 늦어 답이 내일로 밀렸다.',
        '',
        '• 내일: 리뷰 요청은 오전에 먼저 보낸다.',
      ].join('\n'),
    );
  });
  it('회고의 상황과 조치 줄바꿈, 다음 행동 앞 빈 줄을 보존하고 마지막에 그 밖에를 둔다', () => {
    const text = formatEveningDigest(
      base({
        problem:
          '[학교 게시판] 본문 이미지 10개 중 하나의 다운로드가 시작되지 않아 시간 초과가 났다.\n기존 로그로는 대상 이미지를 알 수 없어 실패 식별 정보를 남겼다.',
        tryNext:
          '같은 오류가 나면 해당 게시물에서 재현해 다운로드 시작 실패 원인을 좁힌다.',
        keep: '원인을 확인했다.\n조치도 기록했다.',
        carriedApprovalCount: 1,
      }),
    );

    expect(text).toContain(
      '*회고*\n• 잘한 점: 원인을 확인했다.\n조치도 기록했다.\n• 아쉬운 점: [학교 게시판] 본문 이미지 10개 중 하나의 다운로드가 시작되지 않아 시간 초과가 났다.\n기존 로그로는 대상 이미지를 알 수 없어 실패 식별 정보를 남겼다.\n\n• 내일: 같은 오류가 나면 해당 게시물에서 재현해 다운로드 시작 실패 원인을 좁힌다.',
    );
    expect(text).toMatch(/\*회고\*[\s\S]*\*그 밖에\*\n• 승인 대기 1장$/);
  });
  it('회고를 자르지 않고 Slack 제어 문자를 이스케이프한다', () => {
    const text = formatEveningDigest(
      base({
        problem: `[학교 게시판] ${'원인을 확인할 기록이 부족했다. '.repeat(6)}\n추가 로그를 남겼다. <대상> & 확인`,
        tryNext: '대상 로그를 확인한다.',
      }),
    );

    expect(text).toContain('추가 로그를 남겼다. &lt;대상&gt; &amp; 확인');
    expect(text).toContain('\n\n• 내일: 대상 로그를 확인한다.');
    expect(text).not.toContain('…');
  });
  it('아쉬운 점이 여럿이면 각 사건 바로 아래에 해당하는 내일 행동을 붙인다', () => {
    const text = formatEveningDigest(
      base({
        problem: '[옛 문장] 섞이면 안 된다.',
        tryNext: '옛 행동도 섞이면 안 된다.',
        problemItems: [
          {
            subject: '학교 게시판',
            text: '다운로드 대상이 보이지 않았다.\n실패 식별 정보를 남겼다.',
            tryNext: '대상 이미지부터 확인한다.',
          },
          {
            subject: '상벌점 알림',
            text: '전송 실패가 확인됐다.',
            tryNext: '실패한 전송을 재현한다.',
          },
        ],
      }),
    );

    expect(text).toContain(
      '*회고*\n• 아쉬운 점: [학교 게시판] 다운로드 대상이 보이지 않았다.\n실패 식별 정보를 남겼다.\n\n• 내일: 대상 이미지부터 확인한다.\n\n• 아쉬운 점: [상벌점 알림] 전송 실패가 확인됐다.\n\n• 내일: 실패한 전송을 재현한다.',
    );
    expect(text).not.toContain('옛 문장');
    expect(text).not.toContain('옛 행동');
  });
  it('조회와 회고 실패를 알린다', () => {
    const text = formatEveningDigest(
      base({ mergedPrCount: null, retroFailure: '시간 초과' }),
    );
    expect(text).toContain('확인하지 못했어요');
    expect(text).toContain(
      '_회고를 만들지 못했어요 (시간 초과). 내일 다시 시도해요._',
    );
  });
  it('투자와 승인 대기는 그 밖에 둔다', () => {
    const text = formatEveningDigest(
      base({
        carriedApprovalCount: 1,
        invest: {
          returns: [{ accountName: 'LONG_TERM', returnRate: '1.2' }],
          filled: { buyCount: 0, sellCount: 0 },
          next: null,
        },
      }),
    );
    expect(text).toContain('*그 밖에*\n• 장기투자 수익률 +1.2%');
    expect(text).toContain('• 승인 대기 1장');
  });
});
