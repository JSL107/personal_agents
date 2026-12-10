import { Injectable } from '@nestjs/common';

import { RepoSnapshot } from '../domain/code-reviewer.type';
import {
  ExtractRepoSnapshotInput,
  RepoSnapshotPort,
} from '../domain/port/repo-snapshot.port';
import {
  extractRepoSnapshot,
  removeOrphanRepoSnapshots,
} from './repo-snapshot';

// 레포 사본 함수(repo-snapshot.ts)를 port 로 감싼다. 동작은 함수에 있고 여기서는 넘기기만 한다.
@Injectable()
export class RepoSnapshotAdapter implements RepoSnapshotPort {
  extract(input: ExtractRepoSnapshotInput): Promise<RepoSnapshot> {
    return extractRepoSnapshot(input);
  }

  removeOrphans(): Promise<string[]> {
    return removeOrphanRepoSnapshots();
  }
}
