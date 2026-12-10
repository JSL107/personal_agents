// 대상 서버에 무리를 주지 않기 위한 요청 간 고정 지연 (CODE_RULES §12).
// 상세 요청을 몇 건씩 이어 보낼지는 수집 절차(application)가 정하므로 HTTP 구현 상수와 분리한다.
export const DETAIL_REQUEST_DELAY_MS = 500;
