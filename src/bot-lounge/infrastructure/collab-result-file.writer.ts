import { writeFile } from 'node:fs/promises';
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
    await writeFile(join(this.directory, fileName), content, 'utf8');
    return true;
  }
}
