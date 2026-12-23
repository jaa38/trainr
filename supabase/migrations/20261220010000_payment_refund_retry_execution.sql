-- ============================================================================
-- TRAINR: Payment Refund Retry Execution
-- Migration: 20261220010000_payment_refund_retry_execution.sql
--
-- Day 8: Atomic, explicitly authorised refund retry execution.
--
-- Local implementation draft.
-- No provider API calls.
-- No automatic migration deployment.
-- ============================================================================

BEGIN;

-- Preserve references from conflicting deliveries without changing the
-- original webhook event's immutable evidence.
ALTER TABLE public.paystack_refund_webhook_event_conflicts
    ADD COLUMN received_refund_reference text,
    ADD COLUMN received_transaction_reference text;

CREATE INDEX paystack_refund_webhook_conflicts_received_ref_open_idx
    ON public.paystack_refund_webhook_event_conflicts (received_refund_reference)
    WHERE conflict_status IN ('open', 'under_review')
      AND received_refund_reference IS NOT NULL;

CREATE INDEX paystack_refund_webhook_conflicts_received_transaction_open_idx
    ON public.paystack_refund_webhook_event_conflicts (received_transaction_reference)
    WHERE conflict_status IN ('open', 'under_review')
      AND received_transaction_reference IS NOT NULL;


-- ============================================================================
-- 1. RETRY CONSUMPTION HARDENING
-- ============================================================================

-- Refuse to add uniqueness if historical consumption data contains duplicates.
DO $duplicate_guard$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.payment_refund_retry_authorisation_consumptions
        GROUP BY failed_attempt_id
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Cannot enforce one-time retry consumption: duplicate failed_attempt_id records exist.';
    END IF;
END;
$duplicate_guard$;

-- A particular failed attempt may authorise only one replacement attempt.
ALTER TABLE public.payment_refund_retry_authorisation_consumptions
    ADD CONSTRAINT payment_refund_retry_consumptions_failed_attempt_unique
    UNIQUE (failed_attempt_id);

-- The reviewer remains recorded on the authorisation.
-- The trusted backend performs consumption and records its execution identity.
ALTER TABLE public.payment_refund_retry_authorisation_consumptions
    ALTER COLUMN consumed_by DROP NOT NULL,
    ADD COLUMN consumer_type text NOT NULL
        DEFAULT 'reviewer',
    ADD COLUMN consumer_operation text NOT NULL
        DEFAULT 'legacy_reviewer_consumption',
    ADD CONSTRAINT payment_refund_retry_consumption_principal_check
        CHECK (
            (
                consumer_type = 'reviewer'
                AND consumer_operation = 'legacy_reviewer_consumption'
                AND consumed_by IS NOT NULL
            )
            OR
            (
                consumer_type = 'service_role'
                AND consumer_operation = 'execute_payment_refund_retry'
                AND consumed_by IS NULL
            )
        );

COMMENT ON COLUMN
    public.payment_refund_retry_authorisation_consumptions.consumer_type
IS 'Identifies whether a reviewer or trusted system principal consumed the authorisation.';

COMMENT ON COLUMN
    public.payment_refund_retry_authorisation_consumptions.consumer_operation
IS 'Identifies the database operation that atomically consumed the authorisation.';


-- ============================================================================
-- 2. REVIEWER-AUTHORISED RETRY
-- ============================================================================

-- ============================================================================
-- 2. SHARED UNRESOLVED RECONCILIATION CASE BLOCKER
-- ============================================================================

CREATE OR REPLACE FUNCTION
public.has_unresolved_payment_refund_reconciliation_case(
    p_refund_id uuid,
    p_attempt_id uuid,
    p_provider_reference text,
    p_transaction_reference text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.reconciliation_case_evidence AS evidence
        JOIN public.reconciliation_cases AS reconciliation_case
          ON reconciliation_case.id = evidence.case_id
        WHERE reconciliation_case.status IN ('open', 'under_review')
          AND (
              evidence.refund_id = p_refund_id

              OR evidence.attempt_id IN (
                  SELECT attempt.id
                  FROM public.payment_refund_attempts AS attempt
                  WHERE attempt.refund_id = p_refund_id
              )

              OR evidence.webhook_event_id IN (
                  SELECT webhook_event.id
                  FROM public.paystack_refund_webhook_events AS webhook_event
                  WHERE webhook_event.refund_id = p_refund_id
                     OR webhook_event.attempt_id = p_attempt_id
                     OR webhook_event.attempt_id IN (
                         SELECT attempt.id
                         FROM public.payment_refund_attempts AS attempt
                         WHERE attempt.refund_id = p_refund_id
                     )
                     OR webhook_event.refund_reference = p_provider_reference
                     OR webhook_event.transaction_reference = p_transaction_reference
              )

              OR evidence.webhook_conflict_id IN (
                  SELECT conflict.id
                  FROM public.paystack_refund_webhook_event_conflicts AS conflict
                  JOIN public.paystack_refund_webhook_events AS webhook_event
                    ON webhook_event.id = conflict.event_id
                  WHERE webhook_event.refund_id = p_refund_id
                     OR webhook_event.attempt_id = p_attempt_id
                     OR webhook_event.attempt_id IN (
                         SELECT attempt.id
                         FROM public.payment_refund_attempts AS attempt
                         WHERE attempt.refund_id = p_refund_id
                     )
                     OR webhook_event.refund_reference = p_provider_reference
                     OR webhook_event.transaction_reference = p_transaction_reference
                     OR conflict.received_refund_reference = p_provider_reference
                     OR conflict.received_transaction_reference = p_transaction_reference
              )
          )
    );
$function$;

ALTER FUNCTION
    public.has_unresolved_payment_refund_reconciliation_case(
        uuid, uuid, text, text
    )
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.has_unresolved_payment_refund_reconciliation_case(
        uuid, uuid, text, text
    )
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION
    public.has_unresolved_payment_refund_reconciliation_case(
        uuid, uuid, text, text
    )
IS 'Returns true when an open or under-review reconciliation case is linked to the refund, any of its attempts, or correlated webhook event/conflict evidence.';

CREATE OR REPLACE FUNCTION
public.authorise_payment_refund_retry(
    p_refund_id uuid,
    p_failed_attempt_id uuid,
    p_reason text,
    p_expected_status_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_reviewer_type text;
    v_refund public.payment_refunds%ROWTYPE;
    v_attempt public.payment_refund_attempts%ROWTYPE;
    v_payment public.booking_payments%ROWTYPE;
    v_reason text;
    v_authorisation_id uuid;
    v_authorised_at timestamptz;
    v_lock_reference text;
    v_lock_transaction_reference text;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION
            'Authentication is required to authorise a refund retry.'
            USING ERRCODE = '42501';
    END IF;

    v_reason := pg_catalog.btrim(COALESCE(p_reason, ''));

    IF pg_catalog.char_length(v_reason) < 1
       OR pg_catalog.char_length(v_reason) > 1000 THEN
        RAISE EXCEPTION
            'A retry authorisation reason between 1 and 1000 characters is required.'
            USING ERRCODE = '23514';
    END IF;

    IF p_expected_status_version IS NULL
       OR p_expected_status_version < 1 THEN
        RAISE EXCEPTION
            'A valid expected refund status version is required.'
            USING ERRCODE = '23514';
    END IF;

    -- Lock the reviewer first, matching the existing review RPC.
    SELECT reviewer_type
    INTO v_reviewer_type
    FROM public.refund_reviewers
    WHERE user_id = v_user_id
      AND is_active = true
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'An active refund reviewer account is required.'
            USING ERRCODE = '42501';
    END IF;

    IF v_reviewer_type NOT IN (
        'platform_admin',
        'operations_staff'
    ) THEN
        RAISE EXCEPTION
            'This reviewer type cannot authorise refund retries.'
            USING ERRCODE = '42501';
    END IF;

    -- Read the provider reference to coordinate with Paystack webhook intake.
    SELECT provider_reference, transaction_reference
    INTO v_lock_reference, v_lock_transaction_reference
    FROM public.payment_refund_attempts
    WHERE id = p_failed_attempt_id
      AND refund_id = p_refund_id;

    IF NOT FOUND
       OR v_lock_reference IS NULL
       OR pg_catalog.btrim(v_lock_reference) = ''
       OR v_lock_transaction_reference IS NULL
       OR pg_catalog.btrim(v_lock_transaction_reference) = '' THEN
        RAISE EXCEPTION
            'The failed attempt has no usable provider reference for retry coordination.'
            USING ERRCODE = '23514';
    END IF;

    -- Fixed lock order: original payment reference, then refund reference.
    -- Both locks are shared with Paystack webhook intake.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'paystack-payment-reference:' || v_lock_transaction_reference,
            0
        )
    );

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'paystack-refund-reference:' || v_lock_reference,
            0
        )
    );

    -- Lock the parent refund and validate its current state.
    SELECT *
    INTO v_refund
    FROM public.payment_refunds
    WHERE id = p_refund_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Refund request was not found.'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_refund.status_version <> p_expected_status_version THEN
        RAISE EXCEPTION
            'Refund status changed. Refresh before authorising a retry.'
            USING ERRCODE = '40001';
    END IF;

    IF v_refund.refund_status <> 'failed'
       OR v_refund.provider <> 'paystack' THEN
        RAISE EXCEPTION
            'Only a failed Paystack refund can be considered for retry.'
            USING ERRCODE = '23514';
    END IF;

    -- Lock the exact failed attempt belonging to this refund.
    SELECT *
    INTO v_attempt
    FROM public.payment_refund_attempts
    WHERE id = p_failed_attempt_id
      AND refund_id = p_refund_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'The specified failed attempt does not belong to this refund.'
            USING ERRCODE = '23514';
    END IF;

    -- A retry must target the latest attempt, never an older failure.
    IF v_attempt.attempt_number IS DISTINCT FROM (
        SELECT pg_catalog.max(existing_attempt.attempt_number)
        FROM public.payment_refund_attempts AS existing_attempt
        WHERE existing_attempt.refund_id = p_refund_id
    ) THEN
        RAISE EXCEPTION
            'Only the latest failed attempt can be authorised for retry.'
            USING ERRCODE = '23514';
    END IF;

    -- Revalidate the original payment and its relationship to this attempt.
    SELECT *
    INTO v_payment
    FROM public.booking_payments
    WHERE id = v_refund.payment_id
      AND booking_id = v_refund.booking_id
    FOR SHARE;

    IF NOT FOUND
       OR v_payment.status IS DISTINCT FROM 'successful'
       OR v_payment.initialization_status IS DISTINCT FROM 'initialized'
       OR v_payment.superseded_by IS NOT NULL
       OR v_payment.provider IS DISTINCT FROM 'paystack'
       OR v_payment.currency IS DISTINCT FROM v_refund.currency
       OR v_payment.provider_reference IS NULL
       OR pg_catalog.btrim(v_payment.provider_reference) = ''
       OR v_payment.amount IS DISTINCT FROM v_refund.original_amount
       OR v_refund.refund_amount > v_payment.amount
       OR v_attempt.transaction_reference IS DISTINCT FROM v_payment.provider_reference THEN
        RAISE EXCEPTION
            'Original payment or attempt transaction reference is no longer eligible.'
            USING ERRCODE = '23514';
    END IF;

    -- Require definitive failure evidence already recorded by the
    -- trusted provider-outcome processing path.
    IF v_attempt.attempt_status <> 'failed'
       OR v_attempt.provider_status <> 'failed'
       OR v_attempt.failure_confirmed_at IS NULL
       OR v_attempt.provider <> 'paystack'
       OR v_attempt.provider_reference IS NULL
       OR pg_catalog.btrim(v_attempt.provider_reference) = ''
       OR v_attempt.transaction_reference IS NULL
       OR pg_catalog.btrim(v_attempt.transaction_reference) = ''
       OR v_attempt.amount <> v_refund.refund_amount
       OR v_attempt.currency <> v_refund.currency THEN
        RAISE EXCEPTION
            'The attempt does not contain sufficient definitive failure evidence.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_refund_attempts AS existing_attempt
        WHERE existing_attempt.refund_id = p_refund_id
          AND existing_attempt.attempt_status = 'succeeded'
    ) THEN
        RAISE EXCEPTION
            'A refund with a successful attempt cannot be retried.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_refund_attempts AS existing_attempt
        WHERE existing_attempt.refund_id = p_refund_id
          AND existing_attempt.attempt_status IN (
              'queued',
              'submitting',
              'processing',
              'reconciliation_required'
          )
    ) THEN
        RAISE EXCEPTION
            'An unresolved attempt prevents retry authorisation.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_refund_retry_authorisation_consumptions AS consumption
        WHERE consumption.failed_attempt_id = p_failed_attempt_id
    ) THEN
        RAISE EXCEPTION
            'This failed attempt has already been used for a retry.'
            USING ERRCODE = '23514';
    END IF;

    -- Do not authorise a retry while linked webhook evidence
    -- remains unresolved.
    IF EXISTS (
        SELECT 1
        FROM public.paystack_refund_webhook_events AS webhook_event
        WHERE webhook_event.processing_status = 'reconciliation_required'
          AND (
              webhook_event.refund_id = p_refund_id
              OR webhook_event.attempt_id = p_failed_attempt_id
              OR webhook_event.refund_reference = v_attempt.provider_reference
              OR webhook_event.transaction_reference = v_attempt.transaction_reference
          )
    ) THEN
        RAISE EXCEPTION
            'Unresolved Paystack webhook reconciliation prevents retry authorisation.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.paystack_refund_webhook_event_conflicts AS conflict
        JOIN public.paystack_refund_webhook_events AS webhook_event
          ON webhook_event.id = conflict.event_id
        WHERE conflict.conflict_status IN ('open', 'under_review')
          AND (
              webhook_event.refund_id = p_refund_id
              OR webhook_event.attempt_id = p_failed_attempt_id
              OR webhook_event.refund_reference = v_attempt.provider_reference
              OR webhook_event.transaction_reference = v_attempt.transaction_reference
              OR conflict.received_refund_reference = v_attempt.provider_reference
              OR conflict.received_transaction_reference = v_attempt.transaction_reference
          )
    ) THEN
        RAISE EXCEPTION
            'Unresolved Paystack webhook delivery conflict prevents retry authorisation.'
            USING ERRCODE = '23514';
    END IF;

    IF public.has_unresolved_payment_refund_reconciliation_case(
        p_refund_id,
        p_failed_attempt_id,
        v_attempt.provider_reference,
        v_attempt.transaction_reference
    ) THEN
        RAISE EXCEPTION
            'An unresolved reconciliation case prevents retry authorisation.'
            USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.payment_refund_retry_authorisations (
        refund_id,
        failed_attempt_id,
        reviewer_id,
        reason,
        expected_status_version
    )
    VALUES (
        p_refund_id,
        p_failed_attempt_id,
        v_user_id,
        v_reason,
        p_expected_status_version
    )
    RETURNING id, authorised_at
    INTO v_authorisation_id, v_authorised_at;

    RETURN pg_catalog.jsonb_build_object(
        'authorisation_id', v_authorisation_id,
        'refund_id', p_refund_id,
        'failed_attempt_id', p_failed_attempt_id,
        'reviewer_id', v_user_id,
        'reviewer_type', v_reviewer_type,
        'expected_status_version', p_expected_status_version,
        'authorised_at', v_authorised_at
    );
END;
$function$;

ALTER FUNCTION public.authorise_payment_refund_retry(
    uuid,
    uuid,
    text,
    integer
)
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.authorise_payment_refund_retry(
    uuid,
    uuid,
    text,
    integer
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.authorise_payment_refund_retry(
    uuid,
    uuid,
    text,
    integer
)
TO authenticated;

COMMENT ON FUNCTION public.authorise_payment_refund_retry(
    uuid,
    uuid,
    text,
    integer
)
IS 'Records immutable retry authorisation from an active platform_admin or operations_staff reviewer. Does not create an attempt or execute a provider refund.';


-- ============================================================================
-- 3. EVENT RECORDER AND ATTEMPT-INTEGRITY SAFEGUARDS
-- ============================================================================


-- 3.1. Extend the approved service event-operation allowlist.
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
       'record_payment_refund_attempt_outcome',
       'retry_payment_refund_attempt'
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
  v_retry_authorisation_id uuid;
  v_actor_type text;
  v_operation text;
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT refund.refund_amount, refund.currency, refund.provider,
           refund.refund_status
      INTO v_parent_amount, v_parent_currency, v_parent_provider,
           v_parent_status
    FROM public.payment_refunds refund
    WHERE refund.id=NEW.refund_id FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Parent refund does not exist.';
    END IF;

    v_retry_authorisation_id :=
      NULLIF(
        pg_catalog.current_setting(
          'trainr.refund_retry_authorisation_id',
          true
        ),
        ''
      )::uuid;

    v_actor_type :=
      NULLIF(
        pg_catalog.current_setting('trainr.refund_actor_type', true),
        ''
      );

    v_operation :=
      NULLIF(
        pg_catalog.current_setting('trainr.refund_operation', true),
        ''
      );

    IF v_parent_status = 'failed' THEN
      IF v_retry_authorisation_id IS NULL
         OR v_actor_type IS DISTINCT FROM 'service'
         OR v_operation IS DISTINCT FROM 'retry_payment_refund_attempt' THEN
        RAISE EXCEPTION
          'A failed refund requires a separately authorised retry execution.'
          USING ERRCODE = '42501';
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM public.payment_refund_retry_authorisations AS auth
        JOIN public.payment_refund_attempts AS failed_attempt
          ON failed_attempt.id = auth.failed_attempt_id
         AND failed_attempt.refund_id = auth.refund_id
        JOIN public.refund_reviewers AS reviewer
          ON reviewer.user_id = auth.reviewer_id
        JOIN public.payment_refunds AS refund
          ON refund.id = auth.refund_id
        JOIN public.booking_payments AS payment
          ON payment.id = refund.payment_id
         AND payment.booking_id = refund.booking_id
        WHERE auth.id = v_retry_authorisation_id
          AND auth.refund_id = NEW.refund_id
          AND auth.expected_status_version = refund.status_version
          AND refund.refund_status = 'failed'
          AND reviewer.is_active IS TRUE
          AND reviewer.reviewer_type IN (
            'platform_admin',
            'operations_staff'
          )
          AND failed_attempt.attempt_status = 'failed'
          AND failed_attempt.provider_status = 'failed'
          AND failed_attempt.failure_confirmed_at IS NOT NULL
          AND failed_attempt.provider = 'paystack'
          AND NULLIF(pg_catalog.btrim(failed_attempt.provider_reference), '') IS NOT NULL
          AND NULLIF(pg_catalog.btrim(failed_attempt.transaction_reference), '') IS NOT NULL
          AND failed_attempt.amount = refund.refund_amount
          AND failed_attempt.currency = refund.currency
          AND failed_attempt.transaction_reference = payment.provider_reference
          AND failed_attempt.attempt_number = (
            SELECT pg_catalog.max(latest.attempt_number)
            FROM public.payment_refund_attempts AS latest
            WHERE latest.refund_id = refund.id
          )
          AND payment.status = 'successful'
          AND payment.initialization_status = 'initialized'
          AND payment.superseded_by IS NULL
          AND payment.provider = 'paystack'
          AND payment.currency = refund.currency
          AND NULLIF(pg_catalog.btrim(payment.provider_reference), '') IS NOT NULL
          AND payment.amount = refund.original_amount
          AND refund.refund_amount <= payment.amount
          AND NOT EXISTS (
            SELECT 1
            FROM public.payment_refund_attempts AS unresolved
            WHERE unresolved.refund_id = refund.id
              AND unresolved.id <> failed_attempt.id
              AND unresolved.attempt_status IN (
                'queued',
                'submitting',
                'processing',
                'reconciliation_required'
              )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.payment_refund_retry_authorisation_consumptions AS consumption
            WHERE consumption.authorisation_id = auth.id
               OR consumption.failed_attempt_id = failed_attempt.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.paystack_refund_webhook_events AS webhook_event
            WHERE webhook_event.processing_status = 'reconciliation_required'
              AND (
                webhook_event.refund_id = refund.id
                OR webhook_event.attempt_id = failed_attempt.id
                OR webhook_event.refund_reference = failed_attempt.provider_reference
                        OR webhook_event.transaction_reference = failed_attempt.transaction_reference
              )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.paystack_refund_webhook_event_conflicts AS conflict
            JOIN public.paystack_refund_webhook_events AS webhook_event
              ON webhook_event.id = conflict.event_id
            WHERE conflict.conflict_status IN ('open', 'under_review')
              AND (
                webhook_event.refund_id = refund.id
                OR webhook_event.attempt_id = failed_attempt.id
                OR webhook_event.refund_reference = failed_attempt.provider_reference
                        OR webhook_event.transaction_reference = failed_attempt.transaction_reference
                        OR conflict.received_refund_reference = failed_attempt.provider_reference
                        OR conflict.received_transaction_reference = failed_attempt.transaction_reference
              )
          )
          AND NOT public.has_unresolved_payment_refund_reconciliation_case(
            refund.id,
            failed_attempt.id,
            failed_attempt.provider_reference,
            failed_attempt.transaction_reference
          )
      ) THEN
        RAISE EXCEPTION
          'Persisted retry authorisation or its eligibility evidence is invalid.'
          USING ERRCODE = '42501';
      END IF;

    ELSIF v_parent_status IS DISTINCT FROM 'awaiting_integration'
       OR v_retry_authorisation_id IS NOT NULL THEN
      RAISE EXCEPTION
        'Parent refund must be awaiting integration unless a valid retry is being executed.';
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

ALTER FUNCTION public.enforce_payment_refund_attempt_integrity()
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.enforce_payment_refund_attempt_integrity()
  FROM PUBLIC, anon, authenticated, service_role;

-- ============================================================================
-- 4. ATOMIC RETRY EXECUTION
-- ============================================================================

CREATE OR REPLACE FUNCTION public.execute_payment_refund_retry(
    p_authorisation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_reviewer_id uuid;
    v_refund_id uuid;
    v_failed_attempt_id uuid;
    v_lock_reference text;
    v_lock_transaction_reference text;

    v_reviewer public.refund_reviewers%ROWTYPE;
    v_refund public.payment_refunds%ROWTYPE;
    v_failed_attempt public.payment_refund_attempts%ROWTYPE;
    v_authorisation public.payment_refund_retry_authorisations%ROWTYPE;
    v_payment public.booking_payments%ROWTYPE;

    v_replacement_attempt_id uuid;
    v_replacement_attempt_number integer;
    v_new_status_version integer;
BEGIN
    PERFORM public.assert_trainr_refund_service_role();

    IF p_authorisation_id IS NULL THEN
        RAISE EXCEPTION
            'Retry authorisation ID is required.'
            USING ERRCODE = '22023';
    END IF;

    -- Read reviewer identity to establish the agreed lock order.
    SELECT
        authorisation.reviewer_id,
        authorisation.refund_id,
        authorisation.failed_attempt_id
    INTO
        v_reviewer_id,
        v_refund_id,
        v_failed_attempt_id
    FROM public.payment_refund_retry_authorisations AS authorisation
    WHERE authorisation.id = p_authorisation_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Retry authorisation does not exist.'
            USING ERRCODE = '23503';
    END IF;

    -- Lock reviewer before parent refund.
    SELECT *
    INTO v_reviewer
    FROM public.refund_reviewers
    WHERE user_id = v_reviewer_id
    FOR SHARE;

    IF NOT FOUND
       OR v_reviewer.is_active IS DISTINCT FROM true
       OR v_reviewer.reviewer_type NOT IN (
           'platform_admin',
           'operations_staff'
       ) THEN
        RAISE EXCEPTION
            'Retry authorisation reviewer is no longer eligible.'
            USING ERRCODE = '42501';
    END IF;

    -- Read the persisted failed-attempt reference before taking the parent lock.
    SELECT provider_reference, transaction_reference
    INTO v_lock_reference, v_lock_transaction_reference
    FROM public.payment_refund_attempts
    WHERE id = v_failed_attempt_id
      AND refund_id = v_refund_id;

    IF NOT FOUND
       OR v_lock_reference IS NULL
       OR pg_catalog.btrim(v_lock_reference) = ''
       OR v_lock_transaction_reference IS NULL
       OR pg_catalog.btrim(v_lock_transaction_reference) = '' THEN
        RAISE EXCEPTION
            'The authorised failed attempt has no usable provider reference for retry coordination.'
            USING ERRCODE = '23514';
    END IF;

    -- Fixed lock order: original payment reference, then refund reference.
    -- Both locks are shared with Paystack webhook intake.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'paystack-payment-reference:' || v_lock_transaction_reference,
            0
        )
    );

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'paystack-refund-reference:' || v_lock_reference,
            0
        )
    );

    -- Lock parent refund.
    SELECT *
    INTO v_refund
    FROM public.payment_refunds
    WHERE id = v_refund_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Parent refund does not exist.'
            USING ERRCODE = '23503';
    END IF;

    IF v_refund.refund_status IS DISTINCT FROM 'failed' THEN
        RAISE EXCEPTION
            'Only failed refunds can be retried.'
            USING ERRCODE = '23514';
    END IF;

    IF v_refund.provider IS DISTINCT FROM 'paystack' THEN
        RAISE EXCEPTION
            'Only Paystack refunds can use this retry operation.'
            USING ERRCODE = '23514';
    END IF;

    -- Lock exact failed attempt.
    SELECT *
    INTO v_failed_attempt
    FROM public.payment_refund_attempts
    WHERE id = v_failed_attempt_id
      AND refund_id = v_refund.id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Authorised failed attempt does not belong to this refund.'
            USING ERRCODE = '23514';
    END IF;

    -- Lock and revalidate the authorisation.
    SELECT *
    INTO v_authorisation
    FROM public.payment_refund_retry_authorisations
    WHERE id = p_authorisation_id
      AND refund_id = v_refund.id
      AND failed_attempt_id = v_failed_attempt.id
    FOR UPDATE;

    IF NOT FOUND
       OR v_authorisation.reviewer_id IS DISTINCT FROM v_reviewer.user_id
       OR v_authorisation.expected_status_version
            IS DISTINCT FROM v_refund.status_version
       OR pg_catalog.btrim(v_authorisation.reason) = ''
       OR pg_catalog.length(pg_catalog.btrim(v_authorisation.reason)) > 1000 THEN
        RAISE EXCEPTION
            'Retry authorisation is invalid or stale.'
            USING ERRCODE = '23514';
    END IF;

    -- Require definitive, matching Paystack failure evidence.
    IF v_failed_attempt.attempt_status IS DISTINCT FROM 'failed'
       OR v_failed_attempt.provider_status IS DISTINCT FROM 'failed'
       OR v_failed_attempt.failure_confirmed_at IS NULL
       OR v_failed_attempt.provider IS DISTINCT FROM 'paystack'
       OR v_failed_attempt.provider_reference IS NULL
       OR pg_catalog.btrim(v_failed_attempt.provider_reference) = ''
       OR v_failed_attempt.transaction_reference IS NULL
       OR pg_catalog.btrim(v_failed_attempt.transaction_reference) = ''
       OR v_failed_attempt.amount IS DISTINCT FROM v_refund.refund_amount
       OR v_failed_attempt.currency IS DISTINCT FROM v_refund.currency THEN
        RAISE EXCEPTION
            'Failed attempt lacks definitive matching provider evidence.'
            USING ERRCODE = '23514';
    END IF;

    -- The authorised attempt must still be the latest attempt.
    IF v_failed_attempt.attempt_number IS DISTINCT FROM (
        SELECT pg_catalog.max(attempt.attempt_number)
        FROM public.payment_refund_attempts AS attempt
        WHERE attempt.refund_id = v_refund.id
    ) THEN
        RAISE EXCEPTION
            'Only the latest failed attempt can be retried.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_refund_attempts AS attempt
        WHERE attempt.refund_id = v_refund.id
          AND attempt.attempt_status = 'succeeded'
    ) THEN
        RAISE EXCEPTION
            'A refund with a successful attempt cannot be retried.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_refund_attempts AS attempt
        WHERE attempt.refund_id = v_refund.id
          AND attempt.attempt_status IN (
              'queued',
              'submitting',
              'processing',
              'reconciliation_required'
          )
    ) THEN
        RAISE EXCEPTION
            'An unresolved attempt already exists for this refund.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_refund_retry_authorisation_consumptions AS consumption
        WHERE consumption.authorisation_id = p_authorisation_id
           OR consumption.failed_attempt_id = v_failed_attempt.id
    ) THEN
        RAISE EXCEPTION
            'This failed attempt or authorisation has already been consumed.'
            USING ERRCODE = '23505';
    END IF;

    -- Revalidate and lock the original payment.
    SELECT *
    INTO v_payment
    FROM public.booking_payments
    WHERE id = v_refund.payment_id
      AND booking_id = v_refund.booking_id
    FOR SHARE;

    IF NOT FOUND
       OR v_payment.status IS DISTINCT FROM 'successful'
       OR v_payment.initialization_status IS DISTINCT FROM 'initialized'
       OR v_payment.superseded_by IS NOT NULL
       OR v_payment.provider IS DISTINCT FROM 'paystack'
       OR v_payment.currency IS DISTINCT FROM v_refund.currency
       OR v_payment.provider_reference IS NULL
       OR pg_catalog.btrim(v_payment.provider_reference) = ''
       OR v_payment.amount IS DISTINCT FROM v_refund.original_amount
       OR v_refund.refund_amount > v_payment.amount
       OR v_failed_attempt.transaction_reference
            IS DISTINCT FROM v_payment.provider_reference THEN
        RAISE EXCEPTION
            'Original payment or transaction reference is no longer eligible.'
            USING ERRCODE = '23514';
    END IF;

    -- Recheck webhook reconciliation immediately before retry execution.
    IF EXISTS (
        SELECT 1
        FROM public.paystack_refund_webhook_events AS webhook_event
        WHERE webhook_event.processing_status = 'reconciliation_required'
          AND (
              webhook_event.refund_id = v_refund.id
              OR webhook_event.attempt_id = v_failed_attempt.id
              OR webhook_event.refund_reference = v_failed_attempt.provider_reference
              OR webhook_event.transaction_reference = v_failed_attempt.transaction_reference
          )
    ) THEN
        RAISE EXCEPTION
            'Unresolved Paystack webhook reconciliation prevents retry execution.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.paystack_refund_webhook_event_conflicts AS conflict
        JOIN public.paystack_refund_webhook_events AS webhook_event
          ON webhook_event.id = conflict.event_id
        WHERE conflict.conflict_status IN ('open', 'under_review')
          AND (
              webhook_event.refund_id = v_refund.id
              OR webhook_event.attempt_id = v_failed_attempt.id
              OR webhook_event.refund_reference = v_failed_attempt.provider_reference
              OR webhook_event.transaction_reference = v_failed_attempt.transaction_reference
              OR conflict.received_refund_reference = v_failed_attempt.provider_reference
              OR conflict.received_transaction_reference = v_failed_attempt.transaction_reference
          )
    ) THEN
        RAISE EXCEPTION
            'Unresolved Paystack webhook delivery conflict prevents retry execution.'
            USING ERRCODE = '23514';
    END IF;

    IF public.has_unresolved_payment_refund_reconciliation_case(
        v_refund.id,
        v_failed_attempt.id,
        v_failed_attempt.provider_reference,
        v_failed_attempt.transaction_reference
    ) THEN
        RAISE EXCEPTION
            'An unresolved reconciliation case prevents retry execution.'
            USING ERRCODE = '23514';
    END IF;

    -- Set transaction-local event attribution and authorisation locator.
    -- These settings are not proof of authorisation: both triggers independently
    -- validate the persisted authorisation and consumption records.
    PERFORM pg_catalog.set_config(
        'trainr.refund_actor_type',
        'service',
        true
    );

    PERFORM pg_catalog.set_config(
        'trainr.refund_actor_id',
        '',
        true
    );

    PERFORM pg_catalog.set_config(
        'trainr.refund_operation',
        'retry_payment_refund_attempt',
        true
    );

    PERFORM pg_catalog.set_config(
        'trainr.refund_correlation_id',
        p_authorisation_id::text,
        true
    );

    PERFORM pg_catalog.set_config(
        'trainr.refund_evidence_reference',
        v_failed_attempt.provider_reference,
        true
    );

    PERFORM pg_catalog.set_config(
        'trainr.refund_retry_authorisation_id',
        p_authorisation_id::text,
        true
    );

    SELECT COALESCE(pg_catalog.max(attempt.attempt_number), 0) + 1
    INTO v_replacement_attempt_number
    FROM public.payment_refund_attempts AS attempt
    WHERE attempt.refund_id = v_refund.id;

    -- Create the replacement attempt. The integrity trigger validates the
    -- persisted authorisation and the failed -> retry execution context.
    INSERT INTO public.payment_refund_attempts (
        refund_id,
        attempt_number,
        provider,
        amount,
        currency,
        attempt_status
    )
    VALUES (
        v_refund.id,
        v_replacement_attempt_number,
        v_refund.provider,
        v_refund.refund_amount,
        v_refund.currency,
        'queued'
    )
    RETURNING id INTO v_replacement_attempt_id;

    -- Consume authorisation exactly once as a system execution.
    INSERT INTO public.payment_refund_retry_authorisation_consumptions (
        authorisation_id,
        refund_id,
        failed_attempt_id,
        replacement_attempt_id,
        consumer_type,
        consumer_operation
    )
    VALUES (
        p_authorisation_id,
        v_refund.id,
        v_failed_attempt.id,
        v_replacement_attempt_id,
        'service_role',
        'execute_payment_refund_retry'
    );

    -- The parent transition trigger must independently validate this exact
    -- persisted consumption before allowing failed -> awaiting_integration.
    UPDATE public.payment_refunds
    SET refund_status = 'awaiting_integration'
    WHERE id = v_refund.id
    RETURNING status_version INTO v_new_status_version;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'refund_id', v_refund.id,
        'authorisation_id', p_authorisation_id,
        'failed_attempt_id', v_failed_attempt.id,
        'replacement_attempt_id', v_replacement_attempt_id,
        'replacement_attempt_number', v_replacement_attempt_number,
        'refund_status', 'awaiting_integration',
        'status_version', v_new_status_version
    );
END;
$function$;

ALTER FUNCTION public.execute_payment_refund_retry(uuid)
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.execute_payment_refund_retry(uuid)
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.execute_payment_refund_retry(uuid)
    TO service_role;

COMMENT ON FUNCTION public.execute_payment_refund_retry(uuid)
IS 'Atomically consumes an active reviewer retry authorisation, creates one replacement attempt and transitions the failed parent refund. Does not call Paystack.';


-- ============================================================================
-- 5. PARENT REFUND TRANSITION GUARD
-- ============================================================================

CREATE OR REPLACE FUNCTION public.enforce_payment_refund_status_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_allowed boolean := false;
    v_status_changed boolean;
    v_retry_authorised boolean := false;
BEGIN
    v_status_changed :=
        NEW.refund_status IS DISTINCT FROM OLD.refund_status;

    IF (
        v_status_changed
        AND NEW.status_version <> OLD.status_version + 1
    ) OR (
        NOT v_status_changed
        AND NEW.status_version <> OLD.status_version
    ) THEN
        RAISE EXCEPTION
            'Refund status version must match the actual status transition.'
            USING ERRCODE = '23514';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.cancellation_id IS DISTINCT FROM OLD.cancellation_id
       OR NEW.booking_id IS DISTINCT FROM OLD.booking_id
       OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
       OR NEW.initiated_by IS DISTINCT FROM OLD.initiated_by
       OR NEW.refund_reason IS DISTINCT FROM OLD.refund_reason
       OR NEW.original_amount IS DISTINCT FROM OLD.original_amount
       OR NEW.refund_percentage IS DISTINCT FROM OLD.refund_percentage
       OR NEW.refund_amount IS DISTINCT FROM OLD.refund_amount
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.provider IS DISTINCT FROM OLD.provider
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN

        RAISE EXCEPTION
            'Refund identity, financial fields and creation timestamp are immutable.'
            USING ERRCODE = '23514';
    END IF;

    -- Provider references may be assigned once, when processing begins.
    -- They cannot be cleared or replaced afterwards.
    IF NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN
        IF OLD.provider_reference IS NOT NULL
           OR NEW.provider_reference IS NULL
           OR pg_catalog.btrim(NEW.provider_reference) = ''
           OR NEW.refund_status <> 'processing'
           OR OLD.refund_status NOT IN (
               'awaiting_integration',
               'processing'
           ) THEN
            RAISE EXCEPTION
                'Provider reference may only be assigned once during refund processing.'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    -- updated_at is controlled by this trigger, never by the caller.
    IF NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
        RAISE EXCEPTION
            'Refund updated_at is database-controlled.'
            USING ERRCODE = '23514';
    END IF;

    IF NOT v_status_changed THEN
        RETURN NEW;
    END IF;

    -- A failed refund can return to integration only when an exact,
    -- consumed reviewer authorisation backs the replacement attempt.
    IF OLD.refund_status = 'failed'
       AND NEW.refund_status = 'awaiting_integration' THEN

        SELECT EXISTS (
            SELECT 1
            FROM public.payment_refund_retry_authorisation_consumptions
                AS consumption
            JOIN public.payment_refund_retry_authorisations
                AS authorisation
              ON authorisation.id = consumption.authorisation_id
             AND authorisation.refund_id = consumption.refund_id
             AND authorisation.failed_attempt_id = consumption.failed_attempt_id
            JOIN public.payment_refund_attempts AS failed_attempt
              ON failed_attempt.id = consumption.failed_attempt_id
             AND failed_attempt.refund_id = consumption.refund_id
            JOIN public.payment_refund_attempts AS replacement_attempt
              ON replacement_attempt.id = consumption.replacement_attempt_id
             AND replacement_attempt.refund_id = consumption.refund_id
            JOIN public.refund_reviewers AS reviewer
              ON reviewer.user_id = authorisation.reviewer_id
            JOIN public.payment_refunds AS refund
              ON refund.id = consumption.refund_id
            JOIN public.booking_payments AS payment
              ON payment.id = refund.payment_id
             AND payment.booking_id = refund.booking_id
            WHERE consumption.refund_id = OLD.id
              AND consumption.consumer_type = 'service_role'
              AND consumption.consumer_operation = 'execute_payment_refund_retry'

              AND authorisation.expected_status_version = OLD.status_version
              AND pg_catalog.btrim(authorisation.reason) <> ''

              AND reviewer.is_active IS TRUE
              AND reviewer.reviewer_type IN (
                  'platform_admin',
                  'operations_staff'
              )

              AND failed_attempt.attempt_status = 'failed'
              AND failed_attempt.provider_status = 'failed'
              AND failed_attempt.failure_confirmed_at IS NOT NULL
              AND failed_attempt.provider = 'paystack'
              AND failed_attempt.amount = OLD.refund_amount
              AND failed_attempt.currency = OLD.currency
              AND failed_attempt.provider_reference IS NOT NULL
              AND pg_catalog.btrim(failed_attempt.provider_reference) <> ''
              AND failed_attempt.transaction_reference IS NOT NULL
              AND pg_catalog.btrim(failed_attempt.transaction_reference) <> ''
              AND failed_attempt.transaction_reference = payment.provider_reference

              AND refund.refund_status = 'failed'
              AND refund.provider = 'paystack'
              AND payment.status = 'successful'
              AND payment.initialization_status = 'initialized'
              AND payment.superseded_by IS NULL
              AND payment.provider = 'paystack'
              AND payment.currency = refund.currency
              AND payment.currency = OLD.currency
              AND payment.provider_reference IS NOT NULL
              AND pg_catalog.btrim(payment.provider_reference) <> ''
              AND payment.amount = refund.original_amount
              AND refund.refund_amount <= payment.amount

              AND replacement_attempt.attempt_number =
                    failed_attempt.attempt_number + 1
              AND replacement_attempt.attempt_status = 'queued'
              AND replacement_attempt.provider = OLD.provider
              AND replacement_attempt.amount = OLD.refund_amount
              AND replacement_attempt.currency = OLD.currency
              AND replacement_attempt.provider_reference IS NULL
              AND replacement_attempt.transaction_reference IS NULL
              AND replacement_attempt.provider_status IS NULL
              AND replacement_attempt.failure_confirmed_at IS NULL
              AND replacement_attempt.submitted_at IS NULL
              AND replacement_attempt.last_reconciled_at IS NULL

              AND replacement_attempt.attempt_number = (
                  SELECT pg_catalog.max(latest.attempt_number)
                  FROM public.payment_refund_attempts AS latest
                  WHERE latest.refund_id = OLD.id
              )

              AND NOT EXISTS (
                  SELECT 1
                  FROM public.payment_refund_attempts AS successful_attempt
                  WHERE successful_attempt.refund_id = OLD.id
                    AND successful_attempt.attempt_status = 'succeeded'
              )

              -- The replacement attempt is expected to be queued.
              -- Reject any other unresolved attempt for this refund.
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.payment_refund_attempts AS unresolved_attempt
                  WHERE unresolved_attempt.refund_id = OLD.id
                    AND unresolved_attempt.id <> replacement_attempt.id
                    AND unresolved_attempt.attempt_status IN (
                        'queued',
                        'submitting',
                        'processing',
                        'reconciliation_required'
                    )
              )

              AND NOT EXISTS (
                  SELECT 1
                  FROM public.paystack_refund_webhook_events AS webhook_event
                  WHERE webhook_event.processing_status = 'reconciliation_required'
                    AND (
                        webhook_event.refund_id = OLD.id
                        OR webhook_event.attempt_id = failed_attempt.id
                        OR webhook_event.refund_reference = failed_attempt.provider_reference
                        OR webhook_event.transaction_reference = failed_attempt.transaction_reference
                    )
              )

              AND NOT EXISTS (
                  SELECT 1
                  FROM public.paystack_refund_webhook_event_conflicts AS conflict
                  JOIN public.paystack_refund_webhook_events AS webhook_event
                    ON webhook_event.id = conflict.event_id
                  WHERE conflict.conflict_status IN ('open', 'under_review')
                    AND (
                        webhook_event.refund_id = OLD.id
                        OR webhook_event.attempt_id = failed_attempt.id
                        OR webhook_event.refund_reference = failed_attempt.provider_reference
                        OR webhook_event.transaction_reference = failed_attempt.transaction_reference
                        OR conflict.received_refund_reference = failed_attempt.provider_reference
                        OR conflict.received_transaction_reference = failed_attempt.transaction_reference
                    )
              )
              AND NOT public.has_unresolved_payment_refund_reconciliation_case(
                  OLD.id,
                  failed_attempt.id,
                  failed_attempt.provider_reference,
                  failed_attempt.transaction_reference
              )
        )
        INTO v_retry_authorised;

        IF NOT v_retry_authorised THEN
            RAISE EXCEPTION
                'Failed refund retry requires an exact, valid consumed authorisation.'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    v_allowed := CASE OLD.refund_status
        WHEN 'awaiting_review'
            THEN NEW.refund_status IN ('approved', 'rejected')
        WHEN 'approved'
            THEN NEW.refund_status = 'awaiting_integration'
        WHEN 'awaiting_integration'
            THEN NEW.refund_status = 'processing'
        WHEN 'processing'
            THEN NEW.refund_status IN ('completed', 'failed')
        WHEN 'failed'
            THEN NEW.refund_status = 'awaiting_integration'
                 AND v_retry_authorised
        WHEN 'completed'
            THEN NEW.refund_status = 'reversed'
        ELSE false
    END;

    IF NOT v_allowed THEN
        RAISE EXCEPTION
            'Invalid refund status transition: % -> %.',
            OLD.refund_status,
            NEW.refund_status
            USING ERRCODE = '23514';
    END IF;

    NEW.updated_at := pg_catalog.statement_timestamp();

    INSERT INTO public.refund_audit_logs (
        refund_id,
        actor_id,
        action,
        previous_status,
        new_status,
        remarks
    )
    VALUES (
        OLD.id,
        auth.uid(),
        'refund_status_changed',
        OLD.refund_status,
        NEW.refund_status,
        'Status transition recorded by database trigger.'
    );

    RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enforce_payment_refund_status_transition()
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.enforce_payment_refund_status_transition()
    FROM PUBLIC, anon, authenticated, service_role;

-- ============================================================================
-- 6. COORDINATED PAYSTACK WEBHOOK AND RETRY LOCKING
-- ============================================================================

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
  v_existing_reference text;
  v_existing_transaction_reference text;
  v_lock_reference text;
  v_lock_transaction_reference text;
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

  -- Serialize deliveries sharing this provider event identity.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'paystack-webhook-event:' || p_event_key,
      0
    )
  );

  -- Read original references so conflicting deliveries can lock both
  -- original and incoming identities before recording conflict evidence.
  SELECT refund_reference, transaction_reference
  INTO v_existing_reference, v_existing_transaction_reference
  FROM public.paystack_refund_webhook_events
  WHERE event_key = p_event_key;

  -- Acquire every distinct payment reference in deterministic order first.
  FOR v_lock_transaction_reference IN
    SELECT DISTINCT reference_value
    FROM unnest(ARRAY[
      NULLIF(pg_catalog.btrim(v_existing_transaction_reference), ''),
      NULLIF(pg_catalog.btrim(p_transaction_reference), '')
    ]) AS refs(reference_value)
    WHERE reference_value IS NOT NULL
    ORDER BY reference_value
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'paystack-payment-reference:' || v_lock_transaction_reference,
        0
      )
    );
  END LOOP;

  -- Then acquire every distinct refund reference in deterministic order.
  FOR v_lock_reference IN
    SELECT DISTINCT reference_value
    FROM unnest(ARRAY[
      NULLIF(pg_catalog.btrim(v_existing_reference), ''),
      NULLIF(pg_catalog.btrim(p_refund_reference), '')
    ]) AS refs(reference_value)
    WHERE reference_value IS NOT NULL
    ORDER BY reference_value
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        'paystack-refund-reference:' || v_lock_reference,
        0
      )
    );
  END LOOP;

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
      received_provider_event_id,
      received_refund_reference,
      received_transaction_reference
    ) VALUES (
      v_event.id,
      p_payload_hash,
      p_raw_payload,
      p_provider_event_id,
      NULLIF(pg_catalog.btrim(p_refund_reference), ''),
      NULLIF(pg_catalog.btrim(p_transaction_reference), '')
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
