// eslint-disable-next-line @typescript-eslint/no-require-imports
const style = require('../../scripts/check-style-diff.cjs');

interface LintInput {
  source: string;
  file?: string;
}

const lintRules = async ({
  source,
  file = 'src/a.ts',
}: LintInput): Promise<string[]> => {
  const violations = await style.lintSource({
    linter: style.createLinter(process.cwd()),
    root: process.cwd(),
    file,
    source,
    lines: null,
  });
  return violations.map(
    (violation: { rule: { id: string } }) => violation.rule.id,
  );
};

describe('check-style-diff', () => {
  it('git diff -U0 에서 추가된 줄 번호만 모은다', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3,0 +4,2 @@',
      '+x',
      '+y',
      '@@ -9 +11 @@',
      '+z',
      '@@ -20,2 +22,0 @@',
    ].join('\n');

    const added = style.parseAddedLines(diff);

    expect([...added.get('src/a.ts')]).toEqual([4, 5, 11]);
  });

  it('본문의 추가 줄 `++ x` 는 `+++ x` 로 찍혀도 파일 헤더로 읽지 않는다', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,0 +2 @@',
      '+++ value;',
      '@@ -5,0 +7 @@',
      '+let x = 1;',
    ].join('\n');

    const added = style.parseAddedLines(diff);

    expect([...added.get('src/a.ts')]).toEqual([2, 7]);
  });

  it.each([
    ['positional-args', 'const f = (a: number, b: number): number => a + b;'],
    ['literal-union', "type Status = 'OPEN' | 'CLOSED';"],
    ['as-const-object', "const OPTIONS = { type: 'exponential' } as const;"],
    [
      'intersection-type',
      'interface A { a: number } type B = A & { b: number };',
    ],
    ['nested-record', 'const m: Record<string, Record<string, number>> = {};'],
    ['function-type-alias', 'type Respond = (text: string) => void;'],
    ['inline-return-type', 'const f = (): { a: number } => ({ a: 1 });'],
    [
      'return-object-ternary',
      'const f = ({ ok }: { ok: boolean }) => { return { s: ok ? 1 : 2 }; };',
    ],
    ['let', 'let count = 0;'],
    ['type-assertion-escape', 'const blocks = build() as never;'],
    ['type-assertion-escape', 'const blocks = build() as any;'],
    ['return-expression', 'const f = () => { return ok ? load() : null; };'],
    [
      'return-expression',
      'const f = () => { return ok ? `${a}-${b}` : null; };',
    ],
    [
      'return-expression',
      'const f = () => { return ok ? null : list.map(String); };',
    ],
    ['return-expression', 'const f = ({ a, b }: Pair) => { return a / b; };'],
    [
      'return-expression',
      'const f = (failed: string[]) => { return { pass: failed.length === 0 }; };',
    ],
    [
      'return-expression',
      'const f = () => { return run({ band: ok ? null : 1 }); };',
    ],
    // 실례: e5f42f1aa art-job-exclusion.ts:31 — replace 콜백 안 값 참조 삼항(#1094 owner 지적).
    [
      'return-expression',
      "const k = t.replace(/x/g, (tag: string) => { return isCompanyTag ? '' : tag; });",
    ],
    // 실례: 0d790153b pickle-request.ts:22 — return 안 논리식(#1097 owner 지적). 2항도 잡는다.
    [
      'return-expression',
      "const f = () => { return (id !== undefined && id !== '' && text.startsWith(id)); };",
    ],
    ['return-expression', 'const f = () => { return Boolean(a) && a === b; };'],
    [
      'return-expression',
      'const f = () => { return trimmed ? trimmed : null; };',
    ],
  ])('%s 를 오류로 잡는다', async (rule, source) => {
    const ids = await lintRules({ source });

    expect(ids).toContain(rule);
  });

  it.each([
    [
      'return-transform',
      "const f = (lines: string[]) => { return lines.join('\\n'); };",
    ],
    [
      'return-transform',
      'const f = (turns: Turn[]) => { return turns.some((turn) => turn.ok); };',
    ],
    [
      'return-transform',
      'const f = (s: State) => { return { content: s.content.replace(a, b) }; };',
    ],
    [
      'return-transform',
      'const r = plans.map((plan) => { return { a: list.find((x) => x.ok) }; });',
    ],
    ['type-assertion', 'const counts = {} as Record<Kind, number>;'],
    [
      'arrow-body-ternary',
      "const label = (value: number | null) => value === null ? '-' : String(value);",
    ],
  ])('%s 를 경고로 잡는다', async (rule, source) => {
    const ids = await lintRules({ source });

    expect(ids).toContain(rule);
  });

  it('협력자 위임·이름 붙인 함수 넘기기·as const 는 잡지 않고, as unknown as 는 한 번만 센다', async () => {
    const source = [
      'const a = () => { return repository.find({ id: 1 }); };',
      'const b = (rows: Row[]) => { return rows.map(toRecord); };',
      "const KINDS = ['a', 'b'] as const;",
      'const c = value as unknown as Port;',
      "const d = () => { return { onSelect: () => items.join(',') }; };",
    ].join('\n');

    const ids = await lintRules({ source });

    expect(ids).toEqual(['type-assertion']);
  });

  // 실례: 42fd4d7aa ai-tool-weekly.formatter.ts:376~378 — return 하나에 3건이 나왔다.
  it('여러 줄 return 하나의 return-transform 은 1건으로 묶고, 다른 return 은 따로 센다', async () => {
    const source = [
      'const f = (items: Items, counted: string[]) => {',
      '  return {',
      '    dormant: counted.filter((name) => dormant.has(name)),',
      '    resting: counted.filter((name) => !dormant.has(name)),',
      '    hookDriven: items.unused.filter((name) => hooked.has(name)),',
      '  };',
      '};',
      "const g = (parts: string[]) => { return parts.join('\\n'); };",
    ].join('\n');

    const violations = await style.lintSource({
      linter: style.createLinter(process.cwd()),
      root: process.cwd(),
      file: 'src/a.ts',
      source,
      lines: null,
    });
    const lines = violations
      .filter(
        (violation: { rule: { id: string } }) =>
          violation.rule.id === 'return-transform',
      )
      .map((violation: { line: number }) => violation.line);

    expect(lines).toEqual([3, 8]);
  });

  it('reduce 누산 계산과 ?? 기본값은 return-expression 으로 잡지 않는다 (CODE_RULES §1-1 예외)', async () => {
    const source = [
      'const n = rows.reduce((count, row) => { return count + 1; }, 0);',
      'const f = () => { return found ?? null; };',
    ].join('\n');

    expect(await lintRules({ source })).not.toContain('return-expression');
  });

  // 실례: #1109 이대리 리뷰 — 예외가 누산 아닌 산술과 `??` 갈래 안 조건 결합까지 통과시켰다.
  it.each([
    'const n = rows.reduce((total, row) => { return row.price * row.qty; }, 0);',
    'const f = () => { return (ok && ready) ?? fallback; };',
    'const f = () => { return found ?? (ok ? x : y); };',
    'const f = () => { return a ?? b ?? (ok || ready); };',
  ])('예외 안에 숨은 계산·분기를 잡는다: %s', async (source) => {
    expect(await lintRules({ source })).toContain('return-expression');
  });

  // 실례: #1102 evening-retro-publish.autopilot-task.ts:656, #409 stock-monitor.formatter.ts:276.
  it('삼항 안의 삼항은 갈래에 직접 있든 템플릿 갈래 안에 있든 잡는다 (CODE_RULES §1-1)', async () => {
    expect(
      await lintRules({ source: "const a = x ? 'p' : y ? 'q' : 'r';" }),
    ).toContain('nested-ternary');
    expect(
      await lintRules({
        source: "const a = w ? `n${w.l ? ` (${w.l})` : ''}` : null;",
      }),
    ).toContain('nested-ternary');
  });

  it('갈래 안 콜백 본문의 삼항과 이어지지 않은 두 삼항은 중첩으로 보지 않는다', async () => {
    const source = [
      "const a = x ? `${xs.map((v) => (v ? 'y' : 'n'))}` : '';",
      "const b = x ? 'p' : 'q';",
      "const c = `${y ? 'p' : 'q'}`;",
    ].join('\n');

    expect(await lintRules({ source })).not.toContain('nested-ternary');
  });

  it('콜백·생성자·프레임워크 메서드의 위치 인자와 instanceof 삼항은 잡지 않는다', async () => {
    const source = [
      'const sorted = [2, 1].sort((a, b) => a - b);',
      'class C { constructor(a: number, b: number) {} catch(exception: Error, host: unknown) {} }',
      'const message = (error: unknown) => (error instanceof Error ? error.message : String(error));',
    ].join('\n');

    const ids = await lintRules({ source });

    expect(ids).toEqual([]);
  });

  it('*.type.ts 의 객체 타입 선언은 경고하지 않는다', async () => {
    const source = 'export type Options = { repository: string };';

    expect(await lintRules({ source, file: 'src/a.ts' })).toContain(
      'type-alias-object',
    );
    expect(await lintRules({ source, file: 'src/a.type.ts' })).toEqual([]);
  });

  it('eslint-disable 주석으로 의도한 예외를 남길 수 있다', async () => {
    const source = [
      '// eslint-disable-next-line no-restricted-syntax -- 테스트',
      'let count = 0;',
    ].join('\n');

    expect(await lintRules({ source })).toEqual([]);
  });

  it('as never 는 type-assertion-escape 한 건으로만 센다', async () => {
    expect(await lintRules({ source: 'const a = b as never;' })).toEqual([
      'type-assertion-escape',
    ]);
  });

  it('블록 본문 화살표와 삼항이 아닌 짧은 본문은 arrow-body-ternary 로 잡지 않는다', async () => {
    const source = [
      'const a = (x: number) => x * 2;',
      'const b = (x: number) => { const y = x; return y; };',
      'const c = rows.filter((row) => row.ok && row.visible);',
    ].join('\n');

    expect(await lintRules({ source })).not.toContain('arrow-body-ternary');
  });
});
