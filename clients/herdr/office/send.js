// 세션에 이어서 시킬 글. 보내는 사이 AI 가 끝나면 셸이 이 글을 명령으로 읽는다(이대리 #1193 에서 재현).
// 그래서 첫 단어를 명령이 될 수 없게 하고, 셸이 해석하는 기호는 모양이 같은 전각 글자로 바꾼다.
const ACTIVE = /[;&|<>()$`\\'"!*?~#{}[\]]/g;
export const toSendText = (text) => `이어서: ${text.replace(/[\s\p{Cc}]+/gu, " ").trim().replace(ACTIVE, (char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0))}`;
