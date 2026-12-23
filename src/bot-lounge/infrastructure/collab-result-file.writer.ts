import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  CollabResultFile,
  CollabResultFilePort,
} from '../domain/port/collab-result-file.port';

export class CollabResultFileWriter implements CollabResultFilePort {
  constructor(private readonly directory: string | undefined) {}

  // 폴더를 만들지 않는다. 드라이브 앱이 꺼졌을 때 동기화되지 않는 가짜 폴더에 쌓이는 것을 막는다.
  async save({ fileName, content }: CollabResultFile): Promise<boolean> {
    if (!this.directory) {
      return false;
    }
    // 종료 작업이 재시도되면 같은 파일을 다시 쓴다. 쓰다 실패해도 앞서 저장한 결과가 남도록 다 쓴 뒤 교체한다.
    const temporaryPath = join(this.directory, `.${fileName}.tmp`);
    try {
      await writeFile(temporaryPath, content, 'utf8');
      await rename(temporaryPath, join(this.directory, fileName));
    } catch (error) {
      // 정리 실패가 원래 저장 오류를 가리지 않게 한다.
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
    return true;
  }
}
