export class WorkContextStaleBaseError extends Error {
  constructor() {
    super('업무 노트가 그동안 바뀌었습니다. 최신 내용을 다시 불러와 주세요.');
  }
}
