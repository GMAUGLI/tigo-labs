-- Business rules ported from TIGO Stable's Apps Script.

-- Stair carrying: client's answers + optional operator override (0 = waived).
ALTER TABLE customer_order
  ADD COLUMN apartment_floor text CHECK (apartment_floor IN ('0','1','2','3','4','5','6','7','8','9','10+','other')),
  ADD COLUMN elevator text CHECK (elevator IN ('yes','no','unsure')),
  ADD COLUMN stair_fee_override integer CHECK (stair_fee_override >= 0),
  -- Effective stair fee maintained with the other totals; NULL = pending the operator's decision.
  ADD COLUMN stair_fee integer CHECK (stair_fee >= 0),
  ADD COLUMN shopping_date_flag text CHECK (shopping_date_flag IN ('FLEXIBLE','NEEDS_RESCHEDULE')),
  ADD COLUMN total_final boolean NOT NULL DEFAULT true;

-- Unknown package count is NULL, never 0.
ALTER TABLE order_item ALTER COLUMN packages_per_unit DROP NOT NULL,
  ALTER COLUMN packages_per_unit DROP DEFAULT,
  ADD COLUMN set_stock integer,
  ADD COLUMN set_stock_status text CHECK (set_stock_status IN ('LOW','OUT'));

-- Logistics per article: gross weight of one unit (all packages) and longest package side.
ALTER TABLE order_pick_line
  ADD COLUMN unit_weight_g integer CHECK (unit_weight_g >= 0),
  ADD COLUMN max_side_mm integer CHECK (max_side_mm >= 0);
