import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { LLM_CLI_TIMEOUT_MS } from '../../common/llm/llm-timeout.constant';
import { redactPii } from '../../common/util/pii-redaction.util';
import { isRecord } from '../../common/util/type-guard.util';
import { ClaudeAuthSuspectException } from '../domain/cli-provider.exception';
import {
  CompletionRequest,
  CompletionResponse,
  ModelProviderName,
} from '../domain/model-router.type';
import { ModelProviderPort } from '../domain/port/model-provider.port';
import {
  buildSafeChildEnv,
  getRealHomeDir,
  killProcessTree,
  writeStdinAndClose,
} from './cli-process.util';

const CLAUDE_EXECUTABLE = 'claude';
// 공유 상수 — worker lockDuration(common/queue/worker-options.constant.ts) 도 이 값을 참조한다.
const CLAUDE_DEFAULT_TIMEOUT_MS = LLM_CLI_TIMEOUT_MS;
const STREAM_TAIL_LIMIT = 2000;
const EXIT_REASON_LIMIT = 300;

// Claude Max 구독 기반의 claude CLI 를 print 모드(`-p`)로 호출하는 어댑터.
// Code Reviewer / BE 에이전트가 사용하는 경로 (기획서 §13). Claude Max 구독 쿼터로 동작.
// - 출력은 --output-format json 으로 stdout 에 단일 JSON 객체 (`{ result: "..." }`) 를 떨어뜨린다.
// - `--bare` 플래그 / `CLAUDE_CODE_SIMPLE=1` 환경변수는 안 쓴다. docs 의 Bare/SIMPLE 모드는
//   `ANTHROPIC_API_KEY` (Claude Console 발급 sk-ant-api03-) 또는 `apiKeyHelper` 만 받음 —
//   `setup-token` 의 OAuth subscription token (sk-ant-oat01-) 은 "Invalid API key" 로 거부.
//   2026-06-05 manual test 로 확정 (4개 env 조합 중 `CLAUDE_CODE_OAUTH_TOKEN` 만 동작).
// - 인증 경로는 두 가지:
//     A) 기본 (subscription/keychain): parent 의 keychain ACL 에 봇 binary 가 등록돼 OAuth
//        access 가능할 때. 사용자가 supervisor 로 봇을 실행하면 keychain dialog 가 한 번 떠 ACL
//        등록되는 케이스가 일반적.
//     B) OAuth token (권장 — ACL 우회): `CLAUDE_CODE_OAUTH_TOKEN` (또는 `ANTHROPIC_API_KEY`
//        alias) env 에 `claude setup-token` 발급 token 을 두면, docs precedence 에서
//        priority 5 (OAUTH_TOKEN) > priority 6 (keychain) 이라 keychain 시도 자체가 안 일어남.
//        ACL 미등록 환경 (nest start --watch 같은 child PID 변동) 의 침묵 exit=1 자연 우회.
// - 프롬프트는 argv 가 아니라 **stdin 으로 전달** — argv 는 `ps aux` 로 유출될 수 있음 + ARG_MAX 회피.
//   systemPrompt 도 `--system-prompt` argv 가 아니라 buildClaudePrompt 로 합쳐 stdin 에 싣는다
//   (codex 의 buildCodexPrompt 와 동일 정책). PM 경로는 학습된 planPreference 를 systemPrompt 에
//   합치므로 정적 지침만 담긴다는 전제가 성립하지 않고, redactPii 가 업무·프로필 정보를 전부
//   지우지도 못한다 (PR #523 codex 리뷰 지적).
// - cwd 는 throwaway 임시 디렉토리로 둔다. cwd 만으로는 절대경로 읽기를 막지 못하므로, 실제 차단은
//   buildClaudeArgs 의 CLAUDE_TOOL_LOCK_ARGS(도구·MCP·설정 끄기)가 맡는다.
//   HOME 은 OAuth token 이 있으면 throwaway (경로 B 는 keychain 을 쓰지 않으므로 격리해도
//   인증이 깨지지 않는다 — 임시 HOME + token 만으로 exit=0 응답을 확인했다). token 이 없을 때만
//   real HOME 을 쓴다 — 경로 A 는 keychain access context 가 필요해 격리하면 침묵 exit=1 이 된다.

// 이대리가 Claude 를 쓰는 건 개발형 에이전트 (BE, Code Reviewer) 뿐이라 기본 `opus` 로 격상.
// 구독 quota 소진 우려가 있으면 env 로 `sonnet` / `haiku` override 가능.
const DEFAULT_CLAUDE_MODEL = 'opus';

// `claude setup-token` 으로 발급한 OAuth subscription token (`sk-ant-oat01-...`) 을 자식 env 로 forward.
// docs precedence (code.claude.com/docs/en/iam): priority 5 = `CLAUDE_CODE_OAUTH_TOKEN`,
// priority 6 = subscription OAuth from keychain. priority 5 가 위라 keychain 시도 자체가 일어나지 않음
// → keychain ACL 미등록 환경 (nest start --watch 의 PID 변동 child) 의 침묵 exit=1 자연 우회.
//
// 이전 시도 (PR #71): `CLAUDE_CODE_SIMPLE=1` + `ANTHROPIC_API_KEY` 조합. docs 의 Bare/SIMPLE mode
// 안내는 "ANTHROPIC_API_KEY or apiKeyHelper" 만 지원 — OAuth subscription token (sk-ant-oat01-) 을
// 그 경로로 보내면 server 가 "Invalid API key" 로 거부 (2026-06-05 manual test 확인). API key
// (`sk-ant-api03-`, Claude Console 발급) 만 받는 경로라 Max 구독자 봇 환경엔 부적합. SIMPLE 안 켜고
// OAUTH_TOKEN 만 forward 하는 게 정통.
export const buildClaudeAdditionalEnv = (
  oauthToken?: string,
): NodeJS.ProcessEnv => {
  if (!oauthToken || oauthToken.length === 0) {
    return {};
  }
  return { CLAUDE_CODE_OAUTH_TOKEN: oauthToken };
};

// systemPrompt 를 stdin 페이로드에 합친다 (codex 의 buildCodexPrompt 와 같은 형식).
// `--system-prompt` argv 로 넘기면 `ps aux` 로 host 의 다른 프로세스가 내용을 읽을 수 있다.
export const buildClaudePrompt = ({
  prompt,
  systemPrompt,
}: {
  prompt: string;
  systemPrompt?: string;
}): string => {
  if (!systemPrompt) {
    return prompt;
  }
  return `[System Instructions]\n${systemPrompt}\n\n[User]\n${prompt}`;
};

// 도구·MCP·사용자 설정을 전부 끈다. -p 모드에서도 Read 같은 읽기 도구는 기본으로 열려 있어서,
// cwd 를 임시 폴더로 바꿔도 절대경로로는 디스크를 읽는다 — 프롬프트 주입된 PR 본문이 `.env` 를
// 읽혀 리뷰 코멘트로 내보낼 수 있었다(2026-11-16 실측: 임시 폴더의 canary 파일을 그대로 출력).
// 이 provider 는 텍스트 입력만 받는다(이미지·readableRoots 는 complete() 에서 거절) — 도구가 필요 없다.
// `--setting-sources ''` 는 사용자 settings 의 hook·권한·플러그인이 자식에 섞이지 않게 한다.
export const CLAUDE_TOOL_LOCK_ARGS: readonly string[] = [
  '--tools',
  '',
  '--strict-mcp-config',
  '--setting-sources',
  '',
];

export const buildClaudeArgs = ({
  model = DEFAULT_CLAUDE_MODEL,
}: {
  model?: string;
}): string[] => [
  '-p',
  '--output-format',
  'json',
  '--no-session-persistence',
  '--model',
  model,
  ...CLAUDE_TOOL_LOCK_ARGS,
];

// claude CLI 가 exit=1 + 빈 stderr 로 침묵 실패하는 경우는 거의 항상 인증 만료 / 쿼터 소진 패턴이다
// (2026-05-30 사고 사례). stderr 에 "Please run /login", "credentials", "unauthorized", "rate limit"
// 키워드가 있을 때도 동일 안내가 유용. 본 fn 은 그 분기를 한 곳에 모아 호출자가 명시적 메시지 +
// dedicated exception 으로 끊을 수 있게 한다.
const CLAUDE_AUTH_STDERR_KEYWORDS = [
  'please run /login',
  'unauthorized',
  'credentials',
  'rate limit',
  'quota',
  'expired',
];

// stdout JSON 의 result 에 오는 인증·한도 문구 (CLI 2.1.358 실측·바이너리 문구 기준). stderr 에는 프롬프트
// 본문이 섞일 수 있어 이 넓은 목록을 쓰지 않는다. 예: 무효 토큰은 "Failed to authenticate. API Error: 401 ..."
// 로 와서 위 stderr 키워드에는 하나도 걸리지 않는다.
const CLAUDE_AUTH_REASON_KEYWORDS = [
  ...CLAUDE_AUTH_STDERR_KEYWORDS,
  'authenticat',
  'login',
  'api key',
  'revoked',
  'usage limit',
  'spend limit',
  '-hour limit',
  'weekly limit',
  'hit your',
  'out of usage',
  'out of extra usage',
  'credit balance',
  'organization has been disabled',
  'not have access to claude',
];

// 서버 혼잡으로 인한 일시 제한 — CLI 가 사용자 한도가 아니라고 직접 밝히는 문구다.
const CLAUDE_SERVER_THROTTLE_PHRASE = 'not your usage limit';

const isAuthReason = (exitReason: string): boolean => {
  const lowered = exitReason.toLowerCase();
  if (lowered.includes(CLAUDE_SERVER_THROTTLE_PHRASE)) {
    return false;
  }
  const hasAuthKeyword = CLAUDE_AUTH_REASON_KEYWORDS.some((keyword) =>
    lowered.includes(keyword),
  );
  return hasAuthKeyword;
};

// 파싱 오류 문구에는 stdout 일부가 실리므로 버리고 null 만 돌려준다.
const parseJsonOrNull = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

// exit≠0 일 때 stdout JSON 에서 실패 사유만 꺼낸다. is_error 가 아니면 result 는 모델 응답 본문이라
// 사유로 쓰지 않는다. 읽을 사유가 없으면 null — 호출부는 stderr 만으로 판정한다.
export const readClaudeExitReason = (stdout: string): string | null => {
  const parsed = parseJsonOrNull(stdout);
  if (!isRecord(parsed) || parsed.is_error !== true) {
    return null;
  }
  if (typeof parsed.result !== 'string') {
    return null;
  }
  // 길이는 싣는 쪽(toShownReason)에서 자른다 — 여기서 자르면 뒤쪽 인증 문구를 판정이 놓친다.
  const reason = redactPii(parsed.result).replace(/\s+/g, ' ').trim();
  if (reason.length === 0) {
    return null;
  }
  return reason;
};

const toShownReason = (exitReason: string): string =>
  exitReason.slice(0, EXIT_REASON_LIMIT);

export const isClaudeAuthSuspect = ({
  code,
  stderrTail,
  exitReason = null,
}: {
  code: number | null;
  stderrTail: string;
  exitReason?: string | null;
}): boolean => {
  if (code !== 1) {
    return false;
  }
  if (exitReason !== null && isAuthReason(exitReason)) {
    return true;
  }
  const trimmed = stderrTail.trim();
  if (trimmed.length === 0) {
    return exitReason === null;
  }
  const lowered = trimmed.toLowerCase();
  return CLAUDE_AUTH_STDERR_KEYWORDS.some((keyword) =>
    lowered.includes(keyword),
  );
};

export const buildClaudeExitErrorMessage = ({
  code,
  stderrTail,
  exitReason = null,
}: {
  code: number | null;
  stderrTail: string;
  exitReason?: string | null;
}): string => {
  // 문구에는 가린 꼬리를 싣고, 인증 판별은 원문으로 한다(마스킹 표식에 판별 키워드가 없다).
  const tail = redactPii(stderrTail).trim();
  if (isClaudeAuthSuspect({ code, stderrTail, exitReason })) {
    // 사유는 안내문 앞에 둔다 — ModelRouterUsecase 가 Slack 에 첫 줄 120자만 싣는다.
    const reason =
      exitReason === null ? '.' : `: ${toShownReason(exitReason)} —`;
    const suffix = tail.length > 0 ? ` stderr=${tail}` : ' (no stderr)';
    return `claude CLI 인증 만료 / 쿼터 소진 의심 (exit=${code})${reason} \`claude\` 를 한 번 대화형으로 실행해 재인증 또는 쿼터 reset 을 확인해주세요.${suffix}`;
  }
  if (exitReason !== null) {
    const suffix = tail.length > 0 ? ` stderr=${tail}` : '';
    return `claude CLI 비정상 종료 (exit=${code}): ${toShownReason(exitReason)}${suffix}`;
  }
  return `claude CLI 비정상 종료 (exit=${code}): ${tail || '(no stderr)'}`;
};

export const parseClaudeJsonOutput = (
  raw: string,
): { text: string; modelUsed: string } => {
  const parsed = JSON.parse(raw) as {
    result?: unknown;
    model?: unknown;
    is_error?: unknown;
  };

  if (parsed.is_error === true) {
    const reason = toShownReason(readClaudeExitReason(raw) ?? '(사유 없음)');
    throw new Error(`claude CLI 가 is_error=true 로 응답: ${reason}`);
  }

  const text = typeof parsed.result === 'string' ? parsed.result : '';
  const modelUsed =
    typeof parsed.model === 'string' ? parsed.model : 'claude-cli';

  return { text, modelUsed };
};

@Injectable()
export class ClaudeCliProvider implements ModelProviderPort {
  readonly name = ModelProviderName.CLAUDE;
  private readonly logger = new Logger(ClaudeCliProvider.name);
  private readonly timeoutMs: number = CLAUDE_DEFAULT_TIMEOUT_MS;

  constructor(private readonly configService: ConfigService) {}

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    if (request.imagePaths?.length) {
      throw new Error('claude CLI 는 이미지 첨부를 지원하지 않습니다.');
    }
    // 읽기 범위를 잠글 수단이 없다 — 받으면 디스크 전체를 읽을 수 있는 모델에 경로를 건네게 된다.
    if (request.readableRoots?.length) {
      throw new Error(
        'claude CLI 는 읽기 허용 경로(readableRoots)를 지원하지 않습니다.',
      );
    }

    // claude CLI 에는 codex 의 `--output-schema` 에 해당하는 인자가 없다. 호출자가 스키마를
    // 걸었는데 여기로 라우팅되면 형태 강제 없이 프롬프트 지시만 남으므로, 그 사실을 소리내어
    // 남긴다 — 조용히 무시하면 "스키마를 걸었으니 파싱은 안전하다" 는 잘못된 전제가 선다.
    // (현재 AGENT_TO_PROVIDER 는 전 에이전트가 CHATGPT 라 실제로 도달하지 않는 경로다.)
    if (request.outputSchema !== undefined) {
      this.logger.warn(
        'claude CLI 는 출력 스키마 강제를 지원하지 않습니다 — 프롬프트 지시로만 형식이 유지됩니다.',
      );
    }
    const workDir = await mkdtemp(join(tmpdir(), 'idaeri-claude-'));

    const model = this.configService.get<string>('CLAUDE_MODEL')?.trim();
    // OAuth token 경로 (B) — `claude setup-token` 으로 발급한 subscription OAuth token.
    // env 로 직접 주입하면 keychain (priority 6) 보다 위 (priority 5) 라 ACL 우회 자연 성립.
    // ConfigService 가 두 env name 다 받음 — docs 정통 = `CLAUDE_CODE_OAUTH_TOKEN`,
    // PR #71 시점에 `ANTHROPIC_API_KEY` 로 안내됐던 사용자 .env 도 fallback 으로 호환 유지.
    const oauthToken =
      this.configService.get<string>('CLAUDE_CODE_OAUTH_TOKEN')?.trim() ||
      this.configService.get<string>('ANTHROPIC_API_KEY')?.trim() ||
      undefined;

    // HOME 격리 — token 이 있으면 keychain 을 아예 쓰지 않으므로 throwaway HOME 으로 묶어
    // prompt-injected agent 가 `~/.ssh` 등 봇 계정 홈에 닿지 못하게 한다. token 이 없을 때만
    // real HOME 을 쓴다 (경로 A 는 keychain access context 가 필요해 격리하면 침묵 exit=1).
    const isolatedHome = oauthToken
      ? await mkdtemp(join(tmpdir(), 'idaeri-claude-home-'))
      : undefined;
    const homeDir = isolatedHome ?? getRealHomeDir();

    try {
      const args = buildClaudeArgs({
        model: model && model.length > 0 ? model : undefined,
      });
      const stdout = await this.spawnClaude({
        args,
        cwd: workDir,
        homeDir,
        // systemPrompt 는 argv 가 아니라 stdin 페이로드에 합쳐 보낸다 (ps aux 노출 차단).
        stdinPayload: buildClaudePrompt({
          prompt: redactPii(request.prompt),
          systemPrompt: request.systemPrompt
            ? redactPii(request.systemPrompt)
            : undefined,
        }),
        oauthToken,
      });
      const { text, modelUsed } = parseClaudeJsonOutput(stdout);

      return {
        text,
        modelUsed,
        provider: ModelProviderName.CLAUDE,
      };
    } finally {
      // real HOME 은 봇 소유 아님 — rm 금지. 우리가 만든 것만 정리한다
      // (workDir, 그리고 token 경로에서 만든 throwaway HOME).
      await rm(workDir, { recursive: true, force: true });
      if (isolatedHome) {
        await rm(isolatedHome, { recursive: true, force: true });
      }
    }
  }

  private spawnClaude({
    args,
    cwd,
    homeDir,
    stdinPayload,
    oauthToken,
  }: {
    args: string[];
    cwd: string;
    homeDir: string;
    stdinPayload: string;
    oauthToken?: string;
  }): Promise<string> {
    return new Promise((resolve, reject) => {
      const additionalEnv = buildClaudeAdditionalEnv(oauthToken);
      const child = spawn(CLAUDE_EXECUTABLE, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd,
        env: buildSafeChildEnv({ cwd, homeDir, additionalEnv }),
        // 프로세스 그룹 리더로 띄워, timeout 시 claude 가 띄운 MCP 서버/grandchild 까지
        // killProcessTree 로 한 번에 정리 (자식만 죽으면 grandchild 가 stdio 를 물고
        // 'close' 를 막아 Promise 가 hang — 단일 호출 16분 지속 관측의 유력 원인).
        detached: true,
      });

      const stdoutChunks: string[] = [];
      let stderrTail = '';

      const timer = setTimeout(() => {
        this.logger.warn(
          `claude CLI 응답 시간 초과 (${this.timeoutMs}ms) — 프로세스 그룹 강제 종료 (pid=${child.pid})`,
        );
        killProcessTree(child.pid);
        reject(new Error(`claude CLI 응답 시간 초과 (${this.timeoutMs}ms)`));
      }, this.timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutChunks.push(chunk.toString());
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-STREAM_TAIL_LIMIT);
      });

      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve(stdoutChunks.join(''));
          return;
        }
        // 로그·예외 문구에는 가린 꼬리만 싣는다 — stderr 에 프롬프트 본문이 섞여 오고 이 문구가
        // 로그·원장·호출 기록으로 퍼진다. 인증 판별은 원문으로 한다.
        const exitReason = readClaudeExitReason(stdoutChunks.join(''));
        const authSuspect = isClaudeAuthSuspect({
          code,
          stderrTail,
          exitReason,
        });
        const safeTail = redactPii(stderrTail);
        const message = buildClaudeExitErrorMessage({
          code,
          stderrTail,
          exitReason,
        });
        const reasonLog = `reason=${toShownReason(exitReason ?? '(none)')}`;
        if (authSuspect) {
          this.logger.error(
            `claude CLI exit=${code} AUTH_SUSPECT ${reasonLog} stderr=${safeTail.slice(-200) || '(empty)'}`,
          );
          reject(new ClaudeAuthSuspectException(message));
          return;
        }
        this.logger.error(
          `claude CLI exit=${code} ${reasonLog} stderr=${safeTail.slice(-200)}`,
        );
        reject(new Error(message));
      });

      // prompt 는 argv 가 아니라 stdin 으로 전달 — ps aux 노출 방지 + ARG_MAX 제한 회피.
      // claude -p 는 positional prompt 없이 stdin 에서 prompt 를 읽는다 (standard pipe pattern).
      writeStdinAndClose({ child, payload: stdinPayload });
    });
  }
}
