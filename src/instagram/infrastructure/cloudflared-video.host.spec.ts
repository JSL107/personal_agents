import { Server } from 'node:http';
import { AddressInfo } from 'node:net';

import { stubOf } from '../../common/testing/stub.helper';
import {
  CloudflaredVideoHost,
  lastStderrLine,
  serveVideo,
} from './cloudflared-video.host';

describe('lastStderrLine', () => {
  it('빈 줄을 건너뛰고 마지막 줄을 돌려준다', () => {
    const stderr =
      'INF Requesting new quick Tunnel on trycloudflare.com...\n' +
      'quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed\n\n';
    expect(lastStderrLine(stderr)).toBe(
      'quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed',
    );
  });

  it('출력이 없으면 undefined 다', () => {
    expect(lastStderrLine('  \n')).toBeUndefined();
  });

  it('너무 긴 줄은 자른다', () => {
    expect(lastStderrLine('x'.repeat(1_000))).toHaveLength(300);
  });
});

describe('serveVideo', () => {
  let server: Server;
  let origin: string;
  const video = Buffer.from('mp4-bytes');
  beforeEach(async () => {
    server = await serveVideo({ video, path: '/token.mp4' });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  it('토큰 경로에만 영상을 내준다', async () => {
    const response = await fetch(`${origin}/token.mp4`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(video);
  });

  it('HEAD 는 길이만 알려 준다', async () => {
    const response = await fetch(`${origin}/token.mp4`, { method: 'HEAD' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe(
      String(video.byteLength),
    );
  });

  it('다른 경로와 쓰기 요청은 404 다', async () => {
    expect((await fetch(`${origin}/`)).status).toBe(404);
    expect((await fetch(`${origin}/other.mp4`)).status).toBe(404);
    expect(
      (await fetch(`${origin}/token.mp4`, { method: 'POST' })).status,
    ).toBe(404);
  });
});

describe('CloudflaredVideoHost.open', () => {
  const fakeTunnel = (name: string, script: string) => ({
    name,
    command: 'sh',
    args: () => ['-c', script],
    urlPattern: /https:\/\/[a-z]+\.example\.test/,
    needsHome: false,
  });

  it('앞 터널이 실패하면 다음 터널의 주소를 쓴다', async () => {
    const host = new CloudflaredVideoHost();
    host.tunnels = [
      fakeTunnel('first', 'echo "status 429" >&2; exit 1'),
      fakeTunnel('second', 'echo https://second.example.test; sleep 5'),
    ];
    const reachable = jest
      .spyOn(
        stubOf<{ waitUntilReachable: () => Promise<void> }>(host),
        'waitUntilReachable',
      )
      .mockResolvedValue();

    const hosted = await host.open(Buffer.from('mp4'));
    await hosted.close();

    expect(hosted.url).toMatch(
      /^https:\/\/second\.example\.test\/[0-9a-f]{32}\.mp4$/,
    );
    expect(reachable).toHaveBeenCalledTimes(1);
  });

  it('모두 실패하면 터널별 사유를 순서대로 담는다', async () => {
    const host = new CloudflaredVideoHost();
    host.tunnels = [
      fakeTunnel('first', 'echo "status 429" >&2; exit 1'),
      fakeTunnel('second', 'echo "ERR_NGROK_334"; exit 1'),
    ];

    await expect(host.open(Buffer.from('mp4'))).rejects.toThrow(
      'first 가 종료됐습니다(exit=1): status 429 / second: second 가 종료됐습니다(exit=1): ERR_NGROK_334',
    );
  });
});
