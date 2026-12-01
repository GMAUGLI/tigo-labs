-- TIGO Labs initial schema. Money columns are integer agorot (1 ILS = 100).

CREATE TABLE app_user (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email) AND position('@' in email) > 1),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  role          text NOT NULL CHECK (role IN ('admin', 'operator')),
  password_hash text NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

-- Only a SHA-256 of the session token is stored, so a database leak does not leak sessions.
CREATE TABLE user_session (
  token_hash   text PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  csrf_token   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  user_agent   text
);
CREATE INDEX user_session_user_idx ON user_session (user_id);
CREATE INDEX user_session_expires_idx ON user_session (expires_at);

CREATE TABLE app_settings (
  id         smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES app_user(id) ON DELETE SET NULL
);

CREATE SEQUENCE order_number_seq START WITH 1001;

CREATE TABLE customer_order (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number                  integer NOT NULL UNIQUE DEFAULT nextval('order_number_seq'),
  status                  text NOT NULL DEFAULT 'NEW'
                          CHECK (status IN ('NEW', 'REVIEWING', 'CONFIRMED', 'PURCHASED', 'DELIVERED', 'CANCELLED')),
  source                  text NOT NULL CHECK (source IN ('operator', 'intake')),
  client_name             text NOT NULL CHECK (length(client_name) BETWEEN 1 AND 120),
  phone                   text CHECK (length(phone) <= 40),
  phone_normalized        text,
  email                   text CHECK (length(email) <= 200),
  address                 text NOT NULL CHECK (length(address) BETWEEN 1 AND 300),
  customer_notes          text CHECK (length(customer_notes) <= 2000),
  internal_notes          text CHECK (length(internal_notes) <= 4000),
  customer_list_url       text CHECK (length(customer_list_url) <= 500),
  customer_list_code      text,
  working_list_url        text CHECK (length(working_list_url) <= 500),
  store_id                text NOT NULL,
  delivery_date           date,
  service_fee             integer NOT NULL CHECK (service_fee >= 0),
  manual_total            integer CHECK (manual_total > 0),
  pricing_rules           jsonb NOT NULL,
  ikea_total              integer NOT NULL DEFAULT 0,
  item_lines              integer NOT NULL DEFAULT 0,
  packages                integer NOT NULL DEFAULT 0,
  extra_fee               integer NOT NULL DEFAULT 0,
  stock_issue_count       integer NOT NULL DEFAULT 0,
  import_status           text NOT NULL DEFAULT 'pending' CHECK (import_status IN ('pending', 'ok', 'partial', 'failed')),
  import_error            text,
  imported_at             timestamptz,
  availability_checked_at timestamptz,
  idempotency_key         text UNIQUE,
  version                 integer NOT NULL DEFAULT 1,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_present CHECK (phone IS NOT NULL OR email IS NOT NULL)
);
CREATE INDEX customer_order_status_idx ON customer_order (status, created_at DESC);
CREATE INDEX customer_order_created_idx ON customer_order (created_at DESC);
CREATE INDEX customer_order_list_code_idx ON customer_order (customer_list_code);
CREATE INDEX customer_order_phone_idx ON customer_order (phone_normalized);

CREATE TABLE order_item (
  id                bigserial PRIMARY KEY,
  order_id          uuid NOT NULL REFERENCES customer_order(id) ON DELETE CASCADE,
  position          integer NOT NULL,
  item_no           text NOT NULL CHECK (item_no ~ '^[0-9]{8}$'),
  item_type         text NOT NULL CHECK (item_type IN ('ART', 'SPR', 'UNKNOWN')),
  name              text NOT NULL,
  description       text NOT NULL DEFAULT '',
  image_url         text,
  qty               integer NOT NULL CHECK (qty BETWEEN 1 AND 999),
  unit_price        integer CHECK (unit_price >= 0),
  family_price      integer CHECK (family_price >= 0),
  packages_per_unit integer NOT NULL DEFAULT 0 CHECK (packages_per_unit >= 0),
  children          jsonb NOT NULL DEFAULT '[]',
  found             boolean NOT NULL,
  UNIQUE (order_id, position),
  UNIQUE (order_id, item_no)
);

CREATE TABLE order_pick_line (
  id             bigserial PRIMARY KEY,
  order_id       uuid NOT NULL REFERENCES customer_order(id) ON DELETE CASCADE,
  item_no        text NOT NULL,
  name           text NOT NULL,
  description    text NOT NULL DEFAULT '',
  qty_required   integer NOT NULL CHECK (qty_required > 0),
  stock          integer,
  stock_status   text NOT NULL CHECK (stock_status IN ('OK', 'LOW', 'OUT', 'UNKNOWN')),
  location_kind  text NOT NULL CHECK (location_kind IN ('AISLE', 'DEPARTMENT', 'STAFF', 'NONE')),
  location_label text NOT NULL,
  aisle          text,
  bin            text,
  parents        text[] NOT NULL DEFAULT '{}',
  picked         boolean NOT NULL DEFAULT false,
  checked_at     timestamptz NOT NULL,
  UNIQUE (order_id, item_no)
);

CREATE TABLE order_event (
  id       bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES customer_order(id) ON DELETE CASCADE,
  at       timestamptz NOT NULL DEFAULT now(),
  actor_id uuid REFERENCES app_user(id) ON DELETE SET NULL,
  type     text NOT NULL,
  data     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX order_event_order_idx ON order_event (order_id, at);
