-- ============================================================
-- Migration: Create or Update party_transactions table
-- Run this in your Supabase SQL Editor
-- ============================================================

CREATE TABLE IF NOT EXISTS party_transactions (
  id               BIGSERIAL PRIMARY KEY,
  company_id       TEXT        NOT NULL CHECK (company_id IN ('acp', 'handles', 'interior')),
  party_id         BIGINT      NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  type             TEXT        NOT NULL CHECK (type IN ('payment', 'discount')),
  amount           NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  payment_mode     TEXT        DEFAULT 'cash',
  transaction_date TIMESTAMPTZ NOT NULL DEFAULT now(),
  note             TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ensure payment_mode exists if table was already created
ALTER TABLE party_transactions ADD COLUMN IF NOT EXISTS payment_mode TEXT DEFAULT 'cash';

-- Index for fast ledger lookups by party + company + date
CREATE INDEX IF NOT EXISTS idx_party_txns_party_company_date
  ON party_transactions (company_id, party_id, transaction_date DESC);
