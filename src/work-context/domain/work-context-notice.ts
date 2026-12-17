import { WorkContextLoadStatus } from './work-context-load.type';

export const workContextNotice = (
  status: WorkContextLoadStatus | undefined,
): string | null => {
  if (status === WorkContextLoadStatus.MISSING) {
    return '승인된 업무 노트가 없어 이번 계획에 반영하지 못했습니다.';
  }
  if (status === WorkContextLoadStatus.UNAVAILABLE) {
    return '업무 노트를 읽지 못해 이번 계획에 반영하지 못했습니다.';
  }
  if (status === WorkContextLoadStatus.TOO_LARGE) {
    return '업무 노트가 너무 길어 이번 계획에 반영하지 못했습니다.';
  }
  return null;
};

export const workContextScheduleNotice = (
  status: WorkContextLoadStatus | undefined,
): string | null => {
  if (status === WorkContextLoadStatus.MISSING) {
    return '승인된 업무 노트 없이 요청을 해석했어요.';
  }
  if (status === WorkContextLoadStatus.UNAVAILABLE) {
    return '업무 노트를 읽지 못해 요청에 반영하지 못했어요.';
  }
  if (status === WorkContextLoadStatus.TOO_LARGE) {
    return '업무 노트가 너무 길어 요청에 반영하지 못했어요.';
  }
  return null;
};
