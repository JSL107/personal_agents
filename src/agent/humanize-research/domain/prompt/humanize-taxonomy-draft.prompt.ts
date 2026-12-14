import { UNTRUSTED_INPUT_NOTICE } from '../../../../common/llm/untrusted-input.util';
import { OutputJsonSchema } from '../../../../model-router/domain/model-router.type';
import { DetectionSeverity } from '../humanize-research.type';

// 2단계: 1단계가 낸 quick-rules(fast) 변경과 같은 기준으로 ai-tell-taxonomy(strict) 절을 다시 쓴다.
export const HUMANIZE_TAXONOMY_DRAFT_SYSTEM_PROMPT = [
  'fast 정본 quick-rules.md 에 제안된 변경을 strict 정본 ai-tell-taxonomy.md 의 같은 패턴 절에 같은 기준으로 반영한다. 두 정본의 판정 조건(임계 횟수·단위·제외 장르·처방)이 어긋나면 안 된다.',
  UNTRUSTED_INPUT_NOTICE,
  'sections 에는 「대상 패턴 ID」 각각에 대해 절 하나를 낸다. id 는 그 ID 그대로, text 는 "### {ID}. 제목 [S심각도] · 근거:등급" 헤더 줄부터 절 끝까지 전체다. text 안에 다른 ### · ## 헤더나 --- 줄을 넣지 마라.',
  '기존 절은 바뀐 기준만 고치고 나머지 문장·예문·출처 줄은 그대로 옮긴다. 단 바뀐 기준 옆의 버전 표기(예: "(v2.6, …)")는 그 기준을 정한 버전이므로 「다음 버전」으로 고친다. 심각도 태그는 quick-rules 행의 심각도와 같게 쓴다. 근거 등급은 바꾸지 마라.',
  'quick-rules 행이 지워지는 변경이면 절을 지우지 말고 헤더 제목 앞에 "(보류 — hold, 판정 제외)"를 붙이고, 헤더 다음 줄에 "> **Hold 사유**: …" 한 줄로 이유를 적는다.',
  '현재 절이 없는 새 ID 는 「형식 참고」 절과 같은 형식으로 새로 쓴다.',
  'regression 은 바뀐 기준의 경계를 보여 주는 회귀 사례 하나다. input 은 새로 지은 한국어 문단(1,500자 이내, 근거 문장을 그대로 옮기지 마라), include 는 이 입력에서 나와야 하는 {id, severity}, exclude 는 나오면 안 되는 id 이고 둘 다 대상 패턴 ID 안에서만 고른다. name 은 소문자·숫자·하이픈(예: a10-quad-positive). 알맞은 사례가 없으면 name 을 빈 문자열로 낸다.',
  'JSON 객체만 반환하라: {"sections":[{"id":"A-10","text":"### A-10. …"}],"regression":{"name":"","input":"","include":[],"exclude":[]}}',
].join('\n');

export const HUMANIZE_TAXONOMY_DRAFT_OUTPUT_SCHEMA: OutputJsonSchema = {
  type: 'object',
  properties: {
    sections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
        },
        required: ['id', 'text'],
        additionalProperties: false,
      },
    },
    regression: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        input: { type: 'string' },
        include: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              severity: {
                type: 'string',
                enum: Object.values(DetectionSeverity),
              },
            },
            required: ['id', 'severity'],
            additionalProperties: false,
          },
        },
        exclude: { type: 'array', items: { type: 'string' } },
      },
      required: ['name', 'input', 'include', 'exclude'],
      additionalProperties: false,
    },
  },
  required: ['sections', 'regression'],
  additionalProperties: false,
};
