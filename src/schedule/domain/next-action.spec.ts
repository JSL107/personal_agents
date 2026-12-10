import { easeRank, nextActionOf } from './next-action';

describe('next-action', () => {
  it('개인 레포 머지 대기는 「머지하기」, 판정 못 함은 「상태 확인 필요」로 적는다', () => {
    expect(nextActionOf('머지 대기')).toBe('머지하기');
    expect(nextActionOf(null)).toBe('상태 확인 필요');
  });

  it('머지 대기는 승인됨 바로 다음, 브랜치 갱신보다 앞에 선다', () => {
    expect(easeRank('승인됨')).toBeLessThan(easeRank('머지 대기'));
    expect(easeRank('머지 대기')).toBeLessThan(easeRank('브랜치 갱신 필요'));
    expect(easeRank('머지 대기')).toBe(easeRank('승인됨') + 1);
  });
});
