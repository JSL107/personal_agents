import { Injectable } from '@nestjs/common';

import { LocalSession } from '../domain/local-session.type';
import {
  LocalSessionSourcePort,
  ReadClaudeSessionsParams,
  ReadCodexSessionsParams,
} from '../domain/port/local-session-source.port';
import { readClaudeSessions } from './claude-session.reader';
import { readCodexSessions } from './codex-session.reader';

// 세션 파일 리더 함수를 port 로 감싼다. 동작은 리더에 있고 여기서는 넘기기만 한다.
@Injectable()
export class LocalSessionFileReader implements LocalSessionSourcePort {
  readClaudeSessions(params: ReadClaudeSessionsParams): LocalSession[] {
    return readClaudeSessions(params);
  }

  readCodexSessions(params: ReadCodexSessionsParams): LocalSession[] {
    return readCodexSessions(params);
  }
}
