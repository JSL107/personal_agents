import { Module } from '@nestjs/common';

import {
  defaultLocalSessionConfig,
  LOCAL_SESSION_CONFIG,
  LocalSessionService,
} from './application/local-session.service';
import {
  defaultWorkSessionDigestConfig,
  WORK_SESSION_DIGEST_CONFIG,
  WorkSessionDigestService,
} from './application/work-session-digest.service';
import { LOCAL_SESSION_SOURCE_PORT } from './domain/port/local-session-source.port';
import { WORK_SESSION_TRANSCRIPT_PORT } from './domain/port/work-session-transcript.port';
import { LocalSessionFileReader } from './infrastructure/local-session-source.adapter';
import { WorkSessionTranscriptFileReader } from './infrastructure/work-session-transcript.adapter';

// 로컬 CLI 세션(Claude/Codex) 조회 모듈. 읽기만 하고 부작용이 없다.
@Module({
  providers: [
    { provide: LOCAL_SESSION_CONFIG, useFactory: defaultLocalSessionConfig },
    LocalSessionService,
    {
      provide: WORK_SESSION_DIGEST_CONFIG,
      useFactory: defaultWorkSessionDigestConfig,
    },
    WorkSessionDigestService,
    { provide: LOCAL_SESSION_SOURCE_PORT, useClass: LocalSessionFileReader },
    {
      provide: WORK_SESSION_TRANSCRIPT_PORT,
      useClass: WorkSessionTranscriptFileReader,
    },
  ],
  exports: [LocalSessionService, WorkSessionDigestService],
})
export class LocalSessionsModule {}
