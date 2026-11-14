-- ============================================================
-- Migration: Add optional size to products
-- Run this in your Supabase SQL Editor
-- Stored as "width,height" (e.g. '12,24' or '2.5,4'); NULL when not set
-- ============================================================

ALTER TABLE products ADD COLUMN IF NOT EXISTS size TEXT;

-- Enforce the "number,number" format
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_size_format_check;
ALTER TABLE products ADD CONSTRAINT products_size_format_check
  CHECK (size IS NULL OR size ~ '^\d+(\.\d+)?,\d+(\.\d+)?$');

-- ============================================================
-- Backfill: old products have names like 'Black screw 13*6'.
-- Take the last word of the name, split on '*': width first, height second.
-- The size is then removed from the name ('Black screw 13*6' -> 'Black screw').
-- Only rows without a size, with a valid 'number*number' last word, and at least
-- one other word in the name are touched (so a name is never left empty).
-- ============================================================

UPDATE products
SET size = split_part(substring(btrim(name) from '(\S+)$'), '*', 1)
        || ','
        || split_part(substring(btrim(name) from '(\S+)$'), '*', 2),
    name = btrim(regexp_replace(btrim(name), '\s*\S+$', ''))
WHERE size IS NULL
  AND btrim(name) ~ '\s'
  AND substring(btrim(name) from '(\S+)$') ~ '^\d+(\.\d+)?\*\d+(\.\d+)?$';

-- Optional: preview the result
-- SELECT name, size FROM products WHERE size IS NOT NULL ORDER BY name;
