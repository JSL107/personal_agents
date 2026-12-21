export const TURN_TIMEOUT_SCHEDULER_PORT = Symbol(
  'TURN_TIMEOUT_SCHEDULER_PORT',
);

export interface TurnTimeoutSchedulerPort {
  schedule({
    debateId,
    turnNo,
    deadlineAt,
  }: {
    debateId: string;
    turnNo: number;
    deadlineAt: number;
  }): Promise<void>;
}
