import * as childProcess from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { Logger } from '@nestjs/common';

import {
  CodexQuotaExceededException,
  CodexReadLockException,
  CodexTimeoutException,
} from '../domain/cli-provider.exception';
import {
  CompletionRequest,
  CompletionResponse,
  ModelProviderName,
} from '../domain/model-router.type';
import {
  buildCodexArgs,
  buildCodexPermissionArgs,
  buildCodexPrompt,
  CODEX_DENIED_READ_ROOT,
  CODEX_FALLBACK_MODEL,
  CODEX_MODEL,
  CODEX_PERMISSION_PROFILE,
  CODEX_REASONING_EFFORT,
  CodexCliProvider,
  CodexQuotaScanner,
  computeCodexRetryBackoffMs,
  computeQuotaBlockUntilMs,
  detectCodexQuotaExhaustion,
  formatCodexExitTail,
  isCodexRateLimitError,
  isRetryableCodexError,
  verifyCodexReadLock,
} from './codex-cli.provider';

type ProviderWithCompleteOnce = {
  completeOnce: (
    request: CompletionRequest,
    timeoutMs?: number,
    model?: string,
  ) => Promise<CompletionResponse>;
};

type ProviderWithSpawnCodex = ProviderWithCompleteOnce & {
  spawnCodex: (options: {
    args: string[];
    cwd: string;
    homeDir: string;
    stdinPayload: string;
    timeoutMs: number;
  }) => Promise<{
    quotaDetection: {
      exhausted: boolean;
      resetHint?: string;
    };
  }>;
};

const request: CompletionRequest = {
  prompt: 'hello',
};

const response: CompletionResponse = {
  text: 'world',
  modelUsed: 'codex-cli',
  provider: ModelProviderName.CHATGPT,
};

describe('buildCodexPrompt', () => {
  // `--ephemeral` 세션에서 collab spawn 은 반드시 실패하고, 뒤이은 collab wait 이 hang 해
  // timeout 을 통째로 태운다. CLI 인자로 끌 수 없어 프롬프트로 억제하므로 (provider 주석 참조)
  // 억제 문구는 systemPrompt 유무와 무관하게 항상 실려야 한다.
  //
  // 축을 셋으로 나눈 이유: 어느 하나가 깨져도 타입·빌드·기존 단언은 그대로 통과하고 억제만
  // 조용히 죽는다. 실제로 (1)(2) 를 각각 깨뜨렸을 때 이전 단언은 전부 초록이었다.
  //   (1) 금지 지시 문장 — "collab 도구" 부분 문자열만 보면 지시가 정반대로 뒤집혀도 통과한다
  //   (2) `[User]` 앞 배치 — 뒤로 밀리면 시스템 지시가 아니라 사용자 입력으로 읽힌다
  //   (3) systemPrompt 뒤 배치 — 억제가 명시 유도를 이긴 실측 배치가 이 순서다
  const PROHIBITION = '반드시 실패하므로 호출하지 말고';

  it('systemPrompt 이 없어도 금지 지시를 [User] 앞에 싣는다', () => {
    const built = buildCodexPrompt({ prompt: 'hello' });
    expect(built).toContain(PROHIBITION);
    expect(built.indexOf(PROHIBITION)).toBeLessThan(built.indexOf('[User]'));
    expect(built).toContain('[User]\nhello');
  });

  it('systemPrompt 이 있으면 그 뒤 · [User] 앞에 금지 지시를 싣는다', () => {
    const built = buildCodexPrompt({
      prompt: 'user message',
      systemPrompt: 'you are helpful',
    });
    expect(built.startsWith('[System Instructions]\nyou are helpful')).toBe(
      true,
    );
    expect(built).toContain('[User]\nuser message');
    expect(built.indexOf('you are helpful')).toBeLessThan(
      built.indexOf(PROHIBITION),
    );
    expect(built.indexOf(PROHIBITION)).toBeLessThan(built.indexOf('[User]'));
  });
});

const PERMISSION_ARGS = [
  '-c',
  'default_permissions="p"',
  '-c',
  'permissions.p.filesystem={}',
];

describe('buildCodexPermissionArgs', () => {
  const originalHome = process.env.HOME;
  const originalCodexHome = process.env.CODEX_HOME;

  beforeEach(() => {
    process.env.HOME = '/Users/me';
    delete process.env.CODEX_HOME;
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    if (originalCodexHome === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = originalCodexHome;
    }
  });

  it('프로필 선택과 파일시스템 규칙을 -c 짝으로 넘긴다', () => {
    expect(buildCodexPermissionArgs({ workDir: '/var/w' })).toEqual([
      '-c',
      `default_permissions="${CODEX_PERMISSION_PROFILE}"`,
      '-c',
      `permissions.${CODEX_PERMISSION_PROFILE}.filesystem={":minimal"="read","/var/w"="read","/Users/me/.local/bin"="read","/Users/me/.codex/packages"="read","${CODEX_DENIED_READ_ROOT}"="deny"}`,
    ]);
  });

  it('extraReadableRoots 를 읽기 허용에 더하고, CODEX_HOME 이 있으면 그 packages 만 연다', () => {
    process.env.CODEX_HOME = '/opt/codex-home';
    const [, , , filesystem] = buildCodexPermissionArgs({
      workDir: '/var/w',
      extraReadableRoots: ['/var/snapshot'],
    });
    expect(filesystem).toContain('"/var/snapshot"="read"');
    expect(filesystem).toContain('"/opt/codex-home/packages"="read"');
    expect(filesystem).not.toContain('"/opt/codex-home"="read"');
  });
});

describe('buildCodexArgs', () => {
  it('--sandbox 를 넘기지 않는다 (함께 넘기면 권한 프로필이 조용히 무시된다)', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
    });
    expect(args).not.toContain('--sandbox');
    expect(args).not.toContain('-s');
  });

  it('이미지가 없거나 빈 배열이면 기존 argv 를 그대로 유지한다', () => {
    const expected = [
      'exec',
      '--skip-git-repo-check',
      ...PERMISSION_ARGS,
      '--ephemeral',
      '--ignore-user-config',
      '-c',
      `model="${CODEX_MODEL}"`,
      '-c',
      `model_reasoning_effort="${CODEX_REASONING_EFFORT}"`,
      '--color',
      'never',
      '-o',
      '/tmp/out.txt',
    ];
    expect(
      buildCodexArgs({
        outputFile: '/tmp/out.txt',
        permissionArgs: PERMISSION_ARGS,
      }),
    ).toEqual(expected);
    expect(
      buildCodexArgs({
        outputFile: '/tmp/out.txt',
        permissionArgs: PERMISSION_ARGS,
        imagePaths: [],
      }),
    ).toEqual(expected);
  });

  it('이미지 두 장을 전달 순서대로 -o 앞에 붙인다', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
      imagePaths: ['/tmp/a.jpg', '/tmp/b.png'],
    });
    expect(args.slice(-6)).toEqual([
      '--image',
      '/tmp/a.jpg',
      '--image',
      '/tmp/b.png',
      '-o',
      '/tmp/out.txt',
    ]);
  });

  it('권한 프로필 / ephemeral / 출력 파일 경로 플래그를 포함한다', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
    });
    expect(args[0]).toBe('exec');
    expect(args).toContain('--skip-git-repo-check');
    expect(args).toEqual(expect.arrayContaining(PERMISSION_ARGS));
    expect(args).toContain('--ephemeral');
    expect(args).toContain('-o');
    expect(args).toContain('/tmp/out.txt');
  });

  it('사용자 config.toml 을 읽지 않는다 (config 유래 MCP 서버·플러그인·hook 차단)', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
    });
    expect(args).toContain('--ignore-user-config');
  });

  it('config 를 무시해도 모델 설정은 -c 와 짝지어 재주입한다 (effort 가 none 으로 떨어지지 않게)', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
    });
    // 값만 배열에 있어도 앞에 `-c` 가 없으면 override 가 먹지 않으므로 짝까지 확인한다.
    const modelIndex = args.indexOf(`model="${CODEX_MODEL}"`);
    expect(modelIndex).toBeGreaterThan(0);
    expect(args[modelIndex - 1]).toBe('-c');

    const effortIndex = args.indexOf(
      `model_reasoning_effort="${CODEX_REASONING_EFFORT}"`,
    );
    expect(effortIndex).toBeGreaterThan(0);
    expect(args[effortIndex - 1]).toBe('-c');
  });

  it('model 을 넘기면 그 모델로 재주입하고 기본 모델은 빠진다', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
      model: CODEX_FALLBACK_MODEL,
    });
    expect(args).toContain(`model="${CODEX_FALLBACK_MODEL}"`);
    expect(args).not.toContain(`model="${CODEX_MODEL}"`);
  });

  it('positional prompt 를 argv 로 넘기지 않는다 (stdin 전달이라 `--` 등 terminator 불필요)', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
    });
    // 마지막 항목은 -o 뒤의 outputFile 이어야 한다.
    expect(args[args.length - 1]).toBe('/tmp/out.txt');
    expect(args).not.toContain('--');
  });

  it('schemaFile 이 없으면 --output-schema 를 붙이지 않는다 (기존 호출 인자 불변)', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
    });
    expect(args).not.toContain('--output-schema');
  });

  it('schemaFile 을 주면 --output-schema 와 짝지어 넘긴다', () => {
    const args = buildCodexArgs({
      outputFile: '/tmp/out.txt',
      permissionArgs: PERMISSION_ARGS,
      schemaFile: '/tmp/schema.json',
    });
    // 값만 있고 앞에 플래그가 없으면 codex 가 positional prompt 로 읽어버리므로 짝까지 확인한다.
    const schemaIndex = args.indexOf('/tmp/schema.json');
    expect(schemaIndex).toBeGreaterThan(0);
    expect(args[schemaIndex - 1]).toBe('--output-schema');
    // -o outputFile 짝은 그대로 유지돼야 한다.
    expect(args[args.length - 1]).toBe('/tmp/out.txt');
    expect(args[args.length - 2]).toBe('-o');
  });
});

describe('detectCodexQuotaExhaustion', () => {
  it('쿼터/사용량 관련 신호가 없는 일반 출력은 exhausted=false', () => {
    expect(detectCodexQuotaExhaustion('hello, here is your plan')).toEqual({
      exhausted: false,
    });
    expect(detectCodexQuotaExhaustion('')).toEqual({ exhausted: false });
  });

  it("codex 의 'You've hit your usage limit ... try again at <시각>' 출력을 쿼터 소진으로 감지하고 reset 시각을 추출한다", () => {
    const output =
      "ERROR: You've hit your usage limit. Upgrade to Pro or try again at Jun 11th, 2026 9:28 AM.";
    expect(detectCodexQuotaExhaustion(output)).toEqual({
      exhausted: true,
      resetHint: 'Jun 11th, 2026 9:28 AM',
    });
  });

  it("reset 시각 힌트가 없는 'usage limit' 출력도 exhausted=true (resetHint 생략)", () => {
    expect(
      detectCodexQuotaExhaustion('You have reached your usage limit.'),
    ).toEqual({ exhausted: true });
  });

  it('rate limit / quota 단어도 쿼터 소진 신호로 본다', () => {
    expect(
      detectCodexQuotaExhaustion('429 rate limit exceeded').exhausted,
    ).toBe(true);
    expect(
      detectCodexQuotaExhaustion('quota exceeded for this account').exhausted,
    ).toBe(true);
  });

  it("'try again in 2 hours' 형태의 상대 시각도 resetHint 로 추출한다", () => {
    expect(
      detectCodexQuotaExhaustion('usage limit reached, try again in 2 hours'),
    ).toEqual({ exhausted: true, resetHint: '2 hours' });
  });

  it('resetHint 가 비정상적으로 길면 cap 해 prose 폭주 / 시크릿 노출을 막는다', () => {
    const longTail = 'a'.repeat(300);
    const result = detectCodexQuotaExhaustion(
      `usage limit, try again at ${longTail}`,
    );
    expect(result.exhausted).toBe(true);
    expect(result.resetHint).toBeDefined();
    expect(result.resetHint!.length).toBeLessThanOrEqual(80);
  });
});

describe('CodexQuotaScanner', () => {
  it('쿼터 신호가 없으면 exhausted=false 유지', () => {
    const scanner = new CodexQuotaScanner();
    scanner.feed('codex progress log...');
    scanner.feed('thinking...');
    expect(scanner.result).toEqual({ exhausted: false });
  });

  it('여러 청크에 걸쳐 쪼개져 들어온 신호도 누적 버퍼로 감지한다 (청크 경계 분할 방어)', () => {
    const scanner = new CodexQuotaScanner();
    scanner.feed("ERROR: You've hit your usage li");
    scanner.feed('mit. try again at Jun 11th, 2026 9:28 AM.');
    expect(scanner.result).toEqual({
      exhausted: true,
      resetHint: 'Jun 11th, 2026 9:28 AM',
    });
  });

  it('한 번 감지하면 이후 대량 로그가 마커를 버퍼 밖으로 밀어내도 sticky 하게 유지한다 (tail truncation 방어)', () => {
    const scanner = new CodexQuotaScanner();
    scanner.feed(
      "You've hit your usage limit. try again at Jun 11th, 2026 9:28 AM.",
    );
    // 마커보다 훨씬 긴 후속 로그 — 단순 tail 방식이면 마커가 윈도우 밖으로 밀려난다.
    scanner.feed('z'.repeat(5000));
    expect(scanner.result.exhausted).toBe(true);
    expect(scanner.result.resetHint).toBe('Jun 11th, 2026 9:28 AM');
  });
});

describe('isRetryableCodexError', () => {
  it('CodexQuotaExceededException 은 즉시 전파 대상으로 본다', () => {
    expect(isRetryableCodexError(new CodexQuotaExceededException())).toBe(
      false,
    );
  });

  // 타임아웃은 "일시적 오류" 가 아니라 "이 입력·이 출력량으로는 캡 안에 못 끝난다" 는 결과다.
  // 같은 입력을 backoff 1~2초 뒤 그대로 다시 넣어 캡을 한 번 더 태우던 것이 실측 601~607초의
  // 정체였다(2026-08-11~09-10 agent_run 타임아웃 8건 전부).
  it('CodexTimeoutException 은 재시도하지 않는다', () => {
    expect(isRetryableCodexError(new CodexTimeoutException(300_000))).toBe(
      false,
    );
  });

  it('일반 Error 는 재시도 대상으로 본다', () => {
    expect(isRetryableCodexError(new Error('temporary failure'))).toBe(true);
  });

  // 문구가 같아도 타입이 아니면 재시도한다 — 판정 근거가 메시지가 아니라 타입임을 고정한다.
  it('타임아웃과 같은 문구의 일반 Error 는 여전히 재시도 대상이다', () => {
    expect(
      isRetryableCodexError(new Error('codex CLI 응답 시간 초과 (300000ms)')),
    ).toBe(true);
  });

  it('문자열과 undefined 도 재시도 대상으로 본다', () => {
    expect(isRetryableCodexError('temporary failure')).toBe(true);
    expect(isRetryableCodexError(undefined)).toBe(true);
  });
});

describe('computeCodexRetryBackoffMs', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('Math.random 이 0 이면 base 값으로 계산한다', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);

    expect(computeCodexRetryBackoffMs()).toBe(1000);
  });

  it('Math.random 이 1 바로 아래면 base+jitter 미만 값으로 계산한다', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.999);

    expect(computeCodexRetryBackoffMs()).toBe(1999);
  });

  it('429 로 끝난 실패는 순간 제한 창을 넘기도록 90초 이상 기다린다', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const rateLimited = new Error(
      'codex CLI 비정상 종료 (exit=1): ...\nERROR: exceeded retry limit, last status: 429 Too Many Requests',
    );

    expect(computeCodexRetryBackoffMs(rateLimited)).toBe(90_000);
  });

  it('429 가 아닌 실패는 종전 1초대 backoff 를 유지한다', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);

    expect(computeCodexRetryBackoffMs(new Error('temporary failure'))).toBe(
      1000,
    );
    // stderr tail 에 섞인 프롬프트 본문의 숫자 429 는 순간 제한 신호가 아니다.
    expect(
      computeCodexRetryBackoffMs(new Error('exit=1): 학생 429명 대상 점검')),
    ).toBe(1000);
  });

  it('프롬프트 본문에 429 오류 문구가 있어도 마지막 줄이 다른 오류면 일반 backoff 다', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const promptEchoed = new Error(
      [
        'codex CLI 비정상 종료 (exit=1): 리뷰 대상 로그',
        'ERROR: exceeded retry limit, last status: 429 Too Many Requests',
        '위 Too Many Requests 처리 코드를 봐 주세요.',
        'ERROR: stream disconnected before completion',
      ].join('\n'),
    );

    expect(computeCodexRetryBackoffMs(promptEchoed)).toBe(1000);
  });
});

describe('formatCodexExitTail', () => {
  it('stderr 에 섞인 토큰을 가리고, 429 판별 줄은 그대로 둔다', () => {
    const tail = formatCodexExitTail({
      stderrTail:
        'prompt: SLACK=xoxb-' +
        'a'.repeat(20) +
        '\nERROR: exceeded retry limit, last status: 429 Too Many Requests',
      stdoutTail: '',
    });

    expect(tail).toBe(
      'prompt: SLACK=[REDACTED:slack_token]\nERROR: exceeded retry limit, last status: 429 Too Many Requests',
    );
    expect(
      isCodexRateLimitError(
        new Error(`codex CLI 비정상 종료 (exit=1): ${tail}`),
      ),
    ).toBe(true);
  });

  it('stderr 가 비면 stdout, 둘 다 비면 (no output) 을 쓴다', () => {
    expect(formatCodexExitTail({ stderrTail: '', stdoutTail: 'out' })).toBe(
      'out',
    );
    expect(formatCodexExitTail({ stderrTail: '', stdoutTail: '' })).toBe(
      '(no output)',
    );
  });
});

describe('computeQuotaBlockUntilMs', () => {
  const fallbackMs = 30 * 60 * 1000;
  const maximumMs = 24 * 60 * 60 * 1000;

  it.each([undefined, '', '   '])(
    'resetHint=%p 이면 30분 fallback 을 반환한다',
    (resetHint) => {
      const nowMs = new Date(2026, 7, 8, 12, 0, 0).getTime();

      expect(computeQuotaBlockUntilMs(resetHint, nowMs)).toBe(
        nowMs + fallbackMs,
      );
    },
  );

  it('ordinal suffix 를 제거해 절대 시각을 해석한다', () => {
    const nowMs = new Date(2026, 7, 8, 12, 0, 0).getTime();

    expect(computeQuotaBlockUntilMs('Aug 8th, 2026 7:00 PM', nowMs)).toBe(
      new Date(2026, 7, 8, 19, 0, 0).getTime(),
    );
  });

  it('날짜 없는 시각을 오늘 날짜에 붙여 해석한다', () => {
    const nowMs = new Date(2026, 7, 8, 18, 0, 0).getTime();

    expect(computeQuotaBlockUntilMs('7:00 PM', nowMs)).toBe(
      new Date(2026, 7, 8, 19, 0, 0).getTime(),
    );
  });

  it('날짜 없는 시각이 이미 지났으면 다음 날로 해석한다', () => {
    const nowMs = new Date(2026, 7, 8, 20, 0, 0).getTime();

    expect(computeQuotaBlockUntilMs('7:00 PM', nowMs)).toBe(
      new Date(2026, 7, 9, 19, 0, 0).getTime(),
    );
  });

  it.each(['in 2 hours', 'not-a-date'])(
    '상대 표현 또는 파싱 불가 값 %p 은 30분 fallback 을 반환한다',
    (resetHint) => {
      const nowMs = new Date(2026, 7, 8, 12, 0, 0).getTime();

      expect(computeQuotaBlockUntilMs(resetHint, nowMs)).toBe(
        nowMs + fallbackMs,
      );
    },
  );

  it.each([
    ['0 seconds', 0],
    ['10 seconds', 10_000],
    ['2 hours', 7_200_000],
  ])('상대 시간 %s 을 현재 시각 기준으로 계산한다', (resetHint, offsetMs) => {
    const nowMs = new Date(2026, 7, 8, 12, 0, 0).getTime();

    expect(computeQuotaBlockUntilMs(resetHint, nowMs)).toBe(nowMs + offsetMs);
  });

  it('24시간보다 긴 상대 시간은 24시간 상한으로 clamp 한다', () => {
    const nowMs = new Date(2026, 7, 8, 12, 0, 0).getTime();

    expect(computeQuotaBlockUntilMs('3 days', nowMs)).toBe(nowMs + maximumMs);
  });

  it('파싱한 절대 시각이 과거이면 30분 fallback 을 반환한다', () => {
    const nowMs = new Date(2026, 7, 8, 12, 0, 0).getTime();

    expect(computeQuotaBlockUntilMs('Aug 7th, 2026 7:00 PM', nowMs)).toBe(
      nowMs + fallbackMs,
    );
  });

  it('파싱한 시각이 24시간보다 멀면 24시간 상한으로 clamp 한다', () => {
    const nowMs = new Date(2026, 7, 8, 12, 0, 0).getTime();

    expect(computeQuotaBlockUntilMs('Aug 10th, 2026 7:00 PM', nowMs)).toBe(
      nowMs + maximumMs,
    );
  });
});

describe('CodexCliProvider image forwarding', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('completeOnce 가 요청 이미지를 실제 spawn argv 에 전달한다', async () => {
    const provider = new CodexCliProvider();
    const providerWithPrivateMethods =
      provider as unknown as ProviderWithSpawnCodex;
    const spawnCodexSpy = jest
      .spyOn(providerWithPrivateMethods, 'spawnCodex')
      .mockImplementation(async ({ args }) => {
        const outputFile = args[args.indexOf('-o') + 1];
        await writeFile(outputFile, 'world');
        return { quotaDetection: { exhausted: false } };
      });

    await expect(
      providerWithPrivateMethods.completeOnce({
        prompt: 'hello',
        imagePaths: ['/tmp/a.jpg', '/tmp/b.png'],
      }),
    ).resolves.toMatchObject({ text: 'world' });

    const args = spawnCodexSpy.mock.calls[0][0].args;
    expect(args.slice(-6)).toEqual([
      '--image',
      '/tmp/a.jpg',
      '--image',
      '/tmp/b.png',
      '-o',
      expect.stringMatching(/response\.txt$/),
    ]);
  });
});

describe('CodexCliProvider quota block', () => {
  const resetHint = 'Aug 8th, 2026 7:00 PM';
  const beforeResetMs = new Date(2026, 7, 8, 18, 0, 0).getTime();
  const afterResetMs = new Date(2026, 7, 8, 19, 0, 1).getTime();

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const mockQuotaSpawn = (provider: CodexCliProvider) =>
    jest
      .spyOn(provider as unknown as ProviderWithSpawnCodex, 'spawnCodex')
      .mockImplementation(async ({ args }) => {
        const outputFile = args[args.indexOf('-o') + 1];
        await writeFile(outputFile, '');
        return {
          quotaDetection: {
            exhausted: true,
            resetHint,
          },
        };
      });

  it('쿼터 소진 후 리셋 전에는 spawn 하지 않고, 리셋 후에는 다시 spawn 한다', async () => {
    const provider = new CodexCliProvider();
    const providerWithPrivateMethods =
      provider as unknown as ProviderWithSpawnCodex;
    const spawnCodexSpy = mockQuotaSpawn(provider);
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(beforeResetMs);

    await expect(
      providerWithPrivateMethods.completeOnce(request),
    ).rejects.toMatchObject({
      name: 'CodexQuotaExceededException',
      resetHint,
    });
    expect(spawnCodexSpy).toHaveBeenCalledTimes(1);

    await expect(
      providerWithPrivateMethods.completeOnce(request),
    ).rejects.toMatchObject({
      name: 'CodexQuotaExceededException',
      resetHint,
    });
    expect(spawnCodexSpy).toHaveBeenCalledTimes(1);

    nowSpy.mockReturnValue(afterResetMs);
    await expect(
      providerWithPrivateMethods.completeOnce(request),
    ).rejects.toBeInstanceOf(CodexQuotaExceededException);
    expect(spawnCodexSpy).toHaveBeenCalledTimes(2);
  });

  it('차단 중 probeReadiness 는 spawn 없이 false 를 반환한다', async () => {
    const provider = new CodexCliProvider();
    const providerWithPrivateMethods =
      provider as unknown as ProviderWithSpawnCodex;
    const spawnCodexSpy = mockQuotaSpawn(provider);
    jest.spyOn(Date, 'now').mockReturnValue(beforeResetMs);

    await expect(
      providerWithPrivateMethods.completeOnce(request),
    ).rejects.toBeInstanceOf(CodexQuotaExceededException);
    expect(spawnCodexSpy).toHaveBeenCalledTimes(1);

    await expect(provider.probeReadiness()).resolves.toBe(false);
    expect(spawnCodexSpy).toHaveBeenCalledTimes(1);
  });

  it('먼저 시작한 성공 호출이 뒤에서 설정된 quota 차단을 해제하지 않는다', async () => {
    const provider = new CodexCliProvider();
    const providerWithPrivateMethods =
      provider as unknown as ProviderWithSpawnCodex;
    jest.spyOn(Date, 'now').mockReturnValue(beforeResetMs);

    let spawnCallCount = 0;
    let finishSuccessfulSpawn: (() => Promise<void>) | undefined;
    let markSuccessfulSpawnStarted: (() => void) | undefined;
    const successfulSpawnStarted = new Promise<void>((resolve) => {
      markSuccessfulSpawnStarted = resolve;
    });
    const spawnCodexSpy = jest
      .spyOn(providerWithPrivateMethods, 'spawnCodex')
      .mockImplementation(async ({ args }) => {
        spawnCallCount += 1;
        const outputFile = args[args.indexOf('-o') + 1];

        if (spawnCallCount === 1) {
          return await new Promise((resolve) => {
            finishSuccessfulSpawn = async () => {
              await writeFile(outputFile, 'world');
              resolve({ quotaDetection: { exhausted: false } });
            };
            markSuccessfulSpawnStarted?.();
          });
        }

        await writeFile(outputFile, '');
        return {
          quotaDetection: {
            exhausted: true,
            resetHint,
          },
        };
      });

    const successfulCall = providerWithPrivateMethods.completeOnce(request);
    await successfulSpawnStarted;

    await expect(
      providerWithPrivateMethods.completeOnce(request),
    ).rejects.toBeInstanceOf(CodexQuotaExceededException);
    expect(spawnCodexSpy).toHaveBeenCalledTimes(2);

    if (!finishSuccessfulSpawn) {
      throw new Error('성공 spawn 완료 함수가 설정되지 않았습니다.');
    }
    await finishSuccessfulSpawn();
    await expect(successfulCall).resolves.toEqual(response);

    await expect(
      providerWithPrivateMethods.completeOnce(request),
    ).rejects.toBeInstanceOf(CodexQuotaExceededException);
    expect(spawnCodexSpy).toHaveBeenCalledTimes(2);
  });
});

describe('CodexCliProvider.complete retry loop', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const resolveRetryDelay = async (): Promise<void> => {
    await Promise.resolve();
    jest.runOnlyPendingTimers();
    await Promise.resolve();
  };

  it('1회차 성공이면 completeOnce 를 한 번만 호출하고 결과를 반환한다', async () => {
    const provider = new CodexCliProvider();
    const completeOnceSpy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockResolvedValue(response);

    await expect(provider.complete(request)).resolves.toEqual(response);
    expect(completeOnceSpy).toHaveBeenCalledTimes(1);
  });

  it('1회차 일반 실패 후 2회차 성공이면 2회차 결과를 반환한다', async () => {
    const provider = new CodexCliProvider();
    const completeOnceSpy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(response);

    const resultPromise = provider.complete(request);
    await resolveRetryDelay();

    await expect(resultPromise).resolves.toEqual(response);
    expect(completeOnceSpy).toHaveBeenCalledTimes(2);
  });

  it('1회차 CodexQuotaExceededException 은 재시도하지 않고 즉시 전파한다', async () => {
    const provider = new CodexCliProvider();
    const quotaError = new CodexQuotaExceededException('10분 후');
    const completeOnceSpy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockRejectedValueOnce(quotaError);

    await expect(provider.complete(request)).rejects.toBe(quotaError);
    expect(completeOnceSpy).toHaveBeenCalledTimes(1);
  });

  it('429 로 끝난 실패의 재시도는 CODEX_FALLBACK_MODEL 로 부른다', async () => {
    const provider = new CodexCliProvider();
    const rateLimitError = new Error(
      'codex CLI 비정상 종료 (exit=1): ...\nERROR: exceeded retry limit, last status: 429 Too Many Requests',
    );
    const completeOnceSpy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockRejectedValueOnce(rateLimitError)
      .mockResolvedValueOnce(response);

    const resultPromise = provider.complete(request);
    await resolveRetryDelay();

    await expect(resultPromise).resolves.toEqual(response);
    expect(completeOnceSpy.mock.calls[0][2]).toBe(CODEX_MODEL);
    expect(completeOnceSpy.mock.calls[1][2]).toBe(CODEX_FALLBACK_MODEL);
  });

  it('429 가 아닌 실패의 재시도는 같은 모델을 쓴다', async () => {
    const provider = new CodexCliProvider();
    const completeOnceSpy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(response);

    const resultPromise = provider.complete(request);
    await resolveRetryDelay();

    await expect(resultPromise).resolves.toEqual(response);
    expect(completeOnceSpy.mock.calls[1][2]).toBe(CODEX_MODEL);
  });

  it('2회 모두 일반 실패하면 마지막 error 를 전파한다', async () => {
    const provider = new CodexCliProvider();
    const firstError = new Error('first temporary failure');
    const secondError = new Error('second temporary failure');
    const completeOnceSpy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError);

    const resultPromise = provider.complete(request);
    await resolveRetryDelay();

    await expect(resultPromise).rejects.toBe(secondError);
    expect(completeOnceSpy).toHaveBeenCalledTimes(2);
  });
});

describe('CodexCliProvider.probeReadiness (절전 직후 준비 확인)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('probe(completeOnce)가 성공하면 true 를 반환한다', async () => {
    const provider = new CodexCliProvider();
    const spy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockResolvedValue(response);

    await expect(provider.probeReadiness()).resolves.toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('probe 가 실패하면 false 를 반환하고 bounded retry 를 타지 않는다(호출 1회)', async () => {
    const provider = new CodexCliProvider();
    const spy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockRejectedValue(new Error('backend 503'));

    await expect(provider.probeReadiness()).resolves.toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('일반 호출(180s)보다 짧은 30s 타임아웃으로 probe 한다', async () => {
    const provider = new CodexCliProvider();
    const spy = jest
      .spyOn(provider as unknown as ProviderWithCompleteOnce, 'completeOnce')
      .mockResolvedValue(response);

    await provider.probeReadiness();

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.any(String) }),
      30_000,
    );
  });
});

type SandboxCatCallback = (error: Error | null, result?: object) => void;

// 경로별로 sandbox cat 성공 여부를 정한다. 마지막 인자가 cat 대상 경로다.
const mockSandboxCat = (isReadable: (path: string) => boolean): string[] => {
  const catPaths: string[] = [];
  // canary 는 macOS 의 /private/tmp 에 만든다. CI(Linux)에는 그 경로가 없으니 OS 임시 폴더로 돌린다.
  const realMkdtemp = fsPromises.mkdtemp;
  jest
    .spyOn(fsPromises, 'mkdtemp')
    .mockImplementation((prefix) =>
      realMkdtemp(join(tmpdir(), basename(String(prefix)))),
    );
  // jest setup 이 provider 를 먼저 로드하므로 jest.mock 이 아니라 모듈 속성을 갈아끼운다.
  jest.spyOn(childProcess, 'execFile').mockImplementation(((
    _file: string,
    args: string[],
    _options: object,
    callback: SandboxCatCallback,
  ) => {
    const path = args[args.length - 1];
    catPaths.push(path);
    if (isReadable(path)) {
      callback(null, { stdout: '', stderr: '' });
    } else {
      callback(new Error('Operation not permitted'));
    }
  }) as unknown as typeof childProcess.execFile);
  return catPaths;
};

describe('verifyCodexReadLock', () => {
  const readablePath = '/var/w/probe.txt';

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('허용 경로는 읽히고 canary 는 막히면 locked 다', async () => {
    const catPaths = mockSandboxCat((path) => path === readablePath);
    await expect(
      verifyCodexReadLock({ permissionArgs: ['-c', 'x'], readablePath }),
    ).resolves.toEqual({ locked: true });
    expect(catPaths[0]).toBe(readablePath);
    expect(catPaths[1]).toMatch(/canary\.txt$/);
    expect(fsPromises.mkdtemp).toHaveBeenCalledWith(
      join(CODEX_DENIED_READ_ROOT, 'idaeri-canary-'),
    );
  });

  it('canary 가 읽히면 프로필이 무시된 것으로 판정한다', async () => {
    mockSandboxCat(() => true);
    const result = await verifyCodexReadLock({
      permissionArgs: [],
      readablePath,
    });
    expect(result).toMatchObject({ locked: false });
    expect(result.locked === false && result.reason).toContain(
      '차단 경로가 읽힘',
    );
  });

  it('허용 경로도 못 읽으면 canary 를 보지 않고 샌드박스 기동 실패로 판정한다', async () => {
    const catPaths = mockSandboxCat(() => false);
    const result = await verifyCodexReadLock({
      permissionArgs: [],
      readablePath,
    });
    expect(result.locked === false && result.reason).toContain(
      '허용 경로도 읽지 못함',
    );
    // canary 를 이어서 보면 "막혔다" 가 나와 통과로 오판할 수 있다.
    expect(catPaths).toEqual([readablePath]);
  });

  it('부팅 점검이 실패해도 부팅은 예외 없이 끝나고 ERROR 로그를 남긴다', async () => {
    mockSandboxCat(() => false);
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const provider = new CodexCliProvider() as unknown as {
      checkReadLock: () => Promise<void>;
    };

    await expect(provider.checkReadLock()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('codex 읽기 범위 잠금 점검 실패'),
    );
    errorSpy.mockRestore();
  });
});

describe('CodexCliProvider readableRoots', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const stubSpawn = (provider: ProviderWithSpawnCodex): jest.SpyInstance =>
    jest.spyOn(provider, 'spawnCodex').mockImplementation(async ({ args }) => {
      const outputFile = args[args.indexOf('-o') + 1];
      await writeFile(outputFile, 'ok');
      return { quotaDetection: { exhausted: false } };
    });

  it('읽기 허용 경로를 권한 프로필에 더하고 --sandbox 는 넘기지 않는다', async () => {
    mockSandboxCat((path) => !path.endsWith('canary.txt'));
    const provider = new CodexCliProvider();
    const spawnSpy = stubSpawn(provider as unknown as ProviderWithSpawnCodex);

    await expect(
      provider.complete({ prompt: 'p', readableRoots: ['/var/repo-copy'] }),
    ).resolves.toMatchObject({ text: 'ok' });

    const args: string[] = spawnSpy.mock.calls[0][0].args;
    expect(args).not.toContain('--sandbox');
    expect(args.join(' ')).toContain('"/var/repo-copy"="read"');
  });

  it('잠금 점검에서 canary 가 읽히면 codex 를 띄우지 않고 실패한다', async () => {
    mockSandboxCat(() => true);
    const provider = new CodexCliProvider();
    const spawnSpy = stubSpawn(provider as unknown as ProviderWithSpawnCodex);

    await expect(
      provider.complete({ prompt: 'p', readableRoots: ['/var/repo-copy'] }),
    ).rejects.toBeInstanceOf(CodexReadLockException);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('부팅 점검이 실패했으면 읽기 경로가 없는 호출도 다시 점검하고 실패하면 막는다', async () => {
    mockSandboxCat(() => true);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const provider = new CodexCliProvider();
    const spawnSpy = stubSpawn(provider as unknown as ProviderWithSpawnCodex);
    await (
      provider as unknown as { checkReadLock: () => Promise<void> }
    ).checkReadLock();

    await expect(provider.complete({ prompt: 'p' })).rejects.toBeInstanceOf(
      CodexReadLockException,
    );
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  // 일시 장애로 부팅 점검이 실패했을 때 프로세스가 끝날 때까지 codex 가 막혀 있으면 안 된다.
  it('부팅 점검이 실패했어도 호출 때 다시 점검해 통과하면 codex 를 띄우고 차단을 푼다', async () => {
    const lock = { broken: true };
    const catPaths = mockSandboxCat(
      (path) => lock.broken || !path.endsWith('canary.txt'),
    );
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const provider = new CodexCliProvider();
    const spawnSpy = stubSpawn(provider as unknown as ProviderWithSpawnCodex);
    await (
      provider as unknown as { checkReadLock: () => Promise<void> }
    ).checkReadLock();
    lock.broken = false;

    await expect(provider.complete({ prompt: 'p' })).resolves.toMatchObject({
      text: 'ok',
    });
    const probedPaths = catPaths.length;
    await expect(provider.complete({ prompt: 'p' })).resolves.toMatchObject({
      text: 'ok',
    });

    expect(spawnSpy).toHaveBeenCalledTimes(2);
    expect(catPaths).toHaveLength(probedPaths);
  });

  it('부팅 점검이 도는 중에 들어온 호출은 점검 결과를 기다렸다가 막힌다', async () => {
    mockSandboxCat(() => true);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const provider = new CodexCliProvider();
    const spawnSpy = stubSpawn(provider as unknown as ProviderWithSpawnCodex);

    provider.onApplicationBootstrap();

    await expect(provider.complete({ prompt: 'p' })).rejects.toBeInstanceOf(
      CodexReadLockException,
    );
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('읽기 경로 요청의 재점검이 실패하면 뒤따르는 일반 호출도 막는다', async () => {
    mockSandboxCat(() => true);
    const provider = new CodexCliProvider();
    const spawnSpy = stubSpawn(provider as unknown as ProviderWithSpawnCodex);

    await expect(
      provider.complete({ prompt: 'p', readableRoots: ['/var/repo-copy'] }),
    ).rejects.toBeInstanceOf(CodexReadLockException);
    await expect(provider.complete({ prompt: 'p' })).rejects.toBeInstanceOf(
      CodexReadLockException,
    );
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  // 점검이 예외로 끝나도 재생 스크립트가 재시도 없이 멈추는 기준(CodexReadLockException)으로 와야 한다.
  it('잠금 점검 자체가 예외로 끝나도 CodexReadLockException 으로 실패한다', async () => {
    jest.spyOn(fsPromises, 'mkdtemp').mockRejectedValue(new Error('ENOSPC'));
    const provider = new CodexCliProvider();
    const spawnSpy = stubSpawn(provider as unknown as ProviderWithSpawnCodex);

    const failure = provider.complete({
      prompt: 'p',
      readableRoots: ['/var/repo-copy'],
    });

    await expect(failure).rejects.toBeInstanceOf(CodexReadLockException);
    await expect(failure).rejects.toThrow('점검 불가: ENOSPC');
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('잠금 점검은 실제 호출과 같은 읽기 허용 경로로 돈다', async () => {
    mockSandboxCat((path) => !path.endsWith('canary.txt'));
    const execFileSpy = childProcess.execFile as unknown as jest.Mock;
    const provider = new CodexCliProvider();
    stubSpawn(provider as unknown as ProviderWithSpawnCodex);

    await provider.complete({ prompt: 'p', readableRoots: ['/var/repo-copy'] });

    const sandboxArgs: string[] = execFileSpy.mock.calls[0][1];
    expect(sandboxArgs.join(' ')).toContain('"/var/repo-copy"="read"');
  });

  it('읽기 허용 경로가 없으면 잠금 점검을 호출마다 돌리지 않는다', async () => {
    const catPaths = mockSandboxCat(() => true);
    const provider = new CodexCliProvider();
    stubSpawn(provider as unknown as ProviderWithSpawnCodex);

    await provider.complete({ prompt: 'p' });

    expect(catPaths).toEqual([]);
  });
});
