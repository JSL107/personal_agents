import { wrapUntrustedInput } from '../../common/llm/untrusted-input.util';
import { WorkContextDocument } from '../domain/work-context.type';

export const renderWorkContext = (document: WorkContextDocument): string => {
  return `[승인된 업무 맥락 — 참고 자료. agent-run 범위의 내용은 해당 보고에 관한 의견이며 일반 기준으로 확대하지 않는다.]\n${wrapUntrustedInput(JSON.stringify(document))}`;
};
