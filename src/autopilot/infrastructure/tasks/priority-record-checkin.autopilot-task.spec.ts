import { stubOf } from '../../../common/testing/stub.helper';
import { PriorityRecordRepositoryPort } from '../../../priority-record/domain/port/priority-record.repository.port';
import {
  PriorityEntryType,
  PriorityField,
  PriorityKept,
  PriorityRecord,
} from '../../../priority-record/domain/priority-record.type';
import { PriorityRecordCheckinAutopilotTask } from './priority-record-checkin.autopilot-task';

const AT = new Date('2026-12-01T03:00:00.000Z');

const buildRecord = ({
  id,
  checkOn = '2026-12-10',
  kept,
  redactedAt = null,
}: {
  id: number;
  checkOn?: string;
  kept?: PriorityKept;
  redactedAt?: Date | null;
}): PriorityRecord => ({
  id,
  cells: {
    [PriorityField.WORK]: ['도서 앱 출시'],
    [PriorityField.CHECK_ON]: [checkOn],
  },
  writtenAt: AT,
  approvedAt: AT,
  redactedAt,
  entries:
    kept === undefined
      ? []
      : [
          {
            id: 1,
            content: {
              type: PriorityEntryType.RESULT,
              cells: { [PriorityField.KEPT]: [kept] },
              correctionType: null,
              reason: null,
            },
            writtenAt: AT,
            approvedAt: AT,
          },
        ],
});

const run = (records: PriorityRecord[]) =>
  new PriorityRecordCheckinAutopilotTask(
    stubOf<PriorityRecordRepositoryPort>({
      findAll: jest.fn().mockResolvedValue(records),
    }),
  ).run({ ownerSlackUserId: 'U1', firedAtKst: '2026-12-28' });

describe('PriorityRecordCheckinAutopilotTask', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-28T00:20:00.000Z'));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('물어볼 기록이 없으면 보내지 않는다', async () => {
    const quiet = [
      buildRecord({ id: 1, checkOn: '2026-12-28' }),
      buildRecord({ id: 2, kept: PriorityKept.MISSED }),
      buildRecord({ id: 3, redactedAt: AT }),
    ];
    expect(await run([])).toEqual({ skip: true });
    expect(await run(quiet)).toEqual({ skip: true });
  });

  it('확인 날짜가 지났고 결과가 비었거나 모름인 번호만, 내용 없이 묻는다', async () => {
    const result = await run([
      buildRecord({ id: 4 }),
      buildRecord({ id: 5, kept: PriorityKept.UNKNOWN }),
      buildRecord({ id: 6, kept: PriorityKept.KEPT }),
    ]);
    const text = JSON.stringify(result);
    expect(text).toContain('4번, 5번');
    expect(text).not.toContain('6번');
    expect(text).not.toContain('도서 앱');
  });
});
