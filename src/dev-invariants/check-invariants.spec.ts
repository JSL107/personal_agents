// eslint-disable-next-line @typescript-eslint/no-require-imports
const checks = require('../../scripts/check-invariants.cjs');

describe('check-invariants 순수 함수', () => {
  it('TypeORM import를 위반으로 잡는다', () => {
    const violations = checks.checkNoTypeorm(
      [
        {
          path: 'src/a.ts',
          content: ["import { Repo } from 'type", "orm';"].join(''),
        },
      ],
      { dependencies: {}, devDependencies: {} },
    );
    expect(violations.length).toBeGreaterThan(0);
  });

  it('package.json의 typeorm 의존성을 위반으로 잡는다', () => {
    const violations = checks.checkNoTypeorm([], {
      dependencies: { ['type' + 'orm']: '^0.3.0' },
      devDependencies: {},
    });
    expect(violations.length).toBeGreaterThan(0);
  });

  it('깨끗하면 빈 배열', () => {
    const violations = checks.checkNoTypeorm(
      [
        {
          path: 'src/a.ts',
          content: "import { PrismaClient } from '@prisma/client';",
        },
      ],
      { dependencies: { '@prisma/client': '^6' }, devDependencies: {} },
    );
    expect(violations).toEqual([]);
  });

  it('unsafe raw에 변수 보간(${})이 있으면 위반으로 잡는다', () => {
    const violations = checks.checkNoUnsafeRawSql([
      {
        path: 'src/x.ts',
        content: [
          'prisma.$query',
          'RawUnsafe(`SELECT * FROM t WHERE id = ${',
          'userId}`)',
        ].join(''),
      },
    ]);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('unsafe raw에 문자열 결합(+)이 있으면 위반으로 잡는다', () => {
    const violations = checks.checkNoUnsafeRawSql([
      {
        path: 'src/x.ts',
        content: ['prisma.$execute', "RawUnsafe('SELECT ' + userId)"].join(''),
      },
    ]);
    expect(violations.length).toBeGreaterThan(0);
  });

  it('unsafe raw의 상수 문자열 인자는 허용한다 (CONCURRENTLY DDL 등)', () => {
    const violations = checks.checkNoUnsafeRawSql([
      {
        path: 'src/x.ts',
        content: [
          'prisma.$execute',
          'RawUnsafe(`CREATE INDEX IF NOT EXISTS idx ON t USING gin (c)`)',
        ].join(''),
      },
    ]);
    expect(violations).toEqual([]);
  });

  it('추적된 .env(실파일)를 위반으로 잡고 .env.example은 허용', () => {
    expect(
      checks.checkNoCommittedEnv(['.env', 'src/a.ts']).length,
    ).toBeGreaterThan(0);
    expect(checks.checkNoCommittedEnv(['.env.example', 'src/a.ts'])).toEqual(
      [],
    );
  });

  it('자율 플래그가 example에서 true면 위반', () => {
    const violations = checks.checkAutoFlagsDefaultOff(
      'SESSION_DISPATCH_ENABLED=true\n',
      "config.get('SESSION_DISPATCH_ENABLED')",
    );
    expect(violations.length).toBeGreaterThan(0);
  });

  it('자율 플래그가 example에서 비어있으면 통과', () => {
    const violations = checks.checkAutoFlagsDefaultOff(
      'SESSION_DISPATCH_ENABLED=\n',
      '',
    );
    expect(violations).toEqual([]);
  });

  it('PrismaService 를 쓰는데 .prisma.repository.ts 가 아닌 repository 를 잡는다', () => {
    const content = 'constructor(private readonly prisma: PrismaService) {}';
    const violations = checks.checkPrismaRepositoryFileName([
      { path: 'src/a/infrastructure/prisma-a.repository.ts', content },
      { path: 'src/a/infrastructure/a.prisma.repository.ts', content },
      { path: 'src/a/infrastructure/a.consumer.ts', content },
      { path: 'src/a/infrastructure/b.repository.ts', content: 'redis' },
    ]);
    expect(violations).toEqual([
      'src/a/infrastructure/prisma-a.repository.ts: PrismaService 를 쓰는 repository 는 {domain}.prisma.repository.ts 로 짓는다.',
    ]);
  });

  it('application·domain 의 infrastructure import 를 깊이와 관계없이 잡고, 허용 목록과 spec·infrastructure 는 넘긴다', () => {
    const infra = (from: string): string => `import { X } from '${from}';`;
    const violations = checks.checkLayerImports(
      [
        {
          path: 'src/a/application/same.ts',
          content: infra('../infrastructure/x.adapter'),
        },
        {
          path: 'src/a/b/application/deep.ts',
          content: infra('../../../c/infrastructure/y.client'),
        },
        { path: 'src/a/domain/d.ts', content: infra('../infrastructure') },
        {
          path: 'src/a/application/listed.ts',
          content: infra('../infrastructure/x.adapter'),
        },
        {
          path: 'src/a/application/x.spec.ts',
          content: infra('../infrastructure/x.adapter'),
        },
        {
          path: 'src/a/infrastructure/z.ts',
          content: infra('../../b/infrastructure/y'),
        },
        {
          path: 'src/a/application/ok.ts',
          content: infra('../domain/infrastructure-like'),
        },
      ],
      { 'src/a/application/listed.ts': ['../infrastructure/x.adapter'] },
    );
    expect(violations.map((line: string) => line.split(':')[0])).toEqual([
      'src/a/application/same.ts',
      'src/a/b/application/deep.ts',
      'src/a/domain/d.ts',
    ]);
  });

  it('허용 목록 파일이라도 목록에 없는 infrastructure import 를 새로 더하면 잡는다', () => {
    const violations = checks.checkLayerImports(
      [
        {
          path: 'src/a/application/listed.ts',
          content: [
            "import { X } from '../infrastructure/x.adapter';",
            "import { Y } from '../../b/infrastructure/y.client';",
          ].join('\n'),
        },
      ],
      { 'src/a/application/listed.ts': ['../infrastructure/x.adapter'] },
    );
    expect(violations).toEqual([
      'src/a/application/listed.ts: application·domain 은 infrastructure 를 import 하지 않는다 — domain/port 를 거친다 (CODE_RULES §1-7): ../../b/infrastructure/y.client',
    ]);
  });

  it('고쳐서 사라진 import 나 파일이 허용 목록에 남아 있으면 잡는다', () => {
    const violations = checks.checkLayerImports(
      [
        {
          path: 'src/a/application/fixed.ts',
          content: "import { X } from '../domain/x';",
        },
      ],
      {
        'src/a/application/fixed.ts': ['../infrastructure/x.adapter'],
        'src/a/application/gone.ts': ['../infrastructure/y'],
      },
    );
    expect(violations).toEqual([
      'src/a/application/fixed.ts: 더 이상 import 하지 않는다 — LAYER_IMPORT_ALLOWLIST 에서 뺀다: ../infrastructure/x.adapter',
      'src/a/application/gone.ts: 없는 파일이다 — LAYER_IMPORT_ALLOWLIST 에서 뺀다.',
    ]);
  });
});
