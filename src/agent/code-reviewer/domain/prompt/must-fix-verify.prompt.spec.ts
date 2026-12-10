import { buildMustFixVerifyPrompt } from './must-fix-verify.prompt';

describe('buildMustFixVerifyPrompt', () => {
  const input = {
    prTitle: '제목',
    diff: 'diff',
    findings: [],
    snapshotRoot: '/snapshot',
  };

  it('빈 블록과 미지정은 기존 출력과 바이트 단위로 같다', () => {
    const expected =
      '[PR] 제목\n\n[repo snapshot]\nPR head 커밋 시점 레포 전체 사본(읽기 전용): /snapshot\n사본 밖 경로와 네트워크는 막혀 있다.\n\n[판정할 MUST_FIX 지적]\n\n\n[diff]\ndiff';
    expect(buildMustFixVerifyPrompt(input)).toBe(expected);
    expect(buildMustFixVerifyPrompt({ ...input, threatModelBlock: '' })).toBe(
      expected,
    );
  });

  it('블록이 있으면 기존 출력 끝에 그대로 붙인다', () => {
    const original = buildMustFixVerifyPrompt(input);
    expect(
      buildMustFixVerifyPrompt({ ...input, threatModelBlock: '\n\n보안 기준' }),
    ).toBe(`${original}\n\n보안 기준`);
  });
});
