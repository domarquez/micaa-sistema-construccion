-- Plan MICAA Pro (freemium). Additive only: new nullable columns on users.
-- No drops, no NOT NULL on existing rows, no data rewrites. Apply BEFORE deploying the code
-- that selects these columns. Never use drizzle push for this.

ALTER TABLE users ADD COLUMN IF NOT EXISTS plan text;                      -- 'free' | 'pro' (NULL = free)
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_period text;               -- 'mensual' | 'anual' (last activated)
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_paid_until timestamptz;    -- Pro valid until (auto-expires)
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_activated_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_activated_by integer;      -- admin users.id
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_requested_at timestamptz;  -- user tapped «Suscribirme»
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_requested_period text;     -- 'mensual' | 'anual'

COMMENT ON COLUMN users.plan_paid_until IS 'MICAA Pro: válido hasta esta fecha; después vuelve a Gratis solo.';
