// 사이드바 안의 작은 사무실 = 내 결재함. 답이 필요한 사람만 급한 순서로 줄을 선다.
import { div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { minutes } from "./office.js";
import { RANK, countAsks, facesOf, headline } from "./asks.js";

const ART = "mods/office/art";
const INK = "#3b2f2a", PAPER = "#fffaf2", SOFT = "#8a7a6d", RED = "#e0523f", AMBER = "#b86e0c";
const HOP = [0, 3, 5, 3];
const WALL = 30, ROW = 54, SHOWN = 4, CARD_HEIGHT = 300;
const FLOOR_FROM = 374 / 900;

export const miniHeight = (count, picked) => (picked ? CARD_HEIGHT : WALL + Math.min(SHOWN, Math.max(1, count)) * ROW + 4);

const sayOf = (person) => (person.asks?.length ? headline(person.asks[0].text) : person.guest || person.errand ? person.title : "화면에서 골라 주세요");

const row = (person, face, first, width, frame, now, act) => {
  const urgent = person.rank === RANK.blocked, more = (person.asks?.length ?? 1) - 1, label = person.asks?.[0]?.label;
  return h_flex().id(`a-${person.key}`).flex_none().w(width).h(ROW).items_center().cursor_pointer().on_click((_event, cx) => { act.open(person, cx); cx.notify(); })
    .child(div().relative().flex_none().w(38).h(ROW).child(image(`${ART}/${face}-${first ? "stand" : "papers"}.png`).absolute().left(1).top(6 - (first ? HOP[frame % 4] : 0)).w(36).h(43)))
    .child(v_flex().flex_1().min_w(0).h(ROW - 6).px(7).py(4).gap(1).justify_center().rounded(8).bg(PAPER).border_1().border_color(urgent ? RED : "#dcc7b0").hover((style) => style.bg("#ffffff"))
      .child(div().truncate().text_size(12).font_semibold().text_color(INK).child(sayOf(person)))
      .child(h_flex().gap(5).items_center().text_size(10).text_color(SOFT)
        .when(!!label, (el) => el.child(div().flex_none().text_color(person.rank === RANK.later ? SOFT : AMBER).font_semibold().child(label)))
        .child(div().min_w(0).flex_1().truncate().child(person.asks?.length || !(person.guest || person.errand) ? `${person.place} · ${person.title}` : person.place))
        .when(more > 0, (el) => el.child(div().flex_none().text_color(INK).child(`외 ${more}건`)))
        .child(div().flex_none().child(minutes(person.since ?? now, now)))));
};

export const drawMini = ({ line, width, height, frame, now, act }) => {
  const root = div().relative().size_full().overflow_hidden().bg("#e9c9a8");
  if (!width) return root;
  // 방 그림은 벽을 조금만 남기고 바닥이 줄 서는 자리를 덮도록 키운다.
  const roomHeight = Math.max((height - WALL) / (1 - FLOOR_FROM), (width * 900) / 1400), roomWidth = (roomHeight * 1400) / 900;
  const faces = facesOf(line);
  return root.child(image(`${ART}/room.jpg`).absolute().left((width - roomWidth) / 2).top(WALL - roomHeight * FLOOR_FROM).w(roomWidth).h(roomHeight))
    .child(div().absolute().left(0).top(WALL).w(width).h(height - WALL).child(div().id("line").size_full().overflow_y_scrollbar()
      .child(v_flex().px(5).children(line.map((person, index) => row(person, faces[index], index === 0, width - 12, frame, now, act))))))
    .when(!line.length, (el) => el.child(h_flex().absolute().left(0).top(WALL + 14).w(width).justify_center().child(div().px(8).py(3).rounded(6).bg(PAPER).text_size(11).text_color(SOFT).child("지금 답할 일이 없어요"))))
    .child(h_flex().absolute().left(6).right(5).top(5).justify_between().text_size(10).text_color(INK)
      .child(div().px(6).py(1).rounded(5).bg("#fffaf2dd").font_semibold().child(`내가 할 일 ${countAsks(line)}건`))
      .child(div().id("m-big").px(6).py(1).rounded(5).bg("#fffaf2dd").cursor_pointer().on_click(() => act.big()).child("크게")));
};
