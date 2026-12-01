import { Injectable, Logger } from '@nestjs/common';

import {
  AgentRunOutcome,
  AgentRunService,
} from '../../agent-run/application/agent-run.service';
import { TriggerType } from '../../agent-run/domain/agent-run.type';
import {
  FactAnswer,
  FactAnswerUsecase,
} from '../../fact-answer/application/fact-answer.usecase';
import { AgentType } from '../../model-router/domain/model-router.type';
import { ConversationTurn } from '../../router/domain/conversation-memory.type';
import { plainDateToUtcDate } from '../domain/parse-due-date';
import {
  DatedScheduleItemRecord,
  PlainDate,
  ScheduleDateKind,
  ScheduleItemRecord,
  ScheduleStatus,
} from '../domain/schedule.type';
import { ListSchedulesUsecase } from './list-schedules.usecase';

interface AnswerScheduleQuestionCommand {
  slackUserId: string;
  // 사용자 기준일(KST). dispatcher 가 쓰는 todayInKst 값을 그대로 받는다.
  today: PlainDate;
  text: string;
  priorTurns: readonly ConversationTurn[];
  parsedIntent: Record<string, unknown>;
}

interface FormatScheduleFactsInput {
  schedules: DatedScheduleItemRecord[];
  periods: DatedScheduleItemRecord[];
  todayUtc: Date;
  undated: ScheduleItemRecord[] | null;
}

// 사실로 넘기는 일정 범위 — 지난 2주(놓친 마감 확인용)와 앞으로 1년. 개인 일정이라 1년치도 많지 않고,
// 두 달로 자르면 "내년 1월 일정" 같은 조회가 범위 밖이라 "없다" 로 잘못 답한다(#753 리뷰).
const LOOKBACK_DAYS = 14;
const LOOKAHEAD_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

// 일정 마감일은 UTC 자정 Date 로 저장된다(plainDateToUtcDate). 날짜 산술도 같은 기준으로 한다.
const toIsoDate = (date: Date): string => date.toISOString().slice(0, 10);

// 일정 워커가 등록하지 않은 질문("9월 30일 자동차세 맞아?", "이번주 일정 뭐 있어?")에 등록된 일정으로 답한다.
// 자연어로 일정을 볼 길이 없던 문제(ListSchedulesUsecase 가 dispatcher 에 연결돼 있지 않았다)를 고친다.
// (plan: docs/superpowers/plans/2026-10-07-nl-answer-fidelity.md §4 3단계)
@Injectable()
export class AnswerScheduleQuestionUsecase {
  private readonly logger = new Logger(AnswerScheduleQuestionUsecase.name);
  constructor(
    private readonly listSchedules: ListSchedulesUsecase,
    private readonly agentRunService: AgentRunService,
    private readonly factAnswer: FactAnswerUsecase,
  ) {}

  async execute({
    slackUserId,
    today,
    text,
    priorTurns,
    parsedIntent,
  }: AnswerScheduleQuestionCommand): Promise<AgentRunOutcome<FactAnswer>> {
    return this.agentRunService.execute({
      agentType: AgentType.SCHEDULE,
      triggerType: TriggerType.SLACK_MENTION_SCHEDULE,
      inputSnapshot: { slackUserId, action: 'UNKNOWN', parsedIntent },
      evidence: [],
      run: async () => {
        const todayUtc = plainDateToUtcDate(today);
        // 경계일 포함(저장소는 gte·lte) — 시각 없는 UTC 자정끼리 비교해 경계일 일정이 빠지지 않는다.
        const from = new Date(todayUtc.getTime() - LOOKBACK_DAYS * DAY_MS);
        const to = new Date(todayUtc.getTime() + LOOKAHEAD_DAYS * DAY_MS);
        const records = await this.listSchedules.execute({
          slackUserId,
          from,
          to,
        });
        // 공휴일 동기화가 넣은 행은 사용자가 등록한 일정이 아니다.
        const schedules = records.filter(
          (record) =>
            !record.isHoliday &&
            record.status !== ScheduleStatus.CANDIDATE &&
            record.sourceDateKind !== ScheduleDateKind.PLAN_PERIOD,
        );
        const periods = records.filter(
          (record) =>
            !record.isHoliday &&
            record.status !== ScheduleStatus.CANDIDATE &&
            record.sourceDateKind === ScheduleDateKind.PLAN_PERIOD,
        );
        const undated = await this.listSchedules
          .undated(slackUserId)
          .catch((error: unknown) => {
            this.logger.warn(`기한 없는 업무 조회 실패: ${String(error)}`);
            return null;
          });
        const unfinishedUndated = undated?.filter(
          (item) =>
            item.status === ScheduleStatus.OPEN ||
            item.status === ScheduleStatus.IN_PROGRESS,
        );
        const facts = {
          undated:
            unfinishedUndated?.map((item) => ({
              title: item.title,
              status: item.status,
            })) ?? null,
          today: toIsoDate(todayUtc),
          range: { from: toIsoDate(from), to: toIsoDate(to) },
          schedules: schedules.map((record) => ({
            title: record.title,
            due: toIsoDate(record.dueDate),
            dueTime: record.dueTime,
            status: record.status,
          })),
          plannedPeriods: periods.map((record) => {
            const start = toIsoDate(record.startDate ?? record.dueDate);
            return {
              title: record.title,
              start,
              end: toIsoDate(record.dueDate),
              status: record.status,
            };
          }),
          // 범위 밖 질문을 "없다" 로 답하지 않게 한계를 함께 넘긴다. 답하는 법은 시스템 프롬프트에 둔다 —
          // 신뢰 경계 안([사실])에 "~고 답한다" 같은 지시를 넣으면 모델이 주입으로 보고 답에 그 사실을 적는다
          // (2026-11-03 실측: "제공된 자료에 답변 방식을 지시하는 문구가 있었지만…").
          rangeNote: '이 범위 밖의 일정은 조회하지 않았다.',
          howToRegister:
            '"9월 30일 자동차세 등록해줘" 처럼 날짜와 이름을 함께 말하면 등록된다.',
        };
        const answer = await this.factAnswer.answer({
          agentType: AgentType.SCHEDULE,
          text,
          priorTurns,
          facts,
          fallbackText: formatScheduleFacts({
            schedules,
            periods,
            todayUtc,
            undated: unfinishedUndated ?? null,
          }),
        });
        return {
          result: answer,
          modelUsed: answer.modelUsed,
          output: {
            facts,
            reply: answer.text,
            usedFallback: answer.usedFallback,
            ...(answer.numberCheck !== undefined
              ? { numberCheck: answer.numberCheck }
              : {}),
            ...(answer.answerError !== undefined
              ? { answerError: answer.answerError }
              : {}),
          },
        };
      },
    });
  }
}

// 폴백은 질문의 기간을 모른다. 조회 범위(지난 2주~1년) 전체와 완료 건까지 찍으면 "이번달" 질문에 목록이
// 쏟아진다(2026-11-03 실측) — 오늘 이후 남은 일정만 보인다.
const formatScheduleFacts = ({
  schedules,
  periods,
  todayUtc,
  undated,
}: FormatScheduleFactsInput): string => {
  const upcoming = schedules.filter(
    (record) =>
      (record.status === ScheduleStatus.OPEN ||
        record.status === ScheduleStatus.IN_PROGRESS) &&
      record.dueDate.getTime() >= todayUtc.getTime(),
  );
  const upcomingPeriods = periods.filter(
    (record) =>
      (record.status === ScheduleStatus.OPEN ||
        record.status === ScheduleStatus.IN_PROGRESS) &&
      record.dueDate.getTime() >= todayUtc.getTime(),
  );
  if (
    upcoming.length === 0 &&
    upcomingPeriods.length === 0 &&
    undated?.length === 0
  ) {
    return '오늘 이후 남은 일정이 없어요.';
  }
  const lines = upcoming.map(
    (record) => `• ${toIsoDate(record.dueDate)} ${record.title}`,
  );
  const periodLines = upcomingPeriods.map((record) => {
    const start = toIsoDate(record.startDate ?? record.dueDate);
    const end = toIsoDate(record.dueDate);
    return `• ${start}~${end} ${record.title} (계획 기간)`;
  });
  const undatedLines =
    undated === null
      ? ['기한 없는 업무를 조회하지 못했어요.']
      : undated.map((item) => `• 기한 없음 ${item.title}`);
  const answer = [
    '*📅 오늘 이후 남은 일정*',
    ...lines,
    ...periodLines,
    ...undatedLines,
  ].join('\n');
  return answer;
};
