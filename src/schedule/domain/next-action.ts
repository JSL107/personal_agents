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
  // 남 차례 사유라 아침은 이 문구 대신 「답 기다림 (리뷰어 미지정)」으로 적는다.
  '리뷰어 미지정': '리뷰 답 기다리기',
  // 개인 레포는 리뷰어 없이 내가 머지한다(2026-12-10 결정).
  '머지 대기': '머지하기',
};
// PR 이 없거나 상태를 못 읽은 진행 중 일. 「이어서 진행」은 지시처럼 읽혀 판정 못 함이 내 일로 보였다
// (2026-12-10 피드백) — 모른다는 사실을 그대로 적는다.
export const CONTINUE_ACTION = '상태 확인 필요';
// 남 차례인 일. 아침은 누구를 기다리는지까지 따로 적는다.
export const WAIT_ACTION = '답 기다림';

export const nextActionOf = (reason: AuthorTurnReason | null): string =>
  reason ? NEXT_ACTION[reason] : CONTINUE_ACTION;

// 끝내기 쉬운 순. 목록에 없는 사유(상태 모름)는 맨 뒤다.
const EASE_ORDER: AuthorTurnReason[] = [
  '승인됨',
  '머지 대기',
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
