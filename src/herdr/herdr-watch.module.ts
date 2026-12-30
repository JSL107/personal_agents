import { Module } from '@nestjs/common';

import { SLACK_NOTIFIER_PORT } from '../slack/domain/port/slack-notifier.port';
import { SlackModule } from '../slack/slack.module';
import { SlackService } from '../slack/slack.service';
import { HerdrWatcherService } from './application/herdr-watcher.service';
import { HerdrTerminalModule } from './herdr-terminal.module';

// Herdr 터미널 감시 → owner DM. HERDR_HC_PATH 미설정 시 아무것도 하지 않는다.
@Module({
  imports: [HerdrTerminalModule, SlackModule],
  providers: [
    HerdrWatcherService,
    { provide: SLACK_NOTIFIER_PORT, useExisting: SlackService },
  ],
})
export class HerdrWatchModule {}
