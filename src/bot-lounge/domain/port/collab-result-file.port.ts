export const COLLAB_RESULT_FILE_PORT = Symbol('COLLAB_RESULT_FILE_PORT');

export interface CollabResultFile {
  fileName: string;
  content: string;
}

export interface CollabResultFilePort {
  // 저장 폴더가 설정되지 않았으면 false. 저장에 실패하면 던진다.
  save(file: CollabResultFile): Promise<boolean>;
}
