import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { LoopbackOnlyGuard } from '../../common/guard/loopback-only.guard';
import { configStub, stubOf } from '../../common/testing/stub.helper';
import { PriorityRecordConsoleService } from '../application/priority-record-console.service';
import { PreparePriorityCardDto } from './dto/prepare-priority-card.dto';
import { PriorityRecordController } from './priority-record.controller';

const check = (body: object) =>
  validate(plainToInstance(PreparePriorityCardDto, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

describe('PriorityRecordController', () => {
  it('읽기까지 같은 컴퓨터에서만 연다', () => {
    const guards = Reflect.getMetadata('__guards__', PriorityRecordController);
    expect(guards).toEqual([LoopbackOnlyGuard]);
  });

  it('서버에 설정된 사용자로만 조회하고, 설정이 없으면 거절한다', async () => {
    const list = jest.fn().mockResolvedValue([]);
    const service = stubOf<PriorityRecordConsoleService>({ list });
    const config = configStub({ CONSOLE_OWNER_SLACK_USER_ID: 'U1' });

    await new PriorityRecordController(config, service).list();
    expect(list).toHaveBeenCalledWith('U1');

    const empty = new PriorityRecordController(configStub({}), service);
    await expect(empty.list()).rejects.toThrow('설정되지 않았어요');
  });

  it('요청 형식을 확인한다', async () => {
    const line = { field: '일', value: '도서 앱' };
    expect(await check({ command: '기록', lines: [line] })).toEqual([]);
    expect(await check({ command: '목록', lines: [] })).not.toEqual([]);
    expect(
      await check({
        command: '기록',
        lines: [{ field: '없는 칸', value: '' }],
      }),
    ).not.toEqual([]);
    expect(await check({ command: '결과', number: 0, lines: [] })).not.toEqual(
      [],
    );
  });
});
