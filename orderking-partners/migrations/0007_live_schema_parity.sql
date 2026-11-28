-- Migration 0007: Live Production Schema Parity Harmonization
-- Idempotent compatibility shims aligning shared PostgreSQL tables with orderking-partners queries.

ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS logo_image text;
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS cover_image text;
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS logo_url text;
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS cover_url text;
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS verification_note text NOT NULL DEFAULT '';
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS admin_hours_override boolean NOT NULL DEFAULT false;

UPDATE restaurants
SET logo_url = logo_image
WHERE (logo_url IS NULL OR btrim(logo_url) = '')
  AND logo_image IS NOT NULL
  AND btrim(logo_image) <> '';

UPDATE restaurants
SET cover_url = cover_image
WHERE (cover_url IS NULL OR btrim(cover_url) = '')
  AND cover_image IS NOT NULL
  AND btrim(cover_image) <> '';

ALTER TABLE addons ADD COLUMN IF NOT EXISTS restaurant_id text;
ALTER TABLE addons ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '';
ALTER TABLE addons ADD COLUMN IF NOT EXISTS name_en text;
ALTER TABLE addons ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

UPDATE addons
SET name = name_en
WHERE (name IS NULL OR btrim(name) = '')
  AND name_en IS NOT NULL
  AND btrim(name_en) <> '';

ALTER TABLE promotions ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS name_en text;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS code text;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS funder text NOT NULL DEFAULT 'RESTAURANT';
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS funded_by text;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS percent_off integer;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS item_id text;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT false;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS active boolean;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS assumed_orders_per_day integer NOT NULL DEFAULT 10;
ALTER TABLE promotions ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

UPDATE promotions
SET name = COALESCE(NULLIF(name_en, ''), code)
WHERE name IS NULL
  AND (name_en IS NOT NULL OR code IS NOT NULL);

UPDATE promotions
SET funder = UPPER(funded_by)
WHERE funded_by IS NOT NULL
  AND (funder IS NULL OR funder = 'RESTAURANT');

UPDATE promotions
SET is_active = COALESCE(active, false)
WHERE active IS NOT NULL;

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS restaurant_id text;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS item_name text;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS name_snapshot text;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS variant_name text;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS special_instructions text;

UPDATE order_items
SET item_name = name_snapshot
WHERE item_name IS NULL
  AND name_snapshot IS NOT NULL;

ALTER TABLE ledger_entries ADD COLUMN IF NOT EXISTS batch_id text;

ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS ticket_number text;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'OTHER';
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'NORMAL';
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS order_id text;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS attachment_url text;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS ai_resolution_summary text;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS resolution_code text;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS admin_assigned_to text;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS admin_notes text;
ALTER TABLE partner_support_tickets ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS app_configurations (
  key text PRIMARY KEY,
  value_json jsonb NOT NULL,
  category text NOT NULL DEFAULT 'general',
  description text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
