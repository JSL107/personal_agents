import { RunVerdictFacet } from '../../agent-run/domain/run-verdict';
import { PreviewKind } from '../../preview-gate/domain/preview-action.type';

export const AUTOPILOT_TASKS = Symbol('AUTOPILOT_TASKS');

export interface AutopilotTaskContext {
  ownerSlackUserId: string;
  firedAtKst: string; // 회차의 예정 시각 기준 KST 날짜. 늦게 회수된 회차는 실행일과 다르다.
  scheduledAt?: number; // 회차의 예정 시각(epoch ms). 예정 시각 없이 부른 실행이면 비어 있다.
}

// T1_PREVIEW task 가 orchestrator 에 올리는 preview 생성 요청. orchestrator 가 CreatePreviewUsecase 로 변환.
export interface AutopilotPreviewRequest {
  kind: PreviewKind;
  payload: unknown;
  previewText: string;
  slackText?: string | null;
  // 개별 카드 보존 기간. 미지정이면 orchestrator 기본값(24시간)을 사용한다.
  ttlMs?: number;
  // 정해진 시각에 만료돼야 하는 카드용. ttlMs 보다 우선한다. ttlMs 는 카드 저장 시점부터 세므로, task 실행·본문
  // 발송이 늦어지면 그만큼 만료가 밀린다. 저장 시점에 이미 지난 시각이면 카드를 만들지 않는다.
  expiresAt?: Date;
  // 승인 근거가 카드 밖(같은 task 의 `detailText` = 스레드 전문)에 있는 카드만 켠다.
  // 켜면 그 전문이 실제로 전달된 회차에만 카드를 만든다 — 전문이 유실됐는데 카드만 뜨면
  // 사용자는 확인할 것이 없는 채로 ✅ 를 누른다(blog-github-publish 카드는 본문에
  // "아래 전문을 확인한 뒤" 라고 적혀 있는데 그 아래가 비어 있게 된다).
  //
  // 기본값(미설정)은 종전 동작 — 카드는 전문과 무관하게 발송된다. 승인 근거가 카드 안에
  // 다 들어 있는 카드는 켜면 안 된다: 전문 실패로 카드까지 죽으면 그 회차의 기회가
  // 사라지는 쪽이 더 비싸다(evening 경력 카드는 payload 가 그날 머지된 PR 이라, 카드를
  // 거르면 그 PR 들은 다음 회차 조회 범위 밖이라 영영 반영되지 않는다).
  requiresDetailDelivery?: boolean;
}

export interface AutopilotTaskImage {
  png: Buffer;
  // 확장자를 포함한다 — 슬랙이 이 이름으로 파일 형식을 판단한다.
  filename: string;
  title: string;
  // 스레드 업로드가 실패하면 그림 대신 스레드에 올릴 글. 그림이 유일한 상세인 task(주간 릴스 표)가
  // 업로드 실패로 숫자를 통째로 잃지 않게 한다. 없으면 실패는 로그만 남는다(종전 동작).
  fallbackText?: string;
}

// 스레드에 파일로 올릴 긴 본문. 슬랙은 파일을 몇 줄짜리 접힌 미리보기로 보여 주고, 눌러야
// 전문이 열린다 — 한 화면을 넘는 본문(블로그 초안 전문)이 스레드를 덮지 않게 하는 자리다.
export interface AutopilotTaskFile {
  content: string;
  // 확장자를 포함한다 — 슬랙이 이 이름으로 미리보기 형식(.md 등)을 정한다.
  filename: string;
  title: string;
}

export interface AutopilotRunVerdictRequest {
  agentRunId: number;
  facets: RunVerdictFacet[];
  quote?: string;
}

export interface AutopilotTaskResult {
  // 게시할 내용 없으면 skip=true → 오케스트레이터가 전달 안 함(빈 알림 방지).
  skip: boolean;
  // skip=true 이면서 끝까지 실행했지만 보고할 내용이 없을 때만 설정한다. 오케스트레이터가
  // SUPPRESSED/EMPTY 원장에 기록한다. 실행 전 조건으로 건너뛴 회차에는 설정하지 않는다.
  emptyReason?: string;
  // 메인 메시지에 합쳐질 요약 본문 (T0 전달).
  summaryText?: string;
  // 있으면 메인 메시지의 스레드 댓글로 발송될 상세 본문. 없으면 요약만.
  detailText?: string;
  // 있으면 스레드에 이미지로 올라간다(`detailText` 와 같은 자리). 텍스트로는 못 보여주는
  // 것 — 시간축 위의 곡선 — 을 실으려는 용도다.
  //
  // ⚠️ `headlineText` 와 함께 주고 그 회차에 요약이 이것 하나뿐이면 자리가 뒤집힌다 —
  // 그림이 헤드라인과 함께 **메인 메시지**로 올라가고 `summaryText` 가 스레드로 내려간다
  // (orchestrator 참조). 여러 task 의 요약이 합쳐지는 회차에서는 그림이 어느 task 것인지
  // 드러나지 않으므로 종전대로 스레드에 붙는다.
  //
  // 이미지 업로드가 실패해도 요약·상세는 그대로 나간다. 그림은 요약을 보조하는 것이라
  // 그것 하나로 회차를 실패시키지 않는다 — 다만 실패는 로그로 남는다.
  detailImage?: AutopilotTaskImage;
  // 있으면 `detailText` 댓글 바로 뒤에 스레드 파일로 올라간다. `detailText` 와 **같은 상세로
  // 취급한다** — 업로드가 실패하면 상세 유실과 똑같이 그 task 의 onDelivered 를 건너뛰고,
  // `requiresDetailDelivery` 카드도 만들지 않는다. 승인 근거를 파일로 옮긴 task 에서 파일이
  // 빠지면 확인할 것이 없는 카드가 남기 때문이다. `detailText` 없이 이것만 주면 무시된다.
  detailFile?: AutopilotTaskFile;
  // true 면 `detailText` 가 이 회차의 **유일한 사본**이다 — 요약은 건수·안내 한 줄뿐이고 내용은
  // 상세에만 있는 task(저녁 daily-eval). 스레드 댓글이 실패하거나 메인 ts 가 없으면 채널에 한 번 더
  // 붙인다. 멱등 가드가 이미 소비돼 재시도가 오지 않으므로 유실 대신 중복을 남긴다.
  // 요약이 내용을 다 싣는 task 는 켜지 않는다 — 상세 실패마다 채널에 긴 글이 중복으로 붙는다.
  detailIsOnlyCopy?: boolean;
  // 채널에 남길 한 줄. `detailImage` 와 함께 주면 "헤드라인 + 그림" 이 메인 메시지가 되고
  // `summaryText` 는 그 스레드 댓글로 내려간다. 종목별 내역처럼 긴 본문이 채널을 덮지 않게
  // 하면서도, 채널만 훑는 사람이 그날의 결론을 읽을 수 있게 하는 자리다.
  //
  // 그림 없이 이것만 주면 아무 일도 하지 않는다 — 뒤집을 대상이 없으면 종전대로 나간다.
  headlineText?: string;
  // false 면 이 요약이 실린 메시지의 링크 미리보기를 끈다. 한 메시지에 여러 task 의
  // 요약이 합쳐지므로(orchestrator) 설정은 메시지 단위다 — 하나라도 끄기를 요청하면 끈다.
  // 링크를 여러 개 싣는 목록형 카드(job-feed 등)가 미리보기에 파묻히는 것을 막는 용도다.
  unfurlLinks?: boolean;
  // 있으면 메인 메시지의 스레드 **첫 댓글**로 이 실행의 판정 버튼을 붙인다 — 요약 본문은 건드리지 않는다.
  // 다른 task 의 상세 뒤에 두면 스레드를 끝까지 내려야 보여 묻힌다(2026-10-01 실측).
  // `quote` 는 판정 대상 문장(화면에 나간 그대로)이다. 댓글 머리에 인용으로 실어, 무엇을 판정하는지
  // 위로 되짚지 않아도 보이게 한다. 길면 발송 어댑터가 자른다.
  // 버튼 값에 agentRunId 가 실려, 여러 task 의 요약이 합쳐진 메시지에서도 판정이 이 실행에
  // 정확히 귀속된다(사람 피드백 설계 2026-09-30 §1-2·§3). 판정 대상인 task 만 채운다.
  // 요약을 실은 회차에만 붙는다 — 판정할 대상이 화면에 없으면 버튼도 없다.
  // 한 task 가 여러 실행을 판정받을 수 있다 — 저녁 회고 task 는 그날 아침 계획(PM) 실행도 함께 싣는다.
  // 실행마다 댓글이 하나다(버튼을 누른 뒤 댓글을 다시 그릴 때 그 실행의 판정만 읽는다).
  runVerdicts?: AutopilotRunVerdictRequest[];
  // T1_PREVIEW 전용 — 있으면 orchestrator 가 PreviewGate 승인 버튼 발송.
  preview?: AutopilotPreviewRequest;
  // T1_PREVIEW 전용 — 있으면 orchestrator 가 preview 단수와 합쳐 각각 PreviewGate 카드 발송.
  // 단수 preview 와 병행 가능(둘 다 있으면 둘 다 발송). 한 task 가 카드 여러 장을 낼 때 사용.
  previews?: AutopilotPreviewRequest[];
  // 발송이 성공한 뒤에만 실행할 후처리. 발송 실패 시 호출되지 않는다.
  // 되돌릴 수 없는 상태(알림 기록 등)를 task 안에서 미리 쓰면, 발송이 실패해도
  // 그 상태가 남아 다음 회차에 복구되지 않는다(job-feed.autopilot-task.ts 참조).
  // ⚠️ 요약을 실제로 실은 task 만 호출된다 — orchestrator 는 `!result.skip &&
  // result.summaryText` 인 결과만 발송 대상 item 에 싣는다. skip=true 이거나
  // summaryText 가 없으면 이 콜백을 갖고 있어도 아무 신호 없이 버려진다.
  //
  // ⚠️ 다중 target(AUTOPILOT_TARGET 콤마 구분) 부분 실패 시의 트레이드오프:
  // A 는 성공하고 B 가 실패하면 이 콜백은 호출되지 않는다 — "모든 target 성공" 이
  // 호출 조건이다. guard 가 해제돼 다음 회차에 재시도되므로 A 는 같은 알림을 한 번
  // 더 받는다.
  // 반대로 "하나라도 성공하면 호출" 로 바꾸면 B 가 그 알림을 영영 못 받는다 — 콜백이
  // 상태를 확정해 다음 회차의 후보에서 빠지기 때문이다. 알림 중복(불편)과 알림
  // 유실(손실) 중 전자를 택했다(at-least-once).
  // 완전한 해결은 "무엇을 어느 target 에 보냈나" 를 target 별로 추적하는 것인데 그건
  // 이 콜백 하나가 감당할 범위가 아니다. target 이 하나면 애초에 해당 없다.
  onDelivered?: () => Promise<void>;
  // 하루 1회 발송 가드는 그날 첫 회차만 통과시킨다. 나중 회차에서 새로 생긴, 사람이
  // 개입해야 하는 상태는 그대로면 묻힌다. 이 값이 바뀌면 새 키가 되어 한 번 더 나간다.
  // (예: pr-review-sweep 이 보류(contradicted) 건수를 담아 준다 — 09:00 회차가 이미
  // 가드를 소비한 뒤 09:30 에 모순이 새로 발견돼도 건수가 바뀌었으니 다시 발송된다.)
  // 여러 task 가 각자 접미사를 낼 수 있어 orchestrator 가 정렬해 이어 붙인다 — task
  // 실행 순서에 값이 흔들리면 안 되기 때문이다. 접미사를 안 주는 task 만 있으면
  // 가드 키는 종전과 완전히 같다(하위 호환).
  guardKeySuffix?: string;
}

export interface AutopilotTask {
  readonly id: string;
  run(context: AutopilotTaskContext): Promise<AutopilotTaskResult>;
}
