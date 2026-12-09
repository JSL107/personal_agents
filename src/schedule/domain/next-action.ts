import { AuthorTurnReason } from '../../github/domain/author-pr-signals.type';

// PR 상태 단어("승인됨"·"드래프트")만 보여 주면 무엇을 하라는 건지 읽는 사람이 번역해야 했다
// (2026-12-08 피드백). 상태 대신 다음 행동을 적는다.
export const NEXT_ACTION: Record<AuthorTurnReason, string> = {
  승인됨: '머지만 하면 끝',
  '브랜치 갱신 필요': '브랜치 갱신 후 머지',
  드래프트: '리뷰 요청 보내기',
  '수정 요청 받음': '리뷰 반영하기',
  '충돌 있음': '충돌 풀기',
  'CI 실패': 'CI 고치기',
  '리뷰 대기': '리뷰 답 기다리기',
};
// PR 이 없거나 상태를 못 읽은 진행 중 일.
export const CONTINUE_ACTION = '이어서 진행';
// 남 차례인 일. 아침은 누구를 기다리는지까지 따로 적는다.
export const WAIT_ACTION = '답 기다림';

export const nextActionOf = (reason: AuthorTurnReason | null): string =>
  reason ? NEXT_ACTION[reason] : CONTINUE_ACTION;

// 끝내기 쉬운 순. 목록에 없는 사유(상태 모름)는 맨 뒤다.
const EASE_ORDER: AuthorTurnReason[] = [
  '승인됨',
  '브랜치 갱신 필요',
  '드래프트',
  '수정 요청 받음',
  '충돌 있음',
  'CI 실패',
];

export const easeRank = (reason: AuthorTurnReason | null): number => {
  if (reason === null || !EASE_ORDER.includes(reason)) {
    return EASE_ORDER.length;
  }
  return EASE_ORDER.indexOf(reason);
};
