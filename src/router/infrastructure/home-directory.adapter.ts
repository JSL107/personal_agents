import { Injectable } from '@nestjs/common';

import { getRealHomeDir } from '../../model-router/infrastructure/cli-process.util';
import { HomeDirectoryPort } from '../domain/port/home-directory.port';

// HOME 조회는 cli-process.util 한 곳으로 격리돼 있다 — 그 헬퍼를 port 로 감싼다.
@Injectable()
export class RealHomeDirectory implements HomeDirectoryPort {
  realHomeDir(): string {
    return getRealHomeDir();
  }
}
