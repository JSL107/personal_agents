#!/usr/bin/env node
/**
 * 이 PC 의 AI CLI 개인 환경을 다른 PC 에서 재현할 수 있는 형태로 내보낸다.
 * Claude Code(`~/.claude`) 와 Codex(`~/.codex`) 둘 다 다루며, 설치돼 있지 않은 쪽은 건너뛴다.
 *
 *   node scripts/export-ai-cli-env.cjs [출력경로]
 *
 * 산출물 (기본 ./ai-cli-env-export/)
 *   manifest.json      도구별 마켓플레이스·플러그인·MCP 정의 (비밀값은 ${VAR} 플레이스홀더)
 *   claude/            skills · agents · commands · hooks · rules · skill-library · CLAUDE.md 사본
 *   codex/             agents · skills · rules · AGENTS.md 사본
 *   SECRETS-TODO.md    새 PC 에서 직접 발급·로그인해야 하는 항목
 *
 * 심볼릭 링크는 실체로 풀어서 복사한다.
 * 비밀값(토큰·API 키)과 인증 파일(`~/.codex/auth.json` 등)은 담지 않는다.
 * permissions / defaultMode 도 담지 않는다 — 이식하면 새 PC 의 승인 게이트가 풀린다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const CODEX_DIR = path.join(HOME, '.codex');
const CLAUDE_JSON = path.join(HOME, '.claude.json');
const OUT_DIR = path.resolve(process.argv[2] || 'ai-cli-env-export');
/** codex CLI 조회 하나에 허용하는 시간. 세 번 호출하므로 합쳐도 이대리 제한(60초) 안에 들어와야 한다. */
const CLI_TIMEOUT_MS = 10_000;
/**
 * 직전 회차 manifest. codex 조회가 실패한 항목은 빈 값 대신 이 값을 그대로 이어 쓴다.
 * 빈 목록으로 덮으면 자산이 함께 바뀐 회차에 그 빈 목록이 원격 백업에 올라가 유효한 설정을 잃는다.
 */
const PREVIOUS_MANIFEST = readJson(path.join(OUT_DIR, 'manifest.json'));

/**
 * 자산 복사 시 건너뛸 것들 — 백업 잔재와 숨김 항목.
 * 숨김 항목은 도구가 스스로 관리하는 영역이다(`.DS_Store`, `~/.codex/skills/.system` 의
 * 기본 제공 스킬 등). 옮기면 새 PC 의 런타임이 설치한 버전과 어긋난다.
 */
const SKIP_PATTERNS = [/^\./, /\.bak(-[\w-]+)?$/];
/** url·args 에 자격 증명이 박혀 있을 수 있는 흔한 형태 — 치환은 못 하니 경고만 한다. */
const CREDENTIAL_IN_TEXT = /(token|key|secret|password|auth|credential|access[-_]?code)=|:\/\/[^/@\s]+:[^/@\s]+@/i;
/** 이 PC 에서만 유효한 경로 — 새 PC 에 같은 위치가 없으므로 옮기지 않는다. */
const LOCAL_PATH = /^(\/|\.\.?\/|~\/)/;

/**
 * rules·skill-library 는 전역 CLAUDE.md 가 경로로 직접 가리키는 문서다(`~/.claude/rules/*.md` 를 읽고 따르라 등).
 * 빠지면 새 PC 의 CLAUDE.md 가 없는 파일을 참조하게 된다.
 */
const CLAUDE_ASSET_DIRS = ['skills', 'agents', 'commands', 'hooks', 'rules', 'skill-library'];
/**
 * 앱이 스스로 관리하는 자산 — 내보내지 않는다. `skills/synced` 는 데스크톱 앱이 동기화하며 잠가 두는 폴더라
 * 새 PC 에서 덮으려다 EPERM 으로 복원이 멈췄다. bootstrap 의 같은 이름 목록과 맞춘다.
 */
const APP_MANAGED_ASSETS = ['skills/synced'];
/** 전역 지침 파일 — 빠지면 새 PC 에서 운영 원칙·모델 라우팅·codex-flow 규칙이 통째로 사라진다. */
const CLAUDE_ASSET_FILES = ['CLAUDE.md'];
const CODEX_ASSET_DIRS = ['agents', 'skills', 'rules'];
const CODEX_ASSET_FILES = ['AGENTS.md'];

/** 새 PC 에서 채워야 하는 값 — {tool, mcp, field, envKey}. */
const secretsRequired = [];
/** url·args 에 자격 증명이 보이는 MCP — 사람이 직접 확인해야 한다. */
const credentialWarnings = [];

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * CLI 를 실행해 JSON 출력을 받는다. 명령이 없거나 실패하면 null 이고, 사유는 `lastCommandError` 에 남는다.
 * 사유를 남기는 이유는 manifest 만 보고 "정말 없음" 과 "캡처 실패" 를 구분해야 하기 때문이다.
 */
let lastCommandError = null;
function readCommandJson(command, commandArgs) {
  try {
    lastCommandError = null;
    return JSON.parse(
      execFileSync(command, commandArgs, {
        encoding: 'utf8',
        stdio: 'pipe',
        // CLI 가 응답하지 않으면 이 스크립트 전체가 이대리의 실행 제한(60초)에 걸려 강제 종료된다.
        // 조회 하나만 실패로 남기고 나머지 내보내기는 끝까지 진행한다.
        timeout: CLI_TIMEOUT_MS,
        // Windows 는 확장자 없는 런처(`codex` → `codex.cmd`)를 execFile 로 해석하지 못한다.
        // 인자가 전부 고정 리터럴이라 셸을 거쳐도 이스케이프 문제가 없다.
        shell: process.platform === 'win32',
      }),
    );
  } catch (error) {
    const stderr = error.stderr ? error.stderr.toString().trim() : '';
    lastCommandError = (stderr || error.message || '').split('\n')[0] || '원인 불명';
    return null;
  }
}

/** 링크이면서 가리키는 대상이 없으면 true. dereference 복사가 여기서 ENOENT 로 멈춘다. */
function isBrokenSymlink(filePath) {
  const linkStat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (linkStat?.isSymbolicLink()) {
    const targetExists = fs.existsSync(filePath);
    return targetExists === false;
  }
  return false;
}

function shouldSkip(name) {
  return SKIP_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * 심볼릭 링크를 실체로 풀어서 복사한다.
 * ~/.claude/skills 와 agents 는 상당수가 ~/.agents, ~/im-not-ai 로 가는 링크라,
 * dereference 없이 복사하면 새 PC 에서 전부 끊어진 링크가 된다.
 */
function copyAssets(sourceDir, destinationDir) {
  if (!fs.existsSync(sourceDir)) {
    return [];
  }
  const copied = [];
  fs.mkdirSync(destinationDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir)) {
    if (shouldSkip(entry) || APP_MANAGED_ASSETS.includes(`${path.basename(sourceDir)}/${entry}`)) {
      continue;
    }
    try {
      fs.cpSync(path.join(sourceDir, entry), path.join(destinationDir, entry), {
        recursive: true,
        dereference: true,
        // 자체 git 레포인 스킬(예: humanize-korean)의 .git 까지 딸려오면, 스냅샷 레포가 그 디렉터리를
        // 서브모듈(gitlink)로 잡는다. 그러면 커밋에는 해시만 남고 내용은 한 파일도 올라가지 않아
        // 새 PC 에서 clone 했을 때 빈 디렉터리가 된다 — 스킬이 통째로 사라지는 경로다.
        filter: (source) => {
          if (path.basename(source) === '.git') {
            return false;
          }
          // 끊어진 링크 하나 때문에 그 상위 항목(예: skills/_archive) 전체가 통째로 빠지지 않도록,
          // 링크만 건너뛰고 나머지는 계속 복사한다.
          if (isBrokenSymlink(source)) {
            console.warn(`  ! ${path.relative(sourceDir, source)} 건너뜀 (끊어진 링크)`);
            return false;
          }
          return true;
        },
      });
      copied.push(entry);
    } catch (error) {
      console.warn(`  ! ${entry} 복사 실패 (끊어진 링크로 추정): ${error.message}`);
    }
  }
  return copied;
}

function copyFile(sourcePath, destinationDir) {
  if (!fs.existsSync(sourcePath)) {
    return false;
  }
  fs.mkdirSync(destinationDir, { recursive: true });
  fs.cpSync(sourcePath, path.join(destinationDir, path.basename(sourcePath)), { dereference: true });
  return true;
}

/** 실행 정의(command·args·url)가 이 PC 안의 경로를 가리키는지 본다. */
function pointsAtLocalPath(values) {
  return values.filter((value) => typeof value === 'string').some((value) => LOCAL_PATH.test(value));
}

/**
 * env·headers 값을 ${키이름} 플레이스홀더로 바꾼다.
 *
 * 키 이름 패턴(token·secret 따위)으로 고르지 않고 값을 전부 바꾼다.
 * `Cookie`·`DSN`·`ACCESS_CODE` 처럼 이름만 봐서는 비밀인지 알 수 없는 키가 흔하고,
 * 하나라도 놓치면 자격 증명이 그대로 파일에 남기 때문이다.
 * 비밀이 아닌 값은 새 PC 에서 같은 이름으로 export 하면 그대로 복원된다.
 */
function redactFields(target, tool, mcpName) {
  for (const field of ['env', 'headers']) {
    for (const key of Object.keys(target[field] || {})) {
      target[field][key] = `\${${key}}`;
      secretsRequired.push({ tool, mcp: mcpName, field, envKey: key });
    }
  }
}

/** 직전 MCP 정의를 이어 쓸 때, 그 정의에 딸린 비밀값 목록과 자격 증명 경고도 함께 잇는다. */
function carryPreviousCodexMcpNotes() {
  const previousSecrets = PREVIOUS_MANIFEST?.secretsRequired || [];
  const previousWarnings = PREVIOUS_MANIFEST?.credentialWarnings || [];
  secretsRequired.push(...previousSecrets.filter((item) => item.tool === 'codex'));
  credentialWarnings.push(...previousWarnings.filter((warning) => warning.startsWith('codex/')));
}

function noteCredentialInText(tool, mcpName, values) {
  if (values.filter((value) => typeof value === 'string').some((value) => CREDENTIAL_IN_TEXT.test(value))) {
    credentialWarnings.push(`${tool}/${mcpName}`);
  }
}

// ---------------------------------------------------------------- Claude Code

function collectClaude() {
  if (!fs.existsSync(CLAUDE_DIR)) {
    return null;
  }
  const settings = readJson(path.join(CLAUDE_DIR, 'settings.json')) || {};
  const claudeJson = readJson(CLAUDE_JSON) || {};
  const marketplaces = readJson(path.join(CLAUDE_DIR, 'plugins', 'known_marketplaces.json')) || {};

  const mcpServers = {};
  for (const [name, definition] of Object.entries(claudeJson.mcpServers || {})) {
    const copy = JSON.parse(JSON.stringify(definition));
    redactFields(copy, 'claude', name);
    noteCredentialInText('claude', name, [copy.url, ...(copy.args || [])]);
    mcpServers[name] = copy;
  }

  const assets = {};
  for (const directory of CLAUDE_ASSET_DIRS) {
    assets[directory] = copyAssets(
      path.join(CLAUDE_DIR, directory),
      path.join(OUT_DIR, 'claude', directory),
    );
  }
  assets.files = CLAUDE_ASSET_FILES.filter((name) =>
    copyFile(path.join(CLAUDE_DIR, name), path.join(OUT_DIR, 'claude')),
  );

  return {
    marketplaces: Object.fromEntries(
      Object.entries(marketplaces).map(([name, entry]) => [name, entry.source]),
    ),
    enabledPlugins: Object.entries(settings.enabledPlugins || {})
      .filter(([, enabled]) => enabled)
      .map(([id]) => id),
    mcpServers,
    hooks: settings.hooks || {},
    assets,
  };
}

// ---------------------------------------------------------------------- Codex

/**
 * Codex 는 config.toml 이 단일 소스지만 TOML 파서를 들이지 않고 CLI 의 JSON 출력을 쓴다.
 * 로컬 경로에서 오는 마켓플레이스·플러그인(코덱스 설치본이 기본 제공)과 데스크톱 앱이
 * 주입한 MCP 는 새 PC 에서 자동으로 다시 생기므로 옮기지 않고 목록만 남긴다.
 */
function collectCodex() {
  if (!fs.existsSync(CODEX_DIR)) {
    return null;
  }
  const skipped = { marketplaces: [], plugins: [], mcpServers: [], captureFailure: [] };
  const previousCodex = PREVIOUS_MANIFEST?.codex || {};

  /**
   * 캡처 실패를 항목별로 남긴다. 세 조회는 각각 실패할 수 있고(CLI 부재·버전 차이로 서브커맨드 없음),
   * 사유가 없으면 빈 값이 "이 PC 에 없다" 로 읽힌다.
   */
  function noteCaptureFailure(what) {
    const reason = `${what} 캡처 실패 (${lastCommandError}) — 직전 스냅샷 값을 유지한다.`;
    skipped.captureFailure.push(reason);
    console.warn(`  ! ${reason}`);
  }

  const marketplaceList = readCommandJson('codex', ['plugin', 'marketplace', 'list', '--json']);
  if (!marketplaceList) {
    noteCaptureFailure('마켓플레이스');
    console.warn('    자산(agents·skills·rules·AGENTS.md)과 hooks 는 파일에서 읽으므로 유효하다.');
  }

  // 마켓 목록이 없으면 아래 플러그인 필터가 전부 "기본 제공 마켓" 으로 걸러내므로 직전 값으로 채운다.
  const marketplaces = marketplaceList ? {} : { ...previousCodex.marketplaces };
  for (const entry of marketplaceList?.marketplaces || []) {
    const source = entry.marketplaceSource || {};
    if (source.sourceType !== 'git') {
      skipped.marketplaces.push(`${entry.name} (${source.sourceType || '출처 불명'})`);
      continue;
    }
    marketplaces[entry.name] = source.source;
  }

  const pluginList = readCommandJson('codex', ['plugin', 'list', '--json']);
  if (!pluginList) {
    noteCaptureFailure('플러그인');
  }
  const plugins = pluginList ? [] : [...(previousCodex.plugins || [])];
  for (const entry of pluginList?.installed || []) {
    if (!entry.installed || !entry.enabled) {
      continue;
    }
    if (!marketplaces[entry.marketplaceName]) {
      skipped.plugins.push(`${entry.pluginId} (기본 제공 마켓)`);
      continue;
    }
    plugins.push(entry.pluginId);
  }

  const mcpList = readCommandJson('codex', ['mcp', 'list', '--json']);
  const mcpServers = mcpList ? {} : { ...previousCodex.mcpServers };
  if (!mcpList) {
    noteCaptureFailure('MCP');
    carryPreviousCodexMcpNotes();
  }
  for (const entry of mcpList || []) {
    const transport = entry.transport || {};
    const launchValues = [transport.command, ...(transport.args || [])];
    if (pointsAtLocalPath(launchValues)) {
      skipped.mcpServers.push(`${entry.name} (이 PC 경로 실행)`);
      continue;
    }
    const copy = {
      type: transport.type,
      command: transport.command,
      args: transport.args || [],
      url: transport.url,
      env: transport.env || {},
      // 값이 아니라 "어느 환경 변수에서 읽을지" 이름이라 비밀이 아니다 — 그대로 보존한다.
      bearerTokenEnvVar: transport.bearer_token_env_var || undefined,
      envHttpHeaders: transport.env_http_headers || undefined,
      // 이쪽은 헤더 값이 그대로 들어가므로 env 와 같은 규칙으로 마스킹한다.
      headers: transport.http_headers || undefined,
      enabled: entry.enabled,
    };
    redactFields(copy, 'codex', entry.name);
    if (copy.bearerTokenEnvVar) {
      secretsRequired.push({
        tool: 'codex',
        mcp: entry.name,
        field: 'bearer token',
        envKey: copy.bearerTokenEnvVar,
      });
    }
    if (copy.headers) {
      // `codex mcp add` 에는 헤더를 넣는 옵션이 없다 — 복원되지 않는다는 사실을 남긴다.
      credentialWarnings.push(`codex/${entry.name} (http_headers 는 자동 복원 불가)`);
    }
    noteCredentialInText('codex', entry.name, [copy.url, ...copy.args]);
    mcpServers[entry.name] = copy;
  }

  const assets = {};
  for (const directory of CODEX_ASSET_DIRS) {
    assets[directory] = copyAssets(
      path.join(CODEX_DIR, directory),
      path.join(OUT_DIR, 'codex', directory),
    );
  }
  assets.files = CODEX_ASSET_FILES.filter((name) =>
    copyFile(path.join(CODEX_DIR, name), path.join(OUT_DIR, 'codex')),
  );

  return {
    marketplaces,
    plugins,
    mcpServers,
    hooks: (readJson(path.join(CODEX_DIR, 'hooks.json')) || {}).hooks || {},
    assets,
    skipped,
  };
}

// ----------------------------------------------------------------------- 실행

function summarize(label, tool) {
  if (!tool) {
    console.log(`  ${label}: 설치돼 있지 않아 건너뜀`);
    return;
  }
  const pluginCount = (tool.enabledPlugins || tool.plugins || []).length;
  const assetCount = Object.values(tool.assets)
    .filter(Array.isArray)
    .reduce((sum, entries) => sum + entries.length, 0);
  console.log(
    `  ${label}: 마켓 ${Object.keys(tool.marketplaces).length} · 플러그인 ${pluginCount} · MCP ${Object.keys(tool.mcpServers).length} · 자산 ${assetCount} · hook 이벤트 ${Object.keys(tool.hooks).length}`,
  );
  for (const [kind, entries] of Object.entries(tool.skipped || {})) {
    if (!entries.length) {
      continue;
    }
    // 캡처 실패는 "제외" 가 아니다 — 값이 비어 있는 원인이라 눈에 띄게 따로 찍는다.
    if (kind === 'captureFailure') {
      entries.forEach((reason) => console.log(`    ! ${reason}`));
      continue;
    }
    console.log(`    - ${kind} 제외 ${entries.length}건: ${entries.join(', ')}`);
  }
}

/**
 * 도구별 자산 디렉터리를 비운다.
 *
 * 복사는 덮어쓰기라, 지운 스킬·에이전트가 이전 회차의 산출물로 남아 계속 되살아난다.
 * 스냅샷은 누적본이 아니라 "지금 이 PC 의 상태" 여야 하므로 매번 새로 만든다.
 * OUT_DIR 자체는 건드리지 않는다 — windows/ 나 절차서, .git 이 같은 자리에 있다.
 */
function resetToolDirs() {
  for (const tool of ['claude', 'codex', 'tools']) {
    fs.rmSync(path.join(OUT_DIR, tool), { recursive: true, force: true });
  }
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  resetToolDirs();

  const claude = collectClaude();
  const codex = collectCodex();

  if (!claude && !codex) {
    console.error('~/.claude 도 ~/.codex 도 없다. 내보낼 것이 없다.');
    process.exit(1);
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    sourceHome: HOME,
    sourceHost: os.hostname(),
    claude,
    codex,
    secretsRequired,
    credentialWarnings,
    notes: [
      'permissions / defaultMode 는 의도적으로 제외 — 이식하면 새 PC 의 승인 게이트가 풀린다.',
      '인증 파일(~/.codex/auth.json, keychain)과 대화 기록(sessions·projects·memories)은 담지 않는다.',
      'hooks 의 명령 문자열에 남은 sourceHome 경로는 bootstrap 이 새 PC 의 홈으로 치환한다.',
      '로컬 경로에서 오는 Codex 마켓플레이스·플러그인·MCP 는 새 PC 에서 자동으로 다시 생기므로 제외한다.',
    ],
  };

  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(OUT_DIR, 'SECRETS-TODO.md'), buildSecretsDoc());
  bundleRestoreTool();

  console.log(`내보내기 완료 → ${OUT_DIR}`);
  summarize('Claude Code', claude);
  summarize('Codex', codex);
  console.log(`  비밀값 ${secretsRequired.length}건 마스킹`);
  if (credentialWarnings.length) {
    console.log(`\n  ! ${credentialWarnings.join(', ')} 의 url/args 에 자격 증명으로 보이는 값이 있다.`);
    console.log('    이 부분은 자동 치환하지 않았다 — manifest.json 을 열어 직접 확인할 것.');
  }
  console.log(`\n새 PC 에서 ${path.basename(OUT_DIR)} 를 받은 뒤:`);
  console.log(`  ${path.join(path.basename(OUT_DIR), 'apply.sh')} --dry-run   # 확인 후 플래그 없이 다시`);
}

/**
 * 복원 도구를 스냅샷 안에 함께 넣는다.
 *
 * bootstrap 의 정본은 이 레포(personal_agents)에 하나뿐이지만, 그래서 새 PC 는 스냅샷과 별개로
 * 이 레포까지 clone 해야 복원을 시작할 수 있었다. 스냅샷이 자기 복원 도구를 들고 있으면
 * clone 한 번으로 끝난다. tools/ 안의 것은 매 export 마다 덮어쓰는 사본이지 편집 대상이 아니다.
 */
function bundleRestoreTool() {
  const toolsDir = path.join(OUT_DIR, 'tools');
  fs.mkdirSync(toolsDir, { recursive: true });
  fs.cpSync(path.join(__dirname, 'bootstrap-ai-cli-env.cjs'), path.join(toolsDir, 'bootstrap-ai-cli-env.cjs'));

  const applyPath = path.join(OUT_DIR, 'apply.sh');
  fs.writeFileSync(
    applyPath,
    [
      '#!/usr/bin/env bash',
      '# 이 스냅샷을 지금 PC 에 적용한다. export-ai-cli-env.cjs 가 만든 파일이라 직접 고치지 말 것.',
      '#   ./apply.sh --dry-run   먼저 이걸로 확인',
      '#   ./apply.sh             실제 적용 (hooks·전역 규칙까지 전부)',
      'set -euo pipefail',
      'HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
      'exec node "$HERE/tools/bootstrap-ai-cli-env.cjs" "$HERE" --all "$@"',
      '',
    ].join('\n'),
  );
  fs.chmodSync(applyPath, 0o755);
}

function buildSecretsDoc() {
  const envLines = secretsRequired.length
    ? secretsRequired
        .map((item) => `- \`${item.envKey}\` — ${item.tool} 의 MCP \`${item.mcp}\` (\`${item.field}\`)`)
        .join('\n')
    : '- (없음)';

  return `# 새 PC 에서 직접 해야 하는 것

MCP 의 env·headers 값은 이름과 무관하게 전부 플레이스홀더로 바뀌어 있다. 아래는 새 PC 에서
사람이 직접 채우거나 로그인해야 하는 항목이다.

## 환경 변수 (bootstrap 실행 전에 export)

비밀이 아닌 값(예: 로그 레벨)도 같은 규칙으로 빠져 있으니, 원래 값을 그대로 export 하면 된다.

${envLines}

## 대화형 인증 (명령으로 옮길 수 없음)

- Notion · Figma · Slack MCP — 첫 사용 시 브라우저 OAuth
- \`codex login\` (ChatGPT 구독) — \`~/.codex/auth.json\` 은 내보내지 않는다
- \`claude setup-token\` 또는 keychain 로그인

## 이대리 본체 (AI CLI 환경과 별개)

- \`.env\` 전체 — Slack 봇/앱 토큰, \`DATABASE_URL\`, GitHub PAT
- PostgreSQL @ 5434 · Redis @ 6381 — \`docker compose up -d\`
- \`pnpm install\` → \`pnpm prisma:generate\` → \`pnpm db:push\`
- Slack 앱 재설치 (슬래시 커맨드 + \`app_mention\` 이벤트 구독)
`;
}

main();
