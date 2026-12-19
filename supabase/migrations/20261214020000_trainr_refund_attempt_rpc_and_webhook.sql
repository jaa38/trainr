-- TRAINR Refund Attempt RPC + Paystack Refund Webhook Processing
-- CONSOLIDATED REVIEW DRAFT — NOT APPROVED FOR EXECUTION.
-- Consolidated from the two supplied same-version migration drafts.
-- Uses the more complete first draft as the canonical base; no SQL sections
-- from the second draft were needed because its functionality is superseded.
-- Target: jaa38/trainr main.
-- Validation target: isolated trainr-test Supabase project only.
-- Original TRAINR production project remains read-only during Sprint 16.
-- This migration is an implementation draft based on repository source review.
-- It has NOT been executed, parsed by PostgreSQL, or tested against a disposable
-- clone of the exact remote schema. Do not apply to production.
--
-- Deliberately out of scope pending an approved role model:
--   * retry authorisation (which existing reviewer types may perform retries?)
--     The attempt-creation RPC therefore refuses to create after a failed attempt.
--   * reconciliation resolution (no reconciliation-operator registry exists)
-- Those operations must not be exposed to generic service_role callers.

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Fail-closed dependency checks. These prevent applying against an
-- unexpected migration state; they do not prove the preceding migrations
-- themselves are safe to execute.
-- ---------------------------------------------------------------------------
DO $preflight$
BEGIN
  IF to_regclass('public.payment_refunds') IS NULL
     OR to_regclass('public.booking_payments') IS NULL
     OR to_regclass('public.payment_refund_attempts') IS NULL
     OR to_regclass('public.payment_refund_attempt_events') IS NULL
     OR to_regclass('public.paystack_refund_webhook_events') IS NULL THEN
    RAISE EXCEPTION 'Required TRAINR refund lifecycle tables are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.payment_refunds'::regclass
      AND tgname = 'payment_refunds_validate_insert'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.payment_refunds'::regclass
      AND tgname = 'payment_refunds_status_transition'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION
      'Required parent refund integrity/status triggers are missing.';
  END IF;
END;
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Enrich the webhook ledger. Paystack's published refund.pending sample
-- explicitly permits a NULL refund_reference. No stable provider event ID is
-- assumed: data.id is optional in the published example.
-- ---------------------------------------------------------------------------
ALTER TABLE public.paystack_refund_webhook_events
  ADD COLUMN payload_hash text,
  ADD COLUMN raw_payload text,
  ADD COLUMN provider_event_id text,
  ADD COLUMN attempt_id uuid REFERENCES public.payment_refund_attempts(id) ON DELETE RESTRICT,
  ADD COLUMN refund_id uuid REFERENCES public.payment_refunds(id) ON DELETE RESTRICT;

ALTER TABLE public.paystack_refund_webhook_events
  ADD CONSTRAINT paystack_refund_webhook_events_payload_hash_check
  CHECK (payload_hash IS NULL OR payload_hash ~ '^[a-f0-9]{64}$');

ALTER TABLE public.paystack_refund_webhook_events
  ADD CONSTRAINT paystack_refund_webhook_events_raw_payload_size_check
  CHECK (raw_payload IS NULL OR octet_length(raw_payload) <= 1048576);

COMMENT ON COLUMN public.paystack_refund_webhook_events.raw_payload IS
  'Exact UTF-8 request body whose SHA-256 fingerprint is stored in payload_hash; retained for reconciliation.';

CREATE INDEX paystack_refund_webhook_events_attempt_received_idx
  ON public.paystack_refund_webhook_events (attempt_id, received_at DESC)
  WHERE attempt_id IS NOT NULL;

CREATE INDEX paystack_refund_webhook_events_refund_received_idx
  ON public.paystack_refund_webhook_events (refund_id, received_at DESC)
  WHERE refund_id IS NOT NULL;

-- A conflicting delivery cannot be inserted under the same unique event_key.
-- Preserve the second fingerprint separately rather than overwriting the
-- original event evidence.
CREATE TABLE public.paystack_refund_webhook_event_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.paystack_refund_webhook_events(id) ON DELETE RESTRICT,
  received_payload_hash text NOT NULL CHECK (received_payload_hash ~ '^[a-f0-9]{64}$'),
  received_raw_payload text NOT NULL CHECK (octet_length(received_raw_payload) <= 1048576),
  received_provider_event_id text,
  received_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  conflict_reason text NOT NULL DEFAULT 'event_key_payload_hash_mismatch'
);

ALTER TABLE public.paystack_refund_webhook_event_conflicts
  ADD COLUMN conflict_status text NOT NULL DEFAULT 'open'
    CHECK (conflict_status IN ('open', 'under_review', 'resolved', 'dismissed')),
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN resolution_note text;

-- Prevent duplicate conflict records for the same event and payload.
CREATE UNIQUE INDEX paystack_refund_webhook_event_conflicts_event_hash_uidx
  ON public.paystack_refund_webhook_event_conflicts
    (event_id, received_payload_hash);

ALTER TABLE public.paystack_refund_webhook_event_conflicts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paystack_refund_webhook_event_conflicts
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Add explicit actor/operation attribution to immutable attempt events.
-- The transaction-local context is set only inside the SECURITY DEFINER RPCs
-- below. Direct application-role writes to the attempt/event tables remain
-- revoked. This is attribution metadata, not an independently authenticated
-- human identity.
-- ---------------------------------------------------------------------------
ALTER TABLE public.payment_refund_attempt_events
  ADD COLUMN actor_type text,
  ADD COLUMN actor_id uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN operation text NOT NULL DEFAULT 'legacy_database_trigger',
  ADD COLUMN correlation_id text,
  ADD COLUMN evidence_reference text;

-- Existing events predate explicit actor attribution.
-- Preserve that uncertainty instead of falsely assigning them to service.
UPDATE public.payment_refund_attempt_events
SET actor_type = 'legacy'
WHERE actor_type IS NULL;

ALTER TABLE public.payment_refund_attempt_events
  ALTER COLUMN actor_type SET NOT NULL;

ALTER TABLE public.payment_refund_attempt_events
  ADD CONSTRAINT payment_refund_attempt_events_actor_type_check
  CHECK (
    actor_type IN (
      'legacy',
      'system',
      'service',
      'webhook',
      'reviewer',
      'reconciliation_operator'
    )
  );

CREATE OR REPLACE FUNCTION public.record_payment_refund_attempt_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_event_type text;
  v_actor_type text;
  v_actor_id uuid;
  v_operation text;
  v_correlation_id text;
  v_evidence_reference text;
BEGIN
  IF TG_OP='UPDATE'
     AND NEW.attempt_status IS NOT DISTINCT FROM OLD.attempt_status
     AND NEW.provider_reference IS NOT DISTINCT FROM OLD.provider_reference
     AND NEW.transaction_reference IS NOT DISTINCT FROM OLD.transaction_reference
     AND NEW.provider_status IS NOT DISTINCT FROM OLD.provider_status
     AND NEW.submitted_at IS NOT DISTINCT FROM OLD.submitted_at
     AND NEW.failure_confirmed_at IS NOT DISTINCT FROM OLD.failure_confirmed_at
     AND NEW.last_reconciled_at IS NOT DISTINCT FROM OLD.last_reconciled_at THEN
    RETURN NEW;
  END IF;

  v_actor_type := NULLIF(pg_catalog.current_setting('trainr.refund_actor_type', true), '');
  v_actor_id := NULLIF(pg_catalog.current_setting('trainr.refund_actor_id', true), '')::uuid;
  v_operation := NULLIF(pg_catalog.current_setting('trainr.refund_operation', true), '');
  v_correlation_id := NULLIF(pg_catalog.current_setting('trainr.refund_correlation_id', true), '');
  v_evidence_reference := NULLIF(pg_catalog.current_setting('trainr.refund_evidence_reference', true), '');

  IF v_actor_type IS NULL OR v_operation IS NULL THEN
    RAISE EXCEPTION
      'Refund attempt event attribution context is missing.'
      USING ERRCODE = '55000';
  END IF;

  -- Only actor types backed by currently implemented mutation RPCs
  -- may create new attempt events.
  IF v_actor_type NOT IN ('service', 'webhook') THEN
    RAISE EXCEPTION
      'Unsupported actor type for refund attempt mutation: %', v_actor_type
      USING ERRCODE = '42501';
  END IF;

  -- Service and webhook events must not claim a human profile identity.
  IF v_actor_type IN ('service', 'webhook')
     AND v_actor_id IS NOT NULL THEN
    RAISE EXCEPTION
      'Service and webhook actors must not provide a human actor ID.'
      USING ERRCODE = '42501';
  END IF;

  -- Bind each actor type to its explicitly approved operations.
  IF v_actor_type = 'service'
     AND v_operation NOT IN (
       'create_payment_refund_attempt',
       'claim_payment_refund_attempt',
       'record_payment_refund_attempt_outcome'
     ) THEN
    RAISE EXCEPTION
      'Unsupported service refund operation: %', v_operation
      USING ERRCODE = '42501';
  END IF;

  IF v_actor_type = 'webhook'
     AND v_operation <> 'process_paystack_refund_webhook_event' THEN
    RAISE EXCEPTION
      'Unsupported webhook refund operation: %', v_operation
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_event_type := 'attempt_created';
  ELSIF NEW.attempt_status IS DISTINCT FROM OLD.attempt_status THEN
    v_event_type := 'attempt_status_changed';
  ELSIF NEW.provider_reference IS DISTINCT FROM OLD.provider_reference
     OR NEW.transaction_reference IS DISTINCT FROM OLD.transaction_reference
     OR NEW.provider_status IS DISTINCT FROM OLD.provider_status THEN
    v_event_type := 'provider_evidence_updated';
  ELSIF NEW.last_reconciled_at IS DISTINCT FROM OLD.last_reconciled_at THEN
    v_event_type := 'reconciliation_recorded';
  ELSE
    v_event_type := 'submission_details_updated';
  END IF;

  INSERT INTO public.payment_refund_attempt_events (
    attempt_id, event_type, previous_status, new_status,
    provider_reference, transaction_reference, provider_status,
    submitted_at, failure_confirmed_at, last_reconciled_at,
    actor_type, actor_id, operation, correlation_id, evidence_reference
  ) VALUES (
    NEW.id, v_event_type,
    CASE WHEN TG_OP='INSERT' THEN NULL ELSE OLD.attempt_status END,
    NEW.attempt_status,
    NEW.provider_reference, NEW.transaction_reference, NEW.provider_status,
    NEW.submitted_at, NEW.failure_confirmed_at, NEW.last_reconciled_at,
    v_actor_type, v_actor_id, v_operation, v_correlation_id, v_evidence_reference
  );
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.record_payment_refund_attempt_event() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_payment_refund_attempt_event()
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Replace attempt transition guard to permit a provider webhook to confirm
-- success/failure even if it arrives before the synchronous POST response.
-- Reconciliation-required remains non-retryable. Resolution is intentionally
-- not added until a dedicated reconciliation-operator role is designed.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_payment_refund_attempt_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_parent_amount numeric(20,6);
  v_parent_currency text;
  v_parent_provider text;
  v_parent_status text;
  v_next_attempt_number integer;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT refund.refund_amount, refund.currency, refund.provider,
           refund.refund_status
      INTO v_parent_amount, v_parent_currency, v_parent_provider,
           v_parent_status
    FROM public.payment_refunds refund
    WHERE refund.id=NEW.refund_id FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'Parent refund does not exist.'; END IF;
IF v_parent_status IS DISTINCT FROM 'awaiting_integration' THEN
      RAISE EXCEPTION 'Parent refund must be awaiting integration.';
    END IF;
    IF v_parent_provider IS DISTINCT FROM 'paystack'
       OR NEW.provider IS DISTINCT FROM v_parent_provider
       OR NEW.amount IS DISTINCT FROM v_parent_amount
       OR NEW.currency IS DISTINCT FROM v_parent_currency THEN
      RAISE EXCEPTION 'Attempt provider, amount and currency must match parent refund.';
    END IF;
    IF NEW.attempt_status IS DISTINCT FROM 'queued' THEN
      RAISE EXCEPTION 'New attempts must start queued.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.payment_refund_attempts a
               WHERE a.refund_id=NEW.refund_id AND a.attempt_status='succeeded') THEN
      RAISE EXCEPTION 'A successful refund cannot receive another attempt.';
    END IF;
    SELECT COALESCE(max(a.attempt_number),0)+1 INTO v_next_attempt_number
      FROM public.payment_refund_attempts a WHERE a.refund_id=NEW.refund_id;
    IF NEW.attempt_number IS DISTINCT FROM v_next_attempt_number THEN
      RAISE EXCEPTION 'Attempt number must be sequential.';
    END IF;
    IF NEW.provider_reference IS NOT NULL OR NEW.transaction_reference IS NOT NULL
       OR NEW.provider_status IS NOT NULL OR NEW.failure_confirmed_at IS NOT NULL
       OR NEW.submitted_at IS NOT NULL OR NEW.last_reconciled_at IS NOT NULL THEN
      RAISE EXCEPTION 'New attempts cannot contain provider response details.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.refund_id IS DISTINCT FROM OLD.refund_id
     OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
     OR NEW.provider IS DISTINCT FROM OLD.provider OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Attempt identity and financial details are immutable.';
  END IF;
  IF OLD.provider_reference IS NOT NULL AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN
    RAISE EXCEPTION 'Provider reference is immutable once assigned.';
  END IF;
  IF OLD.transaction_reference IS NOT NULL AND NEW.transaction_reference IS DISTINCT FROM OLD.transaction_reference THEN
    RAISE EXCEPTION 'Transaction reference is immutable once assigned.';
  END IF;
  IF OLD.failure_confirmed_at IS NOT NULL AND NEW.failure_confirmed_at IS DISTINCT FROM OLD.failure_confirmed_at THEN
    RAISE EXCEPTION 'Failure confirmation timestamp is immutable.';
  END IF;

  -- Preserve Day 2 first-assignment protections.
  IF OLD.provider_reference IS NULL
     AND NEW.provider_reference IS NOT NULL
     AND NEW.attempt_status NOT IN ('submitting','processing') THEN
    RAISE EXCEPTION
      'Provider reference can only be assigned during submission or processing.';
  END IF;

  IF OLD.transaction_reference IS NULL
     AND NEW.transaction_reference IS NOT NULL
     AND NEW.attempt_status NOT IN ('submitting','processing','succeeded') THEN
    RAISE EXCEPTION
      'Transaction reference can only be assigned during submission, processing or verified success.';
  END IF;

  IF OLD.failure_confirmed_at IS NULL
     AND NEW.failure_confirmed_at IS NOT NULL
     AND NEW.attempt_status IS DISTINCT FROM 'failed' THEN
    RAISE EXCEPTION
      'Failure timestamp can only be assigned on definitive failure.';
  END IF;

  IF OLD.submitted_at IS NULL
     AND NEW.submitted_at IS NOT NULL
     AND NEW.attempt_status NOT IN (
       'submitting','processing','failed','reconciliation_required'
     ) THEN
    RAISE EXCEPTION 'Invalid submission timestamp assignment.';
  END IF;
  IF NEW.attempt_status IS DISTINCT FROM OLD.attempt_status AND NOT (
    (OLD.attempt_status='queued' AND NEW.attempt_status='submitting') OR
    (OLD.attempt_status='submitting' AND NEW.attempt_status IN ('processing','failed','succeeded','reconciliation_required')) OR
    (OLD.attempt_status='processing' AND NEW.attempt_status IN ('succeeded','failed','reconciliation_required')) OR
    (OLD.attempt_status='failed' AND NEW.attempt_status='reconciliation_required')
  ) THEN
    RAISE EXCEPTION 'Invalid attempt transition: % -> %.', OLD.attempt_status, NEW.attempt_status;
  END IF;
  IF NEW.attempt_status='failed' AND OLD.attempt_status IS DISTINCT FROM 'failed' THEN
    NEW.failure_confirmed_at := pg_catalog.statement_timestamp();
  END IF;
  IF NEW.attempt_status='failed' AND NEW.failure_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'A failed attempt requires definitive failure evidence.';
  END IF;
  IF OLD.submitted_at IS NOT NULL AND NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
    RAISE EXCEPTION 'Submission timestamp is immutable once assigned.';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enforce_payment_refund_attempt_integrity() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_payment_refund_attempt_integrity()
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Trusted service-role guard and RPCs. JSON result contracts are stable and documented in source.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_trainr_refund_service_role()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF COALESCE((SELECT auth.role()), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted refund service role required.' USING ERRCODE='42501';
  END IF;
END;
$function$;
ALTER FUNCTION public.assert_trainr_refund_service_role() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assert_trainr_refund_service_role()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_trainr_refund_service_role() TO service_role;

CREATE OR REPLACE FUNCTION public.create_payment_refund_attempt(p_refund_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_refund public.payment_refunds%ROWTYPE;
  v_payment public.booking_payments%ROWTYPE;
  v_attempt public.payment_refund_attempts%ROWTYPE;
BEGIN
  PERFORM public.assert_trainr_refund_service_role();
  SELECT * INTO v_refund FROM public.payment_refunds WHERE id=p_refund_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund not found.' USING ERRCODE='P0002'; END IF;
  IF v_refund.refund_status IS DISTINCT FROM 'awaiting_integration'
     OR v_refund.provider IS DISTINCT FROM 'paystack' THEN
    RAISE EXCEPTION 'Refund is not eligible for a provider attempt.'
      USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_payment FROM public.booking_payments
    WHERE id=v_refund.payment_id AND booking_id=v_refund.booking_id FOR UPDATE;
  IF NOT FOUND OR v_payment.status IS DISTINCT FROM 'successful'
     OR v_payment.initialization_status IS DISTINCT FROM 'initialized'
     OR v_payment.superseded_by IS NOT NULL OR v_payment.provider IS DISTINCT FROM 'paystack'
     OR v_payment.currency IS DISTINCT FROM v_refund.currency
     OR v_payment.provider_reference IS NULL OR btrim(v_payment.provider_reference)=''
     OR v_payment.amount IS DISTINCT FROM v_refund.original_amount
     OR v_refund.refund_amount > v_payment.amount THEN
    RAISE EXCEPTION 'Original payment is not eligible for this refund.' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_attempt FROM public.payment_refund_attempts
    WHERE refund_id=v_refund.id AND attempt_status IN ('queued','submitting','processing','reconciliation_required')
    ORDER BY attempt_number DESC LIMIT 1;
  IF FOUND THEN
    IF v_attempt.refund_id IS DISTINCT FROM v_refund.id
       OR v_attempt.provider IS DISTINCT FROM v_refund.provider
       OR v_attempt.amount IS DISTINCT FROM v_refund.refund_amount
       OR v_attempt.currency IS DISTINCT FROM v_refund.currency THEN
      RAISE EXCEPTION
        'Existing attempt does not match its parent refund.'
        USING ERRCODE = '23514';
    END IF;

    RETURN jsonb_build_object('attempt_id',v_attempt.id,'attempt_number',v_attempt.attempt_number,
      'refund_id',v_refund.id,'attempt_status',v_attempt.attempt_status,
      'provider_reference',v_attempt.provider_reference,
      'amount',v_attempt.amount,'currency',v_attempt.currency,
      'transaction_reference',v_payment.provider_reference,'reused',true);
  END IF;
  IF EXISTS (SELECT 1 FROM public.payment_refund_attempts WHERE refund_id=v_refund.id AND attempt_status='succeeded') THEN
    RAISE EXCEPTION 'A successful attempt already exists.' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payment_refund_attempts WHERE refund_id=v_refund.id AND attempt_status='failed') THEN
    RAISE EXCEPTION 'A new attempt requires an explicit, separately authorised retry decision.' USING ERRCODE='42501';
  END IF;
  PERFORM pg_catalog.set_config('trainr.refund_actor_type','service',true);
  PERFORM pg_catalog.set_config('trainr.refund_actor_id','',true);
  PERFORM pg_catalog.set_config('trainr.refund_operation','create_payment_refund_attempt',true);
  PERFORM pg_catalog.set_config('trainr.refund_correlation_id',p_refund_id::text,true);
  PERFORM pg_catalog.set_config('trainr.refund_evidence_reference','',true);
  INSERT INTO public.payment_refund_attempts(refund_id,attempt_number,provider,amount,currency)
  SELECT v_refund.id, COALESCE(max(attempt_number),0)+1, v_refund.provider, v_refund.refund_amount, v_refund.currency
    FROM public.payment_refund_attempts WHERE refund_id=v_refund.id
  RETURNING * INTO v_attempt;
  RETURN jsonb_build_object('attempt_id',v_attempt.id,'attempt_number',v_attempt.attempt_number,
    'refund_id',v_refund.id,'attempt_status',v_attempt.attempt_status,
    'provider_reference',v_attempt.provider_reference,
    'amount',v_attempt.amount,'currency',v_attempt.currency,
    'transaction_reference',v_payment.provider_reference,'reused',false);
END;
$function$;
ALTER FUNCTION public.create_payment_refund_attempt(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_payment_refund_attempt(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_payment_refund_attempt(uuid) TO service_role;

-- Read only the current attempt needed by the worker. This intentionally does
-- not expose attempt history or grant direct SELECT on the attempt ledger.
CREATE OR REPLACE FUNCTION public.get_payment_refund_attempt_for_processing(p_refund_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_refund public.payment_refunds%ROWTYPE;
  v_attempt public.payment_refund_attempts%ROWTYPE;
BEGIN
  PERFORM public.assert_trainr_refund_service_role();

  SELECT * INTO v_refund
  FROM public.payment_refunds
  WHERE id=p_refund_id
  ;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refund not found.' USING ERRCODE='P0002';
  END IF;

  SELECT * INTO v_attempt
  FROM public.payment_refund_attempts
  WHERE refund_id=v_refund.id
  ORDER BY attempt_number DESC
  LIMIT 1
  ;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'attempt_id',v_attempt.id,
    'attempt_number',v_attempt.attempt_number,
    'attempt_status',v_attempt.attempt_status,
    'provider_reference',v_attempt.provider_reference,
    'transaction_reference',v_attempt.transaction_reference,
    'amount',v_attempt.amount,
    'currency',v_attempt.currency,
    'provider_status',v_attempt.provider_status,
    'submitted_at',v_attempt.submitted_at,
    'created_at',v_attempt.created_at,
    'updated_at',v_attempt.updated_at,
    'last_reconciled_at',v_attempt.last_reconciled_at
  );
END;
$function$;
ALTER FUNCTION public.get_payment_refund_attempt_for_processing(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_payment_refund_attempt_for_processing(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_payment_refund_attempt_for_processing(uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.claim_payment_refund_attempt(
  p_attempt_id uuid, p_provider_reference text, p_transaction_reference text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_refund_id uuid;
  v_refund public.payment_refunds%ROWTYPE;
  v_attempt public.payment_refund_attempts%ROWTYPE;
  v_payment public.booking_payments%ROWTYPE;
  v_rows integer;
BEGIN
  PERFORM public.assert_trainr_refund_service_role();

  SELECT a.refund_id INTO v_refund_id
  FROM public.payment_refund_attempts a
  WHERE a.id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  -- Consistent lock order: parent refund, attempt, then original payment.
  SELECT * INTO v_refund
  FROM public.payment_refunds
  WHERE id = v_refund_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent refund not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_attempt
  FROM public.payment_refund_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_payment
  FROM public.booking_payments
  WHERE id = v_refund.payment_id
    AND booking_id = v_refund.booking_id
  FOR SHARE;

  IF NOT FOUND
     OR v_refund.provider IS DISTINCT FROM 'paystack'
     OR v_attempt.refund_id IS DISTINCT FROM v_refund.id
     OR v_attempt.provider IS DISTINCT FROM v_refund.provider
     OR v_attempt.amount IS DISTINCT FROM v_refund.refund_amount
     OR v_attempt.currency IS DISTINCT FROM v_refund.currency
     OR p_transaction_reference IS DISTINCT FROM v_payment.provider_reference
     OR v_payment.status IS DISTINCT FROM 'successful'
     OR v_payment.initialization_status IS DISTINCT FROM 'initialized'
     OR v_payment.provider IS DISTINCT FROM 'paystack'
     OR v_payment.superseded_by IS NOT NULL
     OR v_payment.currency IS DISTINCT FROM v_refund.currency
     OR v_payment.amount IS DISTINCT FROM v_refund.original_amount
     OR v_payment.provider_reference IS NULL
     OR btrim(v_payment.provider_reference) = '' THEN
    RAISE EXCEPTION
      'Attempt, parent refund or original payment relationship is invalid.'
      USING ERRCODE = '23514';
  END IF;

  -- An identical claim is acknowledged but must never authorise another POST.
  IF v_attempt.attempt_status = 'submitting'
     AND v_attempt.provider_reference = p_provider_reference
     AND v_attempt.transaction_reference = p_transaction_reference
     AND v_refund.refund_status = 'processing' THEN
    RETURN jsonb_build_object(
      'attempt_id',v_attempt.id,
      'claimed',true,
      'duplicate',true,
      'submit_allowed',false
    );
  END IF;

  IF v_attempt.attempt_status IS DISTINCT FROM 'queued'
     OR v_refund.refund_status IS DISTINCT FROM 'awaiting_integration'
     OR v_payment.provider_reference IS DISTINCT FROM p_transaction_reference
     OR p_transaction_reference IS NULL
     OR btrim(p_transaction_reference) = ''
     OR p_provider_reference IS NULL
     OR length(btrim(p_provider_reference)) NOT BETWEEN 8 AND 64
     OR p_provider_reference !~ '^[A-Za-z0-9_-]+$' THEN
    RAISE EXCEPTION
      'Attempt claim validation failed.'
      USING ERRCODE = '23514';
  END IF;

  PERFORM pg_catalog.set_config('trainr.refund_actor_type','service',true);
  PERFORM pg_catalog.set_config('trainr.refund_actor_id','',true);
  PERFORM pg_catalog.set_config('trainr.refund_operation','claim_payment_refund_attempt',true);
  PERFORM pg_catalog.set_config('trainr.refund_correlation_id',p_provider_reference,true);
  PERFORM pg_catalog.set_config('trainr.refund_evidence_reference','',true);

  UPDATE public.payment_refund_attempts
  SET provider_reference = p_provider_reference,
      transaction_reference = p_transaction_reference,
      submitted_at = pg_catalog.statement_timestamp(),
      attempt_status = 'submitting'
  WHERE id = p_attempt_id
    AND attempt_status = 'queued';

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_rows <> 1 THEN
    RAISE EXCEPTION
      'Expected exactly one queued attempt claim; affected rows: %', v_rows
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.payment_refunds
  SET refund_status = 'processing'
  WHERE id = v_refund.id
    AND refund_status = 'awaiting_integration';

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_rows <> 1 THEN
    RAISE EXCEPTION
      'Expected exactly one parent refund transition; affected rows: %', v_rows
      USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object(
    'attempt_id',p_attempt_id,
    'claimed',true,
    'duplicate',false,
    'submit_allowed',true
  );
END;
$function$;
ALTER FUNCTION public.claim_payment_refund_attempt(uuid,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_payment_refund_attempt(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_payment_refund_attempt(uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.record_payment_refund_attempt_outcome(
  p_attempt_id uuid, p_provider_reference text, p_transaction_reference text,
  p_provider_status text, p_amount_kobo bigint, p_currency text,
  p_correlation_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_refund_id uuid;
  v_refund public.payment_refunds%ROWTYPE;
  v_attempt public.payment_refund_attempts%ROWTYPE;
  v_target text;
  v_amount_minor numeric;
  v_expected_kobo bigint;
  v_rows integer;
BEGIN
  PERFORM public.assert_trainr_refund_service_role();

  SELECT a.refund_id INTO v_refund_id
  FROM public.payment_refund_attempts a
  WHERE a.id = p_attempt_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  -- Parent first, then attempt.
  SELECT * INTO v_refund
  FROM public.payment_refunds
  WHERE id = v_refund_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent refund not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_attempt
  FROM public.payment_refund_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Attempt not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_refund.provider IS DISTINCT FROM 'paystack'
     OR v_attempt.refund_id IS DISTINCT FROM v_refund.id
     OR v_attempt.provider IS DISTINCT FROM v_refund.provider
     OR v_attempt.amount IS DISTINCT FROM v_refund.refund_amount
     OR v_attempt.currency IS DISTINCT FROM v_refund.currency THEN
    RAISE EXCEPTION
      'Attempt does not match its parent refund.'
      USING ERRCODE = '23514';
  END IF;

  IF p_provider_reference IS NULL OR btrim(p_provider_reference) = ''
     OR p_transaction_reference IS NULL OR btrim(p_transaction_reference) = ''
     OR p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$'
     OR p_amount_kobo IS NULL OR p_amount_kobo <= 0
     OR p_provider_status IS NULL OR btrim(p_provider_status) = '' THEN
    RAISE EXCEPTION
      'Provider outcome evidence contains missing or invalid fields.'
      USING ERRCODE = '22023';
  END IF;

  v_amount_minor := v_attempt.amount * 100;

  IF v_amount_minor IS NULL
     OR v_amount_minor <= 0
     OR v_amount_minor <> trunc(v_amount_minor)
     OR v_amount_minor > 9223372036854775807::numeric THEN
    RAISE EXCEPTION
      'Attempt amount cannot be represented safely in provider minor units.'
      USING ERRCODE = '23514';
  END IF;

  v_expected_kobo := v_amount_minor::bigint;

  IF v_attempt.provider_reference IS DISTINCT FROM p_provider_reference
     OR v_attempt.transaction_reference IS DISTINCT FROM p_transaction_reference
     OR p_amount_kobo IS DISTINCT FROM v_expected_kobo
     OR p_currency IS DISTINCT FROM v_attempt.currency
     OR p_currency IS DISTINCT FROM v_refund.currency THEN
    RAISE EXCEPTION
      'Provider outcome evidence does not match the attempt and parent refund.'
      USING ERRCODE = '23514';
  END IF;

  v_target := CASE p_provider_status
    WHEN 'pending' THEN 'processing'
    WHEN 'processing' THEN 'processing'
    WHEN 'processed' THEN 'succeeded'
    WHEN 'failed' THEN 'failed'
    WHEN 'needs-attention' THEN 'reconciliation_required'
    ELSE 'reconciliation_required'
  END;

  -- Acknowledge only exact, already-resolved duplicate outcomes.
  IF v_attempt.attempt_status IN (
    'succeeded','failed','reconciliation_required'
  ) THEN
    IF v_attempt.attempt_status = 'succeeded'
       AND v_target = 'succeeded'
       AND v_attempt.provider_status = 'processed'
       AND v_refund.refund_status = 'completed' THEN
      RETURN jsonb_build_object(
        'attempt_id',p_attempt_id,
        'attempt_status',v_attempt.attempt_status,
        'duplicate',true
      );
    ELSIF v_attempt.attempt_status = 'failed'
       AND v_target = 'failed'
       AND v_attempt.provider_status = 'failed'
       AND v_refund.refund_status = 'failed' THEN
      RETURN jsonb_build_object(
        'attempt_id',p_attempt_id,
        'attempt_status',v_attempt.attempt_status,
        'duplicate',true
      );
    ELSE
      RAISE EXCEPTION
        'Attempt or parent refund conflicts with incoming provider evidence; reconciliation is required.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  IF v_attempt.attempt_status NOT IN ('submitting','processing')
     OR v_refund.refund_status IS DISTINCT FROM 'processing' THEN
    RAISE EXCEPTION
      'Attempt or parent refund is not in a state eligible for outcome processing.'
      USING ERRCODE = '55000';
  END IF;

  PERFORM pg_catalog.set_config('trainr.refund_actor_type','service',true);
  PERFORM pg_catalog.set_config('trainr.refund_actor_id','',true);
  PERFORM pg_catalog.set_config('trainr.refund_operation','record_payment_refund_attempt_outcome',true);
  PERFORM pg_catalog.set_config(
    'trainr.refund_correlation_id',
    COALESCE(NULLIF(p_correlation_id,''),p_attempt_id::text),true
  );
  PERFORM pg_catalog.set_config(
    'trainr.refund_evidence_reference',p_provider_reference,true
  );

  UPDATE public.payment_refund_attempts
  SET provider_status = p_provider_status,
      attempt_status = v_target
  WHERE id = p_attempt_id
    AND attempt_status IN ('submitting','processing');

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_rows <> 1 THEN
    RAISE EXCEPTION
      'Expected exactly one refund attempt update; affected rows: %', v_rows
      USING ERRCODE = '55000';
  END IF;

  IF v_target = 'succeeded' THEN
    UPDATE public.payment_refunds
    SET refund_status = 'completed'
    WHERE id = v_refund.id
      AND refund_status = 'processing';

    GET DIAGNOSTICS v_rows = ROW_COUNT;

    IF v_rows <> 1 THEN
      RAISE EXCEPTION
        'Expected exactly one parent refund completion; affected rows: %', v_rows
        USING ERRCODE = '55000';
    END IF;

  ELSIF v_target = 'failed' THEN
    UPDATE public.payment_refunds
    SET refund_status = 'failed'
    WHERE id = v_refund.id
      AND refund_status = 'processing';

    GET DIAGNOSTICS v_rows = ROW_COUNT;

    IF v_rows <> 1 THEN
      RAISE EXCEPTION
        'Expected exactly one parent refund failure; affected rows: %', v_rows
        USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'attempt_id',p_attempt_id,
    'attempt_status',v_target,
    'duplicate',false
  );
END;
$function$;
ALTER FUNCTION public.record_payment_refund_attempt_outcome(uuid,text,text,text,bigint,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_payment_refund_attempt_outcome(uuid,text,text,text,bigint,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_refund_attempt_outcome(uuid,text,text,text,bigint,text,text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Atomic webhook intake. Signed deliveries are retained even when optional evidence is missing. The Edge Function must pass SHA-256(rawBody) as
-- p_payload_hash and the exact p_raw_payload body. Refund reference is nullable by provider contract.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.process_paystack_refund_webhook_event(
  p_event_key text, p_event_type text, p_refund_reference text,
  p_transaction_reference text, p_amount_kobo bigint, p_currency text,
  p_provider_status text, p_payload_hash text, p_raw_payload text,
  p_provider_event_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_event public.paystack_refund_webhook_events%ROWTYPE;
  v_attempt public.payment_refund_attempts%ROWTYPE;
  v_refund public.payment_refunds%ROWTYPE;
  v_target text;
  v_event_status text := 'reconciliation_required';
  v_expected_kobo bigint;
  v_evidence_error text;
  v_rows integer;
BEGIN
  PERFORM public.assert_trainr_refund_service_role();

  -- Only delivery identity, supported event type and raw-body fingerprint
  -- are mandatory for evidence retention. Provider fields remain nullable.
  IF p_event_key IS NULL OR btrim(p_event_key)='' OR length(p_event_key)>255
     OR p_event_type IS NULL
     OR p_event_type NOT IN (
       'refund.pending','refund.processing','refund.needs-attention',
       'refund.processed','refund.failed'
     )
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
     OR p_raw_payload IS NULL OR octet_length(p_raw_payload) NOT BETWEEN 1 AND 1048576 THEN
    RAISE EXCEPTION 'Invalid refund webhook delivery identity or raw payload.' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.paystack_refund_webhook_events(
    event_key,event_type,refund_reference,transaction_reference,amount_kobo,currency,
    provider_status,payload_hash,raw_payload,provider_event_id,processing_status
  ) VALUES (
    p_event_key,p_event_type,p_refund_reference,p_transaction_reference,
    CASE WHEN p_amount_kobo > 0 THEN p_amount_kobo ELSE NULL END,
    CASE WHEN p_currency ~ '^[A-Z]{3}$' THEN p_currency ELSE NULL END,
    p_provider_status,p_payload_hash,p_raw_payload,p_provider_event_id,'received'
  ) ON CONFLICT(event_key) DO NOTHING;

  SELECT * INTO v_event
  FROM public.paystack_refund_webhook_events
  WHERE event_key=p_event_key
  FOR UPDATE;

  IF v_event.payload_hash IS DISTINCT FROM p_payload_hash THEN
    INSERT INTO public.paystack_refund_webhook_event_conflicts(
      event_id,
      received_payload_hash,
      received_raw_payload,
      received_provider_event_id
    ) VALUES (
      v_event.id,
      p_payload_hash,
      p_raw_payload,
      p_provider_event_id
    )
    ON CONFLICT (event_id, received_payload_hash) DO NOTHING;

    GET DIAGNOSTICS v_rows = ROW_COUNT;

    -- Preserve the original delivery's processing outcome and evidence.
    RETURN jsonb_build_object(
      'event_status', 'reconciliation_required',
      'original_event_status', v_event.processing_status,
      'conflict_status', 'open',
      'conflict_recorded', v_rows = 1,
      'duplicate_conflict', v_rows = 0,
      'message', 'Conflicting webhook delivery preserved for reconciliation.'
    );
  END IF;

  IF v_event.processing_status IN ('processed','reconciliation_required') THEN
    RETURN jsonb_build_object(
      'event_status',v_event.processing_status,'duplicate',true,
      'message','Previously recorded webhook delivery.'
    );
  END IF;

  -- Do not reject a signed delivery because optional provider evidence is
  -- missing or malformed. Preserve it and route it to reconciliation.
  v_evidence_error := CASE
    WHEN p_refund_reference IS NULL OR btrim(p_refund_reference)=''
      THEN 'Refund reference is absent.'
    WHEN p_transaction_reference IS NULL OR btrim(p_transaction_reference)=''
      THEN 'Transaction reference is absent.'
    WHEN p_amount_kobo IS NULL OR p_amount_kobo<=0
      THEN 'Amount is absent or invalid.'
    WHEN p_currency IS NULL OR p_currency !~ '^[A-Z]{3}$'
      THEN 'Currency is absent or invalid.'
    WHEN p_provider_status IS NULL OR p_provider_status NOT IN
      ('pending','processing','needs-attention','processed','failed')
      THEN 'Provider status is absent or unsupported.'
    WHEN (p_event_type='refund.pending' AND p_provider_status<>'pending')
      OR (p_event_type='refund.processing' AND p_provider_status<>'processing')
      OR (p_event_type='refund.needs-attention' AND p_provider_status<>'needs-attention')
      OR (p_event_type='refund.processed' AND p_provider_status<>'processed')
      OR (p_event_type='refund.failed' AND p_provider_status<>'failed')
      THEN 'Webhook event type and provider status contradict each other.'
    ELSE NULL
  END;

  IF v_evidence_error IS NOT NULL THEN
    UPDATE public.paystack_refund_webhook_events
    SET processing_status='reconciliation_required',
        processed_at=pg_catalog.statement_timestamp(),
        error_message=v_evidence_error
    WHERE id=v_event.id;

    RETURN jsonb_build_object(
      'event_status','reconciliation_required','duplicate',false,
      'message',v_evidence_error
    );
  END IF;

  -- Correlation is by exact persisted attempt reference only.
  SELECT a.* INTO v_attempt
  FROM public.payment_refund_attempts a
  WHERE a.provider_reference=p_refund_reference;

  IF NOT FOUND THEN
    UPDATE public.paystack_refund_webhook_events
    SET processing_status='reconciliation_required',
        processed_at=pg_catalog.statement_timestamp(),
        error_message='No attempt matches the exact refund reference.'
    WHERE id=v_event.id;

    RETURN jsonb_build_object(
      'event_status','reconciliation_required','duplicate',false,
      'message','No exact attempt reference match.'
    );
  END IF;

  -- Required lock order: parent first, then attempt.
  SELECT * INTO v_refund
  FROM public.payment_refunds
  WHERE id=v_attempt.refund_id
  FOR UPDATE;

  SELECT * INTO v_attempt
  FROM public.payment_refund_attempts
  WHERE id=v_attempt.id
  FOR UPDATE;

  IF v_refund.id IS NULL
     OR v_attempt.refund_id IS DISTINCT FROM v_refund.id
     OR v_attempt.provider_reference IS DISTINCT FROM p_refund_reference
     OR v_refund.provider IS DISTINCT FROM 'paystack'
     OR v_attempt.provider IS DISTINCT FROM 'paystack'
     OR v_attempt.amount IS DISTINCT FROM v_refund.refund_amount
     OR v_attempt.currency IS DISTINCT FROM v_refund.currency THEN
    UPDATE public.paystack_refund_webhook_events
    SET processing_status='reconciliation_required',
        attempt_id=v_attempt.id,
        refund_id=v_refund.id,
        processed_at=pg_catalog.statement_timestamp(),
        error_message='Attempt and parent refund relationship or financial fields do not match.'
    WHERE id=v_event.id;

    RETURN jsonb_build_object(
      'event_status','reconciliation_required',
      'duplicate',false,
      'message','Attempt and parent refund relationship is inconsistent.'
    );
  END IF;

  IF v_attempt.amount IS NULL
     OR v_attempt.amount <= 0
     OR v_attempt.amount*100 <> trunc(v_attempt.amount*100)
     OR v_attempt.amount*100 > 9223372036854775807::numeric THEN
    UPDATE public.paystack_refund_webhook_events
    SET processing_status='reconciliation_required',
        attempt_id=v_attempt.id,refund_id=v_refund.id,
        processed_at=pg_catalog.statement_timestamp(),
        error_message='Persisted attempt amount is not an exact minor-unit amount.'
    WHERE id=v_event.id;

    RETURN jsonb_build_object(
      'event_status','reconciliation_required','duplicate',false,
      'message','Persisted attempt amount is not an exact minor-unit amount.'
    );
  END IF;

  v_expected_kobo := (v_attempt.amount*100)::bigint;
  IF v_attempt.transaction_reference IS DISTINCT FROM p_transaction_reference
     OR v_expected_kobo IS DISTINCT FROM p_amount_kobo
     OR v_attempt.currency IS DISTINCT FROM p_currency
     OR v_refund.currency IS DISTINCT FROM p_currency THEN
    UPDATE public.paystack_refund_webhook_events
    SET processing_status='reconciliation_required',
        attempt_id=v_attempt.id,refund_id=v_refund.id,
        processed_at=pg_catalog.statement_timestamp(),
        error_message='Webhook transaction, amount or currency does not match the exact attempt.'
    WHERE id=v_event.id;

    RETURN jsonb_build_object(
      'event_status','reconciliation_required','duplicate',false,
      'message','Webhook evidence does not match the attempt.'
    );
  END IF;

  IF v_refund.refund_status IS DISTINCT FROM 'processing' THEN
    UPDATE public.paystack_refund_webhook_events
    SET processing_status='reconciliation_required',
        attempt_id=v_attempt.id,refund_id=v_refund.id,
        processed_at=pg_catalog.statement_timestamp(),
        error_message='Parent refund is not processing; event cannot mutate its financial state.'
    WHERE id=v_event.id;

    RETURN jsonb_build_object(
      'event_status','reconciliation_required','duplicate',false,
      'message','Parent refund is not processing.'
    );
  END IF;

  IF v_attempt.attempt_status NOT IN ('submitting','processing') THEN
    UPDATE public.paystack_refund_webhook_events
    SET processing_status='reconciliation_required',
        attempt_id=v_attempt.id,refund_id=v_refund.id,
        processed_at=pg_catalog.statement_timestamp(),
        error_message='Webhook received for an attempt state that cannot be advanced automatically.'
    WHERE id=v_event.id;

    RETURN jsonb_build_object(
      'event_status','reconciliation_required',
      'duplicate',false,
      'message','Webhook retained for reconciliation because the attempt is not submitting or processing.'
    );
  END IF;

  v_target := CASE p_provider_status
    WHEN 'pending' THEN 'processing'
    WHEN 'processing' THEN 'processing'
    WHEN 'processed' THEN 'succeeded'
    WHEN 'failed' THEN 'failed'
    WHEN 'needs-attention' THEN 'reconciliation_required'
    ELSE 'reconciliation_required'
  END;

  PERFORM pg_catalog.set_config('trainr.refund_actor_type','webhook',true);
  PERFORM pg_catalog.set_config('trainr.refund_actor_id','',true);
  PERFORM pg_catalog.set_config('trainr.refund_operation','process_paystack_refund_webhook_event',true);
  PERFORM pg_catalog.set_config('trainr.refund_correlation_id',p_event_key,true);
  PERFORM pg_catalog.set_config('trainr.refund_evidence_reference',p_refund_reference,true);

  UPDATE public.payment_refund_attempts
  SET provider_status=p_provider_status,
      attempt_status=v_target
  WHERE id=v_attempt.id;

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_rows <> 1 THEN
    RAISE EXCEPTION
      'Expected exactly one webhook refund attempt update; affected rows: %',
      v_rows
      USING ERRCODE = '55000';
  END IF;

  IF v_target='succeeded' THEN
    UPDATE public.payment_refunds
    SET refund_status='completed'
    WHERE id=v_refund.id AND refund_status='processing';

    GET DIAGNOSTICS v_rows = ROW_COUNT;

    IF v_rows <> 1 THEN
      RAISE EXCEPTION
        'Expected exactly one webhook parent refund completion; affected rows: %',
        v_rows
        USING ERRCODE = '55000';
    END IF;

  ELSIF v_target='failed' THEN
    UPDATE public.payment_refunds
    SET refund_status='failed'
    WHERE id=v_refund.id AND refund_status='processing';

    GET DIAGNOSTICS v_rows = ROW_COUNT;

    IF v_rows <> 1 THEN
      RAISE EXCEPTION
        'Expected exactly one webhook parent refund failure update; affected rows: %',
        v_rows
        USING ERRCODE = '55000';
    END IF;
  END IF;

  v_event_status := CASE
    WHEN v_target='reconciliation_required' THEN 'reconciliation_required'
    ELSE 'processed'
  END;

  UPDATE public.paystack_refund_webhook_events
  SET processing_status=v_event_status,
      attempt_id=v_attempt.id,
      refund_id=v_refund.id,
      processed_at=pg_catalog.statement_timestamp(),
      error_message=CASE
        WHEN v_event_status='reconciliation_required'
        THEN 'Provider reported needs-attention; manual evidence-backed resolution required.'
        ELSE NULL
      END
  WHERE id=v_event.id;

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_rows <> 1 THEN
    RAISE EXCEPTION
      'Expected exactly one webhook event update; affected rows: %',
      v_rows
      USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object(
    'event_status',v_event_status,'duplicate',false,
    'attempt_id',v_attempt.id,'refund_id',v_refund.id
  );
END;
$function$;
ALTER FUNCTION public.process_paystack_refund_webhook_event(text,text,text,text,bigint,text,text,text,text,text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.process_paystack_refund_webhook_event(text,text,text,text,bigint,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_paystack_refund_webhook_event(text,text,text,text,bigint,text,text,text,text,text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Restrict direct access to webhook storage; the RPC owns all writes.
-- Do not change payment_refunds or booking_payments table grants in this
-- draft. The deployed Edge Function consumer inventory is not yet verified.
-- ---------------------------------------------------------------------------
REVOKE ALL ON TABLE public.paystack_refund_webhook_events
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.paystack_refund_webhook_event_conflicts
  FROM PUBLIC, anon, authenticated, service_role;

-- Structural assertions for the intended RPC and table security boundary.
DO $assertions$
DECLARE
  v_item record;
  v_proc record;
  v_oid oid;
  v_table text;
  v_role text;
  v_privilege text;
BEGIN
  -- 1. Exact-signature function security and execution permissions.
  FOR v_item IN
    SELECT *
    FROM (VALUES
      ('public.assert_trainr_refund_service_role()', 'Service-role guard'),
      ('public.create_payment_refund_attempt(uuid)', 'Attempt creation RPC'),
      ('public.get_payment_refund_attempt_for_processing(uuid)', 'Current-attempt read RPC'),
      ('public.claim_payment_refund_attempt(uuid,text,text)', 'Attempt claim RPC'),
      ('public.record_payment_refund_attempt_outcome(uuid,text,text,text,bigint,text,text)', 'Attempt outcome RPC'),
      ('public.process_paystack_refund_webhook_event(text,text,text,text,bigint,text,text,text,text,text)', 'Refund webhook RPC')
    ) AS expected(signature, description)
  LOOP
    v_oid := pg_catalog.to_regprocedure(v_item.signature);

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'Missing function: %', v_item.signature;
    END IF;

    SELECT
      p.prosecdef,
      p.proowner,
      p.proconfig,
      p.proacl
    INTO v_proc
    FROM pg_catalog.pg_proc p
    WHERE p.oid = v_oid;

    IF NOT v_proc.prosecdef
       OR pg_catalog.pg_get_userbyid(v_proc.proowner) <> 'postgres'
       OR NOT (
         COALESCE(v_proc.proconfig, ARRAY[]::text[])
         @> ARRAY['search_path=""']
       ) THEN
      RAISE EXCEPTION 'Security attributes incorrect: %', v_item.description;
    END IF;

    IF NOT pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Function grants incorrect: %', v_item.description;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(v_proc.proacl, pg_catalog.acldefault('f', v_proc.proowner))
      ) AS acl
      WHERE acl.privilege_type = 'EXECUTE'
        AND (
          acl.grantee NOT IN (
            v_proc.proowner,
            (SELECT oid FROM pg_catalog.pg_roles
             WHERE rolname = 'service_role')
          )
          OR (
            acl.grantee = (
              SELECT oid FROM pg_catalog.pg_roles
              WHERE rolname = 'service_role'
            )
            AND acl.is_grantable
          )
        )
    ) THEN
      RAISE EXCEPTION
        'Unexpected EXECUTE grant or grant option on %',
        v_item.signature;
    END IF;

    IF v_item.signature <> 'public.assert_trainr_refund_service_role()'
       AND pg_catalog.strpos(
         pg_catalog.pg_get_functiondef(v_oid),
         'assert_trainr_refund_service_role'
       ) = 0 THEN
      RAISE EXCEPTION 'RPC does not invoke service-role guard: %', v_item.signature;
    END IF;
  END LOOP;

  -- 2. RLS and direct table privileges on all four protected tables.
  FOREACH v_table IN ARRAY ARRAY[
    'public.payment_refund_attempts',
    'public.payment_refund_attempt_events',
    'public.paystack_refund_webhook_events',
    'public.paystack_refund_webhook_event_conflicts'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = pg_catalog.split_part(v_table, '.', 2)
        AND c.relrowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS is not enabled on %', v_table;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))
      ) AS acl
      WHERE n.nspname = 'public'
        AND c.relname = pg_catalog.split_part(v_table, '.', 2)
        AND acl.grantee <> c.relowner
    ) THEN
      RAISE EXCEPTION
        'Unexpected direct table grant to a non-owner role on %',
        v_table;
    END IF;

    FOREACH v_role IN ARRAY ARRAY[
      'anon', 'authenticated', 'service_role'
    ]
    LOOP
      FOREACH v_privilege IN ARRAY ARRAY[
        'SELECT', 'INSERT', 'UPDATE', 'DELETE',
        'TRUNCATE', 'REFERENCES', 'TRIGGER'
      ]
      LOOP
        IF pg_catalog.has_table_privilege(v_role, v_table, v_privilege) THEN
          RAISE EXCEPTION '% retains % privilege on %',
            v_role, v_privilege, v_table;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;

  -- 3. Verify trigger-function ownership, security and execution grants.
  FOR v_item IN
    SELECT *
    FROM (VALUES
      ('public.enforce_payment_refund_attempt_integrity()', true),
      ('public.record_payment_refund_attempt_event()', true),
      ('public.set_payment_refund_attempt_updated_at()', false),
      ('public.prevent_payment_refund_attempt_event_mutation()', true)
    ) AS expected(signature, expected_security_definer)
  LOOP
    v_oid := pg_catalog.to_regprocedure(v_item.signature);

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'Missing trigger function: %', v_item.signature;
    END IF;

    SELECT p.prosecdef, p.proowner, p.proconfig, p.proacl
    INTO v_proc
    FROM pg_catalog.pg_proc p
    WHERE p.oid = v_oid;

    IF v_proc.prosecdef IS DISTINCT FROM v_item.expected_security_definer
       OR pg_catalog.pg_get_userbyid(v_proc.proowner) <> 'postgres'
       OR NOT (
         COALESCE(v_proc.proconfig, ARRAY[]::text[])
         @> ARRAY['search_path=""']
       ) THEN
      RAISE EXCEPTION 'Trigger-function security attributes incorrect: %',
        v_item.signature;
    END IF;

    IF pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Application role retains EXECUTE on trigger function: %',
        v_item.signature;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.aclexplode(
        COALESCE(v_proc.proacl, pg_catalog.acldefault('f', v_proc.proowner))
      ) AS acl
      WHERE acl.privilege_type = 'EXECUTE'
        AND acl.grantee <> v_proc.proowner
    ) THEN
      RAISE EXCEPTION
        'Unexpected EXECUTE grant to a non-owner role on trigger function: %',
        v_item.signature;
    END IF;
  END LOOP;

  -- 4. Verify exact trigger timing, events, row-level setting and linkage.
  FOR v_item IN
    SELECT *
    FROM (VALUES
      ('public.payment_refund_attempts',
       'payment_refund_attempts_10_enforce_integrity',
       'public.enforce_payment_refund_attempt_integrity()', 23),
      ('public.payment_refund_attempts',
       'payment_refund_attempts_80_record_event',
       'public.record_payment_refund_attempt_event()', 21),
      ('public.payment_refund_attempts',
       'payment_refund_attempts_90_set_updated_at',
       'public.set_payment_refund_attempt_updated_at()', 19),
      ('public.payment_refund_attempt_events',
       'payment_refund_attempt_events_10_prevent_mutation',
       'public.prevent_payment_refund_attempt_event_mutation()', 27)
    ) AS expected(table_name, trigger_name, function_signature, expected_tgtype)
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = pg_catalog.to_regclass(v_item.table_name)
        AND t.tgname = v_item.trigger_name
        AND t.tgfoid = pg_catalog.to_regprocedure(v_item.function_signature)
        AND t.tgtype = v_item.expected_tgtype
        AND NOT t.tgisinternal
        AND t.tgenabled = 'O'
    ) THEN
      RAISE EXCEPTION 'Missing, disabled or incorrectly linked trigger: %',
        v_item.trigger_name;
    END IF;
  END LOOP;
END;
$assertions$;

COMMIT;
