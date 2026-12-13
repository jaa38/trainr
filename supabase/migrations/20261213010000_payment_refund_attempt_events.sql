-- ============================================================================
-- TRAINR: Immutable Payment Refund Attempt History
-- Migration: 20261213010000_payment_refund_attempt_events.sql
-- Stage 2: Append-only attempt lifecycle history.
-- ============================================================================

BEGIN;

-- 1. Immutable attempt event history.
CREATE TABLE public.payment_refund_attempt_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    event_sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,

    attempt_id uuid NOT NULL
        REFERENCES public.payment_refund_attempts(id)
        ON DELETE RESTRICT,

    event_type text NOT NULL
        CHECK (
            event_type IN (
                'attempt_created',
                'attempt_status_changed',
                'provider_evidence_updated',
                'submission_details_updated',
                'reconciliation_recorded'
            )
        ),

    previous_status text,
    new_status text NOT NULL,

    provider_reference text,
    transaction_reference text,
    provider_status text,

    submitted_at timestamptz,
    failure_confirmed_at timestamptz,
    last_reconciled_at timestamptz,

    event_source text NOT NULL DEFAULT 'database_attempt_trigger'
        CHECK (event_source = 'database_attempt_trigger'),

    occurred_at timestamptz NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT payment_refund_attempt_events_status_check
        CHECK (
            previous_status IS NULL
            OR previous_status IN (
                'queued',
                'submitting',
                'processing',
                'failed',
                'succeeded',
                'reconciliation_required'
            )
        ),

    CONSTRAINT payment_refund_attempt_events_new_status_check
        CHECK (
            new_status IN (
                'queued',
                'submitting',
                'processing',
                'failed',
                'succeeded',
                'reconciliation_required'
            )
        ),

    CONSTRAINT payment_refund_attempt_events_creation_status_check
        CHECK (
            event_type <> 'attempt_created'
            OR (
                previous_status IS NULL
                AND new_status = 'queued'
            )
        )
);

CREATE INDEX payment_refund_attempt_events_attempt_sequence_idx
    ON public.payment_refund_attempt_events (attempt_id, event_sequence);

CREATE INDEX payment_refund_attempt_events_type_time_idx
    ON public.payment_refund_attempt_events (event_type, occurred_at);


-- 2. Record attempt creation and meaningful lifecycle/evidence changes.
CREATE OR REPLACE FUNCTION public.record_payment_refund_attempt_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_event_type text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        v_event_type := 'attempt_created';

        INSERT INTO public.payment_refund_attempt_events (
            attempt_id,
            event_type,
            previous_status,
            new_status,
            provider_reference,
            transaction_reference,
            provider_status,
            submitted_at,
            failure_confirmed_at,
            last_reconciled_at
        )
        VALUES (
            NEW.id,
            v_event_type,
            NULL,
            NEW.attempt_status,
            NEW.provider_reference,
            NEW.transaction_reference,
            NEW.provider_status,
            NEW.submitted_at,
            NEW.failure_confirmed_at,
            NEW.last_reconciled_at
        );

        RETURN NEW;
    END IF;

    IF NEW.attempt_status IS NOT DISTINCT FROM OLD.attempt_status
       AND NEW.provider_reference IS NOT DISTINCT FROM OLD.provider_reference
       AND NEW.transaction_reference IS NOT DISTINCT FROM OLD.transaction_reference
       AND NEW.provider_status IS NOT DISTINCT FROM OLD.provider_status
       AND NEW.submitted_at IS NOT DISTINCT FROM OLD.submitted_at
       AND NEW.failure_confirmed_at IS NOT DISTINCT FROM OLD.failure_confirmed_at
       AND NEW.last_reconciled_at IS NOT DISTINCT FROM OLD.last_reconciled_at THEN
        RETURN NEW;
    END IF;

    IF NEW.attempt_status IS DISTINCT FROM OLD.attempt_status THEN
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
        attempt_id,
        event_type,
        previous_status,
        new_status,
        provider_reference,
        transaction_reference,
        provider_status,
        submitted_at,
        failure_confirmed_at,
        last_reconciled_at
    )
    VALUES (
        NEW.id,
        v_event_type,
        OLD.attempt_status,
        NEW.attempt_status,
        NEW.provider_reference,
        NEW.transaction_reference,
        NEW.provider_status,
        NEW.submitted_at,
        NEW.failure_confirmed_at,
        NEW.last_reconciled_at
    );

    RETURN NEW;
END;
$function$;

ALTER FUNCTION public.record_payment_refund_attempt_event()
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.record_payment_refund_attempt_event()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER payment_refund_attempts_80_record_event
AFTER INSERT OR UPDATE
ON public.payment_refund_attempts
FOR EACH ROW
EXECUTE FUNCTION public.record_payment_refund_attempt_event();


-- 3. Reject modification or deletion of recorded history.
CREATE OR REPLACE FUNCTION public.prevent_payment_refund_attempt_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'Payment refund attempt history is append-only.';
END;
$function$;

ALTER FUNCTION public.prevent_payment_refund_attempt_event_mutation()
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.prevent_payment_refund_attempt_event_mutation()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER payment_refund_attempt_events_10_prevent_mutation
BEFORE UPDATE OR DELETE
ON public.payment_refund_attempt_events
FOR EACH ROW
EXECUTE FUNCTION public.prevent_payment_refund_attempt_event_mutation();


-- 4. Backend-only access.
ALTER TABLE public.payment_refund_attempt_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_refund_attempt_events
    FROM PUBLIC, anon, authenticated, service_role;

-- No direct table privileges are granted to application roles.
-- The postgres-owned attempt trigger records history transactionally.


-- 5. Documentation.
COMMENT ON TABLE public.payment_refund_attempt_events IS
    'Append-only lifecycle and provider-evidence history for individual payment refund attempts.';

COMMENT ON COLUMN public.payment_refund_attempt_events.event_source IS
    'Identifies the database trigger that recorded the event. It does not assert the originating actor or integration.';

COMMENT ON COLUMN public.payment_refund_attempt_events.occurred_at IS
    'Database-generated timestamp for the recorded attempt event.';


-- 6. Structural and security assertions.
DO $assertions$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_trigger AS t
        JOIN pg_class AS c ON c.oid = t.tgrelid
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = 'payment_refund_attempts'
          AND t.tgname = 'payment_refund_attempts_80_record_event'
          AND NOT t.tgisinternal
    ) THEN
        RAISE EXCEPTION
            'Attempt event recording trigger is missing.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_trigger AS t
        JOIN pg_class AS c ON c.oid = t.tgrelid
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = 'payment_refund_attempt_events'
          AND t.tgname = 'payment_refund_attempt_events_10_prevent_mutation'
          AND NOT t.tgisinternal
    ) THEN
        RAISE EXCEPTION
            'Attempt event immutability trigger is missing.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'record_payment_refund_attempt_event'
          AND p.prosecdef IS TRUE
          AND pg_get_userbyid(p.proowner) = 'postgres'
          AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
        RAISE EXCEPTION
            'Attempt event recorder is missing or incorrectly secured.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'prevent_payment_refund_attempt_event_mutation'
          AND p.prosecdef IS TRUE
          AND pg_get_userbyid(p.proowner) = 'postgres'
          AND p.proconfig @> ARRAY['search_path=""']
    ) THEN
        RAISE EXCEPTION
            'Attempt event immutability function is missing or incorrectly secured.';
    END IF;

    IF NOT (
        SELECT relrowsecurity
        FROM pg_class
        WHERE oid = 'public.payment_refund_attempt_events'::regclass
    ) THEN
        RAISE EXCEPTION
            'Attempt event history RLS is not enabled.';
    END IF;

    IF has_table_privilege(
        'anon',
        'public.payment_refund_attempt_events',
        'SELECT'
    ) OR has_table_privilege(
        'authenticated',
        'public.payment_refund_attempt_events',
        'SELECT'
    ) OR has_table_privilege(
        'service_role',
        'public.payment_refund_attempt_events',
        'SELECT'
    ) THEN
        RAISE EXCEPTION
            'Attempt event history exposes direct SELECT privileges.';
    END IF;

    IF
        has_table_privilege('anon', 'public.payment_refund_attempt_events', 'INSERT')
        OR has_table_privilege('anon', 'public.payment_refund_attempt_events', 'UPDATE')
        OR has_table_privilege('anon', 'public.payment_refund_attempt_events', 'DELETE')
        OR has_table_privilege('authenticated', 'public.payment_refund_attempt_events', 'INSERT')
        OR has_table_privilege('authenticated', 'public.payment_refund_attempt_events', 'UPDATE')
        OR has_table_privilege('authenticated', 'public.payment_refund_attempt_events', 'DELETE')
        OR has_table_privilege('service_role', 'public.payment_refund_attempt_events', 'INSERT')
        OR has_table_privilege('service_role', 'public.payment_refund_attempt_events', 'UPDATE')
        OR has_table_privilege('service_role', 'public.payment_refund_attempt_events', 'DELETE')
    THEN
        RAISE EXCEPTION
            'Application roles have direct mutation privileges on attempt history.';
    END IF;
END;
$assertions$;

COMMIT;
