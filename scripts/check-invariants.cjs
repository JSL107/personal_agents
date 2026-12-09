'use strict';
// 이대리 불변식 게이트 — lint/test/build/GitGuardian이 못 잡는 프로젝트 불변식을 CI에서 강제한다.
// 위반이 하나라도 있으면 exit 1. 신규 자율 플래그는 AUTO_FLAGS에 등록할 것.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const AUTO_FLAGS = [
  'SESSION_DISPATCH_ENABLED',
  'PR_CAREERLOG_AUTO_ENABLED',
  'PR_REVIEW_HARVEST_ENABLED',
  'JOB_FEED_ENABLED',
  'INSTAGRAM_PUBLISH_ENABLED',
  'PR_REVIEW_LOOP_ENABLED',
  'SUBCONSCIOUS_ENABLED',
  'HUMANIZE_RESEARCH_ENABLED',
  'HUMANIZE_RULE_PR_ENABLED',
  'AUTOPILOT_PREFERENCE_LEARNING_ENABLED',
];

function checkNoTypeorm(files, pkgJson) {
  const violations = [];
  const deps = { ...(pkgJson.dependencies || {}), ...(pkgJson.devDependencies || {}) };
  for (const name of Object.keys(deps)) {
    if (name === 'typeorm' || name === '@nestjs/typeorm') {
      violations.push(`package.json 의존성에 ${name} 금지 (ORM은 Prisma만).`);
    }
  }
  for (const file of files) {
    if (/from\s+['"]@?typeorm|from\s+['"]@nestjs\/typeorm/.test(file.content)) {
      violations.push(`${file.path}: typeorm import 금지 (ORM은 Prisma만).`);
    }
  }
  return violations;
}

// unsafe raw 호출의 인자 영역을 파싱해 injection 신호(템플릿 보간 ${} / 문자열 결합 +)를 판별한다.
// 문자열 리터럴 내부의 괄호·+ 는 무시하고, 템플릿 안의 ${ 는 보간으로 잡는다.
// openParenIdx 는 '(' 의 위치. 균형이 안 맞으면 null.
function analyzeCallArg(content, openParenIdx) {
  let depth = 0;
  let hasInterpolation = false;
  let masked = ''; // 문자열 리터럴을 ''로 치환한 코드 뷰 — 결합(+) 판별용.
  let i = openParenIdx;
  while (i < content.length) {
    const ch = content[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < content.length) {
        const c = content[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (quote === '`' && c === '$' && content[i + 1] === '{') {
          hasInterpolation = true;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      masked += "''";
      continue;
    }
    if (ch === '(') {
      depth += 1;
      if (depth > 1) {
        masked += ch;
      }
      i += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { hasInterpolation, hasConcat: /\+/.test(masked) };
      }
      masked += ch;
      i += 1;
      continue;
    }
    masked += ch;
    i += 1;
  }
  return null;
}

// unsafe raw 자체는 금지가 아니다 — 변수 보간/문자열 결합이 있는 호출만 injection 위험으로 막는다.
// 상수 문자열 인자(예: CREATE INDEX CONCURRENTLY DDL)는 허용. 동적 값은 Prisma.sql 태그로 parameterize할 것.
function checkNoUnsafeRawSql(files) {
  const violations = [];
  const methods = ['queryRawUnsafe', 'executeRawUnsafe'];
  for (const file of files) {
    for (const method of methods) {
      const token = `$${method}(`;
      let idx = file.content.indexOf(token);
      while (idx !== -1) {
        const parenIdx = idx + token.length - 1;
        const analysis = analyzeCallArg(file.content, parenIdx);
        if (analysis && (analysis.hasInterpolation || analysis.hasConcat)) {
          violations.push(
            `${file.path}: $${method} 에 변수 보간(\${})/문자열 결합(+) 금지 (SQL injection 위험). 동적 값은 Prisma.sql 태그로 parameterize할 것. 상수 문자열은 허용.`,
          );
        }
        idx = file.content.indexOf(token, idx + token.length);
      }
    }
  }
  return violations;
}

function checkNoCommittedEnv(trackedPaths) {
  const violations = [];
  for (const tracked of trackedPaths) {
    const base = tracked.split('/').pop();
    if (base === '.env' || (base.startsWith('.env.') && !base.endsWith('.example'))) {
      violations.push(`${tracked}: 실제 .env 커밋 금지 (.example만 허용).`);
    }
  }
  return violations;
}

function checkAutoFlagsDefaultOff(envExample, appConfigSource) {
  const violations = [];
  for (const flag of AUTO_FLAGS) {
    const match = new RegExp(`^${flag}=(.*)$`, 'm').exec(envExample);
    if (match) {
      const value = match[1].trim().toLowerCase();
      if (value === 'true' || value === '1') {
        violations.push(`.env.example의 ${flag}는 비어있거나 false여야 함 (자율 기능은 OFF로 출하).`);
      }
    }
    if (new RegExp(`['"]${flag}['"]\\s*\\)?\\s*[=?]{2,}?\\s*['"]true['"]`).test(appConfigSource)) {
      violations.push(`app.config의 ${flag}에 'true' 하드 기본값 금지.`);
    }
  }
  return violations;
}

// PrismaService 를 주입받는 repository 는 파일명에 구현 기술을 드러낸다 (CODE_RULES §4 「Prisma 구현체」).
// #295·#299 에서 맞춘 뒤 다시 2개가 어긋났다. consumer·signal-source 처럼 repository 가 아닌 파일은 대상이 아니다.
function checkPrismaRepositoryFileName(files) {
  const violations = [];
  for (const file of files) {
    const base = file.path.split('/').pop();
    const isRepository = base.endsWith('.repository.ts') && !base.endsWith('.prisma.repository.ts');
    if (isRepository && /\bPrismaService\b/.test(file.content)) {
      violations.push(`${file.path}: PrismaService 를 쓰는 repository 는 {domain}.prisma.repository.ts 로 짓는다.`);
    }
  }
  return violations;
}

// application·domain 은 infrastructure 를 import 하지 않는다 (CODE_RULES §1-7 의존 방향, #297).
// 허용 목록은 아직 정리하지 못한 파일과 그 파일이 지금 쓰는 import 경로다. 파일 단위로 허용하면 목록에 든 파일에
// 새 infrastructure 의존을 더해도 통과하므로 경로 단위로 잡는다. 고쳐서 사라진 경로가 남아 있어도 위반이라 목록은 줄기만 한다.
const LAYER_IMPORT_ALLOWLIST = {
  'src/agent/career-mate/application/answer-career-question.usecase.ts': [
    '../infrastructure/career-mate.formatter',
  ],
  'src/agent/career-mate/application/render-portfolio.usecase.ts': [
    '../infrastructure/career-mate.formatter',
  ],
  'src/agent/career-mate/application/render-resume.usecase.ts': [
    '../infrastructure/career-mate.formatter',
  ],
  'src/agent/code-reviewer/application/review-pull-request.usecase.ts': [
    '../infrastructure/repo-snapshot',
  ],
  'src/agent/humanize-research/application/run-humanize-research.usecase.ts': [
    '../infrastructure/canon-check.runner',
    '../infrastructure/collectors/arxiv-abstract.collector',
    '../infrastructure/collectors/blog-revision.collector',
    '../infrastructure/collectors/canon-log.collector',
    '../infrastructure/collectors/humanizer-signals.collector',
    '../infrastructure/collectors/review-candidate.collector',
    '../infrastructure/collectors/upstream-rule-diff.collector',
  ],
  'src/agent/job-application/application/answer-job-question.usecase.ts': [
    '../infrastructure/job-application.formatter',
  ],
  'src/agent/paper-recommend/application/generate-paper-recommendation.usecase.ts': [
    '../../../paper-trading/infrastructure/paper-trading.prisma.repository',
  ],
  'src/agent/stock/application/sync-holdings.usecase.ts': [
    '../infrastructure/stock-monitor.prisma.repository',
  ],
  'src/agent/vacation/application/answer-vacation-question.usecase.ts': [
    '../infrastructure/leave-usage.prisma.repository',
  ],
  'src/agent/vacation/application/calculate-balance.usecase.ts': [
    '../infrastructure/leave-usage.prisma.repository',
  ],
  'src/agent/vacation/application/cancel-leave.usecase.ts': [
    '../infrastructure/leave-usage.prisma.repository',
  ],
  'src/agent/vacation/application/list-usage.usecase.ts': [
    '../infrastructure/leave-usage.prisma.repository',
  ],
  'src/agent/vacation/application/register-leave.usecase.ts': [
    '../infrastructure/leave-usage.prisma.repository',
  ],
  'src/backtest/application/replay-backtest.usecase.ts': [
    '../infrastructure/backtest.prisma.repository',
    '../infrastructure/in-memory-paper-ledger',
  ],
  'src/backtest/application/robust-parameter-search.ts': [
    '../infrastructure/parameter-search.formatter',
  ],
  'src/docs-audit/application/run-docs-audit.usecase.ts': [
    '../infrastructure/codex-docs-judge.adapter',
    '../infrastructure/deterministic-docs.checker',
    '../infrastructure/docs-revision.applier',
    '../infrastructure/git-changed-files.provider',
  ],
  'src/episodic-memory/application/episodic-memory.service.ts': [
    '../infrastructure/episodic-memory.prisma.repository',
  ],
  'src/episodic-memory/application/knowledge-lint.service.ts': [
    '../infrastructure/knowledge-lint.prisma.repository',
  ],
  'src/job-feed/application/collect-job-postings.usecase.ts': [
    '../infrastructure/job-feed-permanent.error',
  ],
  'src/job-feed/application/fetch-posting-detail.usecase.ts': [
    '../infrastructure/http-constants',
  ],
  'src/local-sessions/application/local-session.service.ts': [
    '../infrastructure/claude-session.reader',
    '../infrastructure/codex-session.reader',
  ],
  'src/local-sessions/application/work-session-digest.service.ts': [
    '../infrastructure/work-session-transcript.reader',
  ],
  'src/paper-trading/application/apply-corporate-action.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/apply-exit-band.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/apply-intraday-stop.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/build-paper-report-image.usecase.ts': [
    '../infrastructure/paper-report.html',
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/evaluate-paper-account.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/fill-pending-orders.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/get-paper-trading-status.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/liquidate-delisted-positions.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/open-paper-account.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/record-paper-trade.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/paper-trading/application/score-recommendations.usecase.ts': [
    '../infrastructure/paper-trading.prisma.repository',
  ],
  'src/pr-review-loop/application/sweep-pr-reviews.usecase.ts': [
    '../../agent/code-reviewer/infrastructure/repo-snapshot',
  ],
  'src/router/application/conversation-lookup.service.ts': [
    '../../model-router/infrastructure/cli-process.util',
    '../infrastructure/local-repo-snapshot.service',
  ],
  'src/run-replay/application/replay-failed-run.usecase.ts': [
    '../../paper-trading/infrastructure/paper-trading.prisma.repository',
  ],
  'src/screener/application/backfill-investor-flow.usecase.ts': [
    '../../market-data/infrastructure/market-data.prisma.repository',
    '../../market-data/infrastructure/naver/naver-investor-flow.client',
  ],
  'src/screener/application/backfill-universe-prices.usecase.ts': [
    '../../market-data/infrastructure/market-data.prisma.repository',
  ],
  'src/screener/application/build-screening-scorecard.usecase.ts': [
    '../infrastructure/screening-history.prisma.repository',
  ],
  'src/screener/application/collect-benchmark-closes.usecase.ts': [
    '../../market-data/infrastructure/benchmark.prisma.repository',
  ],
  'src/screener/application/collect-investor-flow.usecase.ts': [
    '../../market-data/infrastructure/market-data.prisma.repository',
    '../../market-data/infrastructure/naver/naver-investor-flow.client',
  ],
  'src/screener/application/collect-universe-prices.usecase.ts': [
    '../../market-data/infrastructure/market-data.prisma.repository',
  ],
  'src/screener/application/score-screening-outcomes.usecase.ts': [
    '../infrastructure/screening-history.prisma.repository',
  ],
  'src/screener/application/screen-universe.usecase.ts': [
    '../../market-data/infrastructure/market-data.prisma.repository',
    '../infrastructure/screening-history.prisma.repository',
  ],
  'src/screener/application/sync-universe.usecase.ts': [
    '../../market-data/infrastructure/krx/krx-delisting.client',
    '../../market-data/infrastructure/krx/krx-listing.client',
    '../../market-data/infrastructure/market-data.prisma.repository',
  ],
  'src/study-brief-cron/application/expand-study-brief.usecase.ts': [
    '../../notion/infrastructure/markdown-to-blocks',
  ],
};

const INFRASTRUCTURE_IMPORT = /from\s+['"]((?:\.\.\/)+(?:[\w-]+\/)*infrastructure(?:\/[^'"]*)?)['"]/g;

function checkLayerImports(files, allowlist = LAYER_IMPORT_ALLOWLIST) {
  const violations = [];
  const seen = new Set();
  for (const file of files) {
    const isInnerLayer = /\/(application|domain)\//.test(file.path) && !file.path.endsWith('.spec.ts');
    if (!isInnerLayer) {
      continue;
    }
    seen.add(file.path);
    const allowed = new Set(allowlist[file.path] || []);
    const imported = new Set([...file.content.matchAll(INFRASTRUCTURE_IMPORT)].map((match) => match[1]));
    for (const specifier of imported) {
      if (!allowed.has(specifier)) {
        violations.push(`${file.path}: application·domain 은 infrastructure 를 import 하지 않는다 — domain/port 를 거친다 (CODE_RULES §1-7): ${specifier}`);
      }
    }
    for (const specifier of allowed) {
      if (!imported.has(specifier)) {
        violations.push(`${file.path}: 더 이상 import 하지 않는다 — LAYER_IMPORT_ALLOWLIST 에서 뺀다: ${specifier}`);
      }
    }
  }
  for (const listed of Object.keys(allowlist)) {
    if (!seen.has(listed)) {
      violations.push(`${listed}: 없는 파일이다 — LAYER_IMPORT_ALLOWLIST 에서 뺀다.`);
    }
  }
  return violations;
}

function readSrcFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.ts')) {
        files.push({ path: path.relative(root, full), content: fs.readFileSync(full, 'utf8') });
      }
    }
  };
  walk(path.join(root, 'src'));
  return files;
}

function runAllChecks(root) {
  const files = readSrcFiles(root);
  const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.trim().length > 0);
  const envExamplePath = path.join(root, '.env.example');
  const envExample = fs.existsSync(envExamplePath) ? fs.readFileSync(envExamplePath, 'utf8') : '';
  const appConfigPath = path.join(root, 'src/config/app.config.ts');
  const appConfig = fs.existsSync(appConfigPath) ? fs.readFileSync(appConfigPath, 'utf8') : '';
  return [
    ...checkNoTypeorm(files, pkgJson),
    ...checkNoUnsafeRawSql(files),
    ...checkNoCommittedEnv(tracked),
    ...checkAutoFlagsDefaultOff(envExample, appConfig),
    ...checkPrismaRepositoryFileName(files),
    ...checkLayerImports(files),
  ];
}

module.exports = {
  AUTO_FLAGS,
  checkNoTypeorm,
  checkNoUnsafeRawSql,
  checkNoCommittedEnv,
  checkAutoFlagsDefaultOff,
  checkPrismaRepositoryFileName,
  checkLayerImports,
  runAllChecks,
};

if (require.main === module) {
  const violations = runAllChecks(path.resolve(__dirname, '..'));
  if (violations.length > 0) {
    console.error('불변식 위반:');
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }
  console.log('불변식 게이트 통과.');
}
