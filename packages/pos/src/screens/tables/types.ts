import type { DiningTable, OrderView, TableState } from '@pos/shared';

export type StatusFilter = 'all' | 'free' | 'seated' | 'attention';
export type ViewDensity = 'standard' | 'compact';

export interface TableViewModel {
  table: DiningTable;
  zoneKey: string;
  state: TableState | undefined;
  orders: OrderView[];
  primaryOrder: OrderView | undefined;
  seated: boolean;
  free: boolean;
  reserved: boolean;
  unsent: boolean;
  needsAttention: boolean;
  totalSatang: number;
  guestCount: number | null;
}

export interface ZoneSummary {
  key: string;
  shortCode: string;
  label: string;
  isOthers?: boolean;
  tables: TableViewModel[];
  totalCount: number;
  seatedCount: number;
  reservedCount: number;
  freeCount: number;
  attentionCount: number;
  unsentCount: number;
  activeSalesSatang: number;
}
