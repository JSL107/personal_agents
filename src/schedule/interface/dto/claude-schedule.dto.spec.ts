import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { ClaudeSessionParamDto } from './claude-schedule.dto';

describe('ClaudeSessionParamDto', () => {
  it('세션 ID 가 공백이면 유효성 검증에서 거부한다', () => {
    const params = plainToInstance(ClaudeSessionParamDto, { sessionId: '  ' });

    expect(validateSync(params)).toHaveLength(1);
  });

  it('세션 ID 가 256자를 초과하면 유효성 검증에서 거부한다', () => {
    const params = plainToInstance(ClaudeSessionParamDto, {
      sessionId: 's'.repeat(257),
    });

    expect(validateSync(params)).toHaveLength(1);
  });

  it('유효한 세션 ID 는 통과한다', () => {
    const params = plainToInstance(ClaudeSessionParamDto, {
      sessionId: 'session-1',
    });

    expect(validateSync(params)).toHaveLength(0);
  });
});
