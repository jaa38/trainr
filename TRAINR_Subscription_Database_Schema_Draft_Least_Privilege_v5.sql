-- TRAINR Subscription & Entitlement Database
-- VERSION 6 DRAFT — additive extension of the supplied v5 source.
-- DO NOT APPLY TO A DATABASE. Snapshot application remains an implementation gate.
-- DRAFT SPECIFICATION ONLY — DO NOT APPLY TO A DATABASE.
-- Prepared after architecture approval in principle.
--
-- v6 DRAFT: incorporates approved product/lifecycle decisions and extends v5.
-- Still not production-ready: see the v6 implementation gates after COMMIT.
-- Approved policies incorporated:
-- * RevenueCat aliases/transfers never automatically reassign ambiguous ownership.
-- * Creator requires its own active subscription and an active base Premium entitlement.
-- * Verified grace-period access continues until its verified expiry.
-- * Billing retry alone does not grant access.
-- * Refund/revocation follows verified provider state; original transaction evidence is retained.
-- * Snapshot generations protect against out-of-order worker completion.
-- * Ownership FKs target public.profiles(id), whose id references auth.users(id).
-- Pending: final usage quotas, retention schedule, operational SLOs and monitoring.
--
-- This draft separates:
--   (a) authenticated webhook ingestion,
--   (b) provider snapshot retrieval/normalisation in a trusted Edge Function,
--   (c) transactional application of verified state in PostgreSQL.
--
-- The RevenueCat REST API secret must never be placed in PostgreSQL or the mobile app.
-- RevenueCat webhook authentication must happen in the Edge Function before ingestion.
-- RevenueCat currently recommends syncing a subscriber snapshot after webhook receipt.

BEGIN;

CREATE TABLE IF NOT EXISTS public.subscription_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_code text NOT NULL UNIQUE,
  name text NOT NULL,
  product_type text NOT NULL
    CHECK (product_type IN ('gym_goer_premium', 'trainer_premium', 'creator')),
  description text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.subscription_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL
    REFERENCES public.subscription_products(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  store text NOT NULL CHECK (store IN ('app_store', 'play_store')),
  store_product_id text NOT NULL,
  billing_interval text NOT NULL CHECK (billing_interval IN ('monthly', 'annual')),
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  currency_code text NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  price_minor bigint CHECK (price_minor IS NULL OR price_minor >= 0),
  is_active boolean NOT NULL DEFAULT true,
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscription_prices_valid_period_check
    CHECK (effective_until IS NULL OR effective_until > effective_from),
  CONSTRAINT subscription_prices_store_product_unique
    UNIQUE (provider, store, store_product_id, country_code)
);

CREATE INDEX IF NOT EXISTS subscription_prices_product_active_idx
  ON public.subscription_prices (product_id, is_active);
CREATE INDEX IF NOT EXISTS subscription_prices_market_idx
  ON public.subscription_prices (country_code, currency_code, is_active);

-- One row per RevenueCat App User ID. Aliases are represented as separate rows.
-- Do not automatically reassign a mapped App User ID when an event conflicts.
CREATE TABLE IF NOT EXISTS public.billing_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  app_user_id text NOT NULL,
  identity_status text NOT NULL DEFAULT 'linked'
    CHECK (identity_status IN ('linked', 'unlinked', 'conflicted', 'pending_review')),
  linked_at timestamptz NOT NULL DEFAULT now(),
  unlinked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_customers_provider_app_user_unique
    UNIQUE (provider, app_user_id),
  CONSTRAINT billing_customers_link_state_check
    CHECK (
      (identity_status = 'linked' AND unlinked_at IS NULL)
      OR
      (identity_status <> 'linked')
    )
);

CREATE INDEX IF NOT EXISTS billing_customers_user_provider_idx
  ON public.billing_customers (user_id, provider);
CREATE INDEX IF NOT EXISTS billing_customers_status_idx
  ON public.billing_customers (identity_status);

CREATE TABLE IF NOT EXISTS public.user_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL
    REFERENCES public.subscription_products(id) ON DELETE RESTRICT,
  billing_customer_id uuid NOT NULL
    REFERENCES public.billing_customers(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  store text NOT NULL
    CHECK (store IN ('app_store', 'play_store')),
  provider_subscription_id text,
  original_transaction_id text,
  latest_transaction_id text,
  store_product_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('production', 'sandbox')),
  status text NOT NULL CHECK (
    status IN (
      'pending', 'active', 'cancelled', 'grace_period',
      'billing_retry', 'expired', 'refunded', 'revoked'
    )
  ),
  auto_renew_enabled boolean,
  started_at timestamptz,
  current_period_started_at timestamptz,
  expires_at timestamptz,
  grace_period_expires_at timestamptz,
  billing_retry_started_at timestamptz,
  cancelled_at timestamptz,
  refunded_at timestamptz,
  revoked_at timestamptz,
  last_provider_event_at timestamptz,
  last_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_subscriptions_period_check
    CHECK (
      current_period_started_at IS NULL
      OR expires_at IS NULL
      OR expires_at > current_period_started_at
    )
);

CREATE INDEX IF NOT EXISTS user_subscriptions_user_status_idx
  ON public.user_subscriptions (user_id, status);
CREATE INDEX IF NOT EXISTS user_subscriptions_expiry_idx
  ON public.user_subscriptions (status, expires_at);
CREATE INDEX IF NOT EXISTS user_subscriptions_lineage_idx
  ON public.user_subscriptions (provider, store, environment, original_transaction_id);

CREATE UNIQUE INDEX IF NOT EXISTS user_subscriptions_provider_lineage_unique
  ON public.user_subscriptions (provider, store, environment, original_transaction_id)
  WHERE original_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS user_subscriptions_customer_idx
  ON public.user_subscriptions (billing_customer_id);

CREATE TABLE IF NOT EXISTS public.billing_provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  provider_event_id text NOT NULL
    CHECK (length(btrim(provider_event_id)) BETWEEN 1 AND 255),
  event_type text NOT NULL
    CHECK (length(btrim(event_type)) BETWEEN 1 AND 100),
  app_user_id text
    CHECK (app_user_id IS NULL OR length(btrim(app_user_id)) BETWEEN 1 AND 255),
  original_app_user_id text
    CHECK (original_app_user_id IS NULL OR length(btrim(original_app_user_id)) BETWEEN 1 AND 255),
  aliases text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(aliases) <= 100),
  transferred_from text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(transferred_from) <= 100),
  transferred_to text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(transferred_to) <= 100),
  resolved_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_timestamp_ms bigint NOT NULL CHECK (event_timestamp_ms > 0),
  payload_hash text NOT NULL
    CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  payload_snapshot jsonb NOT NULL
    CHECK (jsonb_typeof(payload_snapshot) = 'object'),
  processing_status text NOT NULL DEFAULT 'received'
    CHECK (
      processing_status IN (
        'received', 'processing', 'processed',
        'failed', 'dead_letter', 'reconciliation_required'
      )
    ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_retry_at timestamptz,
  locked_by text,
  claim_token uuid,
  lease_expires_at timestamptz,
  processing_started_at timestamptz,
  last_attempt_at timestamptz,
  processed_at timestamptz,
  dead_lettered_at timestamptz,
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_provider_events_provider_event_unique
    UNIQUE (provider, provider_event_id),
  CONSTRAINT billing_provider_events_lease_check
    CHECK (
      (processing_status = 'processing'
        AND locked_by IS NOT NULL
        AND claim_token IS NOT NULL
        AND lease_expires_at IS NOT NULL)
      OR
      (processing_status <> 'processing'
        AND locked_by IS NULL
        AND claim_token IS NULL
        AND lease_expires_at IS NULL)
    ),
  CONSTRAINT billing_provider_events_processed_at_check
    CHECK (
      (processing_status = 'processed') = (processed_at IS NOT NULL)
    ),
  CONSTRAINT billing_provider_events_dead_lettered_at_check
    CHECK (
      (processing_status = 'dead_letter') = (dead_lettered_at IS NOT NULL)
    ),
  CONSTRAINT billing_provider_events_retry_schedule_check
    CHECK (
      (processing_status = 'failed') = (next_retry_at IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS billing_provider_events_retry_idx
  ON public.billing_provider_events (processing_status, next_retry_at, received_at);
CREATE INDEX IF NOT EXISTS billing_provider_events_app_user_time_idx
  ON public.billing_provider_events (app_user_id, event_timestamp_ms DESC);
CREATE INDEX IF NOT EXISTS billing_provider_events_resolved_user_time_idx
  ON public.billing_provider_events (resolved_user_id, event_timestamp_ms DESC);

CREATE TABLE IF NOT EXISTS public.subscription_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL
    REFERENCES public.user_subscriptions(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  store text NOT NULL CHECK (store IN ('app_store', 'play_store')),
  environment text NOT NULL CHECK (environment IN ('production', 'sandbox')),
  transaction_id text NOT NULL,
  original_transaction_id text,
  provider_event_id text,
  transaction_type text NOT NULL
    CHECK (transaction_type IN ('purchase', 'renewal', 'product_change', 'refund', 'revocation')),
  transaction_status text NOT NULL
    CHECK (transaction_status IN ('verified', 'refunded', 'revoked', 'reversed', 'reconciliation_required')),
  product_id uuid NOT NULL
    REFERENCES public.subscription_products(id) ON DELETE RESTRICT,
  store_product_id text NOT NULL,
  amount_in_purchased_currency numeric(18,6),
  amount_usd numeric(18,6),
  currency_code text CHECK (currency_code IS NULL OR currency_code ~ '^[A-Z]{3}$'),
  purchased_at timestamptz,
  period_starts_at timestamptz,
  period_ends_at timestamptz,
  refund_reversed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Provider-reported amounts are informational and may be negative for refunds.
  -- They are not a TRAINR accounting ledger. A refund reversal restores the
  -- original transaction's status and records when the reversal was observed.
  CONSTRAINT subscription_transactions_refund_reversal_check
    CHECK (
      (transaction_status = 'reversed' AND refund_reversed_at IS NOT NULL)
      OR
      (transaction_status <> 'reversed' AND refund_reversed_at IS NULL)
    ),
  CONSTRAINT subscription_transactions_period_check
    CHECK (
      period_starts_at IS NULL
      OR period_ends_at IS NULL
      OR period_ends_at > period_starts_at
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS subscription_transactions_store_transaction_unique
  ON public.subscription_transactions (provider, store, environment, transaction_id);
CREATE INDEX IF NOT EXISTS subscription_transactions_user_purchased_idx
  ON public.subscription_transactions (user_id, purchased_at DESC);
CREATE INDEX IF NOT EXISTS subscription_transactions_subscription_idx
  ON public.subscription_transactions (subscription_id);
CREATE INDEX IF NOT EXISTS subscription_transactions_original_transaction_idx
  ON public.subscription_transactions (provider, store, original_transaction_id);

CREATE TABLE IF NOT EXISTS public.user_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  entitlement_key text NOT NULL
    CHECK (entitlement_key IN ('gym_goer_premium', 'trainer_premium', 'creator')),
  source_subscription_id uuid NOT NULL
    REFERENCES public.user_subscriptions(id) ON DELETE RESTRICT,
  starts_at timestamptz NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_entitlements_valid_period_check
    CHECK (expires_at IS NULL OR expires_at > starts_at),
  CONSTRAINT user_entitlements_source_unique
    UNIQUE (user_id, entitlement_key, source_subscription_id)
);

CREATE INDEX IF NOT EXISTS user_entitlements_user_key_period_idx
  ON public.user_entitlements (user_id, entitlement_key, starts_at, expires_at);
CREATE INDEX IF NOT EXISTS user_entitlements_source_idx
  ON public.user_entitlements (source_subscription_id);

CREATE TABLE IF NOT EXISTS public.subscription_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('system', 'provider', 'admin')),
  actor_id text,
  action text NOT NULL,
  entity_type text NOT NULL
    CHECK (entity_type IN ('subscription', 'transaction', 'entitlement', 'billing_customer', 'provider_event')),
  entity_id uuid,
  provider text,
  provider_event_id text,
  previous_state jsonb,
  new_state jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS subscription_audit_logs_user_created_idx
  ON public.subscription_audit_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS subscription_audit_logs_entity_idx
  ON public.subscription_audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS subscription_audit_logs_provider_event_idx
  ON public.subscription_audit_logs (provider, provider_event_id)
  WHERE provider_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.entitlement_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  entitlement_key text NOT NULL,
  usage_period_start timestamptz NOT NULL,
  usage_period_end timestamptz NOT NULL,
  usage_count bigint NOT NULL DEFAULT 0 CHECK (usage_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entitlement_usage_period_check
    CHECK (usage_period_end > usage_period_start),
  CONSTRAINT entitlement_usage_period_unique
    UNIQUE (user_id, entitlement_key, usage_period_start, usage_period_end)
);

CREATE INDEX IF NOT EXISTS entitlement_usage_user_key_idx
  ON public.entitlement_usage (user_id, entitlement_key);

-- RLS: enable on every billing table.
ALTER TABLE public.subscription_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entitlement_usage ENABLE ROW LEVEL SECURITY;

-- Remove default client access; explicitly grant only the intended operations.
REVOKE ALL ON TABLE
  public.subscription_products,
  public.subscription_prices,
  public.billing_customers,
  public.user_subscriptions,
  public.subscription_transactions,
  public.user_entitlements,
  public.billing_provider_events,
  public.subscription_audit_logs,
  public.entitlement_usage
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.subscription_products, public.subscription_prices
  TO authenticated;
GRANT SELECT ON TABLE public.user_subscriptions, public.subscription_transactions,
  public.user_entitlements, public.entitlement_usage TO authenticated;

-- Least-privilege service-role permissions.
-- Catalogue and billing records are retained rather than routinely deleted.
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.subscription_products,
  public.subscription_prices,
  public.billing_customers,
  public.user_subscriptions,
  public.subscription_transactions,
  public.billing_provider_events
TO service_role;

-- Entitlements and usage counters may need removal or recalculation
-- through trusted server-side lifecycle operations.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.user_entitlements,
  public.entitlement_usage
TO service_role;

-- Audit history is append-only, including for service_role.
GRANT SELECT, INSERT ON TABLE
  public.subscription_audit_logs
TO service_role;

-- User-owned read policies. No authenticated write policies are defined.
CREATE POLICY subscription_products_read_active
  ON public.subscription_products FOR SELECT TO authenticated
  USING (is_active = true);

CREATE POLICY subscription_prices_read_active
  ON public.subscription_prices FOR SELECT TO authenticated
  USING (is_active = true AND (effective_until IS NULL OR effective_until > now()));

CREATE POLICY user_subscriptions_read_own
  ON public.user_subscriptions FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY subscription_transactions_read_own
  ON public.subscription_transactions FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY user_entitlements_read_own
  ON public.user_entitlements FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY entitlement_usage_read_own
  ON public.entitlement_usage FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Billing customer mappings, provider events and audit logs have no client policies.

-- Append-only audit log protection.
CREATE OR REPLACE FUNCTION public.prevent_subscription_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  RAISE EXCEPTION 'Subscription audit records are append-only';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_subscription_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS subscription_audit_logs_append_only
  ON public.subscription_audit_logs;
CREATE TRIGGER subscription_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.subscription_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_subscription_audit_mutation();

-- Effective entitlement evaluator.
-- Creator requires its own active grant AND at least one active base Premium grant.
CREATE OR REPLACE FUNCTION public.has_subscription_entitlement(
  p_user_id uuid,
  p_entitlement_key text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN p_entitlement_key = 'creator' THEN
      EXISTS (
        SELECT 1
        FROM public.user_entitlements creator
        WHERE creator.user_id = p_user_id
          AND creator.entitlement_key = 'creator'
          AND creator.revoked_at IS NULL
          AND creator.starts_at <= now()
          AND (creator.expires_at IS NULL OR creator.expires_at > now())
      )
      AND (
        EXISTS (
          SELECT 1 FROM public.user_entitlements base
          WHERE base.user_id = p_user_id
            AND base.entitlement_key = 'gym_goer_premium'
            AND base.revoked_at IS NULL
            AND base.starts_at <= now()
            AND (base.expires_at IS NULL OR base.expires_at > now())
        )
        OR
        EXISTS (
          SELECT 1 FROM public.user_entitlements base
          WHERE base.user_id = p_user_id
            AND base.entitlement_key = 'trainer_premium'
            AND base.revoked_at IS NULL
            AND base.starts_at <= now()
            AND (base.expires_at IS NULL OR base.expires_at > now())
        )
      )
    ELSE
      EXISTS (
        SELECT 1
        FROM public.user_entitlements e
        WHERE e.user_id = p_user_id
          AND e.entitlement_key = p_entitlement_key
          AND e.revoked_at IS NULL
          AND e.starts_at <= now()
          AND (e.expires_at IS NULL OR e.expires_at > now())
      )
  END;
$$;

-- Keep the arbitrary-user evaluator private. The authenticated wrapper below
-- supplies auth.uid(), preventing clients from probing another user's access.
REVOKE ALL ON FUNCTION public.has_subscription_entitlement(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_subscription_entitlement(uuid, text)
  TO service_role;

-- Authenticated wrapper derives identity from auth.uid(); clients cannot select another user.
CREATE OR REPLACE FUNCTION public.get_my_subscription_entitlements()
RETURNS TABLE (entitlement_key text, is_active boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  RETURN QUERY
  SELECT keys.entitlement_key,
         public.has_subscription_entitlement(v_user_id, keys.entitlement_key)
  FROM (VALUES
    ('gym_goer_premium'::text),
    ('trainer_premium'::text),
    ('creator'::text)
  ) AS keys(entitlement_key);
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_subscription_entitlements()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_subscription_entitlements()
  TO authenticated;

-- Ingests a RevenueCat event only after the Edge Function has authenticated it.
-- Duplicate event IDs are acknowledged; same ID with a different hash requires reconciliation.
CREATE OR REPLACE FUNCTION public.ingest_revenuecat_webhook_event(
  p_provider_event_id text,
  p_event_type text,
  p_app_user_id text,
  p_original_app_user_id text,
  p_aliases text[],
  p_transferred_from text[],
  p_transferred_to text[],
  p_event_timestamp_ms bigint,
  p_payload_hash text,
  p_payload_snapshot jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_event public.billing_provider_events%ROWTYPE;
BEGIN
  IF p_provider_event_id IS NULL
     OR length(btrim(p_provider_event_id)) NOT BETWEEN 1 AND 255
     OR p_event_type IS NULL
     OR length(btrim(p_event_type)) NOT BETWEEN 1 AND 100
     OR (p_app_user_id IS NOT NULL
         AND length(btrim(p_app_user_id)) NOT BETWEEN 1 AND 255)
     OR (p_original_app_user_id IS NOT NULL
         AND length(btrim(p_original_app_user_id)) NOT BETWEEN 1 AND 255)
     OR p_event_timestamp_ms IS NULL
     OR p_event_timestamp_ms <= 0
     OR p_payload_hash IS NULL
     OR p_payload_hash !~ '^[0-9A-Fa-f]{64}$'
     OR p_payload_snapshot IS NULL
     OR jsonb_typeof(p_payload_snapshot) <> 'object'
     OR cardinality(COALESCE(p_aliases, '{}'::text[])) > 100
     OR cardinality(COALESCE(p_transferred_from, '{}'::text[])) > 100
     OR cardinality(COALESCE(p_transferred_to, '{}'::text[])) > 100 THEN
    RAISE EXCEPTION 'Invalid RevenueCat event input';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(COALESCE(p_aliases, '{}'::text[])) AS item(value)
    WHERE item.value IS NULL
       OR length(btrim(item.value)) NOT BETWEEN 1 AND 255
  ) OR EXISTS (
    SELECT 1
    FROM unnest(COALESCE(p_transferred_from, '{}'::text[])) AS item(value)
    WHERE item.value IS NULL
       OR length(btrim(item.value)) NOT BETWEEN 1 AND 255
  ) OR EXISTS (
    SELECT 1
    FROM unnest(COALESCE(p_transferred_to, '{}'::text[])) AS item(value)
    WHERE item.value IS NULL
       OR length(btrim(item.value)) NOT BETWEEN 1 AND 255
  ) THEN
    RAISE EXCEPTION 'Invalid RevenueCat identity or transfer identifiers';
  END IF;

  INSERT INTO public.billing_provider_events (
    provider, provider_event_id, event_type, app_user_id,
    original_app_user_id, aliases, transferred_from, transferred_to,
    event_timestamp_ms, payload_hash, payload_snapshot
  )
  VALUES (
    'revenuecat', p_provider_event_id, p_event_type, p_app_user_id,
    p_original_app_user_id, COALESCE(p_aliases, '{}'::text[]),
    COALESCE(p_transferred_from, '{}'::text[]),
    COALESCE(p_transferred_to, '{}'::text[]),
    p_event_timestamp_ms, lower(p_payload_hash), p_payload_snapshot
  )
  ON CONFLICT (provider, provider_event_id) DO NOTHING;

  SELECT * INTO v_event
  FROM public.billing_provider_events
  WHERE provider = 'revenuecat'
    AND provider_event_id = p_provider_event_id
  FOR UPDATE;

  IF v_event.payload_hash <> lower(p_payload_hash) THEN
    UPDATE public.billing_provider_events
    SET processing_status = 'reconciliation_required',
        last_error = 'Provider event ID was received with a different payload hash',
        next_retry_at = NULL,
        processed_at = NULL,
        dead_lettered_at = NULL,
        locked_by = NULL,
        claim_token = NULL,
        lease_expires_at = NULL,
        updated_at = now()
    WHERE id = v_event.id;

    RETURN jsonb_build_object('result', 'reconciliation_required', 'event_id', v_event.id);
  END IF;

  RETURN jsonb_build_object(
    'result',
      CASE v_event.processing_status
        WHEN 'processed' THEN 'duplicate_processed'
        WHEN 'dead_letter' THEN 'dead_letter'
        WHEN 'reconciliation_required' THEN 'reconciliation_required'
        ELSE 'accepted'
      END,
    'event_id', v_event.id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_revenuecat_webhook_event(
  text, text, text, text, text[], text[], text[], bigint, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_revenuecat_webhook_event(
  text, text, text, text, text[], text[], text[], bigint, text, jsonb
) TO service_role;

-- One authoritative retry limit shared by the billing worker RPCs.
-- Change this value only through a reviewed database definition update.
CREATE OR REPLACE FUNCTION public.billing_provider_event_max_attempts()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT 8;
$$;

REVOKE ALL ON FUNCTION public.billing_provider_event_max_attempts()
  FROM PUBLIC, anon, authenticated, service_role;

-- Claims queued/expired-lease events for a trusted worker.
CREATE OR REPLACE FUNCTION public.claim_billing_provider_events(
  p_worker_id text,
  p_batch_size integer DEFAULT 20,
  p_lease_seconds integer DEFAULT 120
)
RETURNS SETOF public.billing_provider_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_max_attempts integer := public.billing_provider_event_max_attempts();
BEGIN
  IF p_worker_id IS NULL OR length(trim(p_worker_id)) = 0
     OR p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 100
     OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 900 THEN
    RAISE EXCEPTION 'Invalid worker claim parameters';
  END IF;

  UPDATE public.billing_provider_events e
  SET processing_status = 'dead_letter',
      dead_lettered_at = now(),
      processed_at = NULL,
      next_retry_at = NULL,
      locked_by = NULL,
      claim_token = NULL,
      lease_expires_at = NULL,
      last_error = COALESCE(e.last_error, 'Maximum processing attempts reached'),
      updated_at = now()
  WHERE e.attempt_count >= v_max_attempts
    AND (
      e.processing_status IN ('received', 'failed')
      OR (
        e.processing_status = 'processing'
        AND e.lease_expires_at <= now()
      )
    );

  RETURN QUERY
  WITH candidates AS (
    SELECT e.id
    FROM public.billing_provider_events e
    WHERE e.attempt_count < v_max_attempts
      AND (
        (
          e.processing_status IN ('received', 'failed')
          AND (e.next_retry_at IS NULL OR e.next_retry_at <= now())
        )
        OR (
          e.processing_status = 'processing'
          AND e.lease_expires_at <= now()
        )
      )
    ORDER BY e.received_at
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.billing_provider_events e
  SET processing_status = 'processing',
      attempt_count = e.attempt_count + 1,
      locked_by = p_worker_id,
      claim_token = gen_random_uuid(),
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      processing_started_at = now(),
      last_attempt_at = now(),
      processed_at = NULL,
      dead_lettered_at = NULL,
      next_retry_at = NULL,
      updated_at = now()
  FROM candidates c
  WHERE e.id = c.id
  RETURNING e.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_billing_provider_events(text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_billing_provider_events(text, integer, integer)
  TO service_role;


-- Complete an event only while the caller owns a live processing lease.
-- Do not call this as a second step after subscription snapshot application.
-- Subscription-changing events must be marked processed inside the same
-- transaction that applies their snapshot, transactions, entitlements and audit.
-- This RPC is reserved for processing paths that do not mutate subscription state.
DROP FUNCTION IF EXISTS public.complete_billing_provider_event(uuid, text);

CREATE OR REPLACE FUNCTION public.complete_billing_provider_event(
  p_event_id uuid,
  p_worker_id text,
  p_claim_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_event public.billing_provider_events%ROWTYPE;
BEGIN
  IF p_event_id IS NULL OR p_worker_id IS NULL
     OR length(trim(p_worker_id)) = 0
     OR p_claim_token IS NULL THEN
    RAISE EXCEPTION 'Invalid event completion parameters';
  END IF;

  UPDATE public.billing_provider_events e
  SET processing_status = 'processed',
      processed_at = now(),
      dead_lettered_at = NULL,
      next_retry_at = NULL,
      locked_by = NULL,
      claim_token = NULL,
      lease_expires_at = NULL,
      last_error = NULL,
      updated_at = now()
  WHERE e.id = p_event_id
    AND e.processing_status = 'processing'
    AND e.locked_by = p_worker_id
    AND e.claim_token = p_claim_token
    AND e.lease_expires_at > now()
  RETURNING e.* INTO v_event;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event lease is missing, expired, or owned by another worker';
  END IF;

  RETURN jsonb_build_object('result', 'processed', 'event_id', v_event.id);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_billing_provider_event(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_billing_provider_event(uuid, text, uuid)
  TO service_role;


-- Fail an event with bounded exponential backoff or move it to dead letter.
DROP FUNCTION IF EXISTS public.fail_billing_provider_event(uuid, text, text, boolean);

CREATE OR REPLACE FUNCTION public.fail_billing_provider_event(
  p_event_id uuid,
  p_worker_id text,
  p_claim_token uuid,
  p_error text,
  p_retryable boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_event public.billing_provider_events%ROWTYPE;
  v_status text;
  v_retry_at timestamptz;
  v_error text;
  v_max_attempts integer := public.billing_provider_event_max_attempts();
BEGIN
  IF p_event_id IS NULL OR p_worker_id IS NULL
     OR length(trim(p_worker_id)) = 0
     OR p_claim_token IS NULL
     OR p_retryable IS NULL THEN
    RAISE EXCEPTION 'Invalid event failure parameters';
  END IF;

  v_error := left(COALESCE(NULLIF(trim(p_error), ''), 'Unspecified processing failure'), 2000);

  SELECT * INTO v_event
  FROM public.billing_provider_events e
  WHERE e.id = p_event_id
    AND e.processing_status = 'processing'
    AND e.locked_by = p_worker_id
    AND e.claim_token = p_claim_token
    AND e.lease_expires_at > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event lease is missing, expired, or owned by another worker';
  END IF;

  IF NOT p_retryable OR v_event.attempt_count >= v_max_attempts THEN
    v_status := 'dead_letter';
    v_retry_at := NULL;
  ELSE
    v_status := 'failed';
    v_retry_at := now() + make_interval(
      secs => least(
        86400,
        (30 * power(2::numeric, least(v_event.attempt_count - 1, 11)))::integer
      )
    );
  END IF;

  UPDATE public.billing_provider_events
  SET processing_status = v_status,
      next_retry_at = v_retry_at,
      processed_at = NULL,
      dead_lettered_at = CASE WHEN v_status = 'dead_letter' THEN now() ELSE NULL END,
      locked_by = NULL,
      claim_token = NULL,
      lease_expires_at = NULL,
      last_error = v_error,
      updated_at = now()
  WHERE id = p_event_id;

  RETURN jsonb_build_object(
    'result', v_status,
    'event_id', p_event_id,
    'next_retry_at', v_retry_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fail_billing_provider_event(uuid, text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fail_billing_provider_event(uuid, text, uuid, text, boolean)
  TO service_role;

-- PRODUCTION BLOCKER: apply_revenuecat_customer_snapshot is not implemented.
-- Do not deploy this schema as a complete subscription billing system until the
-- atomic snapshot-application RPC, RevenueCat payload mapping and lifecycle tests exist.
-- NOTE: apply_revenuecat_customer_snapshot is intentionally specified as an RPC contract,
-- not implemented here. Its final body depends on the agreed lifecycle policy and the
-- exact RevenueCat GET /subscribers response fields. It must:
--   1. lock the event and affected subscription lineage;
--   2. reject stale/conflicting identity resolution and prevent an older
--      event-derived state transition from overwriting a newer one;
--   3. distinguish event ordering timestamps from the fetch time of a current
--      RevenueCat subscriber snapshot; do not reject a fresh snapshot merely
--      because its triggering webhook was delivered late;
--   4. apply the verified normalized subscriber snapshot;
--   5. upsert transaction history idempotently, preserving signed provider
--      amounts and recording refund reversals against the original transaction;
--   6. recalculate source-linked entitlements;
--   7. append audit records;
--   8. mark the event processed in the same transaction.
--
-- Subscription access semantics:
--   * Cancellation disables future renewal; it does not by itself end paid access.
--   * Access continues through the verified paid-through expiry timestamp.
--   * Grace-period access follows the verified grace-period expiry timestamp.
--   * Billing retry access follows the agreed product policy and verified
--     provider state; do not infer access solely from a billing_retry label.
--   * Expiry, refund and revocation must update effective entitlements using
--     verified provider state. Content retention is a separate product policy.
--   * A stale event must not overwrite a newer subscription state. Serialize
--     updates per subscription lineage and compare authoritative event ordering
--     metadata when applying event-derived state transitions.
--
-- NOTE: entitlement_usage records counters only. A secure quota-consumption RPC must not
-- accept a client-supplied quota limit. Add a reviewed server-managed entitlement-limit
-- catalogue or trusted configuration before implementing quota enforcement.


-- ============================================================================
-- v6 ADDITIONS: snapshot ordering and verified RevenueCat identity management
-- ============================================================================

ALTER TABLE public.billing_customers
  ADD COLUMN IF NOT EXISTS snapshot_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_applied_snapshot_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_snapshot_fetched_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_snapshot_applied_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'billing_customers_snapshot_generation_check'
      AND conrelid = 'public.billing_customers'::regclass
  ) THEN
    ALTER TABLE public.billing_customers
      ADD CONSTRAINT billing_customers_snapshot_generation_check
      CHECK (
        snapshot_generation >= 0
        AND last_applied_snapshot_generation >= 0
        AND last_applied_snapshot_generation <= snapshot_generation
      );
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.billing_customer_snapshot_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  billing_customer_id uuid NOT NULL
    REFERENCES public.billing_customers(id) ON DELETE RESTRICT,
  generation bigint NOT NULL CHECK (generation > 0),
  event_id uuid NOT NULL
    REFERENCES public.billing_provider_events(id) ON DELETE RESTRICT,
  claim_token uuid NOT NULL,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'fetched', 'applied', 'superseded', 'failed')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  fetched_at timestamptz,
  applied_at timestamptz,
  snapshot_hash text CHECK (snapshot_hash IS NULL OR snapshot_hash ~ '^[0-9a-f]{64}$'),
  failure_reason text,
  CONSTRAINT billing_customer_snapshot_requests_generation_unique
    UNIQUE (billing_customer_id, generation),
  CONSTRAINT billing_customer_snapshot_requests_state_check
    CHECK (
      (status = 'requested' AND fetched_at IS NULL AND applied_at IS NULL)
      OR (status = 'fetched' AND fetched_at IS NOT NULL AND applied_at IS NULL)
      OR (status = 'applied' AND fetched_at IS NOT NULL AND applied_at IS NOT NULL)
      OR (status = 'superseded' AND fetched_at IS NOT NULL AND applied_at IS NULL)
      OR (status = 'failed' AND failure_reason IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS billing_customer_snapshot_requests_event_idx
  ON public.billing_customer_snapshot_requests (event_id);
CREATE INDEX IF NOT EXISTS billing_customer_snapshot_requests_status_idx
  ON public.billing_customer_snapshot_requests (status, requested_at);

CREATE TABLE IF NOT EXISTS public.billing_customer_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  billing_customer_id uuid NOT NULL
    REFERENCES public.billing_customers(id) ON DELETE RESTRICT,
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  provider_app_user_id text NOT NULL
    CHECK (length(btrim(provider_app_user_id)) BETWEEN 1 AND 255),
  identity_type text NOT NULL
    CHECK (identity_type IN ('canonical', 'alias', 'transferred_from', 'transferred_to')),
  verification_status text NOT NULL DEFAULT 'pending_review'
    CHECK (verification_status IN ('verified', 'pending_review', 'conflicted', 'rejected')),
  verified_user_id uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_customer_identities_provider_app_user_unique
    UNIQUE (provider, provider_app_user_id),
  CONSTRAINT billing_customer_identities_verified_owner_check
    CHECK ((verification_status = 'verified') = (verified_user_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS billing_customer_identities_customer_idx
  ON public.billing_customer_identities (billing_customer_id);
CREATE INDEX IF NOT EXISTS billing_customer_identities_owner_idx
  ON public.billing_customer_identities (verified_user_id)
  WHERE verified_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.billing_identity_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  provider_app_user_id text NOT NULL
    CHECK (length(btrim(provider_app_user_id)) BETWEEN 1 AND 255),
  conflict_type text NOT NULL CHECK (conflict_type IN (
    'multiple_profile_owners', 'unknown_destination', 'unknown_source',
    'anonymous_identity', 'transaction_ownership_mismatch', 'provider_transfer_conflict'
  )),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'under_review', 'resolved', 'dismissed')),
  related_event_id uuid REFERENCES public.billing_provider_events(id) ON DELETE SET NULL,
  candidate_user_ids uuid[] NOT NULL DEFAULT '{}',
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  resolution jsonb CHECK (resolution IS NULL OR jsonb_typeof(resolution) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by text,
  CONSTRAINT billing_identity_conflicts_resolution_state_check
    CHECK ((status IN ('resolved', 'dismissed')) = (resolved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS billing_identity_conflicts_open_idx
  ON public.billing_identity_conflicts (status, created_at)
  WHERE status IN ('open', 'under_review');
CREATE INDEX IF NOT EXISTS billing_identity_conflicts_app_user_idx
  ON public.billing_identity_conflicts (provider, provider_app_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.billing_identity_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid REFERENCES public.billing_customer_identities(id) ON DELETE SET NULL,
  provider text NOT NULL CHECK (provider = 'revenuecat'),
  provider_app_user_id text NOT NULL,
  previous_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  new_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action text NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('system', 'support', 'admin')),
  actor_id text,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS billing_identity_audit_logs_identity_idx
  ON public.billing_identity_audit_logs (identity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS billing_identity_audit_logs_app_user_idx
  ON public.billing_identity_audit_logs (provider, provider_app_user_id, created_at DESC);

-- New billing tables are private to trusted backend roles. No client policies.
ALTER TABLE public.billing_customer_snapshot_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_customer_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_identity_conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_identity_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE
  public.billing_customer_snapshot_requests,
  public.billing_customer_identities,
  public.billing_identity_conflicts,
  public.billing_identity_audit_logs
FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.billing_customer_snapshot_requests,
  public.billing_customer_identities,
  public.billing_identity_conflicts
TO service_role;
GRANT SELECT, INSERT ON TABLE public.billing_identity_audit_logs TO service_role;

-- Request allocation is performed after the event has been claimed. It binds
-- the request to that event's exact worker claim token. The external RevenueCat
-- request must happen after this RPC returns; do not hold DB locks over HTTP.
CREATE OR REPLACE FUNCTION public.create_billing_customer_snapshot_request(
  p_event_id uuid,
  p_worker_id text,
  p_claim_token uuid,
  p_app_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_event public.billing_provider_events%ROWTYPE;
  v_customer public.billing_customers%ROWTYPE;
  v_generation bigint;
  v_request_id uuid;
BEGIN
  IF p_event_id IS NULL OR p_claim_token IS NULL
     OR p_worker_id IS NULL OR length(btrim(p_worker_id)) = 0
     OR p_app_user_id IS NULL OR length(btrim(p_app_user_id)) NOT BETWEEN 1 AND 255 THEN
    RAISE EXCEPTION 'Invalid snapshot request parameters';
  END IF;

  SELECT * INTO v_event
  FROM public.billing_provider_events e
  WHERE e.id = p_event_id
    AND e.processing_status = 'processing'
    AND e.locked_by = p_worker_id
    AND e.claim_token = p_claim_token
    AND e.lease_expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event lease is missing, expired, or owned by another worker';
  END IF;

  SELECT * INTO v_customer
  FROM public.billing_customers c
  WHERE c.provider = 'revenuecat'
    AND c.app_user_id = p_app_user_id
    AND c.identity_status = 'linked'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'RevenueCat App User ID has no verified linked billing customer';
  END IF;

  UPDATE public.billing_customers
  SET snapshot_generation = snapshot_generation + 1,
      updated_at = now()
  WHERE id = v_customer.id
  RETURNING snapshot_generation INTO v_generation;

  INSERT INTO public.billing_customer_snapshot_requests (
    billing_customer_id, generation, event_id, claim_token
  ) VALUES (
    v_customer.id, v_generation, p_event_id, p_claim_token
  ) RETURNING id INTO v_request_id;

  RETURN jsonb_build_object(
    'result', 'requested', 'request_id', v_request_id,
    'billing_customer_id', v_customer.id, 'generation', v_generation
  );
END;
$$;
REVOKE ALL ON FUNCTION public.create_billing_customer_snapshot_request(uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_billing_customer_snapshot_request(uuid, text, uuid, text)
  TO service_role;

-- Snapshot application RPC contract. This v6 draft deliberately does not
-- guess RevenueCat's raw response-to-catalogue mapping. The trusted Edge
-- Function must normalize the provider response to the documented contract
-- before this RPC is implemented and enabled. It must atomically:
--   * lock event, customer and request in a consistent order;
--   * revalidate worker, claim token and live lease;
--   * reject ambiguous identity and superseded generations;
--   * compare provider subscription lineage/version metadata;
--   * upsert subscription and transaction state idempotently;
--   * preserve refund/reversal evidence and original transaction lineage;
--   * recalculate source-linked entitlements using verified expiry/grace state;
--   * append subscription and identity audit records;
--   * mark request applied and event processed in the same transaction.
-- Until that implementation and lifecycle tests exist, this schema is NOT a
-- complete or production-ready subscription billing system.

COMMIT;

-- Before this draft can become executable migrations:
-- v6 implementation gates before production use:
-- * Implement apply_revenuecat_customer_snapshot using the approved normalized
--   snapshot contract and atomic transaction requirements documented above.
-- * Define and test the normalized RevenueCat payload mapping, including store-specific
--   transaction/refund fields and subscription lineage ordering.
-- * Implement authenticated identity-conflict resolution and account-recovery workflows.
-- * Finalize account deletion/financial-audit retention and usage quota periods/limits.
-- * Confirm price uniqueness across country/store/product and whether store product IDs
--   are shared across markets.
-- * Verify RevenueCat project transfer/restore settings against every app in the project.
-- * Test retry scheduling, dead-letter review, stale snapshot handling, reconciliation,
--   worker scheduling and alerting; neither dead-letter nor reconciliation_required
--   events may be silently discarded.
-- * Review the default maximum-attempt count and exponential backoff against operational
--   requirements; these defaults are not a final SLO commitment.
-- * Validate function ownership, SECURITY DEFINER privileges, grants, RLS and deletion
--   behaviour against the actual Supabase deployment role before migration.
-- * This file is a schema draft, not an executable production migration.
