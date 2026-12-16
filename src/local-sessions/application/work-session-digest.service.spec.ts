import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../common/testing/stub.helper';
import { WorkSessionTranscriptPort } from '../domain/port/work-session-transcript.port';
import {
  previousWeekdayMorningKst,
  WorkSessionDigestService,
} from './work-session-digest.service';

describe('work session KST boundaries', () => {
  it.each([
    ['2026-10-12T01:00:00Z', '2026-10-09T00:00:00Z'],
    ['2026-10-13T01:00:00Z', '2026-10-12T00:00:00Z'],
    ['2026-10-10T01:00:00Z', '2026-10-09T00:00:00Z'],
    ['2026-10-11T01:00:00Z', '2026-10-09T00:00:00Z'],
  ])('previous weekday morning for %s', (now, expected) => {
    expect(previousWeekdayMorningKst(new Date(now)).getTime()).toBe(
      new Date(expected).getTime(),
    );
  });
});

describe('WorkSessionDigestService owner gate', () => {
  const OWNER = 'U_OWNER';
  // 존재하지 않는 경로 — 리더까지 내려갔는지는 port mock 의 호출로 본다.
  const config = {
    claudeProjectsDir: '/nonexistent/claude',
    codexSessionsDir: '/nonexistent/codex',
  };
  // 세션 기록 port. 리더까지 내려갔는지는 이 mock 의 호출로 본다.
  const readDigests = jest.fn();
  const readDigestsAsync = jest.fn();
  const readDigestsWithDiagnosticsAsync = jest.fn();
  const buildService = (owner: string | undefined) =>
    new WorkSessionDigestService(
      config,
      stubOf<ConfigService>({
        get: jest.fn().mockReturnValue(owner),
      }),
      stubOf<WorkSessionTranscriptPort>({
        readDigests,
        readDigestsAsync,
        readDigestsWithDiagnosticsAsync,
      }),
    );

  afterEach(() => {
    jest.restoreAllMocks();
    readDigests.mockReset();
    readDigestsAsync.mockReset();
    readDigestsWithDiagnosticsAsync.mockReset();
  });

  it('소유자가 부른 경우에만 세션 기록을 읽는다', () => {
    const readSpy = readDigests.mockReturnValue([]);
    const since = new Date('2026-10-14T00:00:00Z');

    buildService(OWNER).listSince({ since, slackUserId: OWNER });

    expect(readSpy).toHaveBeenCalledWith({
      ...config,
      since,
    });
  });

  it('저녁 비동기 경로의 날짜 상한을 reader로 전달한다', async () => {
    const since = new Date('2026-10-14T00:00:00Z');
    const until = new Date('2026-10-15T00:00:00Z');
    readDigestsAsync.mockResolvedValue([]);

    await buildService(OWNER).listSinceAsync({
      since,
      until,
      slackUserId: OWNER,
    });

    expect(readDigestsAsync).toHaveBeenCalledWith({
      ...config,
      since,
      until,
      maxFiles: undefined,
    });
  });

  it('진단 경로는 소유자 불일치와 reader 조회 실패를 구분한다', async () => {
    const since = new Date('2026-10-14T00:00:00Z');
    const blocked = await buildService(OWNER).listSinceWithDiagnosticsAsync({
      since,
      slackUserId: 'U_OTHER',
    });
    expect(blocked).toMatchObject({
      sessions: [],
      ownerMismatch: true,
      scanFailed: false,
    });
    expect(readDigestsWithDiagnosticsAsync).not.toHaveBeenCalled();

    readDigestsWithDiagnosticsAsync.mockRejectedValue(
      new Error('reader failed'),
    );
    const failed = await buildService(OWNER).listSinceWithDiagnosticsAsync({
      since,
      slackUserId: OWNER,
    });
    expect(failed).toMatchObject({
      sessions: [],
      ownerMismatch: false,
      scanFailed: true,
    });
  });

  // 세션 본문에는 회사 코드 대화까지 담긴다 — 다른 사람이 /today 를 부르면 그 사람 계획에 실리면 안 된다.
  it.each([
    ['다른 사용자', OWNER, 'U_OTHER'],
    ['소유자 미설정', undefined, OWNER],
    ['소유자 공백', '  ', OWNER],
  ])('%s 이면 읽지 않고 빈 배열', (_label, owner, caller) => {
    const readSpy = readDigests;

    expect(
      buildService(owner).listSince({
        since: new Date('2026-10-14T00:00:00Z'),
        slackUserId: caller,
      }),
    ).toEqual([]);
    expect(readSpy).not.toHaveBeenCalled();
  });
});
