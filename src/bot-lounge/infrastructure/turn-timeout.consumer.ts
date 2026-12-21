import { Processor } from '@nestjs/bullmq';
import { Job } from 'bullmq';

import { ObservedWorkerHost } from '../../common/queue/observed-worker-host';
import { DebateCoordinator } from '../application/debate-coordinator.service';
import { BOT_LOUNGE_TIMEOUT_QUEUE } from './turn-timeout.queue';

interface TurnTimeoutJob {
  debateId: string;
  turnNo: number;
}

@Processor(BOT_LOUNGE_TIMEOUT_QUEUE)
export class TurnTimeoutConsumer extends ObservedWorkerHost {
  constructor(private readonly coordinator: DebateCoordinator) {
    super();
  }

  async process(job: Job<TurnTimeoutJob>): Promise<void> {
    if (job.name === 'recover-effects') {
      await this.coordinator.recoverPendingEffects();
      return;
    }
    await this.coordinator.timeout(job.data);
  }
}
