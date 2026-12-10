import { RepoSnapshot } from '../code-reviewer.type';

export const REPO_SNAPSHOT_PORT = Symbol('REPO_SNAPSHOT_PORT');

export interface ExtractRepoSnapshotInput {
  tarball: Buffer;
}

// 리뷰가 읽을 레포 사본(GitHub tarball 을 임시 폴더에 푼 것)을 만들고 치운다.
export interface RepoSnapshotPort {
  extract(input: ExtractRepoSnapshotInput): Promise<RepoSnapshot>;
  // 죽은 프로세스가 남긴 사본을 지우고, 지운 경로를 돌려준다.
  removeOrphans(): Promise<string[]>;
}
