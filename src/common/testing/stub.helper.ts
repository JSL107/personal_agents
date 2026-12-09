import { ConfigService } from '@nestjs/config';

/**
 * 테스트 대역에 필요한 멤버만 채운 객체를 T 로 취급한다.
 * `x as unknown as T` 이중 단언을 대신한다 — 멤버 모양은 검사하지 않는다.
 */
export const stubOf = <T>(partial: object): T => partial as T;

/** 키별 값 표만 돌려주는 ConfigService. 표에 없는 키는 undefined (기본값 인자는 무시). */
export const configStub = (
  values: Record<string, unknown> = {},
): ConfigService =>
  stubOf<ConfigService>({ get: (key: string) => values[key] });
