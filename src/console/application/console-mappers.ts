import { LocalSession } from '../../local-sessions/domain/local-session.type';
import { AgentType } from '../../model-router/domain/model-router.type';
import {
  PreviewAction,
  PreviewKind,
} from '../../preview-gate/domain/preview-action.type';
import { ConsoleApproval, ConsoleSession } from '../domain/console.type';

// PreviewKind → 담당 에이전트. 승인 카드가 어느 에이전트 소산인지(오피스 집결·핑크·클릭 대상).
// Record 타입이라 새 kind 추가 시 컴파일 에러로 매핑 누락을 막는다.
// null 은 특정 에이전트의 승인이 아닌 kind(예: 세션 주입) — 오피스 집결 대상이 아니다.
export const PREVIEW_KIND_TO_AGENT: Record<PreviewKind, AgentType | null> = {
  WORK_CONTEXT_NOTE: null,
  IDEA_SCHEDULE: AgentType.IDEA_TRIAGE,
  HELD_SCHEDULE_REGISTER: AgentType.RUN_RETRY,
  HELD_VACATION_WRITE: AgentType.RUN_RETRY,
  HELD_JOB_APPLICATION_WRITE: AgentType.RUN_RETRY,
  STUDY_APPLY_ISSUE: AgentType.CTO_STUDY,
  PM_WRITE_BACK: AgentType.PM,
  PO_EVAL_CAREERLOG: AgentType.PO_EVAL,
  CAREER_JD_GAP_BLOG: AgentType.CAREER_MATE,
  DOCS_AUDIT_PR: AgentType.DOCS_AUDIT_OPTIMIZER,
  HUMANIZE_RULE_PR: AgentType.HUMANIZE_RESEARCH,
  PREFERENCE_PROFILE: AgentType.PREFERENCE_LEARNING,
  AI_CLI_ENV_APPLY: null,
  EVENING_BLOG_PUBLISH: AgentType.EVENING_RETRO,
  BLOG_GITHUB_PUBLISH: AgentType.BLOG_PUBLISH,
  INSTAGRAM_REEL_PUBLISH: null,
  EVENING_CAREER_REFLECT: AgentType.EVENING_RETRO,
  // 제품 목표 선언·닫기 확인 — PO 대행이 받은 선언이다.
  PRODUCT_GOAL: AgentType.PO_SHADOW,
  // 담당 에이전트 없이 규칙으로만 처리한다.
  PRIORITY_RECORD: null,
  HERDR_SEND: null,
  // 분배를 확정하는 승인이라 카드 주인은 실행될 BE worker 가 아니라 분배자인 CTO 다.
  SESSION_INJECT: null,
  // 폐지된 kind(#477). 담당 에이전트였던 BE worker 도 함께 사라져 집결 대상이 없다.
  BE_SANDBOX_APPLY: null,
};

// PreviewAction → 콘솔 승인 뷰. 스냅샷 조립(ConsoleReadService)과 승인 이벤트 emit(preview-gate)이 공유.
export function toConsoleApproval(preview: PreviewAction): ConsoleApproval {
  return {
    id: preview.id,
    agentType: PREVIEW_KIND_TO_AGENT[preview.kind],
    title: preview.previewText,
    createdAt: preview.createdAt.toISOString(),
    expiresAt: preview.expiresAt.toISOString(),
    // 사후 조회용 단계 표식(`[apply]` / `[transition]` / `[interrupted]`)은 벗긴다 —
    // 화면에서는 읽을 값이 아니고, 그대로 두면 안내 첫 글자가 대괄호로 시작한다.
    // `null` 만이 아니라 falsy 전부를 거른다. 도메인 타입은 `string | null` 이지만 이 함수는
    // 부분 객체를 캐스팅해 넘기는 호출부에서도 불리고, 빈 문자열은 화면에 띄울 값이 아니다.
    ...(preview.lastFailureReason
      ? {
          failureReason: preview.lastFailureReason.replace(
            /^\[[^\]]*\]\s*/,
            '',
          ),
        }
      : {}),
  };
}

// LocalSession → 콘솔 세션 뷰. Date 필드를 ISO 문자열로 직렬화한다(Swift Codable 계약).
export function toConsoleSession(local: LocalSession): ConsoleSession {
  return {
    sessionId: local.sessionId,
    pid: local.pid,
    source: local.source,
    name: local.name,
    cwd: local.cwd,
    state: local.state,
    startedAt: local.startedAt.toISOString(),
    lastActivityAt:
      local.lastActivityAt === null ? null : local.lastActivityAt.toISOString(),
  };
}
