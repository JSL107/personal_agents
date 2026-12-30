import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  SLACK_NOTIFIER_PORT,
  SlackNotifierPort,
} from '../../slack/domain/port/slack-notifier.port';
import { formatHerdrAlert, isAlertState } from '../domain/herdr-alert';
import {
  HerdrStatusEvent,
  IDAERI_HERDR_APP,
} from '../domain/herdr-terminal.type';
import {
  HERDR_TERMINAL_PORT,
  HerdrTerminalPort,
} from '../domain/port/herdr-terminal.port';

// 이만큼 지나도 그대로 멈춰 있을 때만 알린다. Mac 앞에서 바로 답한 건은 알리지 않는다.
export const ALERT_DELAY_MS = 60_000;
// 조회나 발송이 실패하면 ALERT_DELAY_MS 간격으로 이만큼까지 시도한다.
export const ALERT_MAX_ATTEMPTS = 3;
export const RECONNECT_DELAY_MS = 5 * 60_000;

interface AlertCheck {
  event: HerdrStatusEvent;
  owner: string;
  attempt: number;
}

// Herdr 터미널의 에이전트가 사람을 기다리거나 오류로 멈추면 owner DM 으로 알린다.
// 구독 전에 이미 멈춰 있던 것은 알리지 않는다 — 서버를 재시작할 때마다 같은 알림이 반복된다.
@Injectable()
export class HerdrWatcherService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(HerdrWatcherService.name);
  // 터미널마다 대기 중인 확인 하나. 상태가 바뀌면 앞 확인을 버린다.
  private readonly pending = new Map<string, NodeJS.Timeout>();
  // 마지막으로 다룬 상태 변화. 메시지만 바뀐 이벤트를 걸러 낸다.
  private readonly lastChangedMs = new Map<string, number>();
  private isStopped = false;
  private stopFollowing: (() => void) | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(HERDR_TERMINAL_PORT)
    private readonly terminals: HerdrTerminalPort,
    @Inject(SLACK_NOTIFIER_PORT)
    private readonly slackNotifier: SlackNotifierPort,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.terminals.isEnabled()) {
      return;
    }
    const owner = this.config.get<string>('AUTOPILOT_OWNER_SLACK_USER_ID');
    if (!owner) {
      this.logger.warn(
        'AUTOPILOT_OWNER_SLACK_USER_ID 미설정 — Herdr 감시를 켜지 않습니다.',
      );
      return;
    }
    this.follow(owner);
  }

  onModuleDestroy(): void {
    this.isStopped = true;
    this.stopFollowing?.();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    for (const timer of this.pending.values()) {
      clearTimeout(timer);
    }
    this.pending.clear();
  }

  private follow(owner: string): void {
    this.stopFollowing = this.terminals.follow({
      onStatus: (event) => this.schedule({ event, owner }),
      onClose: (reason) => {
        this.logger.warn(`Herdr 구독이 끊겼습니다 (${reason}). 다시 잇습니다.`);
        this.reconnectTimer = setTimeout(
          () => this.follow(owner),
          RECONNECT_DELAY_MS,
        );
      },
    });
  }

  private schedule({
    event,
    owner,
  }: {
    event: HerdrStatusEvent;
    owner: string;
  }): void {
    const { address, stateChangedMs } = event;
    if (this.lastChangedMs.get(address) === stateChangedMs) {
      return;
    }
    this.lastChangedMs.set(address, stateChangedMs);
    clearTimeout(this.pending.get(address));
    this.pending.delete(address);
    if (!isAlertState(event.state) || event.app === IDAERI_HERDR_APP) {
      return;
    }
    this.checkLater({ event, owner, attempt: 1 });
  }

  private checkLater(check: AlertCheck): void {
    const { address } = check.event;
    const timer = setTimeout(() => {
      this.pending.delete(address);
      void this.alertIfStillStopped(check);
    }, ALERT_DELAY_MS);
    this.pending.set(address, timer);
  }

  private async alertIfStillStopped(check: AlertCheck): Promise<void> {
    const { event, owner, attempt } = check;
    try {
      const terminal = await this.terminals.get(event.address);
      const isSameStop =
        terminal?.isLive && terminal.stateChangedMs === event.stateChangedMs;
      if (!isSameStop) {
        return;
      }
      await this.slackNotifier.postMessage({
        kind: 'herdr-alert',
        target: owner,
        text: formatHerdrAlert(terminal),
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Herdr 알림 실패 (${event.address}, ${attempt}/${ALERT_MAX_ATTEMPTS}): ${error instanceof Error ? error.message : String(error)}`,
      );
      // 기다리는 사이 상태가 바뀌었거나 종료 중이면 옛 알림을 되살리지 않는다.
      const isCurrent =
        this.lastChangedMs.get(event.address) === event.stateChangedMs;
      if (isCurrent && !this.isStopped && attempt < ALERT_MAX_ATTEMPTS) {
        this.checkLater({ event, owner, attempt: attempt + 1 });
      }
    }
  }
}
