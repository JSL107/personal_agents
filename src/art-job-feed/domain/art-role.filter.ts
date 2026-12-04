import { ArtJobSourceName } from './art-job-feed.type';
import { findMatchedTerms } from './art-job-keyword';

// 배경 직무는 범위 밖이지만, "캐릭터/배경 원화" 처럼 캐릭터를 같이 맡는 공고는 받는다.
const BACKGROUND_TERM = /배경/;
const CHARACTER_TERM = /캐릭터/;

export const isTargetArtRole = (
  title: string,
  keywords: { target: string[]; excluded: string[] },
): boolean => {
  if (
    findMatchedTerms(keywords.target, title).length === 0 ||
    findMatchedTerms(keywords.excluded, title).length > 0
  ) {
    return false;
  }
  if (BACKGROUND_TERM.test(title)) {
    return CHARACTER_TERM.test(title);
  }
  return true;
};

// 게임잡은 목록 자체가 원화 직무라 사용자가 고른 넓은 허용어(디자이너·그래픽·캐릭터)로 충분하다. 잡코리아는
// 「일러스트」 태그만 곁들인 인쇄·쇼핑몰 공고가, 그리팅은 회사의 개발·운영 공고가 섞여 와서(2026-12-04 실측)
// 허용어 대신 그림 직무명이 제목에 있어야 받는다. 제외어(사용자 목록)와 배경 규칙은 출처와 무관하게 같다.
// 「캐릭터」 단독은 "AI 캐릭터 채팅 운영" 같은 비직무 공고에 걸려 직무명으로 치지 않는다.
const ART_ROLE_TERMS = [
  '원화',
  '일러스트',
  '컨셉',
  '콘셉트',
  'concept',
  '아티스트',
  'artist',
  '작화',
  '선화',
  '채색',
  '삽화',
  '캐릭터 디자이너',
  '캐릭터디자이너',
  '캐릭터 디자인',
  '캐릭터디자인',
];
// 직무명이 있어도 그림 그리는 자리가 아닌 공고. 사용자 제외 목록과 별개로 넓은 출처에만 건다.
// 「아티스트」가 붙은 연출·기술 직무(테크니컬·레이아웃·프리비즈·룩뎁·레벨)와 인쇄소의 「일러스트 가능자」 공고가
// 2026-12-04 잡코리아 400건·그리팅 81건 실측에서 섞여 들어왔다.
const NON_ART_ROLE_TERMS = [
  '모션',
  '학원',
  '운영',
  '마케팅',
  'PD',
  'PM',
  '테크니컬',
  'technical',
  'TA',
  '레이아웃',
  'layout',
  '프리비즈',
  'previs',
  '룩뎁',
  'lookdev',
  '연출 아티스트',
  '레벨 아티스트',
  '데이터접수',
  '가능자',
];

export interface ArtRoleCandidate {
  source: ArtJobSourceName;
  title: string;
}

export interface ArtRoleKeywords {
  target: string[];
  excluded: string[];
}

export interface ArtListingFilterInput {
  listing: ArtRoleCandidate;
  keywords: ArtRoleKeywords;
}

export const isTargetArtListing = ({
  listing,
  keywords,
}: ArtListingFilterInput): boolean => {
  if (listing.source === ArtJobSourceName.GAMEJOB) {
    return isTargetArtRole(listing.title, keywords);
  }
  return (
    isTargetArtRole(listing.title, {
      target: ART_ROLE_TERMS,
      excluded: keywords.excluded,
    }) && findMatchedTerms(NON_ART_ROLE_TERMS, listing.title).length === 0
  );
};
