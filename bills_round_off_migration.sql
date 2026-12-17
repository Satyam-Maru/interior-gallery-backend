-- Adds round_off column to bills.
-- Run once in the Supabase SQL editor. Existing rows default to 0.

ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS round_off NUMERIC NOT NULL DEFAULT 0;
