import {
  PriorityCells,
  PriorityDecider,
  PriorityEntryType,
  PriorityField,
  PriorityKept,
  PriorityRecord,
} from '../../priority-record/domain/priority-record.type';
import {
  buildPriorityExportMarkdown,
  formatPriorityExport,
} from './priority-record-export.formatter';

const AT = new Date('2026-12-29T03:00:00.000Z');

const buildRecord = ({
  id = 1,
  result,
  decider = PriorityDecider.SELF,
}: {
  id?: number;
  result?: PriorityCells;
  decider?: PriorityDecider;
} = {}): PriorityRecord => ({
  id,
  cells: {
    [PriorityField.WORK]: ['도서 앱 출시'],
    [PriorityField.DECIDER]: [decider],
    [PriorityField.CRITERION]: ['독자가 바로 쓰는 것'],
    [PriorityField.FIRST]: ['검색 / 나 / 없음'],
    [PriorityField.LATER]: ['책장 / 출시와 관계없음'],
    [PriorityField.METRIC]: ['검색 실패 / 9건'],
  },
  writtenAt: AT,
  approvedAt: AT,
  redactedAt: null,
  entries:
    result === undefined
      ? []
      : [
          {
            id: 1,
            content: {
              type: PriorityEntryType.RESULT,
              cells: result,
              correctionType: null,
              reason: null,
            },
            writtenAt: AT,
            approvedAt: AT,
          },
        ],
});

const withKept = (kept: PriorityKept): PriorityCells => ({
  [PriorityField.KEPT]: [kept],
  [PriorityField.ACTUAL]: ['검색부터 끝냄'],
});
const RESUME_TITLE = '이력서 문장 (초안, 본인 확인 필요)';

describe('우선순위 기록 내보내기', () => {
  it.each([
    ['결과 없음', undefined, '아직 이력서에 쓸 수 없음. 빠진 칸: 지킴, 실제'],
    ['모름', withKept(PriorityKept.UNKNOWN), '아직 이력서에 쓸 수 없음'],
    ['못 지킴', withKept(PriorityKept.MISSED), '면접용 기록'],
  ])('%s 이면 이력서 문장이 없다', (_name, result, expected) => {
    const markdown = buildPriorityExportMarkdown([buildRecord({ result })]);
    expect(markdown).toContain(expected);
    expect(markdown).not.toContain(RESUME_TITLE);
    expect(markdown).not.toContain('순서를 정했습니다');
  });

  it('지킴이면 초안을 만들고, 숫자는 나란히 적기만 한다', () => {
    const markdown = buildPriorityExportMarkdown([
      buildRecord({
        result: {
          ...withKept(PriorityKept.KEPT),
          [PriorityField.RESULT_METRIC]: ['2건'],
        },
      }),
    ]);
    expect(markdown).toContain(RESUME_TITLE);
    expect(markdown).toContain('순서를 정했습니다');
    expect(markdown).toContain(
      '기록한 숫자: 정할 때 검색 실패 9건, 결과 때 2건.',
    );
    expect(markdown).toContain('근거: 본인 기록');
    expect(markdown).toContain('나중: 책장 / 이유: 출시와 관계없음');
  });

  it('일부 지킴은 일부라고 쓴다', () => {
    const result = withKept(PriorityKept.PARTLY);
    expect(buildPriorityExportMarkdown([buildRecord({ result })])).toContain(
      '일부만 지켰습니다',
    );
  });

  it.each([
    PriorityDecider.PROPOSED,
    PriorityDecider.TOGETHER,
    PriorityDecider.GIVEN,
  ])('%s 이면 "정했습니다" 라고 쓰지 않는다', (decider) => {
    const markdown = buildPriorityExportMarkdown([
      buildRecord({ decider, result: withKept(PriorityKept.KEPT) }),
    ]);
    expect(markdown).toContain(RESUME_TITLE);
    expect(markdown).not.toContain('정했습니다');
  });

  it('맨 위에 전체·결과 없음·못 지킴·나중에 적음 건수를 적는다', () => {
    const markdown = buildPriorityExportMarkdown([
      buildRecord(),
      buildRecord({ id: 2, result: withKept(PriorityKept.MISSED) }),
      buildRecord({ id: 3, result: withKept(PriorityKept.UNKNOWN) }),
    ]);
    expect(markdown.split('\n').slice(1, 5)).toEqual([
      '- 전체 3건',
      '- 결과 없음 2건',
      '- 못 지킴 1건',
      '- 나중에 적음 0건',
    ]);
  });

  it('길면 나누되 모두 이 기능의 답으로 알아볼 수 있게 시작한다', () => {
    const records = Array.from({ length: 20 }, (_, index) =>
      buildRecord({ id: index + 1 }),
    );
    const chunks = formatPriorityExport(records);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.startsWith('우선순위 기록 '))).toBe(
      true,
    );
  });
});
