import { isNonEmptyString, isRecord } from '../../common/util/type-guard.util';
import {
  HerdrSendPayload,
  HerdrState,
  HerdrStatusEvent,
  HerdrTerminal,
} from './herdr-terminal.type';

const STATES = Object.values(HerdrState);

const readState = (value: unknown): HerdrState | null =>
  STATES.find((state) => state === value) ?? null;

const readText = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value;
};

const readNumber = (value: unknown): number | null => {
  if (typeof value !== 'number') {
    return null;
  }
  return value;
};

export const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// `hc events --json` 한 줄. 상태 변화가 아니면(스냅샷·제목·크기·heartbeat) null.
export const parseStatusEvent = (line: string): HerdrStatusEvent | null => {
  const message = parseJson(line);
  if (!isRecord(message) || !isRecord(message.params)) {
    return null;
  }
  const { type, terminal, data } = message.params;
  if (type !== 'status' || !isNonEmptyString(terminal) || !isRecord(data)) {
    return null;
  }
  const status = isRecord(data.status) ? data.status : {};
  const state = readState(status.state);
  const stateChangedMs = readNumber(data.status_ms);
  if (state === null || stateChangedMs === null) {
    return null;
  }
  const app = readText(status.app) || null;
  return { address: terminal, app, state, stateChangedMs };
};

// terminal.get 결과. 모양이 다르면 null.
export const parseTerminal = (value: unknown): HerdrTerminal | null => {
  if (!isRecord(value) || !isNonEmptyString(value.address)) {
    return null;
  }
  const createdMs = readNumber(value.created_ms);
  if (createdMs === null) {
    return null;
  }
  const status = isRecord(value.status) ? value.status : {};
  const foreground = isRecord(value.foreground) ? value.foreground : {};
  const isLive = value.state === 'live';
  const cwd = readText(foreground.cwd) || readText(value.cwd);
  const app = readText(status.app) || null;
  return {
    address: value.address,
    createdMs,
    isLive,
    title: readText(value.title),
    cwd,
    app,
    state: readState(status.state),
    message: readText(status.msg),
    stateChangedMs: readNumber(value.status_ms),
  };
};

// 승인 카드에 저장한 JSON 을 읽는다. 모양이 다르면 null.
export const parseSendPayload = (value: unknown): HerdrSendPayload | null => {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.address) ||
    !isNonEmptyString(value.text) ||
    typeof value.createdMs !== 'number'
  ) {
    return null;
  }
  return {
    address: value.address,
    createdMs: value.createdMs,
    text: value.text,
  };
};
