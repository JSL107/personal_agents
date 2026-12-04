// 장부는 공고 번호로 중복을 막으므로 같은 번호는 원래 다시 안 나간다. 이 키가 막는 것은 회사가 같은 공고를
// 새 번호로 다시 올린 경우와, 같은 공고가 다른 출처(게임잡·잡코리아)에 함께 올라온 경우 — 회사 + 제목으로 판정한다.
// 회사 표기는 출처마다 법인 표기가 달라(「㈜스마일게이트」·「스마일게이트」) 법인 표기를 떼고 비교한다.
const CORPORATE_MARKS = /㈜|\(주\)|주식회사|\(유\)|유한회사/g;

export const exclusionKey = (company: string, title: string): string => {
  const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();
  return `${tidy(company.replace(CORPORATE_MARKS, ''))}\n${tidy(title)}`;
};

// 출처를 가로지른 같은 공고 판정 키. 잡코리아는 제목 앞에 회사 태그를 덧붙이고(「[스마일게이트] [신규 IP] 캐릭터 원화
// 담당」 ⇄ 게임잡 「[신규 IP] 캐릭터 원화 담당」) 괄호 꼬리(「(경력)」)와 띄어쓰기도 달라, 회사명이 든 대괄호와 경력·고용형태
// 괄호를 떼고 글자만 비교한다. 프로젝트 태그([AION2]·[Project TAL])는 남긴다 — 같은 회사의 다른 프로젝트 공고를 묶지 않게.
// 회사도 꼭 같이 본다 — 제목만 보면 「캐릭터 컨셉 아티스트 모집」 같은 흔한 제목이 다른 회사 공고와 묶인다(2026-12-04 실측).
const compact = (text: string): string => {
  const letters = text.replace(/[^가-힣a-zA-Z0-9]/g, '').toLowerCase();
  return letters;
};

export interface PostingIdentity {
  company: string;
  title: string;
}

// 괄호 꼬리 중 출처마다 붙였다 뗐다 하는 경력·고용형태 메모만 뗀다(「(경력)」·「(인턴)」·「(AI활용/계약직)」·「(5년 이상)」).
// 「(Project A)」 같은 프로젝트 구분은 남긴다 — 다 떼면 같은 회사의 다른 프로젝트 공고가 한 키로 묶여 계속 빠진다(#1094 리뷰).
const CONDITION_NOTE =
  /경력|신입|인턴|계약|정규|프리랜서|파견|무관|우대|\d+\s*년/;

export const crossSourceKey = ({ company, title }: PostingIdentity): string => {
  const companyCore = compact(company.replace(CORPORATE_MARKS, ''));
  // 매치 하나만 받는다 — 괄호 안 내용은 앞뒤 괄호 한 글자를 잘라 얻는다.
  const dropCompanyTag = (tag: string): string => {
    const content = tag.slice(1, -1);
    const isCompanyTag =
      companyCore !== '' && compact(content).includes(companyCore);
    if (isCompanyTag) {
      return '';
    }
    return tag;
  };
  const dropConditionNote = (note: string): string => {
    if (CONDITION_NOTE.test(note.slice(1, -1))) {
      return '';
    }
    return note;
  };
  const titleCore = title
    .replace(/\[[^\]]*\]/g, dropCompanyTag)
    .replace(/\([^)]*\)/g, dropConditionNote);
  const key = `${companyCore}\n${compact(titleCore)}`;
  return key;
};

// 본문 버튼 문구. Slack 버튼(art-job-feed.formatter.ts)과 대화 답변의 기능 안내(router passive-capability.ts)가
// 함께 쓴다 — 안내 문구를 따로 적어 두었더니 #804 에서 조작법이 바뀐 순간 안내가 틀어졌다.
// 조작법을 바꾸면 이 상수를 고치거나 지우게 되고, 그러면 안내 쪽도 같이 바뀌거나 빌드가 깨진다.
export const ART_JOB_EXCLUDE_LABEL = '관심 없음';
export const ART_JOB_RESTORE_LABEL = '제외됨 · 되돌리기';
// 「관심 있음」은 마감일이 있는 공고에만 달리고, 누르면 마감 전날 DM 으로 알린다(#808).
export const ART_JOB_INTEREST_LABEL = '관심 있음';
export const ART_JOB_UNINTEREST_LABEL = '관심 공고 · 되돌리기';
