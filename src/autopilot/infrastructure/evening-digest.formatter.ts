import { Prisma } from '@prisma/client';

import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import type {
  EveningGroupMember,
  EveningLine,
  EveningTodoSummary,
} from '../../schedule/application/build-evening-todo-summary.usecase';
import { EVENING_LIST_MAX } from '../../schedule/domain/daily-todo.constant';
import { WorkGroupKind } from '../../schedule/domain/work-group';
import {
  isSafeHttpUrl,
  sanitizeForSlackLink,
} from '../../slack/format/mrkdwn.util';
import { MorningIncident } from './morning-digest.formatter';
import { formatTradeDay } from './paper-number.formatter';

// 저녁 마감 한 통 — "한 일 나열" 대신 결과와 내일로 넘어가는 것만.
// 방향: docs/superpowers/plans/2026-10-08-daily-message-direction.md §3-2.
// 회고 전문·발행 후보·판정 버튼·승인 카드는 이 메시지의 스레드에 온다.

export interface EveningPaperCount {
  buyCount: number;
  sellCount: number;
}

export interface EveningNextOrders extends EveningPaperCount {
  // 다음 체결일(YYYY-MM-DD). "내일" 로 적지 않는다 — 금요일 추천의 체결일은 월요일이다.
  tradeDate: string;
}

export interface EveningRetroProblemItem {
  subject?: string;
  text: string;
  tryNext?: string;
}

// 마감 한 줄의 재료 중 회고가 채우는 것.
export interface EveningRetroContext {
  // 회고의 Keep 칸. 회고가 없으면 null. 문장 사이의 줄바꿈은 본문에도 유지한다.
  keep: string | null;
  problem: string | null;
  tryNext: string | null;
  // 새 회고는 사건과 다음 행동을 항목별로 묶는다. 옛 회차는 위 문자열 칸으로 읽는다.
  problemItems?: EveningRetroProblemItem[];
  // 회고 생성에 실패했을 때의 사유. 결과 줄은 그대로 내고 이 사실만 덧붙인다.
  retroFailure: string | null;
}

// 마감 한 줄의 재료 중 회고와 무관한 것(투자·넘어가는 것).
export interface EveningCarryContext {
  invest: {
    returns: { accountName: string; returnRate: string }[];
    filled: EveningPaperCount;
    // undefined = 오늘 추천(19:30)이 아직 원장에 없다 — "예정 없음" 과 구분한다.
    // null = 추천은 돌았고 다음 체결일에 잡힌 주문이 없다.
    next: EveningNextOrders | null | undefined;
  } | null;
  carriedApprovalCount: number;
  incidents: MorningIncident[];
}

export interface EveningDigestInput
  extends EveningRetroContext, EveningCarryContext {
  firedAtKst: string;
  evidenceNotice?: string;
  sessionAvailability?: string;
  // null = 머지 PR 조회가 실패했다 — "0건" 과 구분한다.
  mergedPrCount: number | null;
  todoSummary?: EveningTodoSummary;
}

// 본문 「한 일」에 싣는 묶음 수. 나머지는 「그 밖에 N건」 한 줄이다.
const EVENING_GROUP_MAX = 4;

// 계좌 이름(paper_account.name) → 화면 이름. 모르는 이름은 그대로 보인다.
export const PAPER_ACCOUNT_LABEL: Record<string, string> = {
  LONG_TERM: '장기투자',
  SWING: '단기매매',
  DEFAULT: '기본',
};

const formatRate = (value: string): string => {
  const rate = new Prisma.Decimal(value);
  const sign = rate.comparedTo(0) > 0 ? '+' : '';
  return `${sign}${rate.toDecimalPlaces(2).toString()}%`;
};

const formatRetroProse = (text: string): string => {
  const prose = text.trim().replace(/\r\n?/g, '\n');
  return escapeSlackMrkdwn(prose);
};

const linkedTitle = ({
  title,
  url,
}: {
  title: string;
  url: string | null;
}): string => {
  if (url && isSafeHttpUrl(url)) {
    return `<${sanitizeForSlackLink(url)}|${sanitizeForSlackLink(title)}>`;
  }
  return escapeSlackMrkdwn(title);
};

const groupMemberStatus = (member: EveningGroupMember): string => {
  if (member.completed) {
    return '완료';
  }
  if (member.turn === 'WAITING_OTHERS') {
    return '답 기다림';
  }
  if (member.turn === 'MY_TURN') {
    return '내 할 일';
  }
  return '확인 필요';
};

const formatEveningLine = (line: EveningLine): string => {
  if (line.groupKind && line.members?.length) {
    const label =
      line.groupKind === WorkGroupKind.CANDIDATE
        ? '같은 일인지 확인 필요'
        : '같은 일';
    const members = line.members.map((member) => {
      const status = groupMemberStatus(member);
      return `  ◦ ${linkedTitle(member)} → ${status}`;
    });
    const grouped = [`• ${label}`, ...members].join('\n');
    return grouped;
  }
  const title = linkedTitle(line);
  return `• ${title}${line.detail ? ` → ${escapeSlackMrkdwn(line.detail)}` : ''}`;
};

const formatEveningLines = (lines: EveningLine[]): string[] => [
  ...lines.slice(0, EVENING_LIST_MAX).map(formatEveningLine),
  ...(lines.length > EVENING_LIST_MAX
    ? [`• 외 ${lines.length - EVENING_LIST_MAX}개 (전체 목록은 댓글에)`]
    : []),
];

// 스레드의 「한 일 전체」. 아침 목록 안 → 밖 순서로 세우고, 밖은 소제목 한 줄 아래에 모은다. 줄마다 꼬리를
// 달았더니 목록 밖만 있던 날 모든 줄에 같은 말이 반복됐다(2026-11-05 피드백).
const formatDoneLines = (lines: EveningLine[]): string[] => {
  const ordered = [
    ...lines.filter((line) => !line.outsideMorningList),
    ...lines.filter((line) => line.outsideMorningList),
  ];
  const rendered = ordered.map(formatEveningLine);
  const firstOutside = ordered.findIndex((line) => line.outsideMorningList);
  if (firstOutside >= 0) {
    rendered.splice(firstOutside, 0, '_아침 목록 밖_');
  }
  return rendered;
};

const hasDoneLines = (
  summary: EveningTodoSummary | undefined,
): summary is EveningTodoSummary =>
  summary !== undefined && !summary.loadFailed && summary.done.length > 0;

export const formatEveningDoneDetail = (
  summary: EveningTodoSummary | undefined,
): string => {
  if (!summary || summary.loadFailed) {
    return '';
  }
  const sections: string[] = [];
  if (summary.done.length > 0) {
    sections.push(
      ['*한 일 전체*', ...formatDoneLines(summary.done)].join('\n'),
    );
  }
  if (summary.notDone.length > EVENING_LIST_MAX) {
    sections.push(
      ['*못 한 일 전체*', ...summary.notDone.map(formatEveningLine)].join('\n'),
    );
  }
  if ((summary.waitingGroups?.length ?? 0) > EVENING_LIST_MAX) {
    sections.push(
      [
        '*답 기다리는 일 전체*',
        ...(summary.waitingGroups ?? []).map(formatEveningLine),
      ].join('\n'),
    );
  }
  if ((summary.unknownGroups?.length ?? 0) > EVENING_LIST_MAX) {
    sections.push(
      [
        '*확인 필요한 일 전체*',
        ...(summary.unknownGroups ?? []).map(formatEveningLine),
      ].join('\n'),
    );
  }
  const detail = sections.join('\n\n');
  return detail;
};

// 저장소 이름 → 사람이 읽는 이름. 표에 없으면 저장소 이름을 그대로 쓴다.
export const PROJECT_LABEL: Record<string, string> = {
  'sbe-spinoff-workspace': '상벌점·스핀오프',
  'sbe-api-v5': '학교종이 서버',
  'sbe-api-v5-puppeteer': '학교종이 연동',
  'sbe-slack-bot': '사내 슬랙봇',
  'growit-recap': '그로잇 연말 영상',
  personal_agents: '이대리',
  'humanize-korean': '한글 윤문',
};

// 본문의 「한 일」은 일(저장소) 단위로 묶어 몇 줄만. 하루 40건을 5건 + 「외 37개」로 자르면 무엇을 했는지
// 오히려 안 보였다(2026-12-08 피드백). 건수 많은 묶음부터, 나머지 묶음은 건수 한 줄로 접는다.
const formatDoneGroups = (lines: EveningLine[]): string[] => {
  const groups = new Map<string, EveningLine[]>();
  for (const line of lines) {
    groups.set(line.project, [...(groups.get(line.project) ?? []), line]);
  }
  const sorted = [...groups.entries()].sort(
    ([, left], [, right]) => right.length - left.length,
  );
  const restCount = sorted
    .slice(EVENING_GROUP_MAX)
    .reduce((total, [, items]) => total + items.length, 0);
  return [
    ...sorted
      .slice(0, EVENING_GROUP_MAX)
      .map(
        ([project, items]) =>
          `• ${escapeSlackMrkdwn(PROJECT_LABEL[project] ?? project)} ${items.length}건: ${items[0].groupKind === WorkGroupKind.CANDIDATE ? '같은 일인지 확인 필요 · ' : ''}${escapeSlackMrkdwn(items[0].title)}${items.length > 1 ? ' 외' : ''}`,
      ),
    ...(restCount > 0 ? [`• 그 밖에 ${restCount}건`] : []),
  ];
};

// 투자 줄은 항목마다 한 줄 — 한 줄에 `·` 로 이어 붙였더니 수익률과 체결 건수가 섞여 읽혔다
// (2026-10-28 피드백). 항목 이름을 앞에 두어 숫자만 훑어도 무엇인지 보이게 한다.
const formatInvestLines = (
  invest: NonNullable<EveningDigestInput['invest']>,
): string[] => {
  const lines: string[] = invest.returns.map(
    (entry) =>
      `• ${PAPER_ACCOUNT_LABEL[entry.accountName] ?? escapeSlackMrkdwn(entry.accountName)} 수익률 ${formatRate(entry.returnRate)}`,
  );
  const { buyCount, sellCount } = invest.filled;
  if (buyCount + sellCount > 0) {
    lines.push(`• 오늘 체결  매수 ${buyCount} · 매도 ${sellCount}`);
  }
  if (invest.next === undefined) {
    lines.push('• 다음 체결  추천 집계 전');
  } else if (invest.next) {
    lines.push(
      `• ${formatTradeDay(invest.next.tradeDate)} 시가  매수 ${invest.next.buyCount} · 매도 ${invest.next.sellCount} 예정`,
    );
  }
  return lines;
};

// 묶음마다 굵은 이름 한 줄 + 내용, 묶음 사이는 빈 줄. 오늘 한 일의 핵심 문장은 인용으로 떼어
// 건수 옆에 붙지 않게 한다.
export const formatEveningDigest = (input: EveningDigestInput): string => {
  const sections = [`🌙 *${formatTradeDay(input.firedAtKst)} 마감*`];
  const summary = input.todoSummary;
  const doneLines =
    summary && !summary.loadFailed
      ? [
          // PR 집계 줄은 맨 위에 둔다 — 끝에 두면 「아침 목록 밖」 소제목 아래로 들어간다. 연결 안 된
          // PR 은 아침 목록 소속을 따지지 않고 센 수라 그 소제목에 속하지 않는다.
          ...(input.mergedPrCount === null
            ? ['• 머지한 PR을 확인하지 못했어요']
            : []),
          ...(summary.extraMergedPrCount > 0
            ? [`• 할 일과 연결 안 된 머지 PR ${summary.extraMergedPrCount}건`]
            : []),
          ...formatDoneGroups(summary.done),
        ]
      : [
          input.mergedPrCount === null
            ? '• 머지한 PR을 확인하지 못했어요'
            : `• PR ${input.mergedPrCount}건 머지`,
        ];
  if (doneLines.length > 0 || input.retroFailure) {
    sections.push(
      [
        hasDoneLines(summary)
          ? `*한 일 ${summary.done.length}건* (전체 목록은 댓글에)`
          : '*한 일*',
        ...doneLines,
        ...(input.retroFailure
          ? [
              `_회고를 만들지 못했어요 (${escapeSlackMrkdwn(input.retroFailure)}). 내일 다시 시도해요._`,
            ]
          : []),
      ].join('\n'),
    );
  }
  if (summary && !summary.loadFailed) {
    if (summary.unknownGroups?.length) {
      const groups = formatEveningLines(summary.unknownGroups);
      sections.push(['*확인 필요한 일*', ...groups].join('\n'));
    }
    if (summary.waitingGroups?.length) {
      const groups = formatEveningLines(summary.waitingGroups);
      sections.push(['*답 기다리는 일*', ...groups].join('\n'));
    }
    if (summary.notDone.length > 0) {
      sections.push(
        ['*못 한 일*', ...formatEveningLines(summary.notDone)].join('\n'),
      );
    }
    const numbers: string[] = [];
    if (summary.ratio && summary.ratio.total > 0) {
      numbers.push(
        `• 집계 대상 아침 할 일 ${summary.ratio.total}개 중 ${summary.ratio.done}개 끝냄 (${Math.round((summary.ratio.done / summary.ratio.total) * 100)}%)`,
      );
    }
    if (summary.hasUnconfirmedGroups) {
      numbers.push('• 같은 일인지 확인 중인 항목은 완료율에서 제외했어요');
    }
    if (summary.waiting && summary.waiting.count > 0) {
      numbers.push(
        `• 남을 기다린 일 ${summary.waiting.count}개${summary.waiting.atLeast ? ' 이상' : ''}${summary.waiting.longest ? `, 가장 긴 것은 ${escapeSlackMrkdwn(summary.waiting.longest)}` : ''}`,
      );
    }
    if (
      summary.backlog &&
      summary.backlog.myTurn +
        summary.backlog.waiting +
        summary.backlog.unknown >
        0
    ) {
      const { myTurn, waiting, unknown } = summary.backlog;
      numbers.push(
        `• 밀린 일 ${myTurn + waiting + unknown}개: 내 차례 ${myTurn}개, 남 기다림 ${waiting}개, 확인 못 함 ${unknown}개`,
      );
    }
    if (numbers.length > 0) {
      sections.push(['*숫자로 보면*', ...numbers].join('\n'));
    }
  }

  if (input.sessionAvailability) {
    sections.push(
      [
        '*세션 활동 수집 상태*',
        escapeSlackMrkdwn(input.sessionAvailability),
      ].join('\n'),
    );
  }

  // 한 섹션 안에서 라벨로 가르되, 회고의 문장·문단 구분은 보존한다.
  // 항목이 있는 새 회고는 각 아쉬운 점과 다음 행동을 바로 이어서 보여 준다.
  const retroLines: string[] = [];
  if (input.keep?.trim()) {
    retroLines.push(`• 잘한 점: ${formatRetroProse(input.keep)}`);
  }
  if (input.problemItems && input.problemItems.length > 0) {
    const items = input.problemItems.filter((item) => item.text.trim());
    for (const [index, item] of items.entries()) {
      if (index > 0) {
        retroLines.push('');
      }
      const subject = item.subject?.trim();
      const subjectPrefix = subject ? `[${subject}] ` : '';
      retroLines.push(
        `• 아쉬운 점: ${formatRetroProse(subjectPrefix + item.text)}`,
      );
      if (item.tryNext?.trim()) {
        retroLines.push('', `• 내일: ${formatRetroProse(item.tryNext)}`);
      }
    }
  } else {
    if (input.problem?.trim()) {
      retroLines.push(`• 아쉬운 점: ${formatRetroProse(input.problem)}`);
    }
    if (input.tryNext?.trim()) {
      if (retroLines.length > 0) {
        retroLines.push('');
      }
      retroLines.push(`• 내일: ${formatRetroProse(input.tryNext)}`);
    }
  }
  if (retroLines.length > 0) {
    sections.push(['*회고*', ...retroLines].join('\n'));
  }

  if (input.evidenceNotice?.trim()) {
    sections.push(input.evidenceNotice.trim());
  }

  const rest = [
    ...(input.invest ? formatInvestLines(input.invest) : []),
    ...(input.carriedApprovalCount > 0
      ? [`• 승인 대기 ${input.carriedApprovalCount}장`]
      : []),
    ...input.incidents.map(
      (incident) =>
        `• ${escapeSlackMrkdwn(incident.label)}${incident.dayCount === null ? '' : ` (${incident.dayCount}일째)`}`,
    ),
  ];
  if (rest.length) {
    sections.push(['*그 밖에*', ...rest].join('\n'));
  }
  return sections.join('\n\n');
};
