import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../common/testing/stub.helper';
import { HerdrState } from '../domain/herdr-terminal.type';
import { HcCliClient } from './hc-cli.client';

// 진짜 hc 대신 같은 규약(stdin 한 줄 → stdout 한 줄)으로 답하는 가짜 실행 파일.
const FAKE_HC = `#!${process.execPath}
if (process.argv[2] === 'events') {
  console.log(JSON.stringify({ terminals: [] }));
  console.log(JSON.stringify({ params: { type: 'status', terminal: 't1', data: { status: { state: 'error' }, status_ms: 5 } } }));
  process.exit(3);
}
process.stdin.once('data', (chunk) => {
  const { id, method, params } = JSON.parse(chunk);
  const errors = { gone: 'not_found', busy: 'blocked' };
  const kind = errors[params.terminal];
  if (params.terminal === 'crash') { process.exit(1); }
  if (kind) { console.log(JSON.stringify({ id, error: { data: { kind } } })); return; }
  if (method === 'terminal.send') { 
    // 전송 직전에 셸로 돌아간 터미널('ended'). hc 처럼 if 가 있으면 거부하고, 없으면 넣은 뒤 status 를 비운다.
    if (params.terminal === 'ended' && params.if) { console.log(JSON.stringify({ id, error: { data: { kind: 'status_mismatch' } } })); return; }
    console.log(JSON.stringify({ id, result: { turn: 1, status: params.terminal === 'ended' ? null : 'idle' } })); return; }
  console.log(JSON.stringify({ id, result: { address: params.terminal, created_ms: 1, state: 'live', title: process.argv.slice(2).join(' ') + (process.env.DATABASE_URL ?? '') } }));
});
`;

describe('HcCliClient', () => {
  let folder: string;
  let client: HcCliClient;
  const savedDatabaseUrl = process.env.DATABASE_URL;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'fake-hc-'));
    const path = join(folder, 'hc');
    writeFileSync(path, FAKE_HC, { mode: 0o755 });
    process.env.DATABASE_URL = '비밀';
    client = new HcCliClient(
      stubOf<ConfigService>({ get: jest.fn().mockReturnValue(path) }),
    );
  });

  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
    if (savedDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = savedDatabaseUrl;
    }
  });

  it('조회한다 — 인자에는 connect 만 있고 비밀값은 넘어가지 않는다', async () => {
    await expect(client.get('t1')).resolves.toMatchObject({
      address: 't1',
      title: 'connect',
    });
  });

  it('없는 터미널은 null 이다', async () => {
    await expect(client.get('gone')).resolves.toBeNull();
  });

  it('보내기 성공, 거부, 확인 불가를 구분한다', async () => {
    await expect(
      client.send({ address: 't1', text: 'a', expectedState: HerdrState.IDLE }),
    ).resolves.toBeUndefined();
    await expect(
      client.send({
        address: 'busy',
        text: 'a',
        expectedState: HerdrState.IDLE,
      }),
    ).rejects.toMatchObject({ errorCode: 'HERDR_SEND_REJECTED' });
    await expect(
      client.send({
        address: 'crash',
        text: 'a',
        expectedState: HerdrState.IDLE,
      }),
    ).rejects.toMatchObject({ errorCode: 'HERDR_SEND_UNCONFIRMED' });
  });

  it.each([
    [HerdrState.IDLE, 'status_mismatch'],
    [HerdrState.WORKING, 'status_mismatch'],
    [HerdrState.ERROR, '전달되지 않았어요'],
    [HerdrState.DONE, '전달되지 않았어요'],
  ])(
    '%s 를 확인한 직후 셸로 돌아가면 성공으로 알리지 않는다',
    async (expectedState, reason) => {
      await expect(
        client.send({ address: 'ended', text: 'a', expectedState }),
      ).rejects.toThrow(reason);
    },
  );

  it('상태 변화를 흘려 주고 끊기면 알린다', async () => {
    const onStatus = jest.fn();
    const reason = await new Promise((resolve) =>
      client.follow({ onStatus, onClose: resolve }),
    );
    expect(reason).toBe('종료 코드 3');
    expect(onStatus).toHaveBeenCalledWith(
      expect.objectContaining({ address: 't1', state: HerdrState.ERROR }),
    );
  });
});
