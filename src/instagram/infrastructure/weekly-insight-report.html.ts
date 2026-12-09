import { WeeklyInsightTable } from '../application/weekly-insight-report';

// 투자 리포트(paper-report.html.ts)와 같은 슬랙 카드 폭·색. 렌더 폭과 같은 값이어야 오른쪽이 잘리지 않는다.
export const WEEKLY_REPORT_WIDTH_PX = 720;
const SURFACE = '#fcfcfb';
const TEXT_PRIMARY = '#0b0b0b';
const TEXT_SECONDARY = '#52514e';
const GRID = '#e5e5e1';
// 표 안 강조는 도달 최고·최저 행 두 줄뿐이다. 색만으로 구분하지 않게 비고 칸에도 말로 적는다.
const HIGHLIGHT = '#eaf2fc';

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const cell = (value: number | null): string =>
  value === null ? '-' : String(value);

export const buildWeeklyInsightHtml = (table: WeeklyInsightTable): string => {
  const reaches = table.reels
    .map((row) => row.reach)
    .filter((reach): reach is number => reach !== null);
  const top = reaches.length > 0 ? Math.max(...reaches) : null;
  const reelRows = table.reels
    .map((row) => {
      const highlighted = row.reach !== null && row.reach === top;
      return `<tr${highlighted ? ' class="hi"' : ''}>
        <td>${escapeHtml(row.day)}</td>
        <td class="sub">${escapeHtml(row.format)}</td>
        <td class="title">${escapeHtml(row.title)}</td>
        <td class="num">${cell(row.views)}</td>
        <td class="num">${cell(row.reach)}</td>
        <td class="num">${row.skipRate === null ? '-' : `${row.skipRate}%`}</td>
        <td class="num">${cell(row.shares)}</td>
        <td class="num">${cell(row.saved)}</td>
        <td class="sub">${escapeHtml(row.basis)}${row.note ? ` · ${escapeHtml(row.note)}` : ''}${highlighted ? ' · 최고' : ''}</td>
      </tr>`;
    })
    .join('');
  const comparisonRows = table.comparison
    .map(
      (row) => `<tr>
        <td class="sub">${escapeHtml(row.axis)}</td>
        <td>${escapeHtml(row.label)}</td>
        <td class="num">${row.size}</td>
        <td class="num">${row.skipMedian === null ? '표본 부족' : `${row.skipMedian}%`}</td>
        <td class="num">${escapeHtml(row.breakout)}</td>
      </tr>`,
    )
    .join('');
  const story = table.storyLine
    ? `<p class="note">${escapeHtml(table.storyLine)}</p>`
    : '';
  const comparison =
    table.comparison.length > 0
      ? `<table>
          <thead><tr><th>구분</th><th>형식</th><th class="num">편수</th><th class="num">스킵 중앙값</th><th class="num">도달 200+</th></tr></thead>
          <tbody>${comparisonRows}</tbody>
        </table>`
      : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; padding: 20px 24px; background: ${SURFACE}; color: ${TEXT_PRIMARY};
      font-family: -apple-system, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif; font-size: 14px; }
    h1 { font-size: 17px; margin: 0 0 10px; }
    h2 { font-size: 15px; margin: 22px 0 8px; }
    table { width: 100%; border-collapse: collapse; }
    th { text-align: left; font-weight: 600; color: ${TEXT_SECONDARY}; font-size: 12px; padding: 6px 6px; border-bottom: 1px solid ${GRID}; }
    td { padding: 7px 6px; border-bottom: 1px solid ${GRID}; vertical-align: top; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .title { max-width: 250px; }
    .sub { color: ${TEXT_SECONDARY}; font-size: 12px; white-space: nowrap; }
    tr.hi td { background: ${HIGHLIGHT}; }
    .note { color: ${TEXT_SECONDARY}; font-size: 12px; margin: 8px 0 0; }
  </style></head><body>
    <h1>스킬쟁이 릴스 지난주 (${escapeHtml(table.range)})</h1>
    <table>
      <thead><tr><th>날짜</th><th>형식</th><th>제목</th><th class="num">조회</th><th class="num">도달</th><th class="num">스킵</th><th class="num">공유</th><th class="num">저장</th><th>기준</th></tr></thead>
      <tbody>${reelRows}</tbody>
    </table>
    ${story}
    <h2>${escapeHtml(table.comparisonTitle)}</h2>
    ${comparison}
  </body></html>`;
};
