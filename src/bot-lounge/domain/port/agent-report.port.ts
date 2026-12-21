import { AgentReport } from '../bot-lounge';

export const AGENT_REPORT_PORT = Symbol('AGENT_REPORT_PORT');

// 에이전트가 라운지에 올린 업무 보고를 잠시 보관한다. 협업 계획을 세울 때 "각자 지금 무엇을 하고 있는지" 맥락으로 쓴다.
export interface AgentReportPort {
  record(report: AgentReport): Promise<void>;
  listSince(sinceMs: number): Promise<AgentReport[]>;
}
