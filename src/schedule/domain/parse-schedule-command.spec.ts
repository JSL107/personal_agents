import {
  mergeScheduleCommands,
  parseScheduleCommand,
  parseScheduleList,
} from './parse-schedule-command';

const TODAY = { year: 2026, month: 9, day: 18 };

describe('parseScheduleCommand', () => {
  it('날짜와 제목을 모두 뽑는다', () => {
    expect(parseScheduleCommand('9월 30일 자동차세', TODAY)).toEqual({
      kind: 'REGISTER',
      title: '자동차세',
      dueDate: { year: 2026, month: 9, day: 30 },
    });
  });

  it('날짜가 뒤에 와도 제목만 남긴다', () => {
    expect(parseScheduleCommand('건강검진 예약 10월 5일', TODAY)).toEqual({
      kind: 'REGISTER',
      title: '건강검진 예약',
      dueDate: { year: 2026, month: 10, day: 5 },
    });
  });

  it('날짜가 없으면 제목을 들고 되묻기로 간다', () => {
    expect(parseScheduleCommand('자동차세 등록해줘', TODAY)).toEqual({
      kind: 'NEEDS_DATE',
      title: '자동차세',
    });
  });

  it('제목이 비면 되묻되, 읽어낸 날짜는 버리지 않는다 — 직전 턴의 제목과 합쳐야 해서다', () => {
    expect(parseScheduleCommand('9월 30일', TODAY)).toEqual({
      kind: 'NEEDS_TITLE',
      dueDate: { year: 2026, month: 9, day: 30 },
    });
  });

  it('조사와 지시 동사를 제목에서 걷어낸다', () => {
    expect(parseScheduleCommand('내일 여권 신청 일정 등록해줘', TODAY)).toEqual(
      {
        kind: 'REGISTER',
        title: '여권 신청',
        dueDate: { year: 2026, month: 9, day: 19 },
      },
    );
  });

  it('제목에 든 "등록"·"추가" 를 지시어로 오인해 지우지 않는다', () => {
    expect(parseScheduleCommand('내일 주민등록 등본 발급', TODAY)).toEqual({
      kind: 'REGISTER',
      title: '주민등록 등본 발급',
      dueDate: { year: 2026, month: 9, day: 19 },
    });
    // 끝에 온 동사도 부탁 어미가 없으면 제목이다.
    expect(parseScheduleCommand('내일 자동이체 추가', TODAY)).toMatchObject({
      title: '자동이체 추가',
    });
    expect(parseScheduleCommand('내일 자동이체 추가 신청', TODAY)).toEqual({
      kind: 'REGISTER',
      title: '자동이체 추가 신청',
      dueDate: { year: 2026, month: 9, day: 19 },
    });
  });

  it('제목 끝의 낱말을 조사로 오인해 깎지 않는다', () => {
    expect(parseScheduleCommand('내일 계약 유지', TODAY)).toEqual({
      kind: 'REGISTER',
      title: '계약 유지',
      dueDate: { year: 2026, month: 9, day: 19 },
    });
  });

  it('제목 속 분수 표기를 지우지 않는다', () => {
    expect(parseScheduleCommand('내일 지분 1/2 정리', TODAY)).toEqual({
      kind: 'REGISTER',
      title: '지분 1/2 정리',
      dueDate: { year: 2026, month: 9, day: 19 },
    });
  });

  it.each([
    ['자동차세 납부 9월 30일까지', '자동차세 납부'],
    ['여권 재발급 신청 내일까지', '여권 재발급 신청'],
    ['국민연금 신고 2026-10-05까지', '국민연금 신고'],
    ['다음 주 화요일까지 건강검진 예약', '건강검진 예약'],
    ['이사 9월 30일 전까지', '이사'],
  ])('날짜에 붙은 조사를 날짜와 함께 걷어낸다: %s', (text, title) => {
    const command = parseScheduleCommand(text, TODAY);
    expect(command.kind).toBe('REGISTER');
    expect(command).toMatchObject({ title });
  });

  it('제목 속 조사는 남긴다 — 날짜 뒤에서만 걷어내기 때문이다', () => {
    expect(
      parseScheduleCommand('납부까지 끝내기 10월 1일', TODAY),
    ).toMatchObject({ title: '납부까지 끝내기' });
  });

  it.each([
    // 2026-10-13 run 8621 원문.
    ['내일 할일에 대화 고도화 추가해 줄래?', '대화 고도화'],
    ['내일 일정에 치과 넣어 주세요', '치과'],
    ['10월 5일 건강검진 예약 등록해줄래요?', '건강검진 예약'],
    ['내일 자동차세 잡아줄래?', '자동차세'],
    // #807 리뷰 — 가드가 허용하는 다른 부탁 어미도 제목에 남기지 않는다.
    ['내일 치과 추가해 줄 수 있어?', '치과'],
    ['내일 치과 추가해 주실 수 있어요?', '치과'],
  ])('부탁형 지시어와 등록할 곳 머리말을 걷어낸다: %s', (text, title) => {
    const command = parseScheduleCommand(text, TODAY);
    expect(command.kind).toBe('REGISTER');
    expect(command).toMatchObject({ title });
  });

  it('부탁 앞의 「좀」도 지시어로 걷어낸다', () => {
    expect(parseScheduleCommand('내일 자동차세 등록좀 해줄래', TODAY)).toEqual({
      kind: 'REGISTER',
      title: '자동차세',
      dueDate: { year: 2026, month: 9, day: 19 },
    });
  });

  it('머리말이 아닌 "할일" 은 제목에 남긴다', () => {
    expect(parseScheduleCommand('내일 할일 목록 정리', TODAY)).toMatchObject({
      title: '할일 목록 정리',
    });
  });
});

describe('mergeScheduleCommands', () => {
  it('제목만 있던 직전 턴과 날짜만 온 이번 턴을 합쳐 등록으로 만든다', () => {
    const prior = parseScheduleCommand('자동차세 등록해줘', TODAY);
    const next = parseScheduleCommand('9월 30일', TODAY);

    expect(prior).toEqual({ kind: 'NEEDS_DATE', title: '자동차세' });
    expect(mergeScheduleCommands(prior, next)).toEqual({
      kind: 'REGISTER',
      title: '자동차세',
      dueDate: { year: 2026, month: 9, day: 30 },
    });
  });

  it('날짜만 있던 직전 턴과 제목만 온 이번 턴도 합친다 — 되묻는 순서가 반대여도 끝난다', () => {
    const prior = parseScheduleCommand('9월 30일 일정 등록해줘', TODAY);
    const next = parseScheduleCommand('자동차세 납부', TODAY);

    expect(mergeScheduleCommands(prior, next)).toEqual({
      kind: 'REGISTER',
      title: '자동차세 납부',
      dueDate: { year: 2026, month: 9, day: 30 },
    });
  });

  it('이번 턴이 정정이면 이번 턴을 택한다', () => {
    const prior = parseScheduleCommand('자동차세 9월 30일', TODAY);
    const next = parseScheduleCommand('10월 5일', TODAY);

    expect(mergeScheduleCommands(prior, next)).toEqual({
      kind: 'REGISTER',
      title: '자동차세',
      dueDate: { year: 2026, month: 10, day: 5 },
    });
  });

  it('둘을 합쳐도 제목이 없으면 계속 되묻는다 — 빈손을 등록으로 위장하지 않는다', () => {
    const prior = parseScheduleCommand('9월 30일', TODAY);
    const next = parseScheduleCommand('10월 5일', TODAY);

    expect(mergeScheduleCommands(prior, next)).toEqual({
      kind: 'NEEDS_TITLE',
      dueDate: { year: 2026, month: 10, day: 5 },
    });
  });
});

describe('parseScheduleList', () => {
  const TOMORROW = { year: 2026, month: 9, day: 19 };

  it('번호 목록을 항목별로 읽고, 목록 밖 줄의 날짜를 날짜 없는 항목에 붙인다', () => {
    const text =
      '내일 스케줄에\n1. 보험료 납부 계좌 변환하기\n2. DDD 뒷풀이 정산 모두 됐는지 체크하기\n이렇게 두 건 할일로 등록해';
    expect(parseScheduleList({ text, today: TODAY })).toEqual([
      {
        kind: 'REGISTER',
        title: '보험료 납부 계좌 변환하기',
        dueDate: TOMORROW,
      },
      {
        kind: 'REGISTER',
        title: 'DDD 뒷풀이 정산 모두 됐는지 체크하기',
        dueDate: TOMORROW,
      },
    ]);
  });

  it('항목에 적은 날짜가 목록 밖 날짜보다 우선한다', () => {
    expect(
      parseScheduleList({
        text: '내일까지\n• 자동차세\n• 9월 30일 여권 신청',
        today: TODAY,
      }),
    ).toEqual([
      { kind: 'REGISTER', title: '자동차세', dueDate: TOMORROW },
      {
        kind: 'REGISTER',
        title: '여권 신청',
        dueDate: { year: 2026, month: 9, day: 30 },
      },
    ]);
  });

  it('날짜가 어디에도 없으면 항목을 NEEDS_DATE 로 두고, 되묻기 날짜가 오면 붙인다', () => {
    const text = '- 자동차세\n- 여권 신청\n등록해줘';
    expect(parseScheduleList({ text, today: TODAY })).toEqual([
      { kind: 'NEEDS_DATE', title: '자동차세' },
      { kind: 'NEEDS_DATE', title: '여권 신청' },
    ]);
    expect(
      parseScheduleList({ text, today: TODAY, fallbackDate: TOMORROW }),
    ).toEqual([
      { kind: 'REGISTER', title: '자동차세', dueDate: TOMORROW },
      { kind: 'REGISTER', title: '여권 신청', dueDate: TOMORROW },
    ]);
  });

  it('날짜만 적힌 줄뿐이면 등록할 제목이 없어 null 이다', () => {
    expect(
      parseScheduleList({ text: '1. 9월 30일\n2. 10월 1일', today: TODAY }),
    ).toBeNull();
  });

  it('글머리 없는 줄 목록도 머리말 줄이 있으면 항목별로 읽는다 (실행 #16858)', () => {
    const text =
      '오늘 할일\nrecap 복구\n이대리 헤르메스 복구\nrecap 기능 안정화 및 고도화\n이력서 이터레이션';
    expect(parseScheduleList({ text, today: TODAY })).toEqual(
      [
        'recap 복구',
        '이대리 헤르메스 복구',
        'recap 기능 안정화 및 고도화',
        '이력서 이터레이션',
      ].map((title) => ({ kind: 'REGISTER', title, dueDate: TODAY })),
    );
  });

  it('조사가 붙은 머리말도 머리말로 본다', () => {
    expect(
      parseScheduleList({
        text: '내일 스케줄에\n보험료 납부\n뒷풀이 정산',
        today: TODAY,
      }),
    ).toEqual([
      { kind: 'REGISTER', title: '보험료 납부', dueDate: TOMORROW },
      { kind: 'REGISTER', title: '뒷풀이 정산', dueDate: TOMORROW },
    ]);
  });

  it.each([
    ['글머리 없는', '오늘 할일\n자동차세\n내일 할일\n여권 신청'],
    ['글머리 있는', '오늘 할일\n- 자동차세\n내일 할일\n- 여권 신청'],
  ])('%s 목록에서 항목은 자기 구간 머리말의 날짜를 받는다', (_, text) => {
    expect(parseScheduleList({ text, today: TODAY })).toEqual([
      { kind: 'REGISTER', title: '자동차세', dueDate: TODAY },
      { kind: 'REGISTER', title: '여권 신청', dueDate: TOMORROW },
    ]);
  });

  it('머리말 없이 두 줄로 쓴 한 건은 목록으로 쪼개지 않는다', () => {
    expect(
      parseScheduleList({ text: '치과 예약\n내일 3시', today: TODAY }),
    ).toBeNull();
  });

  it.each(['9월 30일 자동차세', '내일\n1. 자동차세', '지분 1/2 정리 내일'])(
    '목록 항목이 2건 미만이면 null 이다: %p',
    (text) => {
      expect(parseScheduleList({ text, today: TODAY })).toBeNull();
    },
  );
});
