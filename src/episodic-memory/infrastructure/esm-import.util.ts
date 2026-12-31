// tsc(commonjs)가 import() 를 require 로 다운레벨하지 못하도록 Function 으로 감싼 진짜 ESM dynamic import.
// @huggingface/transformers 는 ESM-only 라 require 로 로드하면 ERR_REQUIRE_ESM 발생.
// 어댑터와 파일을 나눈 이유: jest 는 이 import() 를 실행하지 못해 spec 이 이 모듈째 바꿔 끼운다.
export const importEsm = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<unknown>;
