import { escapeSlackMrkdwn } from '../../../common/util/slack-mrkdwn-escape.util';
import { formatHeldWrite } from '../../../router/domain/hypothetical-utterance';
import { plainDateToIso } from '../../vacation/domain/plain-date';
import {
  ApplicationStatus,
  JobApplicationAction,
  JobApplicationRecord,
} from './job-application.type';

// 상태 코드 → 사람이 읽는 한국어 라벨.
const STATUS_LABEL: Record<ApplicationStatus, string> = {
  APPLIED: '지원함',
  SCREENING: '서류심사',
  INTERVIEW: '면접',
  OFFER: '오퍼',
  REJECTED: '불합격',
  WITHDRAWN: '지원취소',
};

export const statusLabel = (status: ApplicationStatus): string =>
  STATUS_LABEL[status] ?? status;

// 한 건을 목록 줄로 — 회사 · 직무 (상태) [부가정보].
const recordLine = (record: JobApplicationRecord): string => {
  const company = escapeSlackMrkdwn(record.company);
  const role = escapeSlackMrkdwn(record.role);
  const extras: string[] = [];
  if (record.deadline) {
    extras.push(`마감 ${plainDateToIso(record.deadline)}`);
  }
  if (record.nextFollowUpAt) {
    extras.push(`팔로업 ${plainDateToIso(record.nextFollowUpAt)}`);
  }
  const suffix = extras.length > 0 ? ` · ${extras.join(' · ')}` : '';
  return `• *${company}*: ${role} (${statusLabel(record.status)})${suffix}`;
};

export const formatApplicationList = (
  records: JobApplicationRecord[],
): string => {
  if (records.length === 0) {
    return '*📋 지원 현황*\n\n아직 등록된 지원 내역이 없습니다. "토스 백엔드 지원했어" 처럼 알려주세요.';
  }
  const rows = records.map(recordLine);
  return ['*📋 지원 현황*', '', ...rows].join('\n');
};

export const formatAdded = (record: JobApplicationRecord): string => {
  const company = escapeSlackMrkdwn(record.company);
  const role = escapeSlackMrkdwn(record.role);
  const lines = [
    `*✅ 지원 등록 완료*`,
    `• *${company}*: ${role} (${statusLabel(record.status)})`,
    `• 지원일: ${plainDateToIso(record.appliedAt)}`,
    record.deadline ? `• 마감: ${plainDateToIso(record.deadline)}` : null,
  ];
  const present = lines.filter((line): line is string => line !== null);
  return present.join('\n');
};

export const formatUpdated = (record: JobApplicationRecord): string => {
  const company = escapeSlackMrkdwn(record.company);
  const role = escapeSlackMrkdwn(record.role);
  return [
    `*🔄 상태 변경 완료*`,
    `• *${company}*: ${role}`,
    `• 현재 상태: ${statusLabel(record.status)}`,
  ].join('\n');
};

export const formatNudge = (records: JobApplicationRecord[]): string => {
  const rows = records.map(recordLine);
  return [
    '마감이 임박했거나 팔로업이 필요한 지원 건이 있어요:',
    '',
    ...rows,
  ].join('\n');
};

export const formatUnknownJobApplication = (): string =>
  [
    '무엇을 도와드릴까요?',
    '• 지원 기록: "토스 백엔드 지원했어"',
    '• 상태 변경: "토스 서류 합격"',
    '• 현황 조회: "지원 현황 보여줘"',
  ].join('\n');

// 질문·가정형이라 쓰지 않았을 때의 안내. 파서는 직전 턴을 보지 않으므로 다시 말할 문장에
// 회사·직무·바꿀 상태를 모두 넣는다. 회사·직무는 사용자 입력이라 escape 한다.
export const formatHeldJobApplicationWrite = (intent: {
  // eslint-disable-next-line no-restricted-syntax -- JobApplicationAction 의 쓰기 동작 부분집합. 상위 타입을 enum 으로 바꾸는 일은 이 PR 범위 밖이다.
  action: Extract<JobApplicationAction, 'ADD' | 'UPDATE_STATUS'>;
  company?: string;
  role?: string;
  ref?: string;
  status?: ApplicationStatus;
}): string =>
  intent.action === 'ADD'
    ? formatHeldWrite(
        '지원 기록을 추가',
        `${escapeSlackMrkdwn(`${intent.company} ${intent.role}`)} 지원 기록해줘`,
      )
    : formatHeldWrite(
        '지원 상태를 변경',
        `${escapeSlackMrkdwn(intent.ref ?? '')} ${statusLabel(intent.status!)}(으)로 바꿔줘`,
      );
