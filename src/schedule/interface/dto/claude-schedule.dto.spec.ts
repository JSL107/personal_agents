import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { ClaudeScheduleSessionParamsDto } from './claude-schedule.dto';

describe('ClaudeScheduleSessionParamsDto', () => {
  it('세션 ID 가 공백이면 유효성 검증에서 거부한다', () => {
    const params = plainToInstance(ClaudeScheduleSessionParamsDto, {
      sessionId: '  ',
    });

    expect(validateSync(params)).toHaveLength(1);
  });

  it('세션 ID 가 256자를 초과하면 유효성 검증에서 거부한다', () => {
    const params = plainToInstance(ClaudeScheduleSessionParamsDto, {
      sessionId: 's'.repeat(257),
    });

    expect(validateSync(params)).toHaveLength(1);
  });

  it('유효한 세션 ID 는 통과한다', () => {
    const params = plainToInstance(ClaudeScheduleSessionParamsDto, {
      sessionId: '550e8400-e29b-41d4-a716-446655440000',
    });

    expect(validateSync(params)).toHaveLength(0);
  });
});
