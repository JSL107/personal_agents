import { InvestorFlowRow } from '../investor-flow.type';

export const INVESTOR_FLOW_SOURCE_PORT = Symbol('INVESTOR_FLOW_SOURCE_PORT');

// 종목별 투자자 수급 원천(현재 구현은 네이버 금융).
export interface InvestorFlowSourcePort {
  // throughDate(YYYY-MM-DD) 이하의 수급 행을 최신순으로 돌려준다.
  fetchRows(code: string, throughDate: string): Promise<InvestorFlowRow[]>;
}
