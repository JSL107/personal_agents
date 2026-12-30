import { Module } from '@nestjs/common';

import { HERDR_TERMINAL_PORT } from './domain/port/herdr-terminal.port';
import { HcCliClient } from './infrastructure/hc-cli.client';

// hc 연결만 담는다. PreviewGateModule.forRoot 와 SlackModule 이 함께 import 하므로 Slack 을 쓰는
// 감시기를 여기 넣으면 순환한다.
@Module({
  providers: [{ provide: HERDR_TERMINAL_PORT, useClass: HcCliClient }],
  exports: [HERDR_TERMINAL_PORT],
})
export class HerdrTerminalModule {}
