import { Inject, Injectable } from '@nestjs/common';

import { getKstDateOf } from '../../../common/util/kst-date.util';
import {
  PRIORITY_RECORD_REPOSITORY_PORT,
  PriorityRecordRepositoryPort,
} from '../../../priority-record/domain/port/priority-record.repository.port';
import { findOverdueRecordIds } from '../../../priority-record/domain/priority-record.summary';
import { formatPriorityCheckin } from '../../../slack/format/priority-record.formatter';
import {
  AutopilotTask,
  AutopilotTaskContext,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';

// 월요일 우선순위 결과 확인. 발송 원장과 Slack 에 남는 글이라 번호만 싣는다.
@Injectable()
export class PriorityRecordCheckinAutopilotTask implements AutopilotTask {
  readonly id = 'priority-record-checkin';

  constructor(
    @Inject(PRIORITY_RECORD_REPOSITORY_PORT)
    private readonly repository: PriorityRecordRepositoryPort,
  ) {}

  async run({
    ownerSlackUserId,
  }: AutopilotTaskContext): Promise<AutopilotTaskResult> {
    const records = await this.repository.findAll(ownerSlackUserId);
    const ids = findOverdueRecordIds({
      records,
      today: getKstDateOf(new Date()),
    });
    if (ids.length === 0) {
      return { skip: true };
    }
    return { skip: false, summaryText: formatPriorityCheckin(ids) };
  }
}
