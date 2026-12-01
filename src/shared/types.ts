import type { Agorot } from './money';
import type { PricingRules, Totals } from './pricing';
import type { OrderStatus } from './status';

export type StockStatus = 'OK' | 'LOW' | 'OUT' | 'UNKNOWN';
export type LocationKind = 'AISLE' | 'DEPARTMENT' | 'STAFF' | 'NONE';
export type ImportStatus = 'pending' | 'ok' | 'partial' | 'failed';
export type OrderSource = 'operator' | 'intake';
export type UserRole = 'admin' | 'operator';

export interface StoreInfo {
  id: string;
  name: string;
  nameHe: string;
}

export interface AppSettings extends PricingRules {
  defaultStoreId: string;
  deliveryTimeText: string;
  businessName: string;
  intakeEnabled: boolean;
}

export interface UserDto {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface OrderSummary {
  id: string;
  number: number;
  status: OrderStatus;
  source: OrderSource;
  clientName: string;
  phone: string | null;
  email: string | null;
  address: string;
  storeId: string;
  deliveryDate: string | null;
  requestedDate: string | null;
  itemLines: number;
  packages: number;
  extraFee: Agorot;
  total: Agorot;
  importStatus: ImportStatus;
  stockIssueCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChildRef {
  itemNo: string;
  qty: number;
}

export interface OrderItemDto {
  id: number;
  position: number;
  itemNo: string;
  itemType: 'ART' | 'SPR' | 'UNKNOWN';
  name: string;
  description: string;
  imageUrl: string | null;
  qty: number;
  unitPrice: Agorot | null;
  familyPrice: Agorot | null;
  packagesPerUnit: number;
  children: ChildRef[];
  found: boolean;
}

export interface PickLineDto {
  id: number;
  itemNo: string;
  name: string;
  description: string;
  qtyRequired: number;
  stock: number | null;
  stockStatus: StockStatus;
  locationKind: LocationKind;
  locationLabel: string;
  aisle: string | null;
  bin: string | null;
  parents: string[];
  picked: boolean;
  checkedAt: string;
}

export interface OrderEventDto {
  id: number;
  at: string;
  actorName: string | null;
  type: string;
  data: Record<string, unknown>;
}

export interface OrderDetail extends OrderSummary {
  phoneNormalized: string | null;
  customerNotes: string | null;
  internalNotes: string | null;
  customerListUrl: string | null;
  customerListCode: string | null;
  workingListUrl: string | null;
  serviceFee: Agorot;
  manualTotal: Agorot | null;
  pricingRules: PricingRules;
  totals: Totals;
  importError: string | null;
  importedAt: string | null;
  availabilityCheckedAt: string | null;
  version: number;
  items: OrderItemDto[];
  pickLines: PickLineDto[];
  events: OrderEventDto[];
  duplicates: { id: string; number: number; status: OrderStatus; createdAt: string }[];
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
