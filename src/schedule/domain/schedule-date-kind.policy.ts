import { ScheduleFieldsPatch } from './schedule.repository.type';

export interface SourceDateKindChangeInput {
  patch: ScheduleFieldsPatch;
  currentDueDate: Date | null;
}

export const shouldClearSourceDateKind = ({
  patch,
  currentDueDate,
}: SourceDateKindChangeInput): boolean => {
  if (patch.dueDate === undefined || patch.sourceDateKind !== undefined) {
    return false;
  }
  const nextDueTime = patch.dueDate.getTime();
  const currentDueTime = currentDueDate?.getTime();
  return nextDueTime !== currentDueTime;
};
