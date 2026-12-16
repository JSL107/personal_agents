// 실행 번호 줄의 고정 꼬리. 사용자가 이대리 답장을 붙여 넣었는지 알아볼 때도 쓴다.
export const RUN_ID_LINE_SUFFIX = '(다시 돌리기·의견 남기기에 써요)';

export const formatRunIdLine = (agentRunId: number): string =>
  `_실행 번호 \`${agentRunId}\` ${RUN_ID_LINE_SUFFIX}_`;
