
BEGIN;

-- ============================================================
-- TRAINR: REFUND REVIEWER AUTHORISATION AND DECISION WORKFLOW
-- Migration: 20261210010000
--
-- Supported reviewers:
--   platform_admin
--   operations_staff
--
-- Supported decisions:
--   approved
--   rejected
--
-- This migration does NOT execute provider refunds.
-- ============================================================


-- ============================================================
-- 1. REVIEWER AUTHORISATION
-- ============================================================

CREATE TABLE public.refund_reviewers (
    user_id uuid PRIMARY KEY
        REFERENCES public.profiles(id) ON DELETE RESTRICT,

    reviewer_type text NOT NULL
        CHECK (
            reviewer_type IN (
                'platform_admin',
                'operations_staff'
            )
        ),

    is_active boolean NOT NULL DEFAULT true,

    created_at timestamptz NOT NULL
        DEFAULT transaction_timestamp(),

    updated_at timestamptz NOT NULL
        DEFAULT transaction_timestamp()
);

COMMENT ON TABLE public.refund_reviewers IS
    'Trusted refund reviewer authorisation. Reviewer types are independent of profiles.role. Provisioning is restricted to trusted backend administration.';


-- ============================================================
-- DATABASE-MANAGED REVIEWER UPDATED_AT TIMESTAMP
-- ============================================================

CREATE OR REPLACE FUNCTION public.set_refund_reviewer_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    NEW.updated_at := pg_catalog.statement_timestamp();
    RETURN NEW;
END;
$function$;

ALTER FUNCTION public.set_refund_reviewer_updated_at()
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.set_refund_reviewer_updated_at()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER refund_reviewers_set_updated_at
BEFORE UPDATE ON public.refund_reviewers
FOR EACH ROW
EXECUTE FUNCTION public.set_refund_reviewer_updated_at();


-- ============================================================
-- 2. REFUND REVIEW DECISION RECORDS
-- ============================================================

CREATE TABLE public.refund_reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    refund_id uuid NOT NULL UNIQUE
        REFERENCES public.payment_refunds(id)
        ON DELETE RESTRICT,

    reviewer_id uuid NOT NULL
        REFERENCES public.refund_reviewers(user_id)
        ON DELETE RESTRICT,

    decision text NOT NULL
        CHECK (
            decision IN (
                'approved',
                'rejected'
            )
        ),

    decision_reason text,

    reviewed_status_version integer NOT NULL
        CHECK (reviewed_status_version >= 2),

    reviewed_at timestamptz NOT NULL
        DEFAULT transaction_timestamp(),

    CONSTRAINT refund_reviews_rejection_reason_check
        CHECK (
            decision <> 'rejected'
            OR (
                decision_reason IS NOT NULL
                AND pg_catalog.length(
                    pg_catalog.btrim(decision_reason)
                ) > 0
            )
        ),

    CONSTRAINT refund_reviews_reason_length_check
        CHECK (
            decision_reason IS NULL
            OR pg_catalog.length(decision_reason) <= 1000
        )
);

COMMENT ON TABLE public.refund_reviews IS
    'Append-only record of the authorised reviewer decision for a refund request. Rejection reasons are stored separately from the original gym-goer refund reason.';


-- ============================================================
-- 3. PREVENT REVIEW DECISION MUTATION
-- ============================================================

CREATE OR REPLACE FUNCTION public.prevent_refund_review_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    RAISE EXCEPTION
        'Refund review decisions are immutable.'
        USING ERRCODE = '55000';

    RETURN NULL;
END;
$function$;

ALTER FUNCTION public.prevent_refund_review_mutation()
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.prevent_refund_review_mutation()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER refund_reviews_prevent_mutation
BEFORE UPDATE OR DELETE
ON public.refund_reviews
FOR EACH ROW
EXECUTE FUNCTION public.prevent_refund_review_mutation();


-- ============================================================
-- 4. ROW LEVEL SECURITY AND PRIVILEGES
-- ============================================================

ALTER TABLE public.refund_reviewers
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.refund_reviews
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.refund_reviewers,
    public.refund_reviews
FROM PUBLIC, anon, authenticated, service_role;

-- Trusted backend may provision and deactivate reviewers.
-- Hard deletion is intentionally not granted.

GRANT SELECT, INSERT, UPDATE
ON TABLE public.refund_reviewers
TO service_role;

-- Trusted backend can inspect review records.
-- Review records are created only through the review RPC.

GRANT SELECT
ON TABLE public.refund_reviews
TO service_role;


-- ============================================================
-- 5. SECURE REFUND REVIEW RPC
-- ============================================================

CREATE OR REPLACE FUNCTION public.review_booking_refund(
    p_refund_id uuid,
    p_decision text,
    p_decision_reason text,
    p_expected_status_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$

DECLARE
    v_user_id uuid := (SELECT auth.uid());

    v_reviewer_type text;

    v_refund public.payment_refunds%ROWTYPE;

    v_decision_reason text;

    v_new_status_version integer;

    v_reviewed_at timestamptz;

BEGIN

    -- --------------------------------------------------------
    -- Require authentication.
    -- --------------------------------------------------------

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION
            'Authentication required.'
            USING ERRCODE = '42501';
    END IF;


    -- --------------------------------------------------------
    -- Validate the requested decision.
    -- --------------------------------------------------------

    IF p_decision IS NULL
       OR p_decision NOT IN ('approved', 'rejected') THEN

        RAISE EXCEPTION
            'Decision must be approved or rejected.'
            USING ERRCODE = '22023';

    END IF;


    -- --------------------------------------------------------
    -- Validate the rejection reason.
    -- --------------------------------------------------------

    v_decision_reason :=
        NULLIF(
            pg_catalog.btrim(p_decision_reason),
            ''
        );

    IF p_decision = 'rejected'
       AND v_decision_reason IS NULL THEN

        RAISE EXCEPTION
            'A rejection reason is required.'
            USING ERRCODE = '22023';

    END IF;

    IF v_decision_reason IS NOT NULL
       AND pg_catalog.length(v_decision_reason) > 1000 THEN

        RAISE EXCEPTION
            'Review reason cannot exceed 1000 characters.'
            USING ERRCODE = '22023';

    END IF;


    -- --------------------------------------------------------
    -- Require an expected status version.
    -- --------------------------------------------------------

    IF p_expected_status_version IS NULL
       OR p_expected_status_version < 1 THEN

        RAISE EXCEPTION
            'A valid expected refund status version is required.'
            USING ERRCODE = '22023';

    END IF;


    -- --------------------------------------------------------
    -- Verify reviewer authorisation.
    --
    -- No profiles.role = admin check is used.
    -- Reviewer authorisation is separate from mobile roles.
    -- --------------------------------------------------------

    SELECT reviewer.reviewer_type
    INTO v_reviewer_type
    FROM public.refund_reviewers AS reviewer
    WHERE reviewer.user_id = v_user_id
      AND reviewer.is_active = true
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'You are not authorised to review refunds.'
            USING ERRCODE = '42501';
    END IF;


    -- --------------------------------------------------------
    -- Lock the refund row.
    --
    -- Prevents two reviewers deciding the same request
    -- concurrently.
    -- --------------------------------------------------------

    SELECT refund.*
    INTO v_refund
    FROM public.payment_refunds AS refund
    WHERE refund.id = p_refund_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Refund request was not found.'
            USING ERRCODE = 'P0002';
    END IF;


    -- --------------------------------------------------------
    -- Check optimistic concurrency.
    -- --------------------------------------------------------

    IF v_refund.status_version
       <> p_expected_status_version THEN

        RAISE EXCEPTION
            'Refund request has changed. Refresh and try again.'
            USING ERRCODE = '40001';

    END IF;


    -- --------------------------------------------------------
    -- Only awaiting_review requests can be decided.
    -- --------------------------------------------------------

    IF v_refund.refund_status <> 'awaiting_review' THEN

        RAISE EXCEPTION
            'Only refund requests awaiting review can be decided.'
            USING ERRCODE = '23514';

    END IF;


    -- --------------------------------------------------------
    -- Create the immutable review record before updating
    -- the refund status.
    --
    -- The notification trigger runs AFTER the status update,
    -- so it can read this record.
    -- --------------------------------------------------------

    v_reviewed_at := pg_catalog.statement_timestamp();

    INSERT INTO public.refund_reviews (
        refund_id,
        reviewer_id,
        decision,
        decision_reason,
        reviewed_status_version,
        reviewed_at
    )
    VALUES (
        v_refund.id,
        v_user_id,
        p_decision,
        v_decision_reason,
        v_refund.status_version + 1,
        v_reviewed_at
    );


    -- --------------------------------------------------------
    -- Apply the decision.
    --
    -- Existing database triggers will:
    --   1. Validate the status transition.
    --   2. Increment status_version.
    --   3. Update updated_at.
    --   4. Record the status change audit entry.
    --   5. Enqueue the existing notification event.
    --
    -- Do not set updated_at or status_version manually.
    -- --------------------------------------------------------

    UPDATE public.payment_refunds
    SET refund_status = p_decision
    WHERE id = v_refund.id
      AND refund_status = 'awaiting_review'
      AND status_version = p_expected_status_version
    RETURNING status_version
    INTO v_new_status_version;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Refund request changed before the decision could be saved.'
            USING ERRCODE = '40001';
    END IF;


    -- --------------------------------------------------------
    -- Record the reviewer-specific audit entry.
    -- The existing status trigger audit entry is preserved.
    -- --------------------------------------------------------

    INSERT INTO public.refund_audit_logs (
        refund_id,
        actor_id,
        action,
        previous_status,
        new_status,
        remarks
    )
    VALUES (
        v_refund.id,
        v_user_id,
        CASE
            WHEN p_decision = 'approved'
                THEN 'refund_review_approved'
            ELSE 'refund_review_rejected'
        END,
        'awaiting_review',
        p_decision,
        COALESCE(
            v_decision_reason,
            'Refund approved by authorised reviewer.'
        )
    );


    -- --------------------------------------------------------
    -- Return the saved decision.
    -- --------------------------------------------------------

    RETURN pg_catalog.jsonb_build_object(
        'refund_id', v_refund.id,
        'decision', p_decision,
        'refund_status', p_decision,
        'reviewer_id', v_user_id,
        'reviewer_type', v_reviewer_type,
        'decision_reason', v_decision_reason,
        'status_version', v_new_status_version,
        'reviewed_at', v_reviewed_at
    );

END;

$function$;

ALTER FUNCTION public.review_booking_refund(
    uuid,
    text,
    text,
    integer
)
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.review_booking_refund(
        uuid,
        text,
        text,
        integer
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.review_booking_refund(
        uuid,
        text,
        text,
        integer
    )
TO authenticated;

COMMENT ON FUNCTION public.review_booking_refund(
    uuid,
    text,
    text,
    integer
)
IS
    'Allows an authorised Platform Admin or Operations Staff reviewer to approve or reject a refund request. Does not execute provider refunds.';


-- ============================================================
-- 6. EXTEND REFUND NOTIFICATION PAYLOAD
--
-- Preserve all existing notification event mappings.
-- Include the reviewer decision and rejection reason.
-- ============================================================

CREATE OR REPLACE FUNCTION
public.enqueue_booking_refund_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$

DECLARE
    v_event_type text;
    v_gym_goer_id uuid;
    v_booking_start timestamptz;

    v_review_decision text;
    v_review_reason text;

BEGIN

    -- Do not enqueue a notification when status is unchanged.

    IF TG_OP = 'UPDATE'
       AND OLD.refund_status IS NOT DISTINCT FROM NEW.refund_status THEN

        RETURN NEW;

    END IF;


    -- Map refund status to notification event.

    CASE NEW.refund_status

        WHEN 'awaiting_review' THEN
            v_event_type := 'refund_initiated';

        WHEN 'approved' THEN
            v_event_type := 'refund_approved';

        WHEN 'awaiting_integration' THEN
            v_event_type := 'refund_awaiting_integration';

        WHEN 'processing' THEN
            v_event_type := 'refund_processing';

        WHEN 'completed' THEN
            v_event_type := 'refund_completed';

        WHEN 'failed' THEN
            v_event_type := 'refund_failed';

        WHEN 'rejected' THEN
            v_event_type := 'refund_rejected';

        WHEN 'reversed' THEN
            v_event_type := 'refund_reversed';

        ELSE
            RETURN NEW;

    END CASE;


    -- Resolve the booking owner and schedule.

    SELECT
        booking.gym_goer_id,
        booking.scheduled_start
    INTO
        v_gym_goer_id,
        v_booking_start
    FROM public.trainer_bookings AS booking
    WHERE booking.id = NEW.booking_id;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Refund notification could not resolve its booking.'
            USING ERRCODE = '23503';

    END IF;


    -- Retrieve reviewer decision metadata for the
    -- approved/rejected notification.

    IF NEW.refund_status IN ('approved', 'rejected') THEN

        SELECT
            review.decision,
            review.decision_reason
        INTO
            v_review_decision,
            v_review_reason
        FROM public.refund_reviews AS review
        WHERE review.refund_id = NEW.id;

    END IF;


    -- Enqueue the refund notification.

    INSERT INTO public.notification_outbox (
        event_type,
        recipient_id,
        entity_type,
        entity_id,
        payload,
        idempotency_key
    )
    VALUES (
        v_event_type,
        v_gym_goer_id,
        'booking',
        NEW.booking_id,

        pg_catalog.jsonb_build_object(
            'booking_id', NEW.booking_id,
            'refund_id', NEW.id,
            'payment_id', NEW.payment_id,
            'refund_amount', NEW.refund_amount,
            'currency', NEW.currency,
            'refund_status', NEW.refund_status,
            'status_version', NEW.status_version,
            'scheduled_start', v_booking_start,
            'review_decision', v_review_decision,
            'review_reason', v_review_reason
        ),

        'refund:' || NEW.id::text || ':' ||
            NEW.status_version::text || ':' ||
            NEW.refund_status
    )
    ON CONFLICT (idempotency_key) DO NOTHING;


    RETURN NEW;

END;

$function$;

ALTER FUNCTION
    public.enqueue_booking_refund_notification()
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.enqueue_booking_refund_notification()
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 7. INDEXES
-- ============================================================

CREATE INDEX refund_reviewers_active_type_idx
ON public.refund_reviewers (
    reviewer_type,
    user_id
)
WHERE is_active = true;

CREATE INDEX refund_reviews_reviewer_date_idx
ON public.refund_reviews (
    reviewer_id,
    reviewed_at DESC
);


-- ============================================================
-- 8. DOCUMENTATION
-- ============================================================

COMMENT ON COLUMN public.refund_reviews.decision_reason IS
    'Reviewer-provided explanation. Mandatory for rejected decisions. Does not overwrite payment_refunds.refund_reason.';

COMMENT ON COLUMN public.refund_reviews.reviewed_status_version IS
    'The payment_refunds status_version produced by this review decision.';


COMMIT;
