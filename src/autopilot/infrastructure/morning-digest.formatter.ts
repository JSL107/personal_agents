import { getKstDateOf, utcMidnightOf } from '../../common/util/kst-date.util';
import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import type {
  MorningTodoGroupMember,
  MorningTodoLine,
  MorningTodoSections,
} from '../../schedule/application/build-morning-todos.usecase';
import {
  TODAY_TODO_BODY_MAX,
  WAITING_BODY_MAX,
} from '../../schedule/domain/daily-todo.constant';
import { nextActionOf, WAIT_ACTION } from '../../schedule/domain/next-action';
import {
  DatedScheduleItemRecord,
  isAgentScheduleSource,
  ScheduleSource,
  ScheduleStatus,
} from '../../schedule/domain/schedule.type';
import { WorkGroupKind } from '../../schedule/domain/work-group';
import {
  isSafeHttpUrl,
  sanitizeForSlackLink,
} from '../../slack/format/mrkdwn.util';
import { formatScheduleLines } from '../../slack/format/schedule-briefing.formatter';
import { formatTradeDay } from './paper-number.formatter';

// 아침 한 통 — "할 일" 을 맨 위에, 나머지를 한 줄씩.
// 방향: docs/superpowers/plans/2026-10-08-daily-message-direction.md §3-1.
//
// 첫 줄에는 개수만이 아니라 종류를 적는다. 할 일이 0개인 날은 19일 중 하루뿐이라(§3-1),
// "할 일 N" 만 매일 보이면 그 숫자가 배경이 된다 — 3초 판단의 근거는 종류다.

export interface MorningIncident {
  label: string;
  // 사건 원장(alert_incident)에서 온 장애만 며칠째인지 안다. 그날 회차에서 감지한 문제
  // (계획 생성 실패·공고 수집 정지·포트폴리오 발행 실패)는 null 이라 일수를 적지 않는다.
  dayCount: number | null;
}

export interface MorningPosting {
  company: string;
  title: string;
}

export interface MorningTodo {
  title: string;
  url: string | null;
  dayCount: number | null;
}

export interface MorningDigestInput {
  firedAtKst: string;
  // 열린 승인 카드의 짧은 이름(카드마다 하나). 같은 이름이 여럿이면 묶어 센다.
  approvalLabels: string[];
  incidents: MorningIncident[];
  // 지난 아침 이후 닫힌 사건의 이름. 해결 DM 을 보내지 않으므로 여기가 해결을 알리는 유일한 자리다.
  resolvedIncidents: string[];
  // null = 공고 수집이 꺼져 있다(줄 자체를 내지 않는다). [] = 켜져 있으나 새 공고 없음.
  postings: MorningPosting[] | null;
  invest: { buyCount: number; sellCount: number } | null;
  // PM 계획의 최우선 1건. 회사 일의 "먼저 이것부터" 출처는 이것 하나다(§5 결정 갱신).
  todos: MorningTodo[] | null;
  todoSections: MorningTodoSections;
  planFailure: string | null;
  workContextNotice?: string | null;
  schedules: string[] | null;
  upcomingSchedules: string[] | null;
  // 기한이 지난 노션 카드 줄. 본문엔 건수만, 목록은 스레드에.
  overdueNotionSchedules: string[] | null;
  // 기한 없는 진행 중·새 후보 줄(캘린더 업무 트래킹). 없으면 빈 배열.
  tracking: string[];
  asset: string | null;
  study: { topic: string; url: string | null } | null;
  // 어제 23시 포트폴리오 발행 보고를 한 줄로 접은 것. 보고가 없던 날은 null.
  portfolio: string | null;
}

// 할 일 줄에 공고 이름을 몇 개까지 적나. 나머지는 "외 N" 으로 접고 목록은 스레드에 있다.
const MAX_POSTING_NAMES = 2;
const STUDY_MINUTES = 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const MONDAY = 1;

// 시작 안 한 일·기한 지난 노션 카드는 매일 같은 수십 줄이라 아침을 읽기 싫게 만들었다(2026-12-10 피드백).
// 오늘 움직일 일이 아니라 정리할 거리라 주 1회, 월요일 아침에만 싣는다.
export const isCleanupDay = (firedAtKst: string): boolean =>
  utcMidnightOf(firedAtKst).getUTCDay() === MONDAY;

const countByLabel = (labels: string[]): string =>
  [...new Set(labels)]
    .map((label) => {
      const count = labels.filter((item) => item === label).length;
      return count > 1 ? `${label}×${count}` : label;
    })
    .join(' · ');

// 모델·외부 원문이 들어오는 자리라, 링크가 없을 때도 `<` `&` 가 멘션·링크로 해석되지 않게 막는다.
const link = (text: string, url: string | null): string =>
  url && isSafeHttpUrl(url)
    ? `<${sanitizeForSlackLink(url)}|${sanitizeForSlackLink(text)}>`
    : escapeSlackMrkdwn(text);

// 회사명만 적는다. 공고 제목은 "…의 새로운 기준을 만들 [백엔드 테크리드] 찾습니다" 처럼 길어
// 두 건만 붙여도 한 줄이 두세 줄로 넘친다 — 제목은 스레드 목록에 있다.
const formatPostingNames = (postings: MorningPosting[]): string => {
  const companies = [...new Set(postings.map((posting) => posting.company))];
  const names = companies
    .slice(0, MAX_POSTING_NAMES)
    // 회사명은 채용 사이트 원문이라 `<` `&` 가 섞이면 링크·서식으로 해석된다.
    .map(escapeSlackMrkdwn);
  // "외 N" 은 이름을 못 적은 **회사** 수다. 공고 수로 세면 한 회사의 공고 2건이 "A사 외 1" 로 나가
  // 다른 회사가 더 있는 것처럼 읽힌다 — 공고 수는 앞의 "공고 N건" 이 이미 말한다.
  const rest = companies.length - names.length;
  return rest > 0 ? `${names.join(' · ')} 외 ${rest}` : names.join(' · ');
};

// 「N일째」는 목록에 오른 일수라 마감으로 오독됐다(2026-12-08 피드백) — 일수는 싣지 않는다.
const groupAction = (member: MorningTodoGroupMember): string => {
  if (member.workContextUnavailable) {
    return '업무 노트 확인 실패';
  }
  if (member.turn === 'MY_TURN') {
    if (member.corrected && !member.reason) {
      return '내 할 일 (직접 정정)';
    }
    return nextActionOf(member.reason);
  }
  if (member.turn === 'WAITING_OTHERS') {
    return WAIT_ACTION;
  }
  return '담당·차례 확인 필요';
};

const formatGroup = (todo: MorningTodoLine): string | null => {
  if (!todo.groupKind || !todo.members?.length) {
    return null;
  }
  const label =
    todo.groupKind === WorkGroupKind.CANDIDATE
      ? '같은 일인지 확인 필요'
      : '같은 일';
  const members = todo.members.map((member) => {
    const action = groupAction(member);
    return `  ◦ ${link(member.title, member.url)} → ${action}`;
  });
  const result = [`• ${label}`, ...members].join('\n');
  return result;
};

export const formatMorningTodo = (todo: MorningTodoLine): string =>
  formatGroup(todo) ??
  `• ${link(todo.title, todo.url)}${todo.detail ? ` (${escapeSlackMrkdwn(todo.detail)})` : ''}`;

const actionOf = (todo: MorningTodoLine): string => {
  if (todo.corrected && !todo.reason) {
    return '내 할 일 (직접 정정)';
  }
  return nextActionOf(todo.reason);
};

export const formatMorningActionTodo = (todo: MorningTodoLine): string =>
  formatGroup(todo) ?? `• ${link(todo.title, todo.url)} → ${actionOf(todo)}`;

// 기간을 모를 때 describeReviewWait 가 주는 기본 문구. 「답 기다림」과 같은 말이라 붙이지 않는다.
const PLAIN_REVIEW_WAIT = '리뷰 대기';

export const formatMorningWaitingTodo = (todo: MorningTodoLine): string => {
  const group = formatGroup(todo);
  if (group) {
    return group;
  }
  const who = todo.waitingOn.length
    ? `${escapeSlackMrkdwn(todo.waitingOn.join('·'))} ${WAIT_ACTION}`
    : WAIT_ACTION;
  const since =
    todo.detail && todo.detail !== PLAIN_REVIEW_WAIT
      ? ` (${escapeSlackMrkdwn(todo.detail)})`
      : '';
  return `• ${link(todo.title, todo.url)} → ${who}${since}`;
};

export interface MorningScheduleSections {
  today: string[];
  upcoming: string[];
  overdueNotion: string[];
}

interface ScheduleWindow {
  today: Date;
  windowEnd: Date;
}

interface BuildScheduleSectionsInput extends ScheduleWindow {
  items: DatedScheduleItemRecord[];
}

interface ScheduleItemOnDay {
  item: DatedScheduleItemRecord;
  today: Date;
}

interface UpcomingCheck extends ScheduleItemOnDay, ScheduleWindow {}

interface DetailBlock {
  heading: string;
  lines: string[];
}

const isAgentSchedule = (item: DatedScheduleItemRecord): boolean =>
  isAgentScheduleSource(item.source);

const isOpenStatus = (status: ScheduleStatus): boolean =>
  status === ScheduleStatus.OPEN || status === ScheduleStatus.IN_PROGRESS;

const isOverdueNotion = ({ item, today }: ScheduleItemOnDay): boolean =>
  item.source === ScheduleSource.NOTION_TASK && item.dueDate < today;

const isUpcoming = ({ item, today, windowEnd }: UpcomingCheck): boolean =>
  isOpenStatus(item.status) &&
  !item.isHoliday &&
  item.dueDate > today &&
  item.dueDate <= windowEnd;

const formatUpcomingLine = ({ item, today }: ScheduleItemOnDay): string => {
  const days = Math.round((item.dueDate.getTime() - today.getTime()) / DAY_MS);
  const day = formatTradeDay(getKstDateOf(item.dueDate));
  return `• ${day} ${escapeSlackMrkdwn(item.title)} (D-${days})`;
};

// 「오늘 날짜 잡힌 일」은 사람이 할 일만. 에이전트 예약 점검(🤖)은 사람 일이 아니고, 기한이 지나 방치된
// 노션 카드는 오늘 할 일이 아니라 정리할 거리라 따로 센다(2026-12-08 실측: 24줄 중 11줄·12줄).
export const buildMorningScheduleSections = ({
  items,
  today,
  windowEnd,
}: BuildScheduleSectionsInput): MorningScheduleSections => {
  const human = items.filter((item) => !isAgentSchedule(item));
  const overdueNotion = human.filter((item) =>
    isOverdueNotion({ item, today }),
  );
  const dated = human.filter((item) => !isOverdueNotion({ item, today }));
  const upcoming = human.filter((item) =>
    isUpcoming({ item, today, windowEnd }),
  );
  const sections: MorningScheduleSections = {
    today: formatScheduleLines({ items: dated, today }),
    overdueNotion: formatScheduleLines({ items: overdueNotion, today }),
    upcoming: upcoming.map((item) => formatUpcomingLine({ item, today })),
  };
  return sections;
};

// 빈 묶음은 소제목까지 통째로 뺀다.
const formatDetailBlock = ({ heading, lines }: DetailBlock): string[] =>
  lines.length > 0 ? [[heading, ...lines].join('\n')] : [];

// 머리줄 「먼저」는 내 차례가 확실한 일만 — 판정 못 한 일(reason=null)을 「먼저」로 세우면 남의 일·끝난
// 일이 오늘 첫 할 일처럼 보인다(2026-12-10: 아침 16건이 전부 판정 못 함이었다).
const headerTodoOf = (
  sections: MorningTodoSections,
): MorningTodoLine | undefined => {
  const first = sections.loadFailed ? undefined : sections.today[0];
  if (!first?.reason || first.groupKind) {
    return undefined;
  }
  return first;
};

// 본문에 못 실은 것의 전체 목록. 본문 줄이 "목록은 댓글에" 라고 가리키는 곳이다.
export const formatMorningDetail = (input: MorningDigestInput): string => {
  const sections = input.todoSections;
  // 본문은 머리줄(있으면 1건) + 목록 TODAY_TODO_BODY_MAX 건을 보인다. 그보다 많을 때만 전체를 싣는다.
  const shownCount = TODAY_TODO_BODY_MAX + (headerTodoOf(sections) ? 1 : 0);
  const todayAll = sections.today.length > shownCount ? sections.today : [];
  const waitingAll =
    sections.waiting.length > WAITING_BODY_MAX ? sections.waiting : [];
  const unknown = sections.unknown ?? [];
  const unknownAll = unknown.length > TODAY_TODO_BODY_MAX ? unknown : [];
  const cleanup = isCleanupDay(input.firedAtKst);
  const backlog =
    sections.backlogCount > 0
      ? [`• 시작 전 백로그 ${sections.backlogCount}건`]
      : [];
  const cleanupBlocks: DetailBlock[] = [
    {
      heading: '*시작 안 한 일*',
      lines: [...sections.unstarted.map(formatMorningTodo), ...backlog],
    },
    {
      heading: '*기한 지난 노션 카드* (완료·기한 변경·삭제 중 하나로 정리)',
      lines: input.overdueNotionSchedules ?? [],
    },
  ];
  const blocks: DetailBlock[] = [
    {
      heading: '*지금 내가 할 것 전체*',
      lines: todayAll.map(formatMorningActionTodo),
    },
    {
      heading: '*남 답 기다리는 것 전체*',
      lines: waitingAll.map(formatMorningWaitingTodo),
    },
    { heading: '*확인 필요 전체*', lines: unknownAll.map(formatMorningTodo) },
    { heading: '*멈춘 일*', lines: sections.stalled.map(formatMorningTodo) },
    ...(cleanup ? cleanupBlocks : []),
  ];
  const detail = blocks.flatMap(formatDetailBlock).join('\n\n');
  return detail;
};

// 본문에 못 실은 할 일은 건수만 한 줄로 모은다 — 목록은 댓글에 있다.
interface MoreTodosInput {
  sections: MorningTodoSections;
  cleanup: boolean;
}

const formatMoreTodos = ({ sections, cleanup }: MoreTodosInput): string[] => {
  // 머리줄(있으면 1건), 그다음 TODAY_TODO_BODY_MAX 건은 본문에 있다.
  const headerCount = headerTodoOf(sections) ? 1 : 0;
  const hiddenToday = Math.max(
    sections.today.length - headerCount - TODAY_TODO_BODY_MAX,
    0,
  );
  const unstartedCount = cleanup
    ? sections.unstarted.length + sections.backlogCount
    : 0;
  const counts: [number, string][] = [
    [hiddenToday, `외 ${hiddenToday}개`],
    [sections.stalled.length, `멈춘 일 ${sections.stalled.length}개`],
    [unstartedCount, `시작 안 한 일 ${unstartedCount}개`],
  ];
  const labels = counts
    .filter(([count]) => count > 0)
    .map(([, label]) => label);
  if (labels.length === 0) {
    return [];
  }
  const line = `• ${labels.join(' · ')} (목록은 댓글에)`;
  return [line];
};

const formatTodoBody = ({ sections, cleanup }: MoreTodosInput): string[] => {
  if (sections.loadFailed) {
    return ['• 오늘 할 일을 불러오지 못했어요'];
  }
  if (sections.today.length === 0) {
    return [
      '• 지금 내 차례인 일이 없어요',
      ...formatMoreTodos({ sections, cleanup }),
    ];
  }
  // 머리줄에 실은 일은 본문에서 뺀다 — 같은 일이 두 번 보이지 않게.
  const start = headerTodoOf(sections) ? 1 : 0;
  const shown = sections.today
    .slice(start, start + TODAY_TODO_BODY_MAX)
    .map(formatMorningActionTodo);
  const body = [...shown, ...formatMoreTodos({ sections, cleanup })];
  return body;
};

const formatWaitingBody = (sections: MorningTodoSections): string[] => {
  if (sections.loadFailed) {
    return [];
  }
  const shown = sections.waiting
    .slice(0, WAITING_BODY_MAX)
    .map(formatMorningWaitingTodo);
  const hidden = sections.waiting.length - WAITING_BODY_MAX;
  if (hidden <= 0) {
    return shown;
  }
  const body = [...shown, `• 외 ${hidden}개 (목록은 댓글에)`];
  return body;
};

export const formatMorningDigest = (input: MorningDigestInput): string => {
  const incidentLabels = [
    ...(input.todos === null ? ['오늘 계획 생성 실패'] : []),
    ...input.incidents.map((incident) => incident.label),
  ];
  const kinds: string[] = [];
  if (incidentLabels.length) {
    const count = incidentLabels.length;
    const first = escapeSlackMrkdwn(incidentLabels[0]);
    kinds.push(
      count === 1
        ? `🔴 장애: ${first}`
        : `🔴 장애 ${count}: ${first} 외 ${count - 1}`,
    );
  }
  if (input.approvalLabels.length) {
    const count = input.approvalLabels.length;
    kinds.push(
      kinds.length === 0
        ? `✋ 승인 ${count} (${escapeSlackMrkdwn(countByLabel(input.approvalLabels))})`
        : `✋ 승인 ${count}`,
    );
  }
  if (input.postings?.length) {
    kinds.push(
      kinds.length === 0
        ? `공고 ${input.postings.length}: ${formatPostingNames(input.postings)}`
        : `공고 ${input.postings.length}`,
    );
  }
  const todoSections = input.todoSections;
  // 첫 줄 = 결론 + 다음 행동. 끝내기 쉬운 순으로 세웠으니 맨 앞 한 건이 "먼저 할 것" 이다.
  const first = headerTodoOf(todoSections);
  const firstAction = first
    ? ` · 먼저 ${link(first.title, first.url)} → ${actionOf(first)}`
    : '';
  const header = `☀️ *${formatTradeDay(input.firedAtKst)} 아침*${firstAction}${kinds.length ? ` · ${kinds.join(' · ')}` : ''}`;
  const cleanup = isCleanupDay(input.firedAtKst);
  const todos = formatTodoBody({ sections: todoSections, cleanup });
  const waiting = formatWaitingBody(todoSections);
  const unknown = todoSections.unknown ?? [];
  const unknownLines = unknown
    .slice(0, TODAY_TODO_BODY_MAX)
    .map(formatMorningTodo);
  const hiddenUnknown = unknown.length - unknownLines.length;
  if (hiddenUnknown > 0) {
    unknownLines.push(`• 외 ${hiddenUnknown}개 (목록은 댓글에)`);
  }
  const overdueNotionCount = cleanup
    ? (input.overdueNotionSchedules?.length ?? 0)
    : 0;
  const incidents = [
    ...(input.todos === null ? ['• 오늘 계획 생성 실패'] : []),
    ...input.incidents.map(
      (incident) =>
        `• ${escapeSlackMrkdwn(incident.label)}${incident.dayCount === null ? '' : ` (${incident.dayCount}일째)`}`,
    ),
    ...input.resolvedIncidents.map(
      (label) => `• ${escapeSlackMrkdwn(label)}, 지금은 복구됨`,
    ),
  ];
  const rest: string[] = input.tracking.map((line) => `• ${line}`);
  if (input.approvalLabels.length) {
    rest.push(
      `• 승인 대기 ${input.approvalLabels.length}장 (${escapeSlackMrkdwn(countByLabel(input.approvalLabels))})`,
    );
  }
  if (input.invest) {
    rest.push(
      `• 투자: 오늘 시가 매수 ${input.invest.buyCount}, 매도 ${input.invest.sellCount} 예정`,
    );
  }
  if (input.postings?.length) {
    rest.push(
      `• 새 공고 ${input.postings.length}건 (${formatPostingNames(input.postings)}), 목록은 댓글에`,
    );
  }
  if (input.study) {
    rest.push(
      `• 공부: ${link(input.study.topic, input.study.url)} ${STUDY_MINUTES}분`,
    );
  }
  if (input.portfolio) {
    rest.push(`• 포트폴리오: 어제 ${escapeSlackMrkdwn(input.portfolio)}`);
  }
  if (input.asset) {
    rest.push(`• 자산: ${input.asset}`);
  }
  const lines = [
    header,
    ...(input.workContextNotice
      ? ['', `ℹ️ ${escapeSlackMrkdwn(input.workContextNotice)}`]
      : []),
    ...formatSection(first ? '그다음 할 것' : '지금 내가 할 것', todos),
    ...formatSection(`확인 필요 ${unknown.length}개`, unknownLines),
    ...formatSection(
      `남 답 기다리는 것 ${todoSections.waiting.length}개`,
      waiting,
    ),
    ...formatSection('어제 장애', incidents),
    ...formatSection('오늘 날짜 잡힌 일', input.schedules ?? []),
    ...formatSection(
      '이번 주 정리',
      overdueNotionCount > 0
        ? [`• 기한 지난 노션 카드 ${overdueNotionCount}개 (목록은 댓글에)`]
        : [],
    ),
    ...formatSection('다가오는 마감', input.upcomingSchedules ?? []),
    ...formatSection('그 밖에', rest),
  ];
  return lines.join('\n');
};

// 빈 칸은 소제목까지 통째로 그리지 않는다.
const formatSection = (title: string, lines: string[]): string[] =>
  lines.length > 0 ? ['', `*${title}*`, ...lines] : [];
