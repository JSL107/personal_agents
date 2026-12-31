import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';

import {
  cancelCatchUpsDueSoon,
  enqueueMissedRuns,
  MissedRun,
  removeAllRepeatables,
} from '../../common/queue/missed-repeatable-run';
import { formatKstDateTime } from '../../common/util/kst-date.util';
import { NotificationPublisher } from '../../notification/application/notification-publisher.service';
import {
  AUTOPILOT_TASK_CRON_NAME_PREFIX,
  autopilotTaskIncidentKey,
} from '../../notification/domain/notification.type';
import {
  AUTOPILOT_PLAYBOOK,
  validatePlaybook,
} from '../domain/autopilot.playbook';
import {
  AUTOPILOT_CRON_QUEUE,
  AutopilotJobData,
} from '../domain/autopilot.type';
import { PlaybookEntry, PlaybookLine } from '../domain/playbook.type';
import { resolveCronSchedule, toScheduleEnvId } from './autopilot-schedule';

const LOW_FREQUENCY_RETRY_OPTIONS = {
  attempts: 4,
  backoff: { type: 'exponential' as const, delay: 1_800_000 },
};

const DEFAULT_RETRY_OPTIONS = {
  attempts: 2,
  backoff: { type: 'exponential' as const, delay: 60_000 },
};

// 라인별 발송 대상 env 키. 미설정이면 AUTOPILOT_TARGET 으로 떨어진다.
const LINE_TARGET_ENV_KEYS: Record<
  Exclude<PlaybookLine, 'owner-dm'>,
  string
> = {
  invest: 'AUTOPILOT_INVEST_TARGET',
  career: 'AUTOPILOT_CAREER_TARGET',
  review: 'AUTOPILOT_REVIEW_TARGET',
  harness: 'AUTOPILOT_HARNESS_TARGET',
};

// 미국장 감시는 장 마감 직후(뉴욕 16:30) 돌아 조금 늦어도 같은 종가를 본다. 다만 토스는 뉴욕 20시부터
// 다음 거래일의 봉을 내려준다(2026-12-30 21:21 실측: 거래량 5,248주짜리 12-31 봉). 그 뒤에 돌면 그 봉을
// 하루치로 저장하고 정작 놓친 날은 건너뛰므로, 30분 여유를 두고 예정 시각 뒤 3시간까지만 보충한다.
const US_MONITOR_GROUP_KEY = 'stock-monitor-us';
const US_MONITOR_CATCH_UP_WINDOW_MS = 3 * 60 * 60 * 1000;

const NO_FALLBACK_LINES: ReadonlySet<PlaybookLine> = new Set(['harness']);

const isFixedCronField = (field: string): boolean => {
  const hasSpecialSyntax = /[*\-/,]/.test(field);
  return !hasSpecialSyntax;
};

export const isLowFrequencyCron = (pattern: string): boolean => {
  const fields = pattern.trim().split(/\s+/);
  if (fields.length !== 5 && fields.length !== 6) {
    return false;
  }

  const normalizedFields = fields.length === 6 ? fields.slice(1) : fields;
  const dayOfMonth = normalizedFields[2];
  const dayOfWeek = normalizedFields[4];
  return isFixedCronField(dayOfMonth) || isFixedCronField(dayOfWeek);
};

interface MissedMonitorInput extends MissedRun {
  owner: string;
}

// 부팅 시 플레이북의 CRON 항목을 digestGroup ?? id 로 묶어 그룹당 1 repeatable 로 등록.
// 그룹 스케줄은 그룹 첫 항목의 env(AUTOPILOT_<firstId>_SCHEDULE/TIMEZONE)로 해석 — env 무변경.
// EVENT 항목은 등록 skip(실행은 SP4). owner 미설정이면 전체 비활성.
@Injectable()
export class AutopilotScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(AutopilotScheduler.name);

  constructor(
    @InjectQueue(AUTOPILOT_CRON_QUEUE) private readonly queue: Queue,
    private readonly configService: ConfigService,
    @Optional()
    private readonly notificationPublisher?: NotificationPublisher,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // 플레이북 무결성(중복 id, 그룹 스케줄 일관성 등) 부팅 시 빠른 실패 — owner 게이트보다 먼저.
    validatePlaybook(AUTOPILOT_PLAYBOOK);
    const owner = this.readOwnerOrNull();
    if (!owner) {
      this.logger.log(
        'Autopilot 비활성 (AUTOPILOT_OWNER_SLACK_USER_ID 미설정).',
      );
      await removeAllRepeatables(this.queue);
      return;
    }

    const target = this.readTarget('AUTOPILOT_TARGET', owner);
    // 보충은 지금 플레이북에 있는 CRON 그룹만 — 빠진 그룹을 넣으면 consumer 가 「미등록 그룹」
    // 고장 알림을 낸다. 투자 라인은 장 시각에 묶인 작업(체결·손절·시세 점검)이라 늦게 돌리면
    // 엉뚱한 시점의 값으로 처리한다. 하루 빠지는 편이 낫다. 미국장 감시만 짧은 시간 안에서 예외다.
    const catchUpGroupKeys = new Set(
      AUTOPILOT_PLAYBOOK.filter(
        (entry) => entry.trigger.kind === 'CRON' && entry.line !== 'invest',
      ).map((entry) => entry.digestGroup ?? entry.id),
    );
    const catchUps = await enqueueMissedRuns(this.queue, this.logger, {
      shouldCatchUp: ({ name, missedAt }) => {
        if (name === US_MONITOR_GROUP_KEY) {
          return Date.now() - missedAt <= US_MONITOR_CATCH_UP_WINDOW_MS;
        }
        return catchUpGroupKeys.has(name);
      },
      onSkipped: (run) => this.notifyMissedUsMonitor({ ...run, owner }),
    });
    await removeAllRepeatables(this.queue);

    const groups = new Map<string, PlaybookEntry[]>();
    for (const entry of AUTOPILOT_PLAYBOOK) {
      if (entry.trigger.kind !== 'CRON') {
        continue;
      }
      const key = entry.digestGroup ?? entry.id;
      const bucket = groups.get(key);
      if (bucket) {
        bucket.push(entry);
      } else {
        groups.set(key, [entry]);
      }
    }

    for (const [groupKey, entries] of groups) {
      const primary = entries[0];
      if (primary.trigger.kind !== 'CRON') {
        continue;
      }
      const { pattern: schedule, tz } = resolveCronSchedule(primary, (key) =>
        this.configService.get<string>(key),
      );
      // 그룹 안에서 라인이 섞이지 않는 것은 validatePlaybook 이 부팅 때 보장한다.
      const groupTarget = this.resolveGroupTarget({
        line: primary.line,
        owner,
        target,
      });
      if (groupTarget === null) {
        const envKey =
          LINE_TARGET_ENV_KEYS[
            primary.line as Exclude<PlaybookLine, 'owner-dm'>
          ];
        this.logger.log(
          `Autopilot 그룹 비활성: ${groupKey} (${envKey} 미설정)`,
        );
        continue;
      }
      this.warnIgnoredScheduleOverrides(groupKey, entries);
      const payload: AutopilotJobData = {
        ownerSlackUserId: owner,
        target: groupTarget,
      };
      const retryOptions = isLowFrequencyCron(schedule)
        ? LOW_FREQUENCY_RETRY_OPTIONS
        : DEFAULT_RETRY_OPTIONS;
      await this.queue.add(groupKey, payload, {
        repeat: { pattern: schedule, tz },
        jobId: `autopilot:${groupKey}:${owner}`,
        removeOnComplete: 20,
        removeOnFail: 20,
        ...retryOptions,
      });
      this.logger.log(
        `Autopilot 그룹 활성화 — ${groupKey}(${entries.length} task), cron="${schedule}" (${tz}), target=${groupTarget}`,
      );
    }
    await cancelCatchUpsDueSoon(this.queue, catchUps, this.logger);
  }

  // 하루 한 번뿐인 감시라 빠지면 그날 급락을 아무도 모른다. 다음 정상 회차가 사건을 닫는다.
  private notifyMissedUsMonitor({
    name,
    missedAt,
    owner,
  }: MissedMonitorInput): void {
    // 꺼 둔 감시는 놓친 것이 아니다.
    const isEnabled =
      this.configService.get<string>('STOCK_MONITOR_ENABLED') === 'true';
    if (name !== US_MONITOR_GROUP_KEY || !isEnabled) {
      return;
    }
    this.notificationPublisher?.publishCronFailure({
      cronName: `${AUTOPILOT_TASK_CRON_NAME_PREFIX}${name}`,
      incidentKey: autopilotTaskIncidentKey(name),
      ownerSlackUserId: owner,
      errorMessage: `앱이 꺼져 있어 ${formatKstDateTime(new Date(missedAt))} 회차를 놓쳤습니다.`,
    });
  }

  /**
   * 무시되는 스케줄 override 를 경고한다.
   *
   * 그룹 스케줄은 **첫 항목 id** 로 된 키 하나만 읽는다. 그래서 플레이북 배열에서 항목
   * 순서가 바뀌면(그룹에 새 task 가 맨 앞에 들어오는 등) 그전까지 쓰던 키가 조용히
   * 무시되고 코드 기본값으로 되돌아간다. 발화 시각이 저 혼자 바뀌는데 코드 어디에도
   * 그 키 이름이 없어 원인을 찾기 어렵다 — 부팅 때 한 번 짚어 준다.
   */
  private warnIgnoredScheduleOverrides(
    groupKey: string,
    entries: PlaybookEntry[],
  ): void {
    for (const entry of entries.slice(1)) {
      const envKey = toScheduleEnvId(entry.id);
      for (const suffix of ['SCHEDULE', 'TIMEZONE']) {
        const key = `AUTOPILOT_${envKey}_${suffix}`;
        const raw = this.configService.get<string>(key);
        if (raw && raw.trim().length > 0) {
          this.logger.warn(
            `Autopilot[${groupKey}] — ${key} 는 무시됩니다. 그룹 스케줄은 첫 항목 id 기준이라 ` +
              `AUTOPILOT_${toScheduleEnvId(entries[0].id)}_${suffix} 로 옮겨야 적용됩니다.`,
          );
        }
      }
    }
  }

  private readOwnerOrNull(): string | null {
    const raw = this.configService.get<string>('AUTOPILOT_OWNER_SLACK_USER_ID');
    if (!raw) {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  /**
   * 발송 대상 env 를 읽는다. 대상은 콤마 다중 값이라 "비었다" 의 기준이 schedule/timezone 과
   * 다르다 — `", ,"` 는 trim 후에도 길이가 남아 스케줄 해석(autopilot-schedule.ts 의 readNonEmpty)을 통과하지만, 수신 측
   * (AutopilotOrchestrator) 이 콤마로 쪼개 빈 조각을 버리면 대상이 0개가 된다. 그러면 메인
   * 다이제스트도 스레드 상세도 승인 카드 메시지도 한 건 안 나가는데 카드 생성 루프는 그대로
   * 돌아 preview_action PENDING 행만 남고, 그 행이 다음 회차의 발행 큐를 TTL 24h 동안 막는다.
   * 게다가 예외가 없어 cron 은 성공으로 끝난다 — 모든 그룹이 조용히 무동작이 되는 경로다.
   *
   * 그래서 여기서 "실제 대상 0개 = 값 없음" 으로 보고 fallback 으로 떨어뜨린다. 이 판정을
   * 그쪽 readNonEmpty 에 넣으면 안 된다 — 그 함수를 쓰는 schedule 은 `0 9,18 * * *` 처럼 콤마가
   * 정상 문법이다. 오설정을 삼키지 않도록 경고를 남기되, 부팅 1회라 3분마다 도는 고빈도
   * 그룹에서도 알람이 도배되지 않는다.
   */
  // owner-dm 은 AUTOPILOT_TARGET 과 무관하게 owner 에게 직접 보낸다. 투자 등 라인은 전용 env 를,
  // 라인이 없으면 공통 target 을 쓴다.
  private resolveGroupTarget({
    line,
    owner,
    target,
  }: {
    line: PlaybookLine | undefined;
    owner: string;
    target: string;
  }): string | null {
    if (line === 'owner-dm') {
      return owner;
    }
    if (line === undefined) {
      return target;
    }
    if (NO_FALLBACK_LINES.has(line)) {
      const raw = this.configService.get<string>(LINE_TARGET_ENV_KEYS[line]);
      const targets = (raw ?? '')
        .split(',')
        .map((segment) => segment.trim())
        .filter(Boolean);
      if (targets.length === 0) {
        return null;
      }
      return targets.join(',');
    }
    return this.readTarget(LINE_TARGET_ENV_KEYS[line], target);
  }

  private readTarget(key: string, fallback: string): string {
    const raw = this.configService.get<string>(key);
    const targets = (raw ?? '')
      .split(',')
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);
    if (targets.length > 0) {
      return targets.join(',');
    }
    if (raw && raw.trim().length > 0) {
      this.logger.warn(
        `Autopilot — ${key}="${raw}" 에 실제 발송 대상이 없습니다(콤마 구분자만 있음). ` +
          `${fallback} 로 대체합니다.`,
      );
    }
    return fallback;
  }
}
