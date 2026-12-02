import { z } from 'zod';
import type { Queryable } from '../db/pool';
import { DEFAULT_PRICING } from '../../shared/pricing';
import { isKnownStore } from '../../shared/stores';
import type { AppSettings } from '../../shared/types';

export const DEFAULT_SETTINGS: AppSettings = {
  ...DEFAULT_PRICING,
  defaultStoreId: '613',
  maxPackageSideCm: 220,
  deliveryTimeText: '9:00–11:00 PM',
  businessName: 'The IKEA Guy',
  intakeEnabled: true,
};

const money = z.number().int().min(0).max(10_000_000);

export const settingsSchema = z.object({
  serviceFeeDefault: money,
  freeItemLines: z.number().int().min(0).max(500),
  extraItemFee: money,
  roundingStep: z.number().int().min(0).max(100_000),
  stairFeeFirstFloor: money,
  stairFeePerExtraFloor: money,
  maxPackageSideCm: z.number().int().min(50).max(1000),
  defaultStoreId: z.string().refine(isKnownStore, 'Unknown IKEA store'),
  deliveryTimeText: z.string().trim().max(60),
  businessName: z.string().trim().min(1).max(60),
  intakeEnabled: z.boolean(),
});

export async function getSettings(db: Queryable): Promise<AppSettings> {
  const { rows } = await db.query<{ data: Partial<AppSettings> }>('SELECT data FROM app_settings WHERE id = 1');
  // Stored values override defaults; new settings added in later versions get their default.
  const merged = { ...DEFAULT_SETTINGS, ...(rows[0]?.data ?? {}) };
  const parsed = settingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function saveSettings(db: Queryable, data: AppSettings, userId: string): Promise<AppSettings> {
  const valid = settingsSchema.parse(data);
  await db.query(
    `INSERT INTO app_settings (id, data, updated_at, updated_by) VALUES (1, $1, now(), $2)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [JSON.stringify(valid), userId],
  );
  return valid;
}
