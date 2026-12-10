export const LOCAL_REPO_SNAPSHOT_PORT = Symbol('LOCAL_REPO_SNAPSHOT_PORT');

// 대화 조회가 읽을 로컬 레포 사본 하나를 빌린다. 다 쓰면 release 로 돌려준다.
export interface SnapshotLease {
  root: string;
  release: () => void;
}

export interface LocalRepoSnapshotPort {
  // 사본을 만들 수 없으면 null — 호출자는 사본 없이 진행한다.
  acquire(): Promise<SnapshotLease | null>;
}
