-- Adds GST / invoice / freight details to bills.
-- Run once in the Supabase SQL editor. Existing rows get the defaults,
-- so their net_amount is unchanged.

ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS is_gst_bill     BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS cgst_percent    NUMERIC NOT NULL DEFAULT 0 CHECK (cgst_percent BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS sgst_percent    NUMERIC NOT NULL DEFAULT 0 CHECK (sgst_percent BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS invoice_number  TEXT,
  ADD COLUMN IF NOT EXISTS freight_charges NUMERIC NOT NULL DEFAULT 0 CHECK (freight_charges >= 0);
