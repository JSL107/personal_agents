// PR 「한눈에 보기」 — 코드가 아니라 쓰는 사람의 경험과 업무 규칙이 어떻게 바뀌는지.
// evidence 는 원장에만 남긴다. 줄 번호가 자주 틀려(시험 44건 중 다수) 코멘트에는 싣지 않는다.

export enum PrGlanceChange {
  CHANGED = 'changed',
  NONE = 'none',
}

export interface PrGlanceStep {
  emoji: string;
  text: string;
  evidence: string;
}

export interface PrGlanceScene {
  title: string;
  situation: string;
  // 비어 있으면 이전 동작을 확인하지 못한 것이다.
  before: PrGlanceStep[];
  after: PrGlanceStep[];
}

export interface PrGlanceRule {
  name: string;
  before: string;
  after: string;
  evidence: string;
}

export interface PrGlanceLimitation {
  text: string;
  evidence: string;
}

export interface PrGlanceMismatch {
  claim: string;
  actual: string;
  evidence: string;
}

export interface PrGlance {
  change: PrGlanceChange;
  noneReason: string;
  headline: string;
  scenes: PrGlanceScene[];
  rules: PrGlanceRule[];
  stillNot: PrGlanceLimitation[];
  questions: string[];
  mismatches: PrGlanceMismatch[];
}

export enum PrGlanceStatus {
  GENERATED = 'GENERATED',
  FAILED = 'FAILED',
}

export interface PrGlanceGenerated {
  status: PrGlanceStatus.GENERATED;
  glance: PrGlance;
}

export interface PrGlanceFailed {
  status: PrGlanceStatus.FAILED;
  reason: string;
}

export type PrGlanceResult = PrGlanceGenerated | PrGlanceFailed;
