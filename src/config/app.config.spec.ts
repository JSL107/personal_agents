import 'reflect-metadata';

import { stubOf } from '../common/testing/stub.helper';
import { validateEnv } from './app.config';

const requiredEnv = {
  PORT: 3002,
  REDIS_HOST: 'localhost',
  REDIS_PORT: 6381,
  DATABASE_URL: 'postgresql://user:password@localhost:5434/database',
};

describe('validateEnv instagram', () => {
  it('인스타 게시를 켰는데 Meta 키가 없으면 검증에 실패한다', () => {
    expect(() =>
      validateEnv({
        ...requiredEnv,
        INSTAGRAM_PUBLISH_ENABLED: 'true',
        META_APP_ID: 'id',
        META_APP_SECRET: 'secret',
        INSTAGRAM_USER_ID: 'ig',
      }),
    ).toThrow();
  });

  it('인스타 게시를 끄면 Meta 키가 없어도 검증에 성공한다', () => {
    expect(() => validateEnv(requiredEnv)).not.toThrow();
  });
});

describe('validateEnv COMPANY_GITHUB_ORG', () => {
  it('빈 문자열은 미설정으로 허용한다', () => {
    expect(() =>
      validateEnv({ ...requiredEnv, COMPANY_GITHUB_ORG: '' }),
    ).not.toThrow();
  });

  it('조직명 형식이 아니면 거부한다', () => {
    expect(() =>
      validateEnv({ ...requiredEnv, COMPANY_GITHUB_ORG: 'acme/corp' }),
    ).toThrow();
  });
});

describe('validateEnv AI_CLI_ENV_SYNC_REPO', () => {
  it('빈 문자열은 graceful OFF 설정으로 허용한다', () => {
    expect(() =>
      validateEnv({ ...requiredEnv, AI_CLI_ENV_SYNC_REPO: '' }),
    ).not.toThrow();
  });

  it('비어 있지 않은 잘못된 repo 형식은 거부한다', () => {
    expect(() =>
      validateEnv({ ...requiredEnv, AI_CLI_ENV_SYNC_REPO: 'invalid-repo' }),
    ).toThrow();
  });
});

describe('validateEnv SUBCONSCIOUS_JEV_* 양수 경계', () => {
  it.each([
    ['SUBCONSCIOUS_JEV_TIMEOUT_MS', '0'],
    ['SUBCONSCIOUS_JEV_PROMOTE_THRESHOLD', '0.0'],
    ['SUBCONSCIOUS_JEV_CONFIDENCE_THRESHOLD', '0.000'],
  ])('%s 가 %s 이면 거부한다', (key, value) => {
    expect(() => validateEnv({ ...requiredEnv, [key]: value })).toThrow();
  });

  it.each([
    ['SUBCONSCIOUS_JEV_TIMEOUT_MS', '01'],
    ['SUBCONSCIOUS_JEV_PROMOTE_THRESHOLD', '.1'],
    ['SUBCONSCIOUS_JEV_CONFIDENCE_THRESHOLD', '.1'],
  ])('%s 의 기존 양수 표현 %s 은 허용한다', (key, value) => {
    expect(() => validateEnv({ ...requiredEnv, [key]: value })).not.toThrow();
  });
});

describe('validateEnv JOB_FEED_* 빈 문자열 — @Type(() => Number) 이 0 으로 바꾸는 것을 막는다', () => {
  // @IsOptional 은 null/undefined 만 건너뛴다. 빈 문자열은 @Type(() => Number) 가
  // plainToInstance 단계에서 먼저 Number('')=0 으로 바꿔버려, "미설정(중립)"과
  // "0"이 구분되지 않는다 — 연차 0년차 오채점, JOB_FEED_DETAIL_LIMIT 은 @Min(1)
  // 위반으로 앱 부팅 자체가 실패한다(실측 확인). @Transform 으로 빈 문자열을
  // undefined 로 되돌려야 한다.
  const numericJobFeedKeys = [
    'JOB_FEED_YEARS',
    'JOB_FEED_MATCH_THRESHOLD',
    'JOB_FEED_GAP_ANALYSIS_TOP_N',
    'JOB_FEED_DETAIL_LIMIT',
  ] as const;

  it.each(numericJobFeedKeys)(
    '%s 가 빈 문자열이면 0 이 아니라 undefined 로 정규화된다',
    (key) => {
      const validated = stubOf<Record<string, unknown>>(
        validateEnv({
          ...requiredEnv,
          [key]: '',
        }),
      );
      expect(validated[key]).toBeUndefined();
    },
  );

  it('넷 다 빈 문자열이어도 검증을 통과하며 부팅을 막지 않는다', () => {
    expect(() =>
      validateEnv({
        ...requiredEnv,
        JOB_FEED_YEARS: '',
        JOB_FEED_MATCH_THRESHOLD: '',
        JOB_FEED_GAP_ANALYSIS_TOP_N: '',
        JOB_FEED_DETAIL_LIMIT: '',
      }),
    ).not.toThrow();
  });

  it('실제 값이 오면 여전히 숫자로 변환된다 — Transform 이 정상 값까지 지우면 안 된다', () => {
    const validated = validateEnv({
      ...requiredEnv,
      JOB_FEED_YEARS: '5',
    });
    expect(validated.JOB_FEED_YEARS).toBe(5);
  });
});

describe('validateEnv SUBCONSCIOUS_GATE_MODE', () => {
  it.each(['legacy', 'shadow', 'hybrid', ''])('%p 는 허용한다', (mode) => {
    expect(() =>
      validateEnv({ ...requiredEnv, SUBCONSCIOUS_GATE_MODE: mode }),
    ).not.toThrow();
  });

  it.each(['hybird', 'Hybrid'])(
    '오타·대소문자 차이 %p 는 legacy 로 조용히 접히지 않게 부팅에서 거부한다',
    (mode) => {
      expect(() =>
        validateEnv({ ...requiredEnv, SUBCONSCIOUS_GATE_MODE: mode }),
      ).toThrow();
    },
  );
});

describe('validateEnv PARAM_AUTO_TUNE_MODE', () => {
  it.each(['off', 'observe', 'apply', undefined])('%p 는 허용한다', (mode) => {
    expect(() =>
      validateEnv({ ...requiredEnv, PARAM_AUTO_TUNE_MODE: mode }),
    ).not.toThrow();
  });

  it('on 같은 오타는 부팅에서 거부한다', () => {
    expect(() =>
      validateEnv({ ...requiredEnv, PARAM_AUTO_TUNE_MODE: 'on' }),
    ).toThrow();
  });
});

describe('validateEnv 반응 트리거 이모지 이름', () => {
  it.each(['SLACK_INBOX_EMOJI', 'SLACK_PUSHPIN_REACTION_EMOJI'])(
    '%s 에 Slack 이모지 이름이 아닌 값이 오면 부팅을 막는다',
    (key) => {
      for (const value of ['👀', '눈알', ':eyes:', 'Eyes', '']) {
        expect(() => validateEnv({ ...requiredEnv, [key]: value })).toThrow();
      }
    },
  );

  it.each(['SLACK_INBOX_EMOJI', 'SLACK_PUSHPIN_REACTION_EMOJI'])(
    '%s 에 Slack 이모지 이름이 오면 허용한다',
    (key) => {
      for (const value of [
        'eyes',
        'raised_hand',
        '+1',
        '-1',
        'thumbsup::skin-tone-2',
      ]) {
        expect(() =>
          validateEnv({ ...requiredEnv, [key]: value }),
        ).not.toThrow();
      }
    },
  );
});

describe('validateEnv VACATION_YEARLY_GRANTED_DAYS', () => {
  it.each(['', '2027:20', '2027:20,2028:18.5'])('%j 은 허용한다', (value) => {
    expect(() =>
      validateEnv({ ...requiredEnv, VACATION_YEARLY_GRANTED_DAYS: value }),
    ).not.toThrow();
  });

  it.each(['2027', '2027:', '2027:20,', '2027:20, 2028:18', '27:20'])(
    '%j 은 거부한다',
    (value) => {
      expect(() =>
        validateEnv({ ...requiredEnv, VACATION_YEARLY_GRANTED_DAYS: value }),
      ).toThrow('VACATION_YEARLY_GRANTED_DAYS');
    },
  );
});
