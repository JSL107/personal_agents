import { ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

import { Injectable, Logger } from '@nestjs/common';

import {
  buildSafeChildEnv,
  killProcessTree,
} from '../../model-router/infrastructure/cli-process.util';
import { InstagramException } from '../domain/instagram.exception';
import { InstagramErrorCode } from '../domain/instagram-error-code.enum';
import {
  PublicVideo,
  PublicVideoHostPort,
} from '../domain/port/public-video-host.port';

interface Tunnel {
  name: string;
  command: string;
  args: (port: number) => string[];
  urlPattern: RegExp;
  // ngrok 은 인증 설정을, ssh 는 known_hosts 를 HOME 에서 읽는다. cloudflared 는 HOME 의 config.yml 이 quick
  // tunnel 을 방해할 수 있어 넘기지 않는다.
  needsHome: boolean;
}

// 계정 없는 quick tunnel 은 IP 단위로 429 를 받는다(2026-12-08 실측: 같은 IP 에서 몇 분째 계속). 막히면 다음 것을 쓴다.
// ngrok 무료 계정은 공개 주소가 하나라 다른 곳에서 쓰고 있으면 ERR_NGROK_334 로 실패하고 localhost.run 으로 넘어간다.
export const TUNNELS: readonly Tunnel[] = [
  {
    name: 'cloudflared',
    command: 'cloudflared',
    args: (port) => [
      'tunnel',
      '--no-autoupdate',
      '--url',
      `http://127.0.0.1:${port}`,
    ],
    urlPattern: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/,
    needsHome: false,
  },
  {
    name: 'ngrok',
    command: 'ngrok',
    args: (port) => [
      'http',
      `http://127.0.0.1:${port}`,
      '--log',
      'stdout',
      '--log-format',
      'json',
    ],
    urlPattern: /https:\/\/[a-z0-9-]+\.ngrok-free\.(?:app|dev)/,
    needsHome: true,
  },
  {
    name: 'localhost.run',
    command: 'ssh',
    args: (port) => [
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'ServerAliveInterval=10',
      '-R',
      `80:127.0.0.1:${port}`,
      'nokey@localhost.run',
      '--',
      '--output',
      'json',
    ],
    urlPattern: /https:\/\/[a-z0-9]+\.app\.lhr\.life/,
    needsHome: true,
  },
];

const STDERR_LIMIT = 64 * 1024;
const PROBE_TIMEOUT_MS = 5_000;
const PUBLIC_DNS_SERVERS = ['1.1.1.1', '1.0.0.1'];

// 경로에 추측할 수 없는 토큰을 넣고 그 경로 하나만 응답한다. 터널 주소가 새어도 다른 파일은 없다.
export const serveVideo = async ({
  video,
  path,
}: {
  video: Buffer;
  path: string;
}): Promise<Server> => {
  const server = createServer((request, response) => {
    const readable = request.method === 'GET' || request.method === 'HEAD';
    if (request.url !== path || !readable) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': video.byteLength,
    });
    response.end(request.method === 'HEAD' ? undefined : video);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  return server;
};

const STDERR_REASON_LIMIT = 300;

export const lastStderrLine = (stderr: string): string | undefined => {
  const line = stderr
    .split('\n')
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .at(-1);
  return line?.slice(0, STDERR_REASON_LIMIT);
};

// Meta rupload 는 영상 처리를 요청 안에서 끝내야 하고 약 32초에 끊는다(2026-11-12 실측: 40초 넘는 릴스 전부
// ProcessingFailedError, 같은 영상을 video_url 로 주니 92초 처리 뒤 FINISHED). 그래서 영상을 잠깐 공개 주소로 열어
// Meta 가 가져가게 한다. cloudflared quick tunnel 을 먼저 쓰고, 막히면 TUNNELS 순서대로 넘어간다.
@Injectable()
export class CloudflaredVideoHost implements PublicVideoHostPort {
  private readonly logger = new Logger(CloudflaredVideoHost.name);
  tunnels: readonly Tunnel[] = TUNNELS;
  tunnelStartTimeoutMs = 30_000;
  reachableTimeoutMs = 60_000;
  reachableIntervalMs = 2_000;

  async open(video: Buffer): Promise<PublicVideo> {
    const path = `/${randomBytes(16).toString('hex')}.mp4`;
    const server = await serveVideo({ video, path });
    const { port } = server.address() as AddressInfo;
    const closeServer = async (): Promise<void> => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    };
    const failures: string[] = [];
    for (const tunnel of this.tunnels) {
      const child = spawn(tunnel.command, tunnel.args(port), {
        env: buildSafeChildEnv(tunnel.needsHome ? { homeDir: homedir() } : {}),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });
      try {
        const origin = await this.waitForTunnel({ child, tunnel });
        const url = `${origin}${path}`;
        await this.waitUntilReachable(url);
        return {
          url,
          close: async () => {
            killProcessTree(child.pid);
            await closeServer();
          },
        };
      } catch (error) {
        killProcessTree(child.pid);
        const reason = `${tunnel.name}: ${error instanceof Error ? error.message : String(error)}`;
        this.logger.warn(
          `영상 임시 공개 주소 실패, 다음 터널로 넘어간다 — ${reason}`,
        );
        failures.push(reason);
      }
    }
    await closeServer();
    throw new InstagramException({
      code: InstagramErrorCode.VIDEO_HOST_FAILED,
      message: `영상 임시 공개 주소를 열지 못했습니다 — ${failures.join(' / ')}`,
    });
  }

  // resolve·reject 는 처음 한 번만 효력이 있어, 먼저 일어난 일(주소 출력·실행 실패·종료·시간 초과)로 끝난다.
  private async waitForTunnel({
    child,
    tunnel,
  }: {
    child: ChildProcess;
    tunnel: Tunnel;
  }): Promise<string> {
    const chunks: string[] = [];
    // 주소를 찾은 뒤에도 읽어 버려야 파이프가 차서 터널 프로세스가 멈추지 않는다. 주소는 도구마다 stdout(ngrok·ssh)
    // 이나 stderr(cloudflared) 로 나와 둘 다 읽는다.
    const found = new Promise<string>((resolve) => {
      const onData = (chunk: Buffer): void => {
        if (chunks.join('').length > STDERR_LIMIT) {
          return;
        }
        chunks.push(chunk.toString());
        const match = tunnel.urlPattern.exec(chunks.join(''));
        if (match) {
          resolve(match[0]);
        }
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
    });
    // 'exit' 는 stderr 를 다 읽기 전에 올 수 있어 'close' 를 기다린다. 마지막 줄에 실패 사유(예: 429)가 찍힌다.
    const stopped = new Promise<never>((_, reject) => {
      child.on('error', reject);
      child.on('close', (code) => {
        const reason = lastStderrLine(chunks.join(''));
        reject(
          new Error(
            `${tunnel.name} 가 종료됐습니다(exit=${code})${reason ? `: ${reason}` : ''}`,
          ),
        );
      });
    });
    const cancelTimer = new AbortController();
    const timedOut = sleep(this.tunnelStartTimeoutMs, undefined, {
      signal: cancelTimer.signal,
    }).then(() => {
      throw new Error('터널 주소가 제때 나오지 않았습니다');
    });
    try {
      return await Promise.race([found, stopped, timedOut]);
    } finally {
      cancelTimer.abort();
    }
  }

  // quick tunnel 주소는 DNS 반영까지 몇 초 걸린다. 반영 전에 시스템 resolver 로 물으면 macOS 가 '없음'을
  // 캐시해 이후 접속이 계속 실패한다(2026-11-12 실측). 그래서 공개 DNS 로 먼저 기다린 뒤 실제 접속을 확인한다.
  private async waitUntilReachable(url: string): Promise<void> {
    const deadline = Date.now() + this.reachableTimeoutMs;
    const resolver = new Resolver();
    resolver.setServers(PUBLIC_DNS_SERVERS);
    const { hostname } = new URL(url);
    while (Date.now() < deadline) {
      try {
        await resolver.resolve4(hostname);
        break;
      } catch {
        // 아직 DNS 반영 전 — 다시 확인한다.
      }
      await this.sleep();
    }
    while (Date.now() < deadline) {
      try {
        const response = await fetch(url, {
          method: 'HEAD',
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        if (response.ok) {
          return;
        }
      } catch {
        // 터널 연결 직후 실패 — 다시 확인한다.
      }
      await this.sleep();
    }
    throw new Error('터널 주소가 열리지 않았습니다');
  }

  private async sleep(): Promise<void> {
    await sleep(this.reachableIntervalMs);
  }
}
