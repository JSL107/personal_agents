import { Injectable } from '@nestjs/common';

import {
  ReadWorkSessionsParams,
  WorkSessionTranscriptPort,
} from '../domain/port/work-session-transcript.port';
import { WorkSessionDigest } from '../domain/work-session-digest';
import {
  readWorkSessionDigests,
  readWorkSessionDigestsAsync,
} from './work-session-transcript.reader';

// 작업 세션 기록 리더 함수를 port 로 감싼다. 동작은 리더에 있고 여기서는 넘기기만 한다.
@Injectable()
export class WorkSessionTranscriptFileReader implements WorkSessionTranscriptPort {
  readDigests(params: ReadWorkSessionsParams): WorkSessionDigest[] {
    return readWorkSessionDigests(params);
  }

  readDigestsAsync(
    params: ReadWorkSessionsParams,
  ): Promise<WorkSessionDigest[]> {
    return readWorkSessionDigestsAsync(params);
  }
}
