import { ClaudeAuthSuspectException } from '../domain/cli-provider.exception';
import {
  buildClaudeAdditionalEnv,
  buildClaudeArgs,
  buildClaudeExitErrorMessage,
  buildClaudePrompt,
  ClaudeCliProvider,
  isClaudeAuthSuspect,
  parseClaudeJsonOutput,
} from './claude-cli.provider';

describe('ClaudeCliProvider image rejection', () => {
  it('이미지 요청은 CLI 호출 전에 명시적으로 거부한다', async () => {
    const provider = new ClaudeCliProvider(
      {} as ConstructorParameters<typeof ClaudeCliProvider>[0],
    );
    await expect(
      provider.complete({ prompt: 'x', imagePaths: ['/tmp/frame.jpg'] }),
    ).rejects.toThrow(/claude CLI.*이미지/);
  });

  // 읽기 범위를 잠글 수단이 없는 CLI 에 레포 사본 경로를 건네면 안 된다.
  it('읽기 허용 경로 요청은 CLI 호출 전에 거부한다', async () => {
    const provider = new ClaudeCliProvider(
      {} as ConstructorParameters<typeof ClaudeCliProvider>[0],
    );
    await expect(
      provider.complete({ prompt: 'x', readableRoots: ['/var/r'] }),
    ).rejects.toThrow(/claude CLI.*readableRoots/);
  });
});

describe('buildClaudeArgs', () => {
  it('기본 플래그는 print / output-format json / no-session-persistence / model opus 를 포함한다', () => {
    const args = buildClaudeArgs({});
    expect(args).toEqual(
      expect.arrayContaining([
        '-p',
        '--output-format',
        'json',
        '--no-session-persistence',
        '--model',
        'opus',
      ]),
    );
  });

  it('model 옵션을 넘기면 해당 모델로 지정한다 (env override 경로)', () => {
    const args = buildClaudeArgs({ model: 'sonnet' });
    expect(args).toContain('--model');
    expect(args).toContain('sonnet');
    expect(args).not.toContain('opus');
  });

  it('도구·MCP·사용자 설정을 끈다 (프롬프트 주입으로 로컬 파일을 읽지 못하게)', () => {
    const args = buildClaudeArgs({});
    const valueAfter = (flag: string): string | undefined =>
      args[args.indexOf(flag) + 1];
    expect(args).toContain('--tools');
    expect(valueAfter('--tools')).toBe('');
    expect(args).toContain('--strict-mcp-config');
    expect(args).toContain('--setting-sources');
    expect(valueAfter('--setting-sources')).toBe('');
  });

  it('--bare 는 포함하지 않는다 (keychain/OAuth 인증 유지)', () => {
    const args = buildClaudeArgs({});
    expect(args).not.toContain('--bare');
  });

  it('positional prompt 를 argv 로 넘기지 않는다 (stdin 전달이라 `--` 등 terminator 불필요)', () => {
    const args = buildClaudeArgs({});
    expect(args).not.toContain('--');
  });

  // PM 경로는 학습된 planPreference 까지 systemPrompt 에 합치므로 argv 로 넘기면 `ps aux` 로
  // 업무·프로필 정보가 노출된다. codex 와 동일하게 stdin 페이로드로만 보낸다 (PR #523 codex 지적).
  it('systemPrompt 를 argv 로 넘기지 않는다 (ps aux 노출 차단)', () => {
    const args = buildClaudeArgs({});
    expect(args).not.toContain('--system-prompt');
  });
});

describe('buildClaudePrompt', () => {
  it('systemPrompt 가 있으면 [System Instructions] / [User] 로 합친다', () => {
    const payload = buildClaudePrompt({
      prompt: '오늘 할 일 정리해줘',
      systemPrompt: 'you are helpful',
    });
    expect(payload).toBe(
      '[System Instructions]\nyou are helpful\n\n[User]\n오늘 할 일 정리해줘',
    );
  });

  it('systemPrompt 가 없으면 prompt 를 그대로 돌려준다', () => {
    expect(buildClaudePrompt({ prompt: 'hi' })).toBe('hi');
  });
});

describe('parseClaudeJsonOutput', () => {
  it('result / model 필드를 추출한다', () => {
    const raw = JSON.stringify({
      type: 'result',
      result: '안녕하세요',
      model: 'claude-sonnet-4-6',
    });

    const { text, modelUsed } = parseClaudeJsonOutput(raw);

    expect(text).toBe('안녕하세요');
    expect(modelUsed).toBe('claude-sonnet-4-6');
  });

  it('model 이 없으면 기본값 claude-cli 로 fallback 한다', () => {
    const raw = JSON.stringify({ result: 'ok' });

    const { modelUsed } = parseClaudeJsonOutput(raw);

    expect(modelUsed).toBe('claude-cli');
  });

  it('is_error=true 이면 예외를 던진다', () => {
    const raw = JSON.stringify({ is_error: true, result: 'boom' });

    expect(() => parseClaudeJsonOutput(raw)).toThrow(/is_error/);
  });

  it('JSON 이 아니면 예외를 던진다', () => {
    expect(() => parseClaudeJsonOutput('not json')).toThrow();
  });
});

describe('isClaudeAuthSuspect — 침묵 실패 / 인증 키워드 감지', () => {
  it('exit=1 + 빈 stderr 는 인증 만료/쿼터 소진 의심', () => {
    expect(isClaudeAuthSuspect({ code: 1, stderrTail: '' })).toBe(true);
  });

  it('exit=1 + 공백만 있는 stderr 도 의심으로 판정', () => {
    expect(isClaudeAuthSuspect({ code: 1, stderrTail: '   \n  ' })).toBe(true);
  });

  it('exit=1 + stderr 에 인증 키워드 (Please run /login) 포함 시 의심', () => {
    expect(
      isClaudeAuthSuspect({ code: 1, stderrTail: 'Please run /login first' }),
    ).toBe(true);
  });

  it('exit=1 + stderr 에 rate limit 포함 시 의심', () => {
    expect(
      isClaudeAuthSuspect({ code: 1, stderrTail: 'You hit rate limit (429).' }),
    ).toBe(true);
  });

  it('exit=1 이라도 인증 키워드 없는 일반 에러는 의심 아님', () => {
    expect(
      isClaudeAuthSuspect({
        code: 1,
        stderrTail: 'TypeError: foo is not a function',
      }),
    ).toBe(false);
  });

  it('exit=2 등 다른 비정상 종료는 의심 아님 (오직 exit=1 만)', () => {
    expect(isClaudeAuthSuspect({ code: 2, stderrTail: '' })).toBe(false);
  });
});

describe('buildClaudeExitErrorMessage — 사용자 향 안내', () => {
  it('인증 의심 케이스는 재인증 가이드 메시지를 포함한다', () => {
    const message = buildClaudeExitErrorMessage({ code: 1, stderrTail: '' });
    expect(message).toMatch(/인증 만료 \/ 쿼터 소진 의심/);
    expect(message).toMatch(/대화형으로 실행해 재인증/);
  });

  it('일반 에러는 기존 형식 유지 (인증 가이드 없음)', () => {
    const message = buildClaudeExitErrorMessage({
      code: 127,
      stderrTail: 'command not found',
    });
    expect(message).toMatch(/claude CLI 비정상 종료 \(exit=127\)/);
    expect(message).not.toMatch(/인증 만료/);
  });

  // stderr 에 프롬프트 본문이 섞여 오고, 이 문구가 로그·원장·호출 기록으로 퍼진다.
  it('stderr 에 섞인 토큰은 가려서 싣는다', () => {
    const message = buildClaudeExitErrorMessage({
      code: 2,
      stderrTail: 'prompt: GH=ghp_' + 'a'.repeat(30),
    });
    expect(message).toBe(
      'claude CLI 비정상 종료 (exit=2): prompt: GH=[REDACTED:github_pat]',
    );
  });
});

describe('ClaudeAuthSuspectException', () => {
  it('Error 의 sub class 로 name 이 ClaudeAuthSuspectException 이다', () => {
    const e = new ClaudeAuthSuspectException('test');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ClaudeAuthSuspectException');
    expect(e.message).toBe('test');
  });
});

describe('buildClaudeAdditionalEnv — OAuth subscription token env', () => {
  it('oauthToken 이 있으면 CLAUDE_CODE_OAUTH_TOKEN 만 반환 (docs 정통 precedence priority 5)', () => {
    const env = buildClaudeAdditionalEnv('sk-ant-oat01-xxx');
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-xxx');
  });

  it('SIMPLE/ANTHROPIC_API_KEY 키는 절대 포함하지 않는다 (OAuth token 을 API key 경로로 보내면 server 가 "Invalid API key" 로 거부 — 2026-06-05 manual test)', () => {
    const env = buildClaudeAdditionalEnv('sk-ant-oat01-xxx');
    expect(env.CLAUDE_CODE_SIMPLE).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('oauthToken 이 undefined 면 빈 객체 (기존 keychain 경로 fallback)', () => {
    const env = buildClaudeAdditionalEnv(undefined);
    expect(env).toEqual({});
  });

  it('oauthToken 이 빈 문자열이면 빈 객체 (token 없으면 forward X)', () => {
    const env = buildClaudeAdditionalEnv('');
    expect(env).toEqual({});
  });
});
