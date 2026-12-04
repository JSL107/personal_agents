import { crossSourceKey, exclusionKey } from './art-job-exclusion';

describe('exclusionKey', () => {
  it('출처마다 다른 법인 표기와 공백 차이를 같은 공고로 본다', () => {
    const key = exclusionKey('스마일게이트', '[신규 IP] 캐릭터 원화 담당');
    expect(exclusionKey('㈜스마일게이트', '[신규 IP]  캐릭터 원화 담당')).toBe(
      key,
    );
    expect(exclusionKey('(주)스마일게이트', '[신규 IP] 캐릭터 원화 담당')).toBe(
      key,
    );
    expect(
      exclusionKey('스마일게이트 주식회사', '[신규 IP] 캐릭터 원화 담당'),
    ).toBe(key);
  });

  it('제목이 다르면 다른 공고다', () => {
    expect(exclusionKey('회사', '캐릭터 원화')).not.toBe(
      exclusionKey('회사', '배경 원화'),
    );
  });
});

// 짝은 전부 2026-12-04 게임잡 ⇄ 잡코리아 같은 공고 실측.
describe('crossSourceKey', () => {
  it.each([
    [
      ['주식회사스마일게이트', '[스마일게이트] [신규 IP] 캐릭터 원화 담당'],
      ['주식회사 스마일게이트', '[신규 IP] 캐릭터 원화 담당'],
    ],
    [
      [
        '㈜매드엔진',
        '[NX 스튜디오] [Project TAL] 캐릭터 컨셉 아티스트 모집 (경력)',
      ],
      ['㈜매드엔진', '[NX 스튜디오] [Project TAL] 캐릭터 컨셉 아티스트 모집'],
    ],
    [
      ['㈜넥슨', '[AI본부] 캐주얼 스타일 캐릭터 원화 어시스턴트 (인턴)'],
      ['넥슨', '[AI본부] 캐주얼 스타일 캐릭터 원화 어시스턴트 (인턴)'],
    ],
  ])('같은 공고로 본다 %#', ([companyA, titleA], [companyB, titleB]) => {
    expect(crossSourceKey({ company: companyA, title: titleA })).toBe(
      crossSourceKey({ company: companyB, title: titleB }),
    );
  });

  it('소괄호의 프로젝트 구분은 남기고 경력·고용형태 메모만 뗀다', () => {
    expect(
      crossSourceKey({ company: 'NC', title: '캐릭터 원화 (Project A)' }),
    ).not.toBe(
      crossSourceKey({ company: 'NC', title: '캐릭터 원화 (Project B)' }),
    );
    expect(
      crossSourceKey({
        company: '㈜컴투스',
        title: '카드 일러스트 원화 (AI활용/계약직)',
      }),
    ).toBe(crossSourceKey({ company: '컴투스', title: '카드 일러스트 원화' }));
  });

  it('같은 회사라도 프로젝트 태그가 다르면 다른 공고다', () => {
    expect(
      crossSourceKey({
        company: 'NC',
        title: '[AION2] 캐릭터 컨셉 아티스트 모집',
      }),
    ).not.toBe(
      crossSourceKey({
        company: 'NC',
        title: '[Project JSY] 캐릭터 컨셉 아티스트 모집',
      }),
    );
  });

  it('제목이 같아도 회사가 다르면 다른 공고다', () => {
    expect(
      crossSourceKey({ company: 'NC', title: '캐릭터 컨셉 아티스트 모집' }),
    ).not.toBe(
      crossSourceKey({
        company: '㈜세븐티세븐스트리트게임즈',
        title: '캐릭터 컨셉 아티스트 모집',
      }),
    );
  });
});
