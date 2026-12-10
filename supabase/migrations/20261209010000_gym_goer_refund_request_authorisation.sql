BEGIN;

CREATE OR REPLACE FUNCTION public.initiate_booking_refund(
    p_cancellation_id uuid,
    p_refund_reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := auth.uid();
    v_user_role text;
    v_cancellation public.booking_cancellations%ROWTYPE;
    v_booking public.trainer_bookings%ROWTYPE;
    v_booking_id uuid;
    v_payment public.booking_payments%ROWTYPE;
    v_reason text;
    v_refund_id uuid;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.'
            USING ERRCODE = '42501';
    END IF;

    SELECT p.role
    INTO v_user_role
    FROM public.profiles AS p
    WHERE p.id = v_user_id;

    IF v_user_role IS DISTINCT FROM 'gym_goer' THEN
        RAISE EXCEPTION
            'Only the gym-goer who owns the booking can request its refund.'
            USING ERRCODE = '42501';
    END IF;

    v_reason := NULLIF(
        pg_catalog.btrim(COALESCE(p_refund_reason, '')),
        ''
    );

    IF p_cancellation_id IS NULL
       OR v_reason IS NULL
       OR pg_catalog.char_length(v_reason) > 500 THEN
        RAISE EXCEPTION
            'A cancellation ID and refund reason (up to 500 characters) are required.'
            USING ERRCODE = '22023';
    END IF;

    SELECT cancellation.booking_id
    INTO v_booking_id
    FROM public.booking_cancellations AS cancellation
    WHERE cancellation.id = p_cancellation_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Cancellation record not found.'
            USING ERRCODE = 'P0002';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_booking_id::text, 0)
    );

    SELECT booking.*
    INTO v_booking
    FROM public.trainer_bookings AS booking
    WHERE booking.id = v_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking not found.'
            USING ERRCODE = 'P0002';
    END IF;

    SELECT cancellation.*
    INTO v_cancellation
    FROM public.booking_cancellations AS cancellation
    WHERE cancellation.id = p_cancellation_id
      AND cancellation.booking_id = v_booking.id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Cancellation record not found for this booking.'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_booking.gym_goer_id IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION
            'You are not authorised to request a refund for this booking.'
            USING ERRCODE = '42501';
    END IF;

    IF v_cancellation.refund_eligible IS DISTINCT FROM true
       OR v_cancellation.eligible_refund_amount <= 0
       OR v_cancellation.payment_id IS NULL THEN
        RAISE EXCEPTION
            'This cancellation has no eligible refund.'
            USING ERRCODE = '23514';
    END IF;

    SELECT payment.*
    INTO v_payment
    FROM public.booking_payments AS payment
    WHERE payment.id = v_cancellation.payment_id
      AND payment.booking_id = v_booking.id
      AND payment.status = 'successful'
      AND payment.superseded_by IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'The original successful payment is no longer eligible for refund initiation.'
            USING ERRCODE = '23514';
    END IF;

    IF v_cancellation.currency IS DISTINCT FROM v_payment.currency
       OR v_booking.currency IS DISTINCT FROM v_payment.currency THEN
        RAISE EXCEPTION
            'The cancellation, booking and payment currencies must match.'
            USING ERRCODE = '23514';
    END IF;

    IF v_cancellation.eligible_refund_amount > v_payment.amount THEN
        RAISE EXCEPTION
            'The calculated refund exceeds the original successful payment.'
            USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.payment_refunds AS existing_refund
        WHERE existing_refund.cancellation_id = v_cancellation.id
    ) THEN
        SELECT existing_refund.id
        INTO v_refund_id
        FROM public.payment_refunds AS existing_refund
        WHERE existing_refund.cancellation_id = v_cancellation.id
          AND existing_refund.booking_id = v_booking.id
          AND existing_refund.payment_id = v_payment.id
          AND existing_refund.original_amount = v_payment.amount
          AND existing_refund.refund_percentage =
              v_cancellation.refund_percentage
          AND existing_refund.refund_amount =
              v_cancellation.eligible_refund_amount
          AND existing_refund.currency = v_payment.currency
          AND existing_refund.provider = v_payment.provider;

        IF v_refund_id IS NULL THEN
            RAISE EXCEPTION
                'An existing refund request does not match the cancellation and payment records.'
                USING ERRCODE = '23514';
        END IF;

        RETURN v_refund_id;
    END IF;

    INSERT INTO public.payment_refunds (
        cancellation_id,
        booking_id,
        payment_id,
        initiated_by,
        refund_reason,
        original_amount,
        refund_percentage,
        refund_amount,
        currency,
        refund_status,
        provider
    )
    VALUES (
        v_cancellation.id,
        v_booking.id,
        v_payment.id,
        v_user_id,
        v_reason,
        v_payment.amount,
        v_cancellation.refund_percentage,
        v_cancellation.eligible_refund_amount,
        v_payment.currency,
        'awaiting_review',
        v_payment.provider
    )
    RETURNING id INTO v_refund_id;

    INSERT INTO public.refund_audit_logs (
        refund_id,
        actor_id,
        action,
        previous_status,
        new_status,
        remarks
    )
    VALUES (
        v_refund_id,
        v_user_id,
        'refund_request_created',
        NULL,
        'awaiting_review',
        v_reason
    );

    RETURN v_refund_id;
END;
$function$;

ALTER FUNCTION public.initiate_booking_refund(uuid, text)
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.initiate_booking_refund(uuid, text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.initiate_booking_refund(uuid, text)
TO authenticated;

COMMENT ON TABLE public.payment_refunds IS
    'Gym-goer-submitted refund requests linked to the original booking payment. Requests require review before any separate provider integration. This table does not itself execute provider refunds.';

COMMENT ON FUNCTION
    public.initiate_booking_refund(uuid, text)
IS
    'Allows the authenticated gym-goer who owns the booking to create an auditable refund request for the server-calculated eligible amount. Does not contact Paystack or mark a refund completed.';

COMMIT;
