import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { ConsoleEventBus } from '../../console/application/console-event-bus.service';
import { toConsoleApproval } from '../../console/application/console-mappers';
import { ApplyResult } from '../domain/apply-result.type';
import {
  PREVIEW_ACTION_REPOSITORY_PORT,
  PreviewActionRepositoryPort,
} from '../domain/port/preview-action.repository.port';
import {
  ApplyProgress,
  PREVIEW_APPLIERS,
  PreviewApplier,
} from '../domain/port/preview-applier.port';
import {
  PREVIEW_CANCEL_REASON,
  PREVIEW_CANCELLERS,
  PreviewCanceller,
} from '../domain/port/preview-canceller.port';
import {
  PREVIEW_CARD_PORT,
  PreviewCardPort,
  PreviewCardState,
} from '../domain/port/preview-card.port';
import {
  RESULT_VERIFIERS,
  ResultVerifier,
} from '../domain/port/result-verifier.port';
import { PreviewActionException } from '../domain/preview-action.exception';
import { PREVIEW_STATUS, PreviewAction } from '../domain/preview-action.type';
import { PreviewActionErrorCode } from '../domain/preview-action-error-code.enum';
import { runPreviewCanceller } from './preview-canceller.helper';

// PO-2: 사용자 ✅ apply 클릭 시점. PENDING 검증 + owner 매칭 + ttl 검증 후 strategy.apply 위임.
// strategy 가 throw 하면 row 는 PENDING 그대로 두고 (재시도 가능) 예외 그대로 전파.
// 성공 시 APPLIED 로 전이 + strategy 결과 메시지 반환.
@Injectable()
export class ApplyPreviewUsecase {
  private readonly logger = new Logger(ApplyPreviewUsecase.name);
  // apply 진행 중인 previewId — 2분 창(codex+humanize+Notion) 동안의 중복 클릭 발행을 막는다.
  private readonly applying = new Set<string>();

  constructor(
    @Inject(PREVIEW_ACTION_REPOSITORY_PORT)
    private readonly repository: PreviewActionRepositoryPort,
    @Inject(PREVIEW_APPLIERS)
    private readonly appliers: PreviewApplier[],
    @Inject(RESULT_VERIFIERS)
    private readonly verifiers: ResultVerifier[],
    // TTL 지난 뒤의 ✅ 클릭도 만료 경로다 — 스위퍼와 같은 후처리를 받아야 한다.
    @Inject(PREVIEW_CANCELLERS)
    private readonly cancellers: PreviewCanceller[],
    @Inject(PREVIEW_CARD_PORT)
    private readonly card: PreviewCardPort,
    // 콘솔 관제 — ConsoleEventBusModule(@Global) 이 production 에 항상 주입. 미주입 시 emit no-op.
    @Optional()
    private readonly consoleEvents?: ConsoleEventBus,
  ) {}

  // 지금 apply 가 진행 중인 카드인가. DB 상태는 apply 가 끝날 때까지 PENDING 이라
  // 상태만으로는 "실행 중" 을 알 수 없다. 실행 중 카드 내용이 바뀌면 화면에는 새 값이,
  // 실제 실행에는 이미 읽은 옛 값이 쓰여 둘이 어긋나므로 수정 경로가 이걸 보고 거절한다.
  isApplying(previewId: string): boolean {
    return this.applying.has(previewId);
  }

  // 실행하지 않고 "지금 이 카드를 적용할 수 있는가" 만 판정한다.
  //
  // 결과를 기다리지 않고 접수만 하는 호출자(콘솔 앱)를 위한 입구다. 접수한 뒤에 나는 실패는
  // 지금 구조로는 사용자에게 닿지 않으므로(성공 경로만 `approval.resolved` 를 발행한다),
  // **버튼을 누른 그 순간에 알 수 있는 거절은 여기서 즉시 던진다** — 없음·남의 것·이미
  // 처리됨·만료·이미 실행 중. 그래야 접수 응답이 "눌린 것은 확실하다" 를 뜻하게 된다.
  //
  // **만료 판정에는 부작용이 있다.** `assertReadyToResolve` 는 만료된 카드를 EXPIRED 로
  // 전이하고 스위퍼와 같은 후처리를 돌린 뒤 거절한다. 거절되면 호출자가 거기서 멈추므로
  // `execute` 는 불리지 않는다. 통과한 경우에만 `execute` 가 같은 검증을 한 번 더 도는데,
  // 그 사이 TTL 이 지났다면 두 번째가 만료로 끊는다 — 접수 응답은 이미 나간 뒤라 그 처리는
  // 백그라운드에서 끝나고, 카드는 EXPIRED 가 되어 다음 스냅샷에서 사라진다.
  //
  // **applier 유무까지 본다.** `CAREER_JD_GAP_BLOG` 처럼 applier 없이 PENDING 카드만 만드는
  // kind 가 있는데(주제 선택 대기용 — analyze-jd-gap.usecase.ts:133), 그 카드도 콘솔
  // 승인 목록에는 나온다(console-mappers.ts:15). 여기서 걸러내지 않으면 승인 버튼이 202 를
  // 받아 "접수됐다" 로 보이고, 실제로는 백그라운드에서 NO_APPLIER_FOR_KIND 로 죽어 로그만
  // 남는다 — 사용자에게는 카드가 사라졌다가 다음 스냅샷에 되돌아오는 것으로만 보인다.
  async assertApplicable({
    previewId,
    slackUserId,
    now = new Date(),
  }: {
    previewId: string;
    slackUserId: string;
    now?: Date;
  }): Promise<PreviewAction> {
    this.assertNotApplying(previewId);
    const preview = await this.assertReadyToResolve({
      previewId,
      slackUserId,
      now,
    });
    this.requireApplier(preview);
    return preview;
  }

  // kind 에 맞는 applier 를 찾거나 끊는다. 접수 검증과 실행이 **같은 판정**을 써야 한다 —
  // 접수가 통과시킨 카드를 실행이 거절하면 그 실패는 응답을 보낸 뒤라 사용자에게 닿지 않는다.
  private requireApplier(preview: PreviewAction): PreviewApplier {
    const applier = this.appliers.find(
      (candidate) => candidate.kind === preview.kind,
    );
    if (!applier) {
      throw new PreviewActionException({
        code: PreviewActionErrorCode.NO_APPLIER_FOR_KIND,
        message: `Preview kind '${preview.kind}' 에 대한 PreviewApplier 가 등록되지 않았습니다.`,
        status: DomainStatus.INTERNAL,
      });
    }
    return applier;
  }

  // 중복 클릭 거절. `execute` 와 `assertApplicable` 이 같은 문장으로 거절해야 화면이
  // 어느 경로로 막혔는지에 따라 다른 말을 하지 않는다.
  private assertNotApplying(previewId: string): void {
    if (!this.applying.has(previewId)) {
      return;
    }
    throw new PreviewActionException({
      code: PreviewActionErrorCode.ALREADY_APPLYING,
      message: 'Preview 가 이미 처리 중입니다. 잠시만 기다려주세요.',
      status: DomainStatus.PRECONDITION_FAILED,
    });
  }

  async execute({
    previewId,
    slackUserId,
    now = new Date(),
    takeOverPid,
  }: {
    previewId: string;
    slackUserId: string;
    now?: Date;
    // 중단된 반영을 이어받을 때, **죽은 것을 확인한** 그 프로세스의 pid.
    // 부팅 훅만 넘긴다 — 사용자 클릭 경로는 남의 활성 반영을 가로채면 안 된다.
    takeOverPid?: number;
  }): Promise<{ preview: PreviewAction; resultText: string }> {
    this.assertNotApplying(previewId);
    // 락은 검증(assertReadyToResolve) 전에 동기적으로 잡는다. async 검증 뒤에 add 하면 첫 클릭이
    // await 에서 suspend 된 사이 두 번째 클릭이 락 체크를 통과해버리는 레이스가 생긴다.
    this.applying.add(previewId);
    try {
      const preview = await this.assertReadyToResolve({
        previewId,
        slackUserId,
        now,
      });
      const applier = this.requireApplier(preview);
      // 진행 흔적을 원장에 새긴다. **이 줄 아래에서 프로세스가 죽으면 흔적이 남고**, 다음 부팅의
      // ResumeInterruptedAppliesUsecase 가 그것을 보고 이어서 돌리거나 실패로 마감해 알린다.
      // 검증에서 끊긴 경우는 여기 도달하지 않으므로 흔적도 안 남는다 — 시작하지 않은 반영이
      // 중단으로 보이면 부팅마다 엉뚱한 카드를 되살린다.
      const progressState = await this.repository.beginApply({
        id: preview.id,
        pid: process.pid,
        at: now,
        ...(takeOverPid === undefined ? {} : { takeOverPid }),
      });
      // 획득 실패 — 아직 끝나지 않은 남의 반영이 있거나, 읽은 뒤 쓰기 전에 다른 쪽이 이 카드를
      // 잡았다. 그냥 진행하면 같은 반영이 두 프로세스에서 동시에 돈다(`applying` 락은 프로세스
      // 로컬이고 로컬 DB 는 worktree 백엔드와 공유된다).
      // 중복 클릭과 같은 문장으로 거절해 화면이 경로마다 다른 말을 하지 않게 한다.
      if (progressState === null) {
        throw new PreviewActionException({
          code: PreviewActionErrorCode.ALREADY_APPLYING,
          message: 'Preview 가 이미 처리 중입니다. 잠시만 기다려주세요.',
          status: DomainStatus.PRECONDITION_FAILED,
        });
      }
      const progress: ApplyProgress = {
        done: progressState.done,
        record: async (step: string): Promise<void> => {
          await this.repository.recordApplyStep({ id: preview.id, step });
        },
      };
      // 여기부터 실제 apply 단계 — 실패 시에만 APPLY_FAILED 로 카드 복구(버튼 되살림).
      // 검증 단계 실패(만료/미존재/owner/applier 없음)는 이 안쪽 catch 를 타지 않는다.
      // 이 catch 는 applier 와 transition 을 함께 감싼다. 둘은 실패의 의미가 다르다 —
      // applier 가 실패하면 외부 부작용이 없고, transition 이 실패하면 부작용은 이미 반영된
      // 뒤다. 기록만 보고 둘을 가를 수 없으면 "실패 N 건" 이 부작용 없는 실패와 반영된 실패를
      // 뭉뚱그린다. 어디까지 갔는지를 남겨 사후 조회가 그 둘을 나눌 수 있게 한다.
      let sideEffectApplied = false;
      // 진입 경로(Slack 버튼·콘솔·부팅 재개)와 관계없이 결과를 server.log 에 남긴다. Slack 경로는 따로 로그하지 않는다.
      const startedAt = Date.now();
      try {
        await this.safeUpdateCard({ preview, state: 'APPLYING' });
        const applyResult = await applier.apply(preview, progress);
        sideEffectApplied = true;
        const transitioned = await this.repository.transition({
          id: preview.id,
          status: PREVIEW_STATUS.APPLIED,
        });
        // 콘솔 관제 — 승인 종결 알림(카드가 스냅샷/스트림에서 사라지도록).
        this.consoleEvents?.publish({
          type: 'approval.resolved',
          approval: toConsoleApproval(transitioned),
        });
        // apply 성공(APPLIED 전이) 후 외부 부작용이 실제 반영됐는지 재조회 검증해 안내에 합성.
        // 검증은 부가 정보 — verify 가 throw 해도 apply 결과 자체는 그대로 노출 (graceful).
        const resultText = await this.composeResultText(applyResult);
        await this.safeUpdateCard({
          preview: transitioned,
          state: 'APPLIED',
          resultText,
        });
        // 성공했으니 흔적을 통째로 지운다. 카드가 APPLIED 로 끝나 다시 눌릴 일이 없으므로
        // `done` 을 남겨 둘 이유가 없다.
        await this.safeClearApplyProgress(previewId);
        this.logger.log(
          `승인 반영 완료 preview=${preview.id} kind=${preview.kind} (${Date.now() - startedAt}ms)`,
        );
        return { preview: transitioned, resultText };
      } catch (applyError: unknown) {
        this.logger.warn(
          `승인 반영 실패 preview=${preview.id} kind=${preview.kind} sideEffectApplied=${sideEffectApplied} (${Date.now() - startedAt}ms): ${applyError instanceof Error ? applyError.message : String(applyError)}`,
        );
        // applier / transition 실패 — DB 는 PENDING 유지(재시도 가능). 카드는 버튼을 되살린다.
        //
        // 실패를 행에 남기는 것이 먼저다. status 가 PENDING 그대로라 상태만으로는 실패를 셀 수
        // 없고(다시 눌러 성공하면 APPLIED, 포기하면 무응답 만료와 같은 EXPIRED), 카드 갱신은
        // Slack 왕복이라 뒤에 두면 그 시간만큼 기록이 밀린다.
        await this.safeRecordFailure({
          preview,
          error: applyError,
          at: now,
          sideEffectApplied,
        });
        await this.safeUpdateCard({ preview, state: 'APPLY_FAILED' });
        // 콘솔 관제 — 실패 통지. 카드는 PENDING 으로 남아 다시 승인할 수 있지만, 화면에 되돌아온
        // 것만으로는 "안 눌렸다" 와 구분되지 않는다. 그 오해가 재클릭을 부르고, 재클릭이 이미
        // 반영된 단계를 다시 실행한다 — 사유를 함께 보내 그 고리를 끊는다.
        this.consoleEvents?.publish({
          type: 'approval.failed',
          approval: toConsoleApproval(preview),
          reason:
            applyError instanceof Error
              ? applyError.message
              : String(applyError),
        });
        // **흔적을 지우지 않고 "끝났다" 표시만 남긴다.** 지우면 `done` 이 함께 사라져, 카드는
        // PENDING 으로 남아 다시 눌릴 수 있는데 다음 승인이 이미 반영된 단계를 처음부터 다시
        // 실행한다 — 이 클래스가 막으려는 중복 반영이 실패 경로로 되돌아온다.
        await this.safeEndProgress({ previewId, at: now });
        throw applyError;
      }
    } finally {
      this.applying.delete(previewId);
    }
  }

  // 실패로 끝났음을 표시한다. `done` 은 남는다 — 이미 반영된 단계는 이미 반영된 것이다.
  // 표시가 실패해도 원래 예외는 그대로 올라가야 한다. 표시를 못 남기면 흔적이 "안 끝남" 으로
  // 남아 다음 부팅이 재개를 시도하는데, 거기서도 `done` 과 시도 횟수 상한이 중복을 막는다.
  private async safeEndProgress({
    previewId,
    at,
  }: {
    previewId: string;
    at: Date;
  }): Promise<void> {
    try {
      await this.repository.endApply({ id: previewId, pid: process.pid, at });
    } catch (error: unknown) {
      this.logger.warn(
        `Preview 진행 종료 표시 실패(무시) preview=${previewId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // 흔적 지우기도 best-effort — 실패해도 원래 결과(성공이든 예외든)를 막지 않는다.
  // 지우지 못한 흔적은 다음 부팅이 중단으로 읽지만, 거기서도 `done` 기록과 시도 횟수 상한이
  // 중복 실행을 막는다. 기록이 결과를 잡아먹는 것이 기록이 없는 것보다 나쁘다.
  private async safeClearApplyProgress(previewId: string): Promise<void> {
    try {
      await this.repository.clearApplyProgress({
        id: previewId,
        pid: process.pid,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Preview 진행 흔적 정리 실패(무시) preview=${previewId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // 실패 기록도 best-effort — 기록이 실패해도 원래 실패 사유는 사용자에게 그대로 도달해야 한다.
  // 기록이 알림을 잡아먹는 것은 기록이 없는 것보다 나쁘다.
  private async safeRecordFailure({
    preview,
    error,
    at,
    sideEffectApplied,
  }: {
    preview: PreviewAction;
    error: unknown;
    at: Date;
    // applier 가 끝난 뒤(= 외부 부작용이 반영된 뒤) 실패했는가. 사유 앞에 단계를 박아
    // "부작용 없음(apply)" 과 "부작용은 반영됨(transition)" 을 사후 조회가 가를 수 있게 한다.
    sideEffectApplied: boolean;
  }): Promise<void> {
    const stage = sideEffectApplied ? 'transition' : 'apply';
    try {
      await this.repository.recordApplyFailure({
        id: preview.id,
        reason: `[${stage}] ${
          error instanceof Error ? error.message : String(error)
        }`,
        at,
      });
    } catch (recordError: unknown) {
      this.logger.warn(
        `Preview 실패 기록 실패(무시) preview=${preview.id}: ${
          recordError instanceof Error
            ? recordError.message
            : String(recordError)
        }`,
      );
    }
  }

  // 카드 갱신은 best-effort — 실패해도 apply 결과를 막지 않는다.
  // updater 구현도 자체 swallow 하지만, port 계약(Promise<void>)이 reject 를 배제하지 못하므로
  // usecase 레벨에서 한 번 더 방어한다.
  private async safeUpdateCard(input: {
    preview: PreviewAction;
    state: PreviewCardState;
    resultText?: string;
  }): Promise<void> {
    try {
      await this.card.update(input);
    } catch (error: unknown) {
      this.logger.warn(
        `Preview 카드 갱신 실패(무시) preview=${input.preview.id} state=${input.state}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // ApplyResult.message + artifacts 검증 결과를 사용자 안내 텍스트로 합성.
  // artifact 가 없으면 message 그대로. verifier 미등록 artifact 는 skip.
  private async composeResultText(applyResult: ApplyResult): Promise<string> {
    if (applyResult.artifacts.length === 0) {
      return applyResult.message;
    }
    const verificationLines: string[] = [];
    for (const artifact of applyResult.artifacts) {
      const verifier = this.verifiers.find((candidate) =>
        candidate.supports(artifact),
      );
      if (!verifier) {
        continue;
      }
      try {
        const outcome = await verifier.verify(artifact);
        // 확인에 성공하면 말하지 않는다 — 결과 줄이 이미 "됐다" 고 말하므로, 같은 사실을
        // 저장소·경로까지 붙여 한 번 더 적으면 카드만 길어진다. 이상이 있을 때만 남긴다.
        if (outcome.verified) {
          continue;
        }
        if (outcome.unverifiableReason) {
          verificationLines.push(
            `ℹ️ 반영 확인 불가 — ${outcome.detail} (${outcome.unverifiableReason})`,
          );
        } else {
          verificationLines.push(
            `⚠️ 반영 확인 실패 — ${outcome.detail}. 수동 확인을 권장합니다.`,
          );
        }
      } catch (error: unknown) {
        // verify 자체 실패는 apply 결과를 막지 않는다 — 안내만 "확인 불가" 로.
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`ResultVerifier verify 실패 (graceful): ${message}`);
        verificationLines.push(
          `ℹ️ 반영 확인 불가 — 검증 중 오류가 발생했습니다.`,
        );
      }
    }
    if (verificationLines.length === 0) {
      return applyResult.message;
    }
    return `${applyResult.message}\n\n${verificationLines.join('\n')}`;
  }

  // PENDING / 소유자 / 만료 검증을 한 곳에 모음. cancel usecase 와 공유 가능하도록 protected 가 아니라 private 으로 inline.
  private async assertReadyToResolve({
    previewId,
    slackUserId,
    now,
  }: {
    previewId: string;
    slackUserId: string;
    now: Date;
  }): Promise<PreviewAction> {
    const preview = await this.repository.findById(previewId);
    if (!preview) {
      throw new PreviewActionException({
        code: PreviewActionErrorCode.NOT_FOUND,
        message: `Preview ${previewId} 를 찾을 수 없습니다.`,
        status: DomainStatus.NOT_FOUND,
      });
    }
    if (preview.slackUserId !== slackUserId) {
      throw new PreviewActionException({
        code: PreviewActionErrorCode.WRONG_OWNER,
        message: '다른 사용자의 preview 를 apply/cancel 할 수 없습니다.',
        status: DomainStatus.FORBIDDEN,
      });
    }
    if (preview.status !== PREVIEW_STATUS.PENDING) {
      throw new PreviewActionException({
        code: PreviewActionErrorCode.ALREADY_RESOLVED,
        message: `Preview 가 이미 ${preview.status} 상태입니다.`,
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }
    if (preview.expiresAt.getTime() <= now.getTime()) {
      // 만료된 preview — 자동으로 EXPIRED 전이 후 거절 (DB 정리는 호출자 별도 책임).
      const expired = await this.repository.transition({
        id: preview.id,
        status: PREVIEW_STATUS.EXPIRED,
      });
      // 스위퍼 경로와 동일한 만료 후처리. 여기를 빼면 이 경로로 들어온 카드만 연동 레코드가
      // PENDING 으로 잔류한다 — 스위퍼는 이미 EXPIRED 인 이 row 를 다시 잡지 않는다.
      const cancelled = await runPreviewCanceller({
        cancellers: this.cancellers,
        preview: expired,
        reason: PREVIEW_CANCEL_REASON.EXPIRED,
        logger: this.logger,
      });
      if (!cancelled) {
        // 후처리가 실패했으면 EXPIRED 를 물고 있을 이유가 없다. PENDING 으로 되돌려 스위퍼가
        // 다시 잡게 한다 — 사용자에게는 어차피 만료 예외를 던지므로 이 카드로 승인은 못 한다.
        await this.repository.transitionIfStatus({
          id: expired.id,
          from: PREVIEW_STATUS.EXPIRED,
          to: PREVIEW_STATUS.PENDING,
        });
        this.logger.warn(
          `만료 후처리 실패로 PENDING 복원 preview=${expired.id} — 스위퍼가 재시도`,
        );
      } else {
        // 스위퍼가 아직 안 훑은 카드를 사용자가 먼저 눌렀을 때, 거절과 동시에 버튼 제거.
        // 복원한 경우에는 카드를 그대로 둔다 — 버튼만 사라진 카드가 남으면 안 된다.
        await this.safeUpdateCard({ preview: expired, state: 'EXPIRED' });
      }
      throw new PreviewActionException({
        code: PreviewActionErrorCode.EXPIRED,
        message: 'Preview 가 만료되었습니다 (TTL 초과). 새로 요청해주세요.',
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }
    return preview;
  }
}
