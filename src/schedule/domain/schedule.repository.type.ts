import { NotionWorkspace } from '../../notion/domain/notion.type';
import {
  FollowUpTrigger,
  ScheduleCategory,
  ScheduleDateKind,
  ScheduleEventKind,
  ScheduleItemRecord,
  ScheduleSource,
  ScheduleStatus,
} from './schedule.type';

export enum ScheduleActor {
  USER = 'USER',
  COLLECTOR = 'COLLECTOR',
  SWEEP = 'SWEEP',
}

export interface TransitionInput {
  id: number;
  slackUserId: string;
  from: ScheduleStatus;
  to: ScheduleStatus;
  now: Date;
  completedAt?: Date;
  actor: ScheduleActor;
  patch?: ScheduleFieldsPatch;
  expected?: ScheduleDateSnapshot;
}

export interface ScheduleDateSnapshot {
  dueDate: Date | null;
  startDate: Date | null;
  dueTime: string | null;
  remindAt?: Date | null;
  sourceDateKind?: ScheduleDateKind | null;
}

export interface PreparedScheduleFields {
  patch: ScheduleFieldsPatch;
  expected: ScheduleDateSnapshot;
}

export interface ScheduleFieldsPatch {
  category?: ScheduleCategory;
  title?: string;
  dueDate?: Date;
  dueTime?: string | null;
  startDate?: Date | null;
  remindAt?: Date | null;
  sourceDateKind?: ScheduleDateKind | null;
}

export interface UpdateScheduleFieldsInput {
  id: number;
  slackUserId: string;
  patch: ScheduleFieldsPatch;
  preservePlanPeriod?: boolean;
}

export interface PersistScheduleFieldsInput extends UpdateScheduleFieldsInput {
  expected: ScheduleDateSnapshot;
}

export interface CollectedScheduleInput {
  slackUserId: string;
  title: string;
  dueDate: Date | null;
  startDate?: Date | null;
  memo?: string | null;
  source: ScheduleSource;
  sourceKey: string;
  sourceUrl: string | null;
  sourceWorkspace?: NotionWorkspace | null;
  sourceStatus?: string | null;
  sourceDateKind?: ScheduleDateKind | null;
  status: ScheduleStatus;
  startedAt?: Date | null;
  candidateExpiresAt?: Date | null;
}

export interface UpdateSourceWorkspaceInput {
  id: number;
  sourceWorkspace: NotionWorkspace;
}

export interface UpdateSourceStatusInput {
  id: number;
  sourceStatus: string | null;
}

export interface FindBySourceInput {
  slackUserId: string;
  source: ScheduleSource;
}

export interface DueClaimInput {
  now: Date;
  ownerId: string;
  limit?: number;
}
export interface MarkRemindedInput {
  id: number;
  now: Date;
  claimAt: Date;
  reminderAt: Date;
}
export interface MarkFollowUpNotifiedInput {
  id: number;
  claimAt: Date;
  triggerAt: Date;
  draft: string | null;
  now: Date;
}

export interface SaveFollowUpDraftInput {
  id: number;
  claimAt: Date;
  draft: string;
}

export interface ScheduleFollowUpRecord {
  id: number;
  scheduleItemId: number;
  recipient: string;
  topic: string;
  trigger: FollowUpTrigger;
  triggerAt: Date | null;
  draft: string | null;
  notifiedAt: Date | null;
  sentAt: Date | null;
  deliveryClaimedAt: Date | null;
}

export interface ScheduleEventRecord {
  id: number;
  scheduleItemId: number;
  kind: ScheduleEventKind;
  payload: unknown;
  dedupeKey: string | null;
  occurredAt: Date;
}

export interface AddFollowUpInput {
  scheduleItemId: number;
  slackUserId: string;
  recipient: string;
  topic: string;
  trigger: FollowUpTrigger;
  triggerAt?: Date | null;
}

export interface UpdateFollowUpInput {
  id: number;
  slackUserId: string;
  recipient?: string;
  topic?: string;
  triggerAt?: Date | null;
  sentAt?: Date | null;
}

export interface AddNoteInput {
  scheduleItemId: number;
  slackUserId: string;
  text: string;
  now: Date;
}
export interface AddEventInput {
  scheduleItemId: number;
  kind: ScheduleEventKind;
  payload: unknown;
  dedupeKey?: string | null;
  occurredAt: Date;
}

export interface RecordEventAndTransitionInput {
  event: AddEventInput;
  slackUserId: string;
  transitionFrom: ScheduleStatus[];
  transitionTo: ScheduleStatus | null;
  now: Date;
  completedAt?: Date;
  actor: ScheduleActor;
}

export interface RecordedEventTransition {
  item: ScheduleItemRecord | null;
  transitioned: boolean;
}

export interface ScheduleDetail {
  item: ScheduleItemRecord;
  followUps: ScheduleFollowUpRecord[];
  events: ScheduleEventRecord[];
  pendingFollowUpCount: number;
}

export interface FindScheduleDetailInput {
  id: number;
  slackUserId: string;
}

export interface CountPendingFollowUpsInput {
  scheduleItemIds: number[];
}

export interface CountActiveCandidatesInput {
  slackUserId: string;
  now: Date;
}

export interface FindUnfinishedInput {
  slackUserId: string;
}

export interface FindBySourceKeyInput {
  slackUserId: string;
  source: ScheduleSource;
  sourceKey: string;
}

export interface FindCompletedBetweenInput {
  slackUserId: string;
  from: Date;
  to: Date;
}
