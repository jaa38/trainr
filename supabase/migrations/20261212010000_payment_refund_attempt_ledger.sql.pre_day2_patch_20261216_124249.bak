-- ============================================================================
-- TRAINR: Payment Refund Attempt Ledger
-- Migration: 20261212010000_payment_refund_attempt_ledger.sql
-- Stage 1: Refund attempt ledger only.
-- ============================================================================

BEGIN;

-- 1. Attempt ledger
CREATE TABLE public.payment_refund_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    refund_id uuid NOT NULL
        REFERENCES public.payment_refunds(id)
        ON DELETE RESTRICT,

    attempt_number integer NOT NULL
        CHECK (attempt_number > 0),

    provider text NOT NULL DEFAULT 'paystack'
        CHECK (provider = 'paystack'),

    provider_reference text,
    transaction_reference text,

    amount numeric(20, 6) NOT NULL
        CHECK (amount > 0),

    currency text NOT NULL
        CHECK (currency ~ '^[A-Z]{3}$'),

    attempt_status text NOT NULL DEFAULT 'queued'
        CHECK (
            attempt_status IN (
                'queued',
                'submitting',
                'processing',
                'failed',
                'succeeded',
                'reconciliation_required'
            )
        ),

    provider_status text,
    failure_confirmed_at timestamptz,
    submitted_at timestamptz,
    last_reconciled_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT payment_refund_attempts_refund_number_unique
        UNIQUE (refund_id, attempt_number),

    CONSTRAINT payment_refund_attempts_failure_timestamp_check
        CHECK (
            attempt_status <> 'failed'
            OR failure_confirmed_at IS NOT NULL
        ),

    CONSTRAINT payment_refund_attempts_provider_reference_nonempty
        CHECK (
            provider_reference IS NULL
            OR length(pg_catalog.btrim(provider_reference)) > 0
        ),

    CONSTRAINT payment_refund_attempts_transaction_reference_nonempty
        CHECK (
            transaction_reference IS NULL
            OR length(pg_catalog.btrim(transaction_reference)) > 0
        )
);

CREATE UNIQUE INDEX payment_refund_attempts_provider_reference_unique
ON public.payment_refund_attempts (provider_reference)
WHERE provider_reference IS NOT NULL;

CREATE UNIQUE INDEX payment_refund_attempts_one_unresolved_per_refund
ON public.payment_refund_attempts (refund_id)
WHERE attempt_status IN (
    'queued',
    'submitting',
    'processing',
    'reconciliation_required'
);

CREATE INDEX payment_refund_attempts_refund_created_idx
ON public.payment_refund_attempts (refund_id, created_at DESC);

CREATE INDEX payment_refund_attempts_status_created_idx
ON public.payment_refund_attempts (attempt_status, created_at);


-- 2. Attempt integrity and lifecycle enforcement
CREATE OR REPLACE FUNCTION public.enforce_payment_refund_attempt_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_parent_amount numeric(20, 6);
    v_parent_currency text;
    v_parent_provider text;
    v_parent_status text;
    v_parent_legacy boolean;
    v_parent_request_id uuid;
    v_next_attempt_number integer;
BEGIN
    IF TG_OP = 'INSERT' THEN

        -- Lock parent to serialise attempt creation and numbering.
        SELECT
            refund.refund_amount,
            refund.currency,
            refund.provider,
            refund.refund_status,
            refund.legacy_request_only,
            refund.refund_request_id
        INTO
            v_parent_amount,
            v_parent_currency,
            v_parent_provider,
            v_parent_status,
            v_parent_legacy,
            v_parent_request_id
        FROM public.payment_refunds AS refund
        WHERE refund.id = NEW.refund_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Parent refund does not exist.';
        END IF;

        IF v_parent_legacy IS DISTINCT FROM false
           OR v_parent_request_id IS NULL THEN
            RAISE EXCEPTION
                'Legacy or request-only refunds cannot have provider attempts.';
        END IF;

        IF v_parent_status IS DISTINCT FROM 'awaiting_integration' THEN
            RAISE EXCEPTION
                'Parent refund must be awaiting integration.';
        END IF;

        IF v_parent_provider IS DISTINCT FROM 'paystack' THEN
            RAISE EXCEPTION 'Unsupported refund provider.';
        END IF;

        IF NEW.provider IS DISTINCT FROM v_parent_provider
           OR NEW.amount IS DISTINCT FROM v_parent_amount
           OR NEW.currency IS DISTINCT FROM v_parent_currency THEN
            RAISE EXCEPTION
                'Attempt provider, amount and currency must match the parent refund.';
        END IF;

        IF NEW.attempt_status IS DISTINCT FROM 'queued' THEN
            RAISE EXCEPTION 'New attempts must start in queued status.';
        END IF;

        -- A successful provider attempt permanently blocks another attempt.
        IF EXISTS (
            SELECT 1
            FROM public.payment_refund_attempts AS attempt
            WHERE attempt.refund_id = NEW.refund_id
              AND attempt.attempt_status = 'succeeded'
        ) THEN
            RAISE EXCEPTION
                'A refund with a successful attempt cannot receive another provider attempt.';
        END IF;

        IF NEW.attempt_number IS DISTINCT FROM (
            SELECT COALESCE(MAX(attempt.attempt_number), 0) + 1
            FROM public.payment_refund_attempts AS attempt
            WHERE attempt.refund_id = NEW.refund_id
        ) THEN
            RAISE EXCEPTION 'Attempt number must be the next sequential number.';
        END IF;

        IF NEW.provider_reference IS NOT NULL
           OR NEW.transaction_reference IS NOT NULL
           OR NEW.provider_status IS NOT NULL
           OR NEW.failure_confirmed_at IS NOT NULL
           OR NEW.submitted_at IS NOT NULL
           OR NEW.last_reconciled_at IS NOT NULL THEN
            RAISE EXCEPTION
                'New attempts cannot contain provider response or lifecycle details.';
        END IF;

        RETURN NEW;
    END IF;

    -- Immutable identity and financial fields.
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.refund_id IS DISTINCT FROM OLD.refund_id
       OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
       OR NEW.provider IS DISTINCT FROM OLD.provider
       OR NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Attempt identity and financial details are immutable.';
    END IF;

    -- Provider reference can be assigned once, only during submission.
    IF OLD.provider_reference IS NOT NULL
       AND NEW.provider_reference IS DISTINCT FROM OLD.provider_reference THEN
        RAISE EXCEPTION 'Provider reference cannot be changed once assigned.';
    END IF;

    IF OLD.provider_reference IS NULL
       AND NEW.provider_reference IS NOT NULL
       AND NEW.attempt_status NOT IN ('submitting', 'processing') THEN
        RAISE EXCEPTION
            'Provider reference can only be assigned during submission or processing.';
    END IF;

    IF OLD.transaction_reference IS NOT NULL
       AND NEW.transaction_reference IS DISTINCT FROM OLD.transaction_reference THEN
        RAISE EXCEPTION 'Transaction reference cannot be changed once assigned.';
    END IF;

    IF OLD.transaction_reference IS NULL
       AND NEW.transaction_reference IS NOT NULL
       AND NEW.attempt_status NOT IN ('submitting', 'processing') THEN
        RAISE EXCEPTION
            'Transaction reference can only be assigned during submission or processing.';
    END IF;

    -- Failure timestamp is database-controlled and immutable once set.
    IF OLD.failure_confirmed_at IS NOT NULL
       AND NEW.failure_confirmed_at IS DISTINCT FROM OLD.failure_confirmed_at THEN
        RAISE EXCEPTION 'Failure confirmation timestamp is immutable.';
    END IF;

    IF OLD.failure_confirmed_at IS NULL
       AND NEW.failure_confirmed_at IS NOT NULL
       AND NEW.attempt_status IS DISTINCT FROM 'failed' THEN
        RAISE EXCEPTION
            'Failure timestamp can only be assigned on definitive failure.';
    END IF;

    -- Allowed attempt lifecycle transitions.
    IF NEW.attempt_status IS DISTINCT FROM OLD.attempt_status THEN
        IF NOT (
            (OLD.attempt_status = 'queued'
                AND NEW.attempt_status = 'submitting')
            OR
            (OLD.attempt_status = 'submitting'
                AND NEW.attempt_status IN (
                    'processing',
                    'failed',
                    'reconciliation_required'
                ))
            OR
            (OLD.attempt_status = 'processing'
                AND NEW.attempt_status IN (
                    'succeeded',
                    'failed',
                    'reconciliation_required'
                ))
            OR
            (OLD.attempt_status = 'failed'
                AND NEW.attempt_status = 'reconciliation_required')
        ) THEN
            RAISE EXCEPTION
                'Invalid attempt transition: % -> %.',
                OLD.attempt_status,
                NEW.attempt_status;
        END IF;

        IF NEW.attempt_status = 'failed' THEN
            NEW.failure_confirmed_at :=
                pg_catalog.statement_timestamp();
        END IF;
    END IF;

    IF NEW.attempt_status = 'failed'
       AND NEW.failure_confirmed_at IS NULL THEN
        RAISE EXCEPTION
            'A failed attempt requires a definitive failure timestamp.';
    END IF;

    -- A submission timestamp, once recorded, cannot be rewritten.
    IF OLD.submitted_at IS NOT NULL
       AND NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
        RAISE EXCEPTION 'Submission timestamp is immutable once assigned.';
    END IF;

    IF OLD.submitted_at IS NULL
       AND NEW.submitted_at IS NOT NULL
       AND NEW.attempt_status NOT IN (
           'submitting',
           'processing',
           'failed',
           'reconciliation_required'
       ) THEN
        RAISE EXCEPTION 'Invalid submission timestamp assignment.';
    END IF;

    RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enforce_payment_refund_attempt_integrity()
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.enforce_payment_refund_attempt_integrity()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER payment_refund_attempts_10_enforce_integrity
BEFORE INSERT OR UPDATE
ON public.payment_refund_attempts
FOR EACH ROW
EXECUTE FUNCTION public.enforce_payment_refund_attempt_integrity();


-- 3. Database-controlled updated_at
CREATE OR REPLACE FUNCTION public.set_payment_refund_attempt_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    NEW.updated_at := pg_catalog.statement_timestamp();
    RETURN NEW;
END;
$function$;

ALTER FUNCTION public.set_payment_refund_attempt_updated_at()
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.set_payment_refund_attempt_updated_at()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER payment_refund_attempts_90_set_updated_at
BEFORE UPDATE
ON public.payment_refund_attempts
FOR EACH ROW
EXECUTE FUNCTION public.set_payment_refund_attempt_updated_at();


-- 4. Backend-only access
ALTER TABLE public.payment_refund_attempts ENABLE ROW LEVEL SECURITY;

-- No direct table access, including for service_role.
-- Future trusted SECURITY DEFINER RPCs owned by postgres will provide
-- narrowly scoped operations and validate provider outcomes before updates.
REVOKE ALL ON TABLE public.payment_refund_attempts
FROM PUBLIC, anon, authenticated, service_role;



-- 5. Documentation
COMMENT ON TABLE public.payment_refund_attempts IS
    'Backend-only ledger of individual provider refund submission attempts. '
    'Attempt history is maintained separately in payment_refund_attempt_events.';

COMMENT ON COLUMN public.payment_refund_attempts.provider_reference IS
    'Provider reference for this specific attempt. Immutable once assigned. '
    'The parent payment_refunds.provider_reference remains the original reference.';

COMMENT ON COLUMN public.payment_refund_attempts.failure_confirmed_at IS
    'Database timestamp recorded when a trusted operation confirms a definitive '
    'provider failure. The timestamp alone is not proof of provider outcome. '
    'Retained if the attempt later requires reconciliation.';

COMMENT ON COLUMN public.payment_refund_attempts.attempt_status IS
    'Lifecycle status of this individual provider submission attempt.';

COMMIT;
