import { parseReviewDryCli } from './review-dry-cli.parser';

describe('parseReviewDryCli', () => {
  it('PR 참조와 지정한 옵션만 읽는다', () => {
    expect(
      parseReviewDryCli([
        'o/r#1',
        '--diff-file',
        'p.diff',
        '--threat-model-file',
        'none',
        '--repo-read',
      ]),
    ).toEqual({
      prRef: 'o/r#1',
      diffFile: 'p.diff',
      threatModelFile: 'none',
      repoRead: true,
    });
  });

  it('옵션이 없으면 선택 키 없이 기본값을 돌려준다', () => {
    expect(parseReviewDryCli(['o/r#1'])).toEqual({
      prRef: 'o/r#1',
      repoRead: false,
    });
  });

  it('PR 참조가 없거나 옵션으로 시작하면 사용법 오류를 낸다', () => {
    expect(() => parseReviewDryCli([])).toThrow('사용법');
    expect(() => parseReviewDryCli(['--diff-file', 'p.diff'])).toThrow(
      '사용법',
    );
  });

  it.each(['--out', '--diff-file', '--threat-model-file'])(
    '%s 뒤에 값이 없거나 다음 옵션이 오면 옵션 이름을 포함한 오류를 낸다',
    (option) => {
      expect(() => parseReviewDryCli(['o/r#1', option])).toThrow(option);
      expect(() => parseReviewDryCli(['o/r#1', option, '--repo-read'])).toThrow(
        option,
      );
    },
  );

  it('알 수 없는 옵션을 거부한다', () => {
    expect(() => parseReviewDryCli(['o/r#1', '--unknown'])).toThrow(
      '--unknown',
    );
  });
});
