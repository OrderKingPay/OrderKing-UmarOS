-- Migration 0008: Onboarding KYC & Settlement Banking Column Parity
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS fssai_expiry_date text DEFAULT '';
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS bank_holder text DEFAULT '';
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS fbo_name text DEFAULT '';
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS city text DEFAULT '';
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS fssai_license_number text DEFAULT '';
