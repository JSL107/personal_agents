// KRX 상장·상장폐지 목록이 다루는 시장. KRX 공시 화면이 주는 두 시장만 받는다 — MarketCode 는
// 해외 시장까지 포함해 넓으므로 쓰지 않는다. 값은 DB(ticker.krx_market)에 그대로 저장되는 문자열이다.
export enum KrxMarket {
  KOSPI = 'KOSPI',
  KOSDAQ = 'KOSDAQ',
}

export interface KrxListing {
  code: string;
  name: string;
  market: KrxMarket;
  sector: string | null;
  listedAt: Date | null;
}

export interface KrxDelisting {
  code: string;
  name: string;
  market: KrxMarket;
  delistedAt: Date;
  reason: string;
}
