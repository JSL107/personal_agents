import { KrxDelisting, KrxListing } from '../krx.type';

export const KRX_LISTING_SOURCE_PORT = Symbol('KRX_LISTING_SOURCE_PORT');
export const KRX_DELISTING_SOURCE_PORT = Symbol('KRX_DELISTING_SOURCE_PORT');

// KRX 상장법인 목록 원천.
export interface KrxListingSourcePort {
  fetchListings(): Promise<KrxListing[]>;
}

// KRX 상장폐지 이력 원천.
export interface KrxDelistingSourcePort {
  fetchDelistings(): Promise<KrxDelisting[]>;
}
