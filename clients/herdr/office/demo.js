// 시연: 30초 동안 세션들이 일을 시작하고, 끝내고, 나를 부른다. 실제 세션이 아니다.
const SCRIPT = [
  { title: "로그인 오류 고치기", place: "업무 서버", beats: [[0, "working"], [9, "done"], [22, "working"]] },
  { title: "주간 보고서 초안", place: "이대리", beats: [[0, "idle"], [3, "working"], [17, "blocked"], [25, "working"]] },
  { title: "PR 리뷰 답변 정리", place: "이대리", beats: [[0, "working"], [13, "blocked"], [21, "working"]] },
  { title: "결제 화면 테스트", place: "업무 웹", beats: [[0, "idle"], [6, "working"], [20, "done"]] },
  { title: "블로그 글 다듬기", place: "블로그", beats: [[0, "done"], [11, "working"], [27, "done"]] },
  { title: "데이터 옮기기 점검", place: "업무 서버", beats: [[0, "working"]] },
  { title: "문서 오탈자 찾기", place: "문서", beats: [[0, "idle"]] },
  { title: "캘린더 연동 조사", place: "이대리", beats: [[0, "idle"], [15, "working"]] },
];
const LOOP_S = 32;

export const demoPeople = (elapsedMs, now) => {
  const at = (elapsedMs / 1000) % LOOP_S;
  const people = SCRIPT.map((item, index) => {
    const [from, status] = item.beats.filter(([start]) => start <= at).at(-1);
    return { key: `demo-${index}`, title: item.title, place: item.place, status, since: now - (at - from) * 1000 };
  });
  if (at >= 8 && at < 24) people.push({ key: "demo-guest", guest: true, title: "박꼼꼼 · 승인 부탁드려요", place: "이대리", status: "blocked", since: now - (at - 8) * 1000 });
  return people;
};
