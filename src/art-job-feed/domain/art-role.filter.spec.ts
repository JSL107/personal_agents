import { ArtJobSourceName } from './art-job-feed.type';
import { ART_JOB_KEYWORD_SEED } from './art-job-keyword';
import { isTargetArtListing, isTargetArtRole } from './art-role.filter';

// 제목은 전부 2026-10-13 게임잡 원화 직종 실측.
describe('isTargetArtRole', () => {
  it.each([
    '[카오스 제로 나이트메어] 캐릭터 원화',
    '[LOST ARK Mobile] 캐릭터컨셉(원화) 담당',
    '[외주/프리랜서] 캐릭터 의상 원화 디자이너 모집 - 서브컬쳐 애니메 그림체',
    '[프로젝트 A] 캐릭터 원화, 일러스트 제작',
    // 넓힌 범위 — 캐주얼 / 아티스트 / 2D 게임 그래픽 / 디자이너 / 일러스트 / 픽셀
    'RPG 게임 그래픽 디자이너 님을 모십니다.(전면 재택 근무)',
    '[빌리언플레이] 2D 캐주얼 게임 그래픽 디자이너 모집',
    '[협동탈출프로젝트] 2D 게임 그래픽 디자이너',
    '[메이플스타/MSW] 게임 아티스트',
    '[이터널 리턴] 일러스트 외주 작가 모집',
    '[프로젝트 BB] 픽셀아티스트',
    '2D 아트 디자이너',
    '캐릭터/배경 원화가 모집',
    '캐릭터 디자인',
  ])('includes %s', (title) => {
    expect(isTargetArtRole(title, ART_JOB_KEYWORD_SEED)).toBe(true);
  });

  it.each([
    '[마비노기 모바일] 3D 캐릭터 모델러 모집',
    '[Project EA] 리드 애니메이터',
    '[LOST ARK Mobile] 배경원화(컨셉) 담당',
    '[넷마블네오] 블룸워커 캐릭터모델링 담당 모집',
    '[Bluehole Studio] 시니어 VFX 아티스트 - TERA2',
    '[NC-퍼스트스파크게임즈][TL] 3D 캐릭터 아티스트 모집',
    '[모카트리] 모바일 UI/UX 디자이너를 모십니다.',
    '[PUBG STUDIOS] Mobile Game GUI 디자이너 / 그래픽 디자이너 - Project UROPA (계약직)',
    'SBS아카데미 게임학원 수원 교육부 원화 강사채용',
    '[강남지점] 아트웍, 인스타툰 주말 강사 모집',
    '[프로젝트 BB] 배경 컨셉 아티스트',
    // 캐릭터 공고라도 제외어는 적용한다(리뷰 지적).
    '3D 캐릭터 원화/모델링',
    '캐릭터 UI 컨셉',
    '캐릭터 애니메이션 원화',
    '캐릭터 기획자',
    'Game GUI 디자이너',
  ])('excludes %s', (title) => {
    expect(isTargetArtRole(title, ART_JOB_KEYWORD_SEED)).toBe(false);
  });
});

// 제목은 2026-12-04 잡코리아(캐릭터디자이너·일러스트레이터 직무)·그리팅(콩스튜디오·블래스트·레진) 실측.
describe('isTargetArtListing — 잡코리아·그리팅', () => {
  it.each([
    '웹툰 그림 작가 /선화 작가님 구합니다.',
    '컨셉아트/작화 담당자 채용',
    '[Project octopus] 캐릭터 원화가 모집 (경력 3년 이상)',
    '의상 원화가/일러스트레이터 채용',
    'AI 캐릭터 채팅 일러스트레이터 (5년 이상)',
    '[사운드컨텐츠] 캐릭터 디자인 및 상품 디자이너 경력 모집',
  ])('includes %s', (title) => {
    expect(
      isTargetArtListing({
        listing: { source: ArtJobSourceName.JOBKOREA, title },
        keywords: ART_JOB_KEYWORD_SEED,
      }),
    ).toBe(true);
  });

  it.each([
    '무신사 그라픽 의류쇼핑몰 웹디자이너 정규직 채용합니다',
    '송파 애니윈 만화학원에서 보조강사를 모집합니다.',
    'AI 캐릭터 채팅 플랫폼 운영 리더 (7년 이상)',
    'AI 캐릭터 채팅 모션 아티스트 (5년 이상)',
    '[Art Division] Art PM 모집 (경력직 우대)',
    '[Art Division] 3D 캐릭터 모델링 담당자 모집 (경력직 우대)',
    '[정규직 전환] 2D 시리즈 애니메이션(영유아) 배경 아티스트 (컨펌 가능자)',
  ])('excludes %s', (title) => {
    expect(
      isTargetArtListing({
        listing: { source: ArtJobSourceName.GREETING, title },
        keywords: ART_JOB_KEYWORD_SEED,
      }),
    ).toBe(false);
  });

  it('게임잡은 예전 기준(넓은 허용어) 그대로다', () => {
    const title = 'RPG 게임 그래픽 디자이너 님을 모십니다.(전면 재택 근무)';
    expect(
      isTargetArtListing({
        listing: { source: ArtJobSourceName.GAMEJOB, title },
        keywords: ART_JOB_KEYWORD_SEED,
      }),
    ).toBe(true);
    expect(
      isTargetArtListing({
        listing: { source: ArtJobSourceName.JOBKOREA, title },
        keywords: ART_JOB_KEYWORD_SEED,
      }),
    ).toBe(false);
  });
});
