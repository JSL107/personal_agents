import {
  FIXTURE,
  S1_INVARIANT_LINE,
  S2_INVARIANT_LINE,
} from './__fixtures__/threat-model.fixture';
import {
  collectChangedPaths,
  findThreatModelPath,
  globToRegExp,
  parseThreatModel,
} from './threat-model';

describe('findThreatModelPath', () => {
  it('후보 순서상 먼저 오는 경로를 고른다', () => {
    expect(
      findThreatModelPath(new Set(['docs/threat-model.md', 'THREAT_MODEL.md'])),
    ).toBe('THREAT_MODEL.md');
  });
  it('후보가 없으면 undefined 를 반환한다', () => {
    expect(findThreatModelPath(new Set(['README.md']))).toBeUndefined();
  });
});
describe('globToRegExp', () => {
  it('** 는 깊이와 무관하게 맞는다', () => {
    expect(
      globToRegExp('src/webhook/**').test('src/webhook/interface/a.ts'),
    ).toBe(true);
  });
  it('* 는 한 마디 안에서만 맞는다', () => {
    const pattern = globToRegExp('src/server/routes/*.ts');
    expect(pattern.test('src/server/routes/a.ts')).toBe(true);
    expect(pattern.test('src/server/routes/x/a.ts')).toBe(false);
  });
  it('점 같은 정규식 문자는 리터럴이다', () => {
    expect(globToRegExp('docker-compose.yml').test('docker-composeXyml')).toBe(
      false,
    );
  });
});
describe('collectChangedPaths', () => {
  it('diff 헤더와 rename 의 옛 경로를 중복 없이 더한다', () => {
    const diff =
      'diff --git a/src/old/a.ts b/src/new/a.ts\nsimilarity index 90%\nrename from src/old/a.ts\nrename to src/new/a.ts\n';
    expect(
      collectChangedPaths({ changedFiles: ['src/new/a.ts'], diff }).sort(),
    ).toEqual(['src/new/a.ts', 'src/old/a.ts']);
  });
});
describe('parseThreatModel', () => {
  it('표면별 제목과 전체 본문 및 모든 glob 을 뽑는다', () => {
    const parsed = parseThreatModel(FIXTURE);
    expect(parsed?.surfaces).toEqual([
      {
        id: 'S1',
        heading: 'S1: 첫 표면',
        body: `### S1: 첫 표면\n- paths: \`src/a/**\`, \`src/b/*.ts\`\n${S1_INVARIANT_LINE}`,
        globs: ['src/a/**', 'src/b/*.ts'],
      },
      {
        id: 'S2',
        heading: 'S2 두 번째 표면',
        body: `### S2 두 번째 표면\n${S2_INVARIANT_LINE}`,
        globs: [],
      },
    ]);
  });
  it('항상 싣는 절은 원래 순서와 관계없이 정해진 순서로 헤딩까지 잇는다', () => {
    const markdown =
      '<!-- threat-model-format: 1 -->\n## Global invariants\n- G1 x\n## Assets\n자산\n## System\n시스템\n## Surfaces\n';
    expect(parseThreatModel(markdown)?.alwaysSections).toBe(
      '## System\n시스템\n\n## Assets\n자산\n\n## Global invariants\n- G1 x',
    );
  });
  it('CRLF 파일도 LF 와 같은 결과다', () => {
    expect(parseThreatModel(FIXTURE.replace(/\n/g, '\r\n'))).toEqual(
      parseThreatModel(FIXTURE),
    );
  });
  it('형식 표시가 없거나 버전이 다르거나 Surfaces 가 없으면 null 이다', () => {
    expect(
      parseThreatModel(FIXTURE.replace('<!-- threat-model-format: 1 -->', '')),
    ).toBeNull();
    expect(
      parseThreatModel(FIXTURE.replace('format: 1', 'format: 2')),
    ).toBeNull();
    expect(
      parseThreatModel(FIXTURE.replace('## Surfaces', '## Other')),
    ).toBeNull();
  });
  it('번호 없는 제목에는 등장 순번을 쓰고 대소문자 무관 paths 를 읽는다', () => {
    const markdown =
      '<!-- threat-model-format: 1 -->\n## Surfaces\n### 이름\n  - PATHS: `x/*`\n### S12. 이름\n- paths: `y/**`';
    expect(
      parseThreatModel(markdown)?.surfaces.map(({ id, globs }) => ({
        id,
        globs,
      })),
    ).toEqual([
      { id: 'S1', globs: ['x/*'] },
      { id: 'S12', globs: ['y/**'] },
    ]);
  });
});
