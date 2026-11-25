/** The runway as the public page shows it: aggregates only, worked out on the server so the page and the being agree. */
export interface PublicRunway {
  /** Days of thought left at the recent net pace; null when earnings cover spending or nothing is being spent. */
  days: number | null;
  /** The day it would hibernate at that pace (YYYY-MM-DD, island time). */
  untilDay: string | null;
  /** Earnings cover its thinking right now. */
  selfSufficient: boolean;
  hibernating: boolean;
  /** What an example gift adds, after the store's fee. */
  gift: { usd: number; days: number } | null;
  /** Where to support it: the open tip jar, else the membership. */
  supportUrl: string | null;
}
