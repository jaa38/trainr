-- ============================================================================
-- TRAINR: Payment Refund Retry Authorisations
-- Migration: 20261219010000_payment_refund_retry_authorisations.sql
-- Sprint 16, Day 6: Retry authorisation and one-time consumption schemas.
--
-- Additive schema only.
-- No provider API calls.
-- No existing refund or attempt records are modified.
-- ============================================================================

BEGIN;

-- Ensure attempts can only be referenced with their actual refund.
ALTER TABLE public.payment_refund_attempts
    ADD CONSTRAINT payment_refund_attempts_id_refund_id_unique
    UNIQUE (id, refund_id);

-- ============================================================================
-- 1. RETRY AUTHORISATIONS
-- ============================================================================

CREATE TABLE public.payment_refund_retry_authorisations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    refund_id uuid NOT NULL
        REFERENCES public.payment_refunds(id)
        ON DELETE RESTRICT,

    failed_attempt_id uuid NOT NULL,

    reviewer_id uuid NOT NULL
        REFERENCES public.refund_reviewers(user_id)
        ON DELETE RESTRICT,

    reason text NOT NULL
        CHECK (
            length(pg_catalog.btrim(reason)) BETWEEN 1 AND 1000
        ),

    expected_status_version integer NOT NULL
        CHECK (expected_status_version >= 1),

    authorised_at timestamptz NOT NULL
        DEFAULT transaction_timestamp(),

    CONSTRAINT payment_refund_retry_authorisations_attempt_refund_fk
        FOREIGN KEY (failed_attempt_id, refund_id)
        REFERENCES public.payment_refund_attempts(id, refund_id)
        ON DELETE RESTRICT,

    CONSTRAINT payment_refund_retry_authorisations_identity_unique
        UNIQUE (id, refund_id, failed_attempt_id)
);

CREATE INDEX payment_refund_retry_authorisations_refund_idx
    ON public.payment_refund_retry_authorisations
       (refund_id, authorised_at DESC);

CREATE INDEX payment_refund_retry_authorisations_failed_attempt_idx
    ON public.payment_refund_retry_authorisations
       (failed_attempt_id);

CREATE INDEX payment_refund_retry_authorisations_reviewer_idx
    ON public.payment_refund_retry_authorisations
       (reviewer_id, authorised_at DESC);


-- ============================================================================
-- 2. ONE-TIME AUTHORISATION CONSUMPTIONS
-- ============================================================================

CREATE TABLE public.payment_refund_retry_authorisation_consumptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    authorisation_id uuid NOT NULL UNIQUE,

    refund_id uuid NOT NULL
        REFERENCES public.payment_refunds(id)
        ON DELETE RESTRICT,

    failed_attempt_id uuid NOT NULL,

    replacement_attempt_id uuid NOT NULL UNIQUE
        CHECK (replacement_attempt_id <> failed_attempt_id),

    consumed_by uuid NOT NULL
        REFERENCES public.refund_reviewers(user_id)
        ON DELETE RESTRICT,

    consumed_at timestamptz NOT NULL
        DEFAULT transaction_timestamp(),

    CONSTRAINT payment_refund_retry_consumptions_failed_attempt_fk
        FOREIGN KEY (failed_attempt_id, refund_id)
        REFERENCES public.payment_refund_attempts(id, refund_id)
        ON DELETE RESTRICT,

    CONSTRAINT payment_refund_retry_consumptions_replacement_attempt_fk
        FOREIGN KEY (replacement_attempt_id, refund_id)
        REFERENCES public.payment_refund_attempts(id, refund_id)
        ON DELETE RESTRICT,

    CONSTRAINT payment_refund_retry_consumptions_authorisation_identity_fk
        FOREIGN KEY (authorisation_id, refund_id, failed_attempt_id)
        REFERENCES public.payment_refund_retry_authorisations(id, refund_id, failed_attempt_id)
        ON DELETE RESTRICT
);

CREATE INDEX payment_refund_retry_consumptions_refund_idx
    ON public.payment_refund_retry_authorisation_consumptions
       (refund_id, consumed_at DESC);

CREATE INDEX payment_refund_retry_consumptions_failed_attempt_idx
    ON public.payment_refund_retry_authorisation_consumptions
       (failed_attempt_id);


-- ============================================================================
-- 3. APPEND-ONLY PROTECTION
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_payment_refund_retry_record_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'Retry authorisation and consumption records are immutable.'
        USING ERRCODE = '55000';
END;
$function$;

ALTER FUNCTION public.prevent_payment_refund_retry_record_mutation()
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.prevent_payment_refund_retry_record_mutation()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER payment_refund_retry_authorisations_immutable
BEFORE UPDATE OR DELETE
ON public.payment_refund_retry_authorisations
FOR EACH ROW
EXECUTE FUNCTION public.prevent_payment_refund_retry_record_mutation();

CREATE TRIGGER payment_refund_retry_consumptions_immutable
BEFORE UPDATE OR DELETE
ON public.payment_refund_retry_authorisation_consumptions
FOR EACH ROW
EXECUTE FUNCTION public.prevent_payment_refund_retry_record_mutation();


-- ============================================================================
-- 4. ROW-LEVEL SECURITY AND DIRECT ACCESS RESTRICTIONS
-- ============================================================================

ALTER TABLE public.payment_refund_retry_authorisations
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.payment_refund_retry_authorisation_consumptions
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_refund_retry_authorisations
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON TABLE public.payment_refund_retry_authorisation_consumptions
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================================
-- 5. DOCUMENTATION
-- ============================================================================

COMMENT ON TABLE public.payment_refund_retry_authorisations IS
    'Immutable reviewer authorisations for retrying a specifically identified failed payment refund attempt.';

COMMENT ON COLUMN public.payment_refund_retry_authorisations.expected_status_version IS
    'Parent payment_refunds status_version expected when the retry authorisation is consumed.';

COMMENT ON TABLE public.payment_refund_retry_authorisation_consumptions IS
    'Immutable one-time consumption records linking a retry authorisation to its replacement attempt.';

COMMENT ON COLUMN public.payment_refund_retry_authorisation_consumptions.authorisation_id IS
    'Unique constraint guarantees that an authorisation can only be consumed once.';

COMMIT;
