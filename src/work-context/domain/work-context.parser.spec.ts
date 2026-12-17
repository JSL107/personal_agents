import { parseWorkContextDocument } from './work-context.parser';

describe('저장된 업무 노트 검증', () => {
  it('허용하지 않은 범위의 규칙을 승인된 기준처럼 읽지 않는다', () => {
    expect(() =>
      parseWorkContextDocument({
        entries: [],
        rules: [
          {
            scope: 'ALL_ORGANIZATIONS',
            scopeKey: null,
            signal: 'ALWAYS',
            effect: 'MINE',
            exceptions: [],
            expiresAt: null,
          },
        ],
      }),
    ).toThrow();
  });
});
