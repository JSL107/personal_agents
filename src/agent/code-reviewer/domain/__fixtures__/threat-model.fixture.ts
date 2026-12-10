export const S1_INVARIANT_LINE = '- I1 첫 표면의 불변식';
export const S2_INVARIANT_LINE = '- I2 두 번째 표면의 불변식';
export const FIXTURE = `# Threat model
<!-- threat-model-format: 1 -->

## System
시스템
## Principals
주체
## Assets
자산
## Wanted
원하는 것
## Not wanted
원하지 않는 것
## Validation
검증
## Surfaces
### S1: 첫 표면
- paths: \`src/a/**\`, \`src/b/*.ts\`
${S1_INVARIANT_LINE}
### S2 두 번째 표면
${S2_INVARIANT_LINE}
## Global invariants
- G1 전역 불변식
`;

export const buildFixtureWithSurfaces = (count: number): string => {
  const surfaces = Array.from(
    { length: count },
    (_, index) =>
      `### S${index + 1} 표면 ${'긴 제목'.repeat(15)}\n- paths: \`surface/${index}/**\`\n- I${index + 1} 불변식`,
  ).join('\n');
  const fixture = FIXTURE.replace(
    '### S1: 첫 표면\n- paths: `src/a/**`, `src/b/*.ts`\n' +
      S1_INVARIANT_LINE +
      '\n### S2 두 번째 표면\n' +
      S2_INVARIANT_LINE,
    surfaces,
  );
  return fixture;
};
