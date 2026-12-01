export const ORDER_STATUSES = ['NEW', 'REVIEWING', 'CONFIRMED', 'PURCHASED', 'DELIVERED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STATUS_LABELS: Record<OrderStatus, string> = {
  NEW: 'New',
  REVIEWING: 'Reviewing',
  CONFIRMED: 'Confirmed',
  PURCHASED: 'Purchased',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

/**
 * Allowed lifecycle transitions. Backward moves exist so an operator can undo a
 * mistaken click; leaving a terminal state (DELIVERED/CANCELLED) needs a reason.
 */
export const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  NEW: ['REVIEWING', 'CONFIRMED', 'CANCELLED'],
  REVIEWING: ['NEW', 'CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['REVIEWING', 'PURCHASED', 'CANCELLED'],
  PURCHASED: ['CONFIRMED', 'DELIVERED', 'CANCELLED'],
  DELIVERED: ['PURCHASED'],
  CANCELLED: ['NEW'],
};

export const TERMINAL_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED'];

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function transitionNeedsReason(from: OrderStatus, to: OrderStatus): boolean {
  return to === 'CANCELLED' || TERMINAL_STATUSES.includes(from);
}

export const QUEUES = {
  work: ['CONFIRMED', 'PURCHASED'],
  new: ['NEW'],
  active: ['NEW', 'REVIEWING', 'CONFIRMED', 'PURCHASED'],
  archive: ['DELIVERED', 'CANCELLED'],
  all: [...ORDER_STATUSES],
} as const satisfies Record<string, readonly OrderStatus[]>;

export type QueueId = keyof typeof QUEUES;
export const QUEUE_IDS = Object.keys(QUEUES) as QueueId[];

export const QUEUE_LABELS: Record<QueueId, string> = {
  work: 'Work',
  new: 'New',
  active: 'Active',
  archive: 'Archive',
  all: 'All',
};
