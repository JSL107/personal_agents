import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { DomainStatus } from '../../common/exception/domain-status.enum';
import { isRecord } from '../../common/util/type-guard.util';
import {
  buildSafeChildEnv,
  getRealHomeDir,
} from '../../model-router/infrastructure/cli-process.util';
import { HerdrException } from '../domain/herdr.exception';
import { HerdrErrorCode } from '../domain/herdr-error-code.enum';
import {
  parseJson,
  parseStatusEvent,
  parseTerminal,
} from '../domain/herdr-message.parser';
import { HerdrTerminal } from '../domain/herdr-terminal.type';
import {
  HerdrFollowInput,
  HerdrTerminalPort,
} from '../domain/port/herdr-terminal.port';

const GET_TIMEOUT_MS = 10_000;
// hc 는 사람이 쓰던 글이 있으면 최대 60초 기다렸다가 보낸다.
const SEND_TIMEOUT_MS = 90_000;

interface HcCall {
  method: string;
  params: Record<string, string>;
  timeoutMs: number;
}

interface HcReply {
  result: unknown;
  // 실패하면 hc 가 준 오류 종류(not_found, blocked …). 성공이면 null.
  errorKind: string | null;
}

const toReply = (message: Record<string, unknown>): HcReply => {
  if (!isRecord(message.error)) {
    return { result: message.result, errorKind: null };
  }
  const data = isRecord(message.error.data) ? message.error.data : {};
  const errorKind = typeof data.kind === 'string' ? data.kind : 'unknown';
  return { result: null, errorKind };
};

const unavailable = (message: string): HerdrException =>
  new HerdrException({
    message,
    code: HerdrErrorCode.UNAVAILABLE,
    status: DomainStatus.SERVICE_UNAVAILABLE,
  });

// Herdr 앱의 엔진 `hc`(herdr-core) 를 자식 프로세스로 부른다.
@Injectable()
export class HcCliClient implements HerdrTerminalPort {
  constructor(private readonly config: ConfigService) {}

  isEnabled(): boolean {
    return Boolean(this.config.get<string>('HERDR_HC_PATH'));
  }

  async get(address: string): Promise<HerdrTerminal | null> {
    const { result, errorKind } = await this.call({
      method: 'terminal.get',
      params: { terminal: address },
      timeoutMs: GET_TIMEOUT_MS,
    });
    if (errorKind === 'not_found') {
      return null;
    }
    const terminal = parseTerminal(result);
    if (errorKind !== null || terminal === null) {
      throw unavailable(
        `Herdr 터미널을 조회하지 못했어요 (${errorKind ?? '응답 형식 오류'}).`,
      );
    }
    return terminal;
  }

  async send({
    address,
    text,
  }: {
    address: string;
    text: string;
  }): Promise<void> {
    const { errorKind } = await this.call({
      method: 'terminal.send',
      params: { terminal: address, text },
      timeoutMs: SEND_TIMEOUT_MS,
    });
    if (errorKind !== null) {
      throw new HerdrException({
        message: `Herdr 가 전송을 거부했어요 (${errorKind}).`,
        code: HerdrErrorCode.SEND_REJECTED,
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }
  }

  follow({ onStatus, onClose }: HerdrFollowInput): () => void {
    const subscription = new AbortController();
    const close = (reason: string): void => {
      if (subscription.signal.aborted) {
        return;
      }
      subscription.abort();
      onClose(reason);
    };
    const child = spawn(this.requirePath(), ['events', '--json'], {
      env: this.childEnv(),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    child.on('error', (error) => close(error.message));
    child.on('close', (code) => close(`종료 코드 ${code}`));
    createInterface({ input: child.stdout }).on('line', (line) => {
      const event = parseStatusEvent(line);
      if (event && !subscription.signal.aborted) {
        onStatus(event);
      }
    });
    return () => {
      subscription.abort();
      child.kill();
    };
  }

  // 보낼 글이 프로세스 목록에 드러나지 않게 인자가 아니라 stdin(JSON-RPC)으로 넘긴다.
  private async call({ method, params, timeoutMs }: HcCall): Promise<HcReply> {
    const child = spawn(this.requirePath(), ['connect'], {
      env: this.childEnv(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    try {
      return await new Promise<HcReply>((resolve, reject) => {
        // 요청을 넘긴 뒤 답이 없으면 전달됐는지 알 수 없다. 거부와 구분해 알린다.
        const fail = (reason: string): void =>
          reject(
            method === 'terminal.send'
              ? new HerdrException({
                  message: `전달 여부를 확인하지 못했어요 (${reason}). 터미널을 먼저 확인한 뒤 다시 눌러 주세요.`,
                  code: HerdrErrorCode.SEND_UNCONFIRMED,
                  status: DomainStatus.GATEWAY_TIMEOUT,
                })
              : unavailable(`Herdr 에 연결하지 못했어요 (${reason}).`),
          );
        const timer = setTimeout(() => fail('시간 초과'), timeoutMs);
        child.on('error', (error) => fail(error.message));
        child.on('close', (code) => {
          clearTimeout(timer);
          fail(`종료 코드 ${code}`);
        });
        child.stdin.on('error', (error) => fail(error.message));
        createInterface({ input: child.stdout }).on('line', (line) => {
          const message = parseJson(line);
          if (isRecord(message) && message.id === 1) {
            resolve(toReply(message));
          }
        });
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })}\n`,
        );
      });
    } finally {
      child.kill();
    }
  }

  private requirePath(): string {
    const path = this.config.get<string>('HERDR_HC_PATH');
    if (!path) {
      throw unavailable('HERDR_HC_PATH 가 설정되지 않았어요.');
    }
    return path;
  }

  // hc 는 HOME 아래 소켓으로 엔진을 찾는다. .env 의 비밀값은 넘기지 않는다.
  private childEnv(): NodeJS.ProcessEnv {
    return buildSafeChildEnv({ homeDir: getRealHomeDir() });
  }
}
