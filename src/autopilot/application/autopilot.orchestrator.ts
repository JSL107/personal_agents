import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { CronIdempotencyService } from '../../common/queue/cron-idempotency.service';
import { CRON_SENT_GUARD_TTL_SECONDS } from '../../common/queue/worker-options.constant';
import { getKstDateOf, kstDayStartOf } from '../../common/util/kst-date.util';
import { NotificationPublisher } from '../../notification/application/notification-publisher.service';
import {
  AUTOPILOT_TASK_CRON_NAME_PREFIX,
  autopilotTaskIncidentKey,
} from '../../notification/domain/notification.type';
import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import {
  PREVIEW_ACTION_REPOSITORY_PORT,
  PreviewActionRepositoryPort,
} from '../../preview-gate/domain/port/preview-action.repository.port';
import {
  SLACK_NOTIFIER_PORT,
  SlackNotifierPort,
} from '../../slack/domain/port/slack-notifier.port';
import { SLACK_DELIVERY_SUPPRESS_REASON } from '../../slack/domain/slack-delivery.type';
import { buildRunVerdictFallbackText } from '../../slack/format/run-verdict-message.builder';
import { resolveAutopilotDeliveryRoute } from '../domain/autopilot-delivery-route';
import {
  AUTOPILOT_TASKS,
  AutopilotPreviewRequest,
  AutopilotTask,
  AutopilotTaskFile,
  AutopilotTaskImage,
  AutopilotTaskResult,
} from '../domain/autopilot-task.port';
import { PlaybookEntry } from '../domain/playbook.type';
import {
  DAILY_DIGEST_REPOSITORY_PORT,
  DailyDigestRepositoryPort,
} from '../domain/port/daily-digest.repository.port';

// autopilot preview(저녁 회고→블로그/경력 발행 후보 등)는 하루 1회 cron 발화라, 당일 승인을
// 놓쳐도 다음 발화 직전까지 유효하도록 24h. (기존 1h 는 저녁 카드를 자주 EXPIRED 로 흘려보냄)
const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;

const remainingTtlMs = ({
  expiresAt,
  ttlMs,
}: AutopilotPreviewRequest): number => {
  if (expiresAt === undefined) {
    return ttlMs ?? PREVIEW_TTL_MS;
  }
  const remaining = expiresAt.getTime() - Date.now();
  return remaining;
};

// 그룹 × 발화일 단위 발송 가드 키 — "같은 날 두 번 발송하지 않는다".
const buildGuardKey = (groupKey: string, firedAtKst: string): string =>
  `autopilot:${groupKey}:${firedAtKst}`;

// 그룹 × 스케줄 슬롯 단위 완주 표식 — 재진입 차단 전용. 슬롯 = BullMQ job id 로,
// stalled 로 재큐된 같은 job 만 같은 값을 가진다(다음 스케줄 슬롯은 새 job = 새 키).
//
// 재진입 확인에 위 발송 가드(날짜 키)를 쓰면 안 된다: 하루에 여러 번 도는 그룹
// (preview-sweeper `*/10`, pr-review-sweep `*/3`, run-sweeper 매시간)은 그날 첫 발송으로
// 날짜 키가 생기는 순간 남은 슬롯 전부가 진입에서 끊겨, 알림뿐 아니라 만료 카드 정리·좀비 run
// 정리 같은 실제 작업까지 하루 종일 멈춘다(날짜 키 TTL 25h).
const buildSlotKey = (groupKey: string, slotId: string): string =>
  `autopilot:slot:${groupKey}:${slotId}`;

// 채널에 올라간 카드는 알림이 울리지 않아 읽히지 않은 채 흘러간다 — 채널 발송에 owner 멘션을
// 맨 앞 줄로 붙인다. DM 은 이미 본인에게 가므로 붙이지 않는다(같은 알림이 두 번 울린다).
//
// 붙이는 대상은 아래 NOTIFY_OWNER_TASK_IDS 로 한정한다 — 모든 채널 발송에
// 붙이던 동안 알림이 과해져, 정작 울려야 하는 것까지 함께 무시되는 상태가 됐다.
//
// 멘션은 반드시 `<@유저ID>` 형식이어야 한다. `@핸들` 은 그냥 글자로 렌더돼 알림이 가지 않는다.
// target 이 유저 ID(`U…`, Enterprise Grid 는 `W…`)면 DM, 그 밖(`C…`/`G…`/`#name`)은 채널이다
// — chat.postMessage 의 channel 인자가 받는 값 규칙 그대로다.
const DIRECT_MESSAGE_TARGET = /^[UW]/;

// 멘션을 유지하는 task — 늦게 보면 값이 사라지는 것만 남긴다(시세 감시, 장중 손절).
// 그 밖의 보고는 조용히 보낸다.
//
// 근거(최근 7일 실측, 2026-09-18): 자율 실행 984건 중 울려야 했던 것은 실패 73건 +
// 승인 카드 14건 = 87건(8.8%). 나머지 91%는 알림이 불필요했고, 그 소음이 알림 자체를
// 무시하게 만들었다. 실패 73건은 이제 채널 멘션이 아니라 사건 DM 으로 간다.
//
// 승인 카드는 postPreviewMessage 가 별도로 내보내며 원래 멘션이 없다 — 승인율 85~100% 로
// 이미 잘 눌리고 있어 건드리지 않는다. task 실패는 사건 DM 으로 따로 보낸다.
//
// 이 목록은 task 의 성격이 아니라 발송 정책이므로 playbook 이 아니라 여기 둔다.
// 값은 playbook 의 `taskId` 와 같다(`autopilot.playbook.ts`) — 어긋나면 해당 task 의 멘션이
// 에러 없이 사라지므로, spec 이 playbook 과 대조해 오타·리네임을 잡는다. 그래서 export 한다.
export const NOTIFY_OWNER_TASK_IDS: ReadonlySet<string> = new Set([
  'stock-monitor',
  'stock-monitor-us',
  'paper-intraday-stop',
]);

// 채널 본문으로 따로 내지 않고 그날 다른 그룹 본문의 댓글로 다는 그룹 — 키: 이 그룹, 값: 부모 그룹.
// 평일 채널 메시지 6통 목표(2026-10-22 사용자 결정): 정오 PO 검토는 매일 나가 하루 1통을 고정으로
// 차지했다. 그날 아침 메시지 아래에 달아 "오늘 계획 → 오전 결과" 를 한 스레드에서 보게 한다.
// 부모 본문을 못 찾으면(아침 발송 실패·조회 실패) 종전대로 채널 본문으로 낸다 — 유실보다 1통이 낫다.
// NOTIFY_OWNER_TASK_IDS 와 같은 이유로 playbook 이 아니라 여기 둔다(task 성격이 아니라 발송 정책).
export const THREAD_UNDER_GROUP: Readonly<Record<string, string>> = {
  noon: 'morning',
};

const withOwnerMention = (
  text: string,
  target: string,
  ownerSlackUserId: string,
): string =>
  DIRECT_MESSAGE_TARGET.test(target) ? text : `<@${ownerSlackUserId}>\n${text}`;

export class AutopilotAllTasksFailedError extends Error {
  constructor() {
    super('Autopilot: 실행한 모든 task 가 실패했습니다.');
    this.name = AutopilotAllTasksFailedError.name;
  }
}

// 플레이북 그룹을 실행 → 비-skip summaryText 를 메인 메시지로 합치고 detailText 는 스레드 댓글로,
// 멱등 1회 후 다중 타깃 fan-out 발송. T1_PREVIEW task 의 preview 는 CreatePreviewUsecase →
// postPreviewMessage 로 승인 버튼 발송(메인 텍스트와 별개).
// 멱등 가드는 "전달 직전"에 둔다 — task 실행이 실패하면 BullMQ 재시도(attempts)가 살아있도록.
@Injectable()
export class AutopilotOrchestrator {
  private readonly logger = new Logger(AutopilotOrchestrator.name);
  private readonly tasks: Map<string, AutopilotTask>;

  constructor(
    @Inject(AUTOPILOT_TASKS) tasks: AutopilotTask[],
    @Inject(SLACK_NOTIFIER_PORT)
    private readonly slackNotifier: SlackNotifierPort,
    private readonly cronIdempotency: CronIdempotencyService,
    private readonly createPreview: CreatePreviewUsecase,
    @Inject(PREVIEW_ACTION_REPOSITORY_PORT)
    private readonly previewRepository: PreviewActionRepositoryPort,
    @Optional()
    private readonly notificationPublisher?: NotificationPublisher,
    // THREAD_UNDER_GROUP 의 부모 본문 조회 전용. 없으면 모든 그룹이 채널 본문으로 나간다.
    @Optional()
    @Inject(DAILY_DIGEST_REPOSITORY_PORT)
    private readonly digestRepository?: DailyDigestRepositoryPort,
  ) {
    this.tasks = new Map(tasks.map((task) => [task.id, task]));
  }

  async runGroup(
    groupKey: string,
    entries: PlaybookEntry[],
    ownerSlackUserId: string,
    target: string,
    slotId?: string,
    scheduledAt?: number,
  ): Promise<void> {
    // 실행 시각이 아니라 예정 시각의 날짜다 — 2026-11-03 19:40 저녁이 재부팅으로 끊겼다가 11-04
    // 09:00 에 회수되자 「11/4 마감」으로 나가 11-04 날짜 가드를 차지했고, 그날 진짜 저녁이 막혔다.
    const firedAtKst = getKstDateOf(new Date(scheduledAt ?? Date.now()));
    const slotKey = slotId ? buildSlotKey(groupKey, slotId) : null;
    const targets = target
      .split(',')
      .map((resolved) => resolved.trim())
      .filter((resolved) => resolved.length > 0);
    // 대상이 0개면 아래 발송 루프가 전부 no-op 이 되는데, preview 생성과 onDelivered 후처리는
    // 그대로 돈다 — 슬랙엔 한 건도 안 나간 채 preview_action PENDING 행과 "전달 완료" 표식만
    // 남고 cron 은 성공으로 끝난다(그 PENDING 행이 다음 회차 발행 큐를 TTL 24h 동안 막는다).
    // 정상 경로는 AutopilotScheduler.readTarget 이 이미 막으므로 여기까지 오지 않는다. 그래도
    // owner DM 으로 떨어뜨려 무동작만은 만들지 않는다 — 여기서 throw 하면 3분 그룹이 회차마다
    // cron 실패 DM 을 쏘게 된다.
    if (targets.length === 0) {
      this.logger.warn(
        `Autopilot[${groupKey}] — 발송 대상이 비어 owner DM 으로 대체 (target="${target}")`,
      );
      targets.push(ownerSlackUserId);
    }

    // 재진입 차단 — 이 슬롯이 이미 완주했으면 task 를 하나도 실행하지 않고 끝낸다.
    //
    // 배경: 한 실행이 worker lockDuration 을 넘기면 BullMQ 가 stalled 로 보고 같은 job 을
    // 재큐한다(stalled 검사 기본 30s 주기). 아래 "발송 직전" 가드만 있으면 그 재실행이 LLM 을
    // 전부 다시 호출한 뒤에야 "이미 발송됨" 을 알고 발송만 skip 하고, 그 재실행이 또
    // lockDuration 을 넘겨 다시 stalled 가 되는 자기 증폭 루프가 된다.
    // 실측(2026-07-26 morning-briefing): 12회 연쇄 재실행, 각 16~33분, LLM 호출 12회 낭비.
    // → 무거운 작업 앞에서 완주 여부를 먼저 확인해 루프를 끊는다.
    //
    // 읽기 전용(isDone)을 쓰는 이유는 cron-idempotency.service.ts 의 isDone 주석 참조 —
    // 진입 시점에 키를 만들면 실행 중 강제 종료 시 그 슬롯이 TTL 동안 영구 차단된다.
    //
    // ⚠️ 알려진 한계: 이 확인은 "완주한 슬롯" 만 끊는다. 앞 실행이 아직 task 를 도는 중에
    // 들어온 재큐는 표식이 아직 없어 그대로 통과한다 — lockDuration 초과가 곧 "아직 실행 중"
    // 이므로 원리상 겹칠 수 있다. 실측(2026-07-26)은 앞 실행 종료 30초 뒤 다음이 시작하는
    // 순차 패턴이라 이 확인으로 끊긴다. 겹침까지 막으려면 진입 잠금이 필요한데, 그건 강제
    // 종료 시 슬롯이 TTL 동안 영구 차단되는 문제를 다시 부른다(위 문단) — 의도적 절충이다.
    if (slotKey && (await this.cronIdempotency.isDone(slotKey))) {
      this.logger.warn(
        `Autopilot[${groupKey}] — 슬롯 ${slotId} 이미 완주됨, 재진입 차단 (task 실행 skip)`,
      );
      return;
    }
    if (slotKey === null) {
      // 슬롯 식별자가 없으면 재진입 차단이 통째로 꺼진다. 조용히 꺼지지 않게 남긴다
      // (BullMQ repeatable job 은 항상 id 를 가지므로 정상 경로에서는 나오지 않는다).
      this.logger.debug(
        `Autopilot[${groupKey}] — 슬롯 식별자 없음, 재진입 차단 비활성`,
      );
    }

    const items: {
      taskId: string;
      summary: string;
      detail?: string;
      // 그림을 메인으로 올릴 때 채널에 남길 한 줄. 이 자리가 채워지고 그림이 있으며 그룹에
      // 요약이 이것 하나뿐일 때만 배치가 뒤집힌다(아래 imageFirstItem).
      headline?: string;
      // 스레드에 함께 올릴 이미지. 발송 실패는 요약·상세를 무르지 않는다.
      image?: AutopilotTaskImage;
      // 상세 댓글 뒤에 올릴 스레드 파일. 상세와 같은 몫이라 업로드 실패는 상세 유실로 센다.
      file?: AutopilotTaskFile;
      // 상세가 이 회차의 유일한 사본인지(포트 주석). 켜지면 상세 실패 시 채널에 대신 붙인다.
      detailIsOnlyCopy?: boolean;
      onDelivered?: () => Promise<void>;
      unfurlLinks?: boolean;
      // 이 item 을 낸 task 가 멘션 대상인지. 그룹의 item 중 하나라도 true 면 메인 메시지에
      // 멘션을 붙인다 — 한 메시지에 여러 task 의 요약이 합쳐지므로 개별 부착이 불가능하다.
      notifyOwner?: boolean;
      // 스레드에 붙일 판정 버튼. 요약 본문과 따로 댓글로 나간다(task 결과 주석 참조).
      runVerdicts?: AutopilotTaskResult['runVerdicts'];
    }[] = [];
    // 카드는 자기를 낸 task 의 item 인덱스를 함께 들고 다닌다. `requiresDetailDelivery` 카드가
    // "내 전문이 실제로 나갔나" 를 아래에서 확인하려면 이 연결선이 필요하다 — items 와 previews 는
    // 서로 다른 배열이라, 인덱스를 여기서 붙여 두지 않으면 카드 쪽에서 되찾을 방법이 없다.
    // 전문을 낸 item 이 없으면 null (전문 없는 task, skip 한 task).
    const previews: {
      request: AutopilotPreviewRequest;
      detailItemIndex: number | null;
    }[] = [];
    let hasDeliverableSummary = false;
    let failedTaskCount = 0;
    // 하루 1회 발송 가드는 그룹×날짜 키다 — 그날 첫 회차 이후로는 내용이 새로 생겨도
    // "이미 발송됨" 으로 막힌다. task 가 guardKeySuffix 를 주면 그 값을 모아 키에
    // 붙여서, 접미사가 달라진 회차만 새 키로 다시 통과시킨다(autopilot-task.port.ts
    // AutopilotTaskResult.guardKeySuffix 참조).
    const guardKeySuffixes: string[] = [];
    // 콘솔 경로 task 의 산출물. Slack 항목과 같은 가드를 타야 해서 가드 통과 후에 원장에 쓴다.
    // 원장 기록에 실패하면 Slack 항목으로 되돌리므로, 발송 방식을 정하는 필드도 원래 결과 그대로 들고 간다
    // (`detailIsOnlyCopy` 를 잃으면 메인 ts 가 비는 회차에 상세 대피가 빠져 원장·Slack 어디에도 안 남는다).
    const consoleItems: {
      taskId: string;
      summary: string;
      detail?: string;
      detailIsOnlyCopy?: boolean;
      unfurlLinks?: boolean;
      onDelivered?: () => Promise<void>;
    }[] = [];
    const emptyItems: { taskId: string; text: string }[] = [];

    for (const entry of entries) {
      const task = this.tasks.get(entry.taskId);
      if (!task) {
        throw new Error(`Autopilot: task 미등록 — taskId=${entry.taskId}`);
      }
      const deliveryRoute = resolveAutopilotDeliveryRoute(entry.taskId);
      // 한 task 의 런타임 실패(모델 응답 파싱 실패 / LLM hang 등 외부 변동)가 그룹 전체를
      // 죽여 cron job 을 throw 시키지 않도록 격리한다. (이전엔 work-reviewer 의 JSON 파싱
      // 실패가 evening 그룹 전체를 실패시켜 daily-eval 보고까지 누락 + cron 실패 알람 발사.)
      // 설정 오류(미등록)는 위에서 여전히 fail-fast — 운영 변동만 격리한다.
      // T1_PREVIEW entry 는 preview 가 없으면(게이트 OFF) 자연히 텍스트 경로로 폴백한다.
      try {
        const result = await task.run({
          ownerSlackUserId,
          firedAtKst,
          scheduledAt,
        });
        if (!result.skip || result.emptyReason) {
          this.notificationPublisher?.publishRecovery(
            autopilotTaskIncidentKey(entry.taskId),
          );
        }
        if (result.skip && result.emptyReason) {
          emptyItems.push({ taskId: entry.taskId, text: result.emptyReason });
        }
        if (result.guardKeySuffix) {
          guardKeySuffixes.push(result.guardKeySuffix);
        }
        // item 을 먼저 싣고 카드를 나중에 담는다 — 카드가 자기 전문의 인덱스를 알아야 하는데,
        // 그 인덱스는 item 을 실어 봐야 정해진다. 순서를 되돌리면 `items.length` 가 아직
        // 없는 item 을 가리켜, 뒤 task 의 전문 실패로 엉뚱한 카드가 막힌다
        // (카드만 내고 skip 하는 task 가 실존한다 — 그때는 가리킬 item 자체가 없다).
        let detailItemIndex: number | null = null;
        if (!result.skip && result.summaryText) {
          // 콘솔 경로 task 는 Slack 에 싣지 않고 전문을 원장에만 남긴다. 판정을 SlackService 가 아니라
          // 여기(합치기 전)에 두는 이유: 다이제스트는 여러 task 요약이 한 메시지로 합쳐져 메시지 단위로는
          // 종류를 가를 수 없고, 메인 메시지를 안 보내 ts 가 비면 아래 경로가 실패로 읽어 상세를 채널에
          // 대피 발송한다. 승인 카드(previews)는 이 판정과 무관하게 그대로 나간다.
          // 기록은 여기서 하지 않고 모아 두었다가 하루 1회 발송 가드를 통과한 뒤에 한다(아래).
          if (deliveryRoute === 'console') {
            consoleItems.push({
              taskId: entry.taskId,
              summary: result.summaryText,
              detail: result.detailText,
              detailIsOnlyCopy: result.detailIsOnlyCopy,
              unfurlLinks: result.unfurlLinks,
              onDelivered: result.onDelivered,
            });
          } else {
            hasDeliverableSummary = true;
            if (result.detailText) {
              detailItemIndex = items.length;
            }
            items.push({
              taskId: entry.taskId,
              summary: result.summaryText,
              detail: result.detailText,
              headline: result.headlineText,
              image: result.detailImage,
              // 파일은 상세에 딸린다 — 상세가 없으면 `detailItemIndex` 도 없어 업로드 실패를
              // 카드에 이어 줄 길이 없으므로 싣지 않는다(포트 주석의 "이것만 주면 무시").
              file: result.detailText ? result.detailFile : undefined,
              detailIsOnlyCopy: result.detailIsOnlyCopy,
              onDelivered: result.onDelivered,
              unfurlLinks: result.unfurlLinks,
              notifyOwner: NOTIFY_OWNER_TASK_IDS.has(entry.taskId),
              runVerdicts: result.runVerdicts,
            });
          }
        }
        const requestedPreviews = [
          ...(result.preview ? [result.preview] : []),
          ...(result.previews ?? []),
        ];
        previews.push(
          ...requestedPreviews.map((request) => ({ request, detailItemIndex })),
        );
      } catch (error: unknown) {
        failedTaskCount += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Autopilot[${groupKey}] task '${entry.taskId}' 실패 (그룹은 계속): ${message}`,
          error instanceof Error ? error.stack : undefined,
        );
        this.notificationPublisher?.publishCronFailure({
          cronName: `${AUTOPILOT_TASK_CRON_NAME_PREFIX}${entry.taskId}`,
          incidentKey: autopilotTaskIncidentKey(entry.taskId),
          ownerSlackUserId,
          errorMessage: message,
        });
      }
    }

    // 전달할 summary/preview 산출물이 없고 실패가 하나라도 있으면 cron 을 실패 처리한다.
    // 발송 가드와 슬롯 완주 표식이 남으면 BullMQ 재시도가 막힌다. skip 은 정상 종료지만
    // 전달 산출물은 아니며, preview 생성은
    // 전달 산출물이므로 재시도 조건에서 제외한다. 콘솔 항목도 전달 산출물이다 — 빼면 같은 그룹의
    // 다른 task 실패에 끌려 전멸로 판정돼, 성공한 콘솔 결과가 원장에 남지 못하고 버려진다.
    if (
      failedTaskCount > 0 &&
      !hasDeliverableSummary &&
      previews.length === 0 &&
      consoleItems.length === 0
    ) {
      throw new AutopilotAllTasksFailedError();
    }

    if (
      items.length === 0 &&
      previews.length === 0 &&
      consoleItems.length === 0
    ) {
      // 보낼 게 없어도 task 는 다 돌았다 = 이 슬롯은 완주. 표식을 남겨야 재큐가 같은 task 를
      // 또 돌리지 않는다(pr-review-sweep 처럼 결과 없이도 LLM 을 태우는 task 가 있다).
      await this.recordEmptyItems(groupKey, targets, emptyItems);
      await this.markSlotDone(slotKey);
      this.logger.log(`Autopilot[${groupKey}] — 보고 내용 없음, 전달 skip`);
      return;
    }

    // 여러 task 가 각자 접미사를 낼 수 있어 정렬해 이어 붙인다 — task 실행 순서에
    // 따라 키가 흔들리면 같은 상태인데도 매번 다른 키로 취급돼 가드가 무력화된다.
    // 접미사가 하나도 없으면 join 결과가 base 그대로라 기존 동작과 완전히 같다.
    // 이 아래(발송 실패 롤백 포함) 전부 이 하나의 guardKey 를 재사용해야 한다 —
    // acquireOnce 로 선점한 키와 release 로 롤백하는 키가 갈리면 가드가 영구히
    // 남아 그 그룹의 발송이 하루 내내 막힌다.
    const guardKey = [
      buildGuardKey(groupKey, firedAtKst),
      ...[...guardKeySuffixes].sort(),
    ].join(':');

    const firstRun = await this.cronIdempotency.acquireOnce(
      guardKey,
      CRON_SENT_GUARD_TTL_SECONDS,
    );
    if (!firstRun) {
      // 발송만 막혔을 뿐 task 는 전부 돌았다 = 이 슬롯은 완주다. 표식을 남기지 않으면
      // 하루에 여러 번 도는 그룹(preview-sweeper `*/10`, pr-review-sweep `*/3`,
      // run-sweeper 매시간)은 그날 첫 발송 이후 모든 슬롯이 이 경로로 끝나면서 표식 없이
      // 종료되고, 그 슬롯이 stalled 로 재큐되면 진입 확인을 통과해 task 를 처음부터 전부
      // 다시 돈다 — 이 가드가 막으려던 자기 증폭 루프가 그대로 남는다.
      //
      // ⚠️ firstRun=false 는 두 가지를 뜻한다: (1) 앞선 실행이 발송을 마쳤다, (2) 다른 실행이
      // 가드를 선점한 채 아직 발송 중이다. (2)에서 이 표식을 남긴 뒤 선점한 쪽의 발송이
      // 실패하면 그쪽은 날짜 가드만 롤백하므로, 표식이 남아 재시도가 진입에서 차단된다.
      // → 발송 실패 롤백에서 슬롯 표식도 함께 해제한다(같은 job = 같은 slotKey 라 도달 가능).
      await this.markSlotDone(slotKey);
      // 이 경로는 고장이 아니라 가드가 설계대로 동작한 결과다. 자주 도는 그룹에서는 정상
      // 회차의 대부분이 여기로 끝난다 — pr-review-sweep(`*/3`)은 하루 480 회차 중 실측
      // 2026-09-11 기준 발송 2 회, 나머지가 전부 이 줄이다. warn 으로 두면 진짜 경고가 그
      // 사이에 묻히므로 등급을 내린다. 발송이 실제로 실패한 경우는 아래 롤백 경로가 따로 남긴다.
      //
      // ⚠️ 등급만 내린 것이라 **출력 줄 수는 줄지 않는다**. main.ts 가 로그 레벨을 설정하지
      //    않아 NestJS 기본값대로 debug 도 그대로 찍힌다(2026-09-11 확인). 실제로 조용해지려면
      //    NestFactory.create 에 logLevels 를 지정해야 하는데, 그러면 다른 debug 8 곳도 함께
      //    사라지므로 관측성 판단이 따로 필요하다 — 여기서 같이 바꾸지 않는다.
      this.logger.debug(
        `Autopilot[${groupKey}] — ${firedAtKst} 이미 발송됨, 중복 차단`,
      );
      return;
    }

    // 메인 요약(합침) + 각 항목 detail 을 스레드 댓글로.
    // 메인 요약 발송이 실패하면 위에서 선점한 멱등 가드를 롤백한 뒤 rethrow 한다.
    // 그래야 BullMQ 재시도가 같은 슬롯을 "이미 발송됨" 으로 차단하지 않고 다시 발송한다.
    // (가드를 acquireOnce 단계에서 소비한 채 메인 발송이 실패하면 재시도가 영구 차단돼
    //  저녁 다이제스트가 통째로 미전송되던 버그 — 가드는 "발송 성공 시에만" 소비되어야 한다.)
    // 스레드 상세(detail) 발송 실패는 아래 자체 try/catch 로 swallow 하므로 롤백 대상이 아니다.
    // ⚠️ 가드는 group 단위 단일 키(target 별 아님)다. 다중 target 부분 실패(앞 target 성공 후
    //    뒤 target 실패) 시 release+rethrow → 재시도가 성공한 target 에도 재발송한다 —
    //    "전 target 미전송" 보다 작은 해악으로 수용(단일 target 운영 기준). 완전 제거는 target 별 가드.
    // 스레드 상세가 유실된 task 를 표시해 둔다. 상세 발송 실패는 아래에서 삼키는데(메인은
    // 이미 나갔으므로), 그 상태로 후처리까지 부르면 "본문을 못 본 채 처리 완료로 확정" 된다 —
    // job-feed 는 후처리가 알림 표식을 찍으므로 그 공고들이 영영 다시 안 뜬다. 상세를 못 보낸
    // task 는 후처리를 건너뛰고 다음 회차에 다시 보낸다(중복 > 유실, onDelivered 계약과 동일).
    const detailUndelivered = new Set<number>();
    // 승인 카드를 달 스레드(대상별). 평일 채널 메시지 6통 목표(2026-10-22 사용자 결정)로 저녁 카드
    // 2~3장을 따로 내지 않고 그 회차 본문의 댓글로 단다. 본문이 없거나 ts 를 못 받은 대상은 종전대로
    // 채널에 낸다. 카드 갱신(chat.update)은 좌표만 쓰므로 댓글이어도 그대로 동작한다.
    const cardThreadTsByTarget = new Map<string, string>();

    await this.recordEmptyItems(groupKey, targets, emptyItems);

    // 콘솔 항목은 가드를 통과한 회차에만 원장에 쓴다. 가드보다 먼저 쓰면 Slack 이라면 막혔을
    // 같은 내용이 회차마다 쌓인다(pr-review-sweep `*/3` 은 하루 480 회차 중 발송 2 회).
    // 원장이 유일한 사본이라, 기록에 실패한 항목은 버리지 않고 종전처럼 Slack 항목으로 되돌린다.
    // 콘솔 항목은 원장 기록이 곧 전달이므로 후처리(onDelivered)를 기록 직후에 부른다 — 버리면
    // knowledge-lint 의 중복 정리처럼 "보고한 뒤에만 실행" 하는 후처리가 영영 돌지 않는다.
    // Slack 으로 되돌린 항목은 아래 Slack 경로의 후처리 규칙(발송 성공 후)을 그대로 탄다.
    for (const consoleItem of consoleItems) {
      const recorded = await this.recordConsoleItem(
        groupKey,
        targets,
        consoleItem,
      );
      if (!recorded) {
        items.push({
          taskId: consoleItem.taskId,
          summary: consoleItem.summary,
          detail: consoleItem.detail,
          detailIsOnlyCopy: consoleItem.detailIsOnlyCopy,
          unfurlLinks: consoleItem.unfurlLinks,
          onDelivered: consoleItem.onDelivered,
          notifyOwner: false,
        });
        continue;
      }
      if (!consoleItem.onDelivered) {
        continue;
      }
      try {
        await consoleItem.onDelivered();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Autopilot[${groupKey}] 콘솔 항목 '${consoleItem.taskId}' onDelivered 후처리 실패 (기록은 유지): ${message}`,
        );
      }
    }

    try {
      if (items.length > 0) {
        // 그림을 채널의 얼굴로 세울 수 있는 회차인가. 요약이 하나뿐일 때만 뒤집는다 —
        // 여러 task 가 합쳐진 메인에서는 헤드라인을 하나로 정할 수 없고, 그림이 어느
        // 요약의 것인지도 드러나지 않는다(그것이 원래 그림을 스레드에 둔 이유다).
        const imageFirstItem =
          items.length === 1 && items[0].headline && items[0].image
            ? items[0]
            : undefined;
        // 승인 카드는 이 본문의 댓글로 달린다(아래 카드 루프) — 본문만 보고도 있는 줄 알게 한 줄 붙인다.
        const joinedSummary = [
          items.map((item) => item.summary).join('\n\n────────\n\n'),
          ...(previews.length > 0
            ? [`✋ 승인 카드 ${previews.length}장 — 이 메시지 댓글에 있습니다`]
            : []),
        ].join('\n\n');
        // 요약이 한 메시지로 합쳐지므로 미리보기 설정도 메시지 단위다. 한 항목이라도
        // 끄기를 요청하면 끈다 — 켜 두면 그 항목의 링크가 미리보기로 펼쳐져, 정작
        // 끄려던 이유(요약이 미리보기에 파묻힘)가 그대로 남는다.
        const unfurlLinks = items.some((item) => item.unfurlLinks === false)
          ? false
          : undefined;
        // 그룹의 item 중 하나라도 멘션 대상이면 메인 메시지에 멘션을 붙인다.
        // unfurlLinks 와 같은 집계 방식이다 — 한 메시지에 여러 task 요약이 합쳐지므로
        // item 단위로 붙일 자리가 없다.
        const shouldNotifyOwner = items.some(
          (item) => item.notifyOwner === true,
        );
        for (const resolved of targets) {
          // 파일은 target 마다 새로 올린다. 슬랙 파일의 접근 권한은 그 파일이 공유된
          // 대화를 따라가므로, 한 번 올린 id 를 다른 채널의 메시지에 실으면 그 채널
          // 사람들에게는 그림이 안 보일 수 있다 — 업로드 한 번을 아끼려다 조용히 빈
          // 자리를 만드는 쪽이 비싸다. 단일 target 운영에서는 종전과 같은 한 번이다.
          //
          // 업로드나 이미지 처리 대기가 실패하면 `mainImage` 가 비고, 그 target 의
          // 발송만 종전 배치(요약이 메인, 그림이 스레드)로 돌아간다. 그림 하나 때문에
          // 그날 수익률 보고를 잃지 않게 하는 갈림길이다.
          const parentTs = await this.findParentThreadTs(
            groupKey,
            resolved,
            firedAtKst,
          );
          let mainImage: { fileId: string; altText: string } | undefined;
          if (imageFirstItem?.image) {
            try {
              const uploaded = await this.slackNotifier.uploadImageFile({
                png: imageFirstItem.image.png,
                filename: imageFirstItem.image.filename,
                title: imageFirstItem.image.title,
              });
              mainImage = {
                fileId: uploaded.fileId,
                altText: imageFirstItem.image.title,
              };
            } catch (error: unknown) {
              const message =
                error instanceof Error ? error.message : String(error);
              // 폴백이 상습화되면 "그림이 메인" 이라는 설계가 조용히 죽는다 — 회차마다 남긴다.
              this.logger.warn(
                `Autopilot[${groupKey}] ${resolved} 그림을 메인에 싣지 못해 종전 배치로 발송: ${message}`,
              );
            }
          }
          // 그림을 싣느냐에 따라 본문이 통째로 달라진다(헤드라인 한 줄 vs 요약 전문).
          // 아래 폴백이 같은 발송을 조건만 바꿔 한 번 더 부르므로 함수로 묶는다.
          const postMain = async (
            image: { fileId: string; altText: string } | undefined,
          ): Promise<{ ts: string | undefined }> => {
            const text = image
              ? (imageFirstItem?.headline ?? '')
              : joinedSummary;
            return this.slackNotifier.postMessage({
              kind: `autopilot:${groupKey}`,
              itemKinds: items.map((item) => item.taskId),
              target: resolved,
              text: shouldNotifyOwner
                ? withOwnerMention(text, resolved, ownerSlackUserId)
                : text,
              ...(unfurlLinks === false ? { unfurlLinks: false } : {}),
              ...(image ? { image } : {}),
              ...(parentTs ? { threadTs: parentTs } : {}),
            });
          };

          let ts: string | undefined;
          try {
            ({ ts } = await postMain(mainImage));
          } catch (error: unknown) {
            // 그림과 무관한 발송 실패는 종전대로 올려보낸다 — 아래 catch 가 멱등 가드를
            // 되돌리고 BullMQ 가 이 슬롯을 다시 시도한다.
            if (!mainImage) {
              throw error;
            }
            // 이미지 블록을 슬랙이 거부했을 수 있다(`invalid_blocks`, 파일 접근 불가 등).
            // 업로드 실패에 둔 것과 같은 원칙을 발송에도 건다 — 그림 하나 때문에 그날
            // 보고를 잃지 않는다. 그림을 빼고 종전 배치로 한 번 더 보내고, 그것마저
            // 실패하면 그때는 그림과 무관한 발송 실패라 위로 던진다.
            const message =
              error instanceof Error ? error.message : String(error);
            this.logger.warn(
              `Autopilot[${groupKey}] ${resolved} 그림을 실은 메인 발송 실패 — 그림 없이 재시도: ${message}`,
            );
            mainImage = undefined;
            ({ ts } = await postMain(undefined));
          }
          if (ts) {
            // 본문이 부모 그룹의 댓글로 나갔으면 이 회차의 버튼·상세·카드도 같은 스레드에 단다.
            // 댓글의 ts 를 thread_ts 로 쓰면 슬랙이 스레드를 하나 더 열지 않으므로 부모 ts 를 쓴다.
            const threadRootTs = parentTs ?? ts;
            cardThreadTsByTarget.set(resolved, threadRootTs);
            for (const [index, item] of items.entries()) {
              // 그림이 메인으로 간 회차는 요약도 스레드로 내려간다 — 채널에 남는 것은
              // 헤드라인과 그림뿐이고, 종목별 내역은 답글을 펼쳐야 보인다. 상세가 따로
              // 있으면 요약 다음에 잇는다(요약 → 상세 순서는 읽는 순서 그대로다).
              //
              // `isOnlyCopy` 는 "이 글이 이 회차에 존재하는 유일한 사본인가" 다. 그림이
              // 메인으로 간 회차의 요약이 그렇다 — 채널에는 헤드라인과 그림만 있으므로
              // 이 댓글이 실패하면 종목별 내역이 그날 통째로 사라진다. 상세(detail)는
              // 종전부터 실패를 삼켜 온 자리라 그대로 두되, task 가 상세를 유일한 사본으로
              // 표시한 경우(`detailIsOnlyCopy`)만 같은 대피 경로를 탄다.
              const threadPosts: { text: string; isOnlyCopy: boolean }[] = [
                ...(mainImage && item === imageFirstItem
                  ? [{ text: item.summary, isOnlyCopy: true }]
                  : []),
                ...(item.detail
                  ? [
                      {
                        text: item.detail,
                        isOnlyCopy: item.detailIsOnlyCopy === true,
                      },
                    ]
                  : []),
              ];
              for (const { text: threadText, isOnlyCopy } of threadPosts) {
                try {
                  await this.slackNotifier.postMessage({
                    kind: `autopilot:${groupKey}`,
                    itemKinds: [item.taskId],
                    target: resolved,
                    text: threadText,
                    threadTs: threadRootTs,
                    // 미리보기 설정은 스레드 댓글에도 걸어야 한다 — 링크를 여럿 싣는
                    // 목록형 카드(job-feed)는 그 링크가 detail 에 있으므로, 메인에만
                    // 걸면 정작 링크가 있는 쪽에서 미리보기가 그대로 펼쳐진다.
                    // 여긴 항목 하나의 본문이라 그 항목의 설정을 그대로 쓴다.
                    ...(item.unfurlLinks === false
                      ? { unfurlLinks: false }
                      : {}),
                  });
                } catch (error: unknown) {
                  detailUndelivered.add(index);
                  const message =
                    error instanceof Error ? error.message : String(error);
                  this.logger.warn(
                    `Autopilot[${groupKey}] 스레드 댓글 발송 실패 (메인 발송 유지): ${message}`,
                  );
                  // 유일한 사본이면 삼키고 끝낼 수 없다. 멱등 가드는 메인 발송 성공으로
                  // 이미 소비됐고 이 task 에는 되돌릴 onDelivered·guardKeySuffix 도 없어
                  // 재시도가 오지 않는다 — 채널에 한 번 더 붙여 유실 대신 중복을 남긴다
                  // (이 파일의 onDelivered 계약과 같은 방향: 중복 > 유실).
                  if (isOnlyCopy) {
                    try {
                      await this.slackNotifier.postMessage({
                        kind: `autopilot:${groupKey}`,
                        itemKinds: [item.taskId],
                        target: resolved,
                        text: threadText,
                        ...(item.unfurlLinks === false
                          ? { unfurlLinks: false }
                          : {}),
                      });
                      this.logger.warn(
                        `Autopilot[${groupKey}] ${resolved} 요약을 스레드에 못 붙여 채널에 대신 발송했다`,
                      );
                    } catch (fallbackError: unknown) {
                      const fallbackMessage =
                        fallbackError instanceof Error
                          ? fallbackError.message
                          : String(fallbackError);
                      this.logger.error(
                        `Autopilot[${groupKey}] ${resolved} 요약이 스레드·채널 양쪽에서 실패해 이 회차에서 유실됐다: ${fallbackMessage}`,
                      );
                    }
                  }
                }
              }
              // 상세에 딸린 파일 — 실패는 상세 유실과 같다(후처리 건너뜀, 전문 의존 카드 보류).
              if (item.file) {
                try {
                  await this.slackNotifier.uploadTextFile({
                    target: resolved,
                    threadTs: threadRootTs,
                    content: item.file.content,
                    filename: item.file.filename,
                    title: item.file.title,
                  });
                } catch (error: unknown) {
                  detailUndelivered.add(index);
                  const message =
                    error instanceof Error ? error.message : String(error);
                  this.logger.warn(
                    `Autopilot[${groupKey}] 스레드 파일 업로드 실패 (메인 발송 유지): ${message}`,
                  );
                }
              }
              // 그림이 메인으로 올라간 회차는 스레드에 같은 그림을 또 올리지 않는다.
              if (item.image && !mainImage) {
                try {
                  await this.slackNotifier.uploadImage({
                    target: resolved,
                    threadTs: threadRootTs,
                    png: item.image.png,
                    filename: item.image.filename,
                    title: item.image.title,
                  });
                } catch (error: unknown) {
                  // `detailUndelivered` 에 넣지 않는다. 그 집합은 후처리(onDelivered)를
                  // 건너뛸 대상인데, 그림은 후처리의 근거가 아니다 — 요약이 나갔으면
                  // 그 task 의 상태는 확정돼야 하고, 그림만 다시 보낼 방법도 없다.
                  const message =
                    error instanceof Error ? error.message : String(error);
                  this.logger.warn(
                    `Autopilot[${groupKey}] 스레드 이미지 업로드 실패 (요약·상세 발송 유지): ${message}`,
                  );
                  await this.postImageFallback({
                    groupKey,
                    taskId: item.taskId,
                    target: resolved,
                    threadTs: threadRootTs,
                    text: item.image.fallbackText,
                  });
                }
              }
              // 판정 버튼은 그 task 의 상세 바로 뒤, 다음 task 의 상세·승인 카드 앞에 둔다. 10-01 에는 상세에
              // 묻히지 않게 첫 댓글로 올렸으나, 판정할 회고보다 버튼이 먼저 보여 무엇을 판정하는지 모른다는
              // 피드백이 나왔다(2026-10-28). 상세 → 판정이 붙어 있어야 읽은 자리에서 바로 누른다.
              // 실패해도 요약은 이미 나갔으니 무르지 않지만, 그날 판정 기회가 사라진 것이라 로그로 남긴다
              // (누름률을 셀 때 "버튼이 안 나간 날" 을 가려낼 유일한 흔적이다).
              for (const runVerdict of item.runVerdicts ?? []) {
                try {
                  await this.slackNotifier.postMessage({
                    kind: `autopilot:${groupKey}`,
                    itemKinds: [item.taskId],
                    target: resolved,
                    text: buildRunVerdictFallbackText(runVerdict.facets),
                    threadTs: threadRootTs,
                    runVerdict,
                  });
                } catch (error: unknown) {
                  const message =
                    error instanceof Error ? error.message : String(error);
                  this.logger.warn(
                    `Autopilot[${groupKey}] 판정 버튼 발송 실패 (agentRunId=${runVerdict.agentRunId}): ${message}`,
                  );
                }
              }
            }
          } else {
            // 메인 메시지 ts 미반환(Slack API 이상 등) — 스레드 상세를 붙일 수 없어 skip.
            // 메인 요약은 나갔으니 발송 자체는 실패가 아니다. 다만 상세에 실린 내용은 유실되므로
            // (job-feed 는 공고 목록 전체가 상세에 있다) 그 task 의 후처리는 아래에서 건너뛴다.
            // 그림이 메인으로 간 회차는 요약도 스레드 몫이라 함께 유실된다 — 채널에는
            // 헤드라인과 그림만 남고 종목별 내역이 사라지므로, 세는 대상에 포함한다.
            const isThreadBound = (item: (typeof items)[number]): boolean =>
              Boolean(item.detail) ||
              (Boolean(mainImage) && item === imageFirstItem);
            for (const [index, item] of items.entries()) {
              if (isThreadBound(item)) {
                detailUndelivered.add(index);
              }
            }
            const skippedVerdictCount = items.reduce(
              (total, item) => total + (item.runVerdicts?.length ?? 0),
              0,
            );
            if (skippedVerdictCount > 0) {
              this.logger.warn(
                `Autopilot[${groupKey}] ${resolved} 메인 메시지 ts 미반환 — 판정 버튼 ${skippedVerdictCount}건 skip`,
              );
            }
            const skippedDetailCount = items.filter(isThreadBound).length;
            if (skippedDetailCount > 0) {
              this.logger.warn(
                `Autopilot[${groupKey}] ${resolved} 메인 메시지 ts 미반환 — 스레드 ${skippedDetailCount}건 skip` +
                  (mainImage ? ' (그림이 메인이라 요약 본문까지 유실)' : ''),
              );
            }
            // 유일한 사본인 상세는 붙일 스레드가 없어도 버리지 않는다 — 채널에 따로 올린다.
            // 후처리 건너뜀(`detailUndelivered`)은 위에서 이미 표시됐고 그대로 둔다.
            for (const item of items) {
              if (!item.detail || item.detailIsOnlyCopy !== true) {
                continue;
              }
              try {
                await this.slackNotifier.postMessage({
                  kind: `autopilot:${groupKey}`,
                  itemKinds: [item.taskId],
                  target: resolved,
                  text: item.detail,
                  ...(item.unfurlLinks === false ? { unfurlLinks: false } : {}),
                });
              } catch (error: unknown) {
                const message =
                  error instanceof Error ? error.message : String(error);
                this.logger.error(
                  `Autopilot[${groupKey}] ${resolved} 유일한 사본인 상세를 채널에도 못 올려 이 회차에서 유실됐다: ${message}`,
                );
              }
            }
          }
        }
      }

      // 메인 발송이 여기까지 왔다는 것은 모든 target 에 성공적으로 전달됐다는 뜻이다.
      // 이 시점 이후에만 각 task 의 후처리 콜백을 부른다 — 발송 실패 시엔 절대 부르지
      // 않는다(그래야 "발송 실패했는데 상태만 바뀐" job-feed 알림 표식 선점 같은
      // 사고를 막는다). task 별로 격리해서 부른다 — 한 콜백의 실패가 다른 task 의
      // 후처리를 막으면 안 되고, 콜백 실패가 이미 나간 발송을 실패로 되돌리면 안 된다
      // (실패는 로그만 남기고 삼킨다).
      for (const [index, item] of items.entries()) {
        if (!item.onDelivered) {
          continue;
        }
        if (detailUndelivered.has(index)) {
          this.logger.warn(
            `Autopilot[${groupKey}] 스레드 상세를 못 보내 후처리 건너뜀 — 다음 회차에 다시 발송된다`,
          );
          continue;
        }
        try {
          await item.onDelivered();
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `Autopilot[${groupKey}] onDelivered 후처리 실패 (발송은 유지): ${message}`,
          );
        }
      }
    } catch (error: unknown) {
      await this.cronIdempotency.release(guardKey);
      // 겹친 재실행(같은 job = 같은 slotKey)이 "이미 발송됨" 으로 판단해 남긴 완주 표식까지
      // 되돌린다. 날짜 가드만 풀면 표식이 남아 재시도가 진입 확인에서 차단되고, 보고가
      // 슬롯 키 TTL(25h) 동안 통째로 누락된다.
      await this.releaseSlot(slotKey);
      throw error;
    }

    // T1_PREVIEW — preview 별로 PENDING 생성 + 버튼 메시지(각 타깃).
    // 각 preview 를 독립 격리한다: 한 카드의 생성/발송 실패가 (1) 뒤 preview 를 죽이지 않고
    // (이전엔 첫 카드 발송 실패가 예외로 루프를 깨 이후 카드까지 통째 유실됐다),
    // (2) group cron job 을 throw 시켜 이미 성공한 메인 다이제스트·앞 카드의 재시도(중복 발송·
    //     중복 승인/이중 발행)를 유발하지 않게 한다.
    // 실패한 카드는 자동 재발송하지 않는 대신(중복 발행 위험 회피) owner 에게 통지해 조용한
    // 유실을 막는다. (완전 자동 복구는 preview 단위 멱등 가드가 필요 — 후속.)
    for (const { request: preview, detailItemIndex } of previews) {
      // 승인 근거가 스레드 전문에 있는 카드는 그 전문이 나간 회차에만 만든다.
      // 인덱스가 없는 경우(전문을 안 실은 task 가 이 플래그를 켰다)도 막는다 — 플래그의 뜻은
      // "전문 없이는 승인 못 한다" 이므로, 애초에 전문이 없으면 확인할 것이 없는 건 마찬가지다.
      // 거른 카드의 후보는 잠기지 않는다: 카드 행을 만들지 않았으니 "열린 카드" 로도 안 잡히고,
      // 이 회차는 성공(SUCCEEDED)으로 남아 실패 이력 후순위에도 걸리지 않는다. 다만 다음 발화가
      // **반드시 같은 후보** 를 집는다는 뜻은 아니다 — 그 시점 큐 우선순위에 따라 다른 후보가
      // 먼저 나갈 수 있다. 보장되는 것은 "이 후보가 큐에서 사라지지 않는다" 까지다.
      if (
        preview.requiresDetailDelivery &&
        (detailItemIndex === null || detailUndelivered.has(detailItemIndex))
      ) {
        const reason =
          detailItemIndex === null
            ? '이 카드는 스레드 전문을 승인 근거로 삼는데 task 가 전문을 싣지 않았습니다'
            : '승인 근거인 스레드 전문이 전달되지 않았습니다';
        this.logger.error(
          `Autopilot[${groupKey}] 승인 카드 '${preview.kind}' 생성 보류 — ${reason}`,
        );
        await this.notifyOwner(
          groupKey,
          targets,
          `_⚠️ 승인 카드 보류 (${preview.kind}) — ${reason}. 확인할 본문 없이 승인하지 않도록 카드를 만들지 않았습니다. 후보는 큐에 남아 다음 발화에서 다시 오를 수 있습니다._`,
        );
        continue;
      }
      const ttlMs = remainingTtlMs(preview);
      if (ttlMs <= 0) {
        this.logger.warn(
          `Autopilot[${groupKey}] 승인 카드 '${preview.kind}' 생성 생략 — 발송 전에 만료 시각이 지났습니다`,
        );
        await this.notifyOwner(
          groupKey,
          targets,
          `_⚠️ 승인 카드 생략 (${preview.kind}) — 카드를 만들기 전에 만료 시각이 지났습니다._`,
        );
        continue;
      }
      try {
        const created = await this.createPreview.execute({
          slackUserId: ownerSlackUserId,
          kind: preview.kind,
          payload: preview.payload,
          previewText: preview.previewText,
          slackText: preview.slackText,
          ttlMs,
        });
        let coordinateSaved = false;
        for (const resolved of targets) {
          const { channelId, messageTs } =
            await this.slackNotifier.postPreviewMessage({
              target: resolved,
              threadTs: cardThreadTsByTarget.get(resolved),
              // 방금 만든 카드 그대로 — id 는 저장된 것, 나머지는 task 가 만든 것.
              preview: {
                id: created.id,
                kind: preview.kind,
                previewText: preview.previewText,
                slackText: preview.slackText,
                payload: preview.payload,
              },
            });
          // 첫 타깃 좌표만 저장 — preview 행은 좌표 하나만 가진다(다중 타깃은 알려진 한계).
          // 자연어 "응/아니" 도 이 좌표로 카드를 찾으므로 두 번째 타깃 스레드의 답은 카드를 못 찾고
          // 일반 대화로 넘어간다(버튼은 양쪽 모두 동작). 엉뚱한 카드를 고르는 쪽이 아니라 안전한 실패다.
          if (!coordinateSaved && messageTs) {
            await this.previewRepository.attachSlackMessage({
              id: created.id,
              slackChannelId: channelId,
              slackMessageTs: messageTs,
              slackThreadTs: cardThreadTsByTarget.get(resolved) ?? messageTs,
            });
            coordinateSaved = true;
          }
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Autopilot[${groupKey}] 승인 카드 '${preview.kind}' 생성/발송 실패 (다른 카드는 계속): ${message}`,
          error instanceof Error ? error.stack : undefined,
        );
        await this.notifyPreviewFailure(
          groupKey,
          targets,
          preview.kind,
          message,
        );
      }
    }

    await this.markSlotDone(slotKey);
    this.logger.log(
      `Autopilot[${groupKey}] — 발송 완료 ${targets.length}건 (${entries.length} task, preview ${previews.length})`,
    );
  }

  // 스레드 그림 업로드가 실패했을 때 task 가 준 대체 글을 같은 스레드에 올린다. 이것마저 실패하면
  // 로그만 남긴다 — 요약은 이미 나갔고 그림·대체 글은 후처리(onDelivered)의 근거가 아니다.
  private async postImageFallback({
    groupKey,
    taskId,
    target,
    threadTs,
    text,
  }: {
    groupKey: string;
    taskId: string;
    target: string;
    threadTs: string;
    text: string | undefined;
  }): Promise<void> {
    if (!text) {
      return;
    }
    try {
      await this.slackNotifier.postMessage({
        kind: `autopilot:${groupKey}`,
        itemKinds: [taskId],
        target,
        text,
        threadTs,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Autopilot[${groupKey}] 그림 대체 글 발송도 실패: ${message}`,
      );
    }
  }

  // THREAD_UNDER_GROUP 대상이면 그날 부모 그룹 본문의 ts. 조회가 실패하면 undefined — 채널 본문으로
  // 내보내는 쪽이 안전하다(여기서 던지면 멱등 가드 롤백·재시도로 같은 회차가 반복된다).
  private async findParentThreadTs(
    groupKey: string,
    target: string,
    firedAtKst: string,
  ): Promise<string | undefined> {
    const parentGroupKey = THREAD_UNDER_GROUP[groupKey];
    if (!parentGroupKey || !this.digestRepository) {
      return undefined;
    }
    try {
      const found = await this.digestRepository.findFirstTopLevelMessageTs({
        kind: `autopilot:${parentGroupKey}`,
        target,
        since: kstDayStartOf(firedAtKst),
      });
      return found ?? undefined;
    } catch (error: unknown) {
      this.logger.warn(
        `Autopilot[${groupKey}] 부모 본문(${parentGroupKey}) 조회 실패 — 채널 본문으로 발송: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return undefined;
    }
  }

  // 이 슬롯 완주 표식 — stalled 재큐가 다시 들어와도 진입부에서 끊기게 한다.
  // 완주 시점에만 남긴다: 실행 도중 강제 종료되면 표식이 없어 재시도가 살아있다.
  // TTL 은 발송 가드와 같은 값을 재사용한다 — 슬롯 키는 슬롯마다 고유해 다음 슬롯을 막지 않으므로
  // 길어도 무해하고, 짧게 잡아 재큐 창을 놓치는 편이 더 위험하다.
  private async markSlotDone(slotKey: string | null): Promise<void> {
    if (!slotKey) {
      return;
    }
    await this.cronIdempotency.acquireOnce(
      slotKey,
      CRON_SENT_GUARD_TTL_SECONDS,
    );
  }

  // 완주 표식 롤백 — 발송이 실패했으면 이 슬롯은 완주가 아니다. 겹친 재실행이 남겼을 수도
  // 있는 표식까지 지워 재시도가 진입 확인을 통과하게 한다. 해제 자체의 실패는 로그만 남긴다
  // (이미 상위에서 원래 예외를 던지는 중이라, 여기서 예외를 바꿔치기하면 원인이 가려진다).
  private async releaseSlot(slotKey: string | null): Promise<void> {
    if (!slotKey) {
      return;
    }
    try {
      await this.cronIdempotency.release(slotKey);
    } catch (error: unknown) {
      this.logger.warn(
        `Autopilot — 슬롯 표식 해제 실패 (${slotKey}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // 반환값 = 모든 대상의 원장 기록 성공 여부. 하나라도 실패하면 false — 호출부가 Slack 으로 되돌린다
  // (이미 기록된 대상의 행은 남는다. 유실보다 원장 중복이 낫다).
  private async recordConsoleItem(
    groupKey: string,
    targets: string[],
    consoleItem: { taskId: string; summary: string; detail?: string },
  ): Promise<boolean> {
    const text = [consoleItem.summary, consoleItem.detail]
      .filter(Boolean)
      .join('\n\n');
    try {
      for (const resolved of targets) {
        await this.slackNotifier.recordSuppressedDelivery({
          kind: `autopilot:${groupKey}`,
          itemKinds: [consoleItem.taskId],
          target: resolved,
          text,
          reason: SLACK_DELIVERY_SUPPRESS_REASON.CONSOLE_ROUTE,
        });
      }
      return true;
    } catch (error: unknown) {
      this.logger.warn(
        `Autopilot[${groupKey}] 콘솔 항목 '${consoleItem.taskId}' 원장 기록 실패 — Slack 으로 대신 보낸다: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  private async recordEmptyItems(
    groupKey: string,
    targets: string[],
    emptyItems: { taskId: string; text: string }[],
  ): Promise<void> {
    for (const emptyItem of emptyItems) {
      for (const target of targets) {
        try {
          await this.slackNotifier.recordSuppressedDelivery({
            kind: `autopilot:${groupKey}`,
            itemKinds: [emptyItem.taskId],
            target,
            text: emptyItem.text,
            reason: SLACK_DELIVERY_SUPPRESS_REASON.EMPTY,
          });
        } catch (error: unknown) {
          this.logger.warn(
            `Autopilot[${groupKey}] 빈 항목 '${emptyItem.taskId}' 원장 기록 실패: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
  }

  // 승인 카드 발송 실패를 owner digest 채널에 통지 — 조용한 유실 방지(자동 재발송은 안 함).
  // 통지 자체 실패는 로그만 남긴다(이미 상위에서 error 로그됨) — 재귀적 실패로 번지지 않게.
  private async notifyPreviewFailure(
    groupKey: string,
    targets: string[],
    kind: string,
    message: string,
  ): Promise<void> {
    await this.notifyOwner(
      groupKey,
      targets,
      `_⚠️ 승인 카드 발송 실패 (${kind}) — ${message.slice(0, 200)}. 자동 재발송되지 않으니 필요 시 수동 재실행해주세요._`,
    );
  }

  // owner digest 채널에 한 줄 통지. 통지 자체의 실패는 로그만 남긴다 — 이 함수를 부르는 자리는
  // 이미 무언가 잘못된 상황이라, 여기서 예외를 던지면 원래 원인이 가려진다.
  private async notifyOwner(
    groupKey: string,
    targets: string[],
    text: string,
  ): Promise<void> {
    for (const resolved of targets) {
      try {
        await this.slackNotifier.postMessage({
          kind: `autopilot:${groupKey}`,
          target: resolved,
          text,
        });
      } catch (notifyError: unknown) {
        const notifyMessage =
          notifyError instanceof Error
            ? notifyError.message
            : String(notifyError);
        this.logger.warn(
          `Autopilot owner 통지마저 실패 (${resolved}): ${notifyMessage}`,
        );
      }
    }
  }
}
