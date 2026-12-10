// KRX 상장·상장폐지 목록이 다루는 시장. KRX 공시 화면이 주는 두 시장만 받는다 — MarketCode 는
// 해외 시장까지 포함해 넓으므로 쓰지 않는다.
export type KrxMarket =
  // eslint-disable-next-line no-restricted-syntax -- KRX mapper·client 가 리터럴로 쓰는 기존 타입을 domain 으로 옮겼다. enum 전환은 이동 PR 범위 밖이다.
  'KOSPI' | 'KOSDAQ';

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
