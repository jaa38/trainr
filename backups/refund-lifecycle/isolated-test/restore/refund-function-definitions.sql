--
-- PostgreSQL database dump
--

\restrict cwWJ0gLSBtzDwks19lgHAoMMeWfmfJKESk9cIhL92AjSQdyj5V8NyqXYwI9ix7g

-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.11 (Homebrew)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: auth; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA auth;


--
-- Name: uid(); Type: FUNCTION; Schema: auth; Owner: -
--

CREATE FUNCTION auth.uid() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$
  select 
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;


--
-- Name: cancel_trainer_booking(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_trainer_booking(p_booking_id uuid, p_cancellation_reason text, p_cancellation_comments text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_user_id uuid := auth.uid();
    v_user_role text;
    v_booking public.trainer_bookings%ROWTYPE;
    v_policy_id uuid;
    v_policy_snapshot jsonb;
    v_cancelled_at timestamptz := pg_catalog.statement_timestamp();
    v_hours_before numeric;
    v_refund_percentage numeric(5, 2) := 0;
    v_payment public.booking_payments%ROWTYPE;
    v_has_successful_payment boolean := false;
    v_refund_amount numeric(20, 6) := 0;
    v_cancellation_id uuid;
    v_reason text;
    v_comments text;
    v_matching_rule_count integer := 0;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.'
            USING ERRCODE = '42501';
    END IF;

    SELECT p.role
    INTO v_user_role
    FROM public.profiles AS p
    WHERE p.id = v_user_id;

    IF v_user_role IS NULL
       OR v_user_role NOT IN ('gym_goer', 'trainer') THEN
        RAISE EXCEPTION
            'Only a booking participant can cancel this booking.'
            USING ERRCODE = '42501';
    END IF;

    -- Validate and normalise the cancellation reason and comments.
    v_reason := NULLIF(
        pg_catalog.btrim(COALESCE(p_cancellation_reason, '')),
        ''
    );

    v_comments := NULLIF(
        pg_catalog.btrim(COALESCE(p_cancellation_comments, '')),
        ''
    );

    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'A cancellation reason is required.'
            USING ERRCODE = '22023';
    END IF;

    IF pg_catalog.char_length(v_reason) > 500 THEN
        RAISE EXCEPTION
            'Cancellation reason cannot exceed 500 characters.'
            USING ERRCODE = '22023';
    END IF;

    IF v_comments IS NOT NULL
       AND pg_catalog.char_length(v_comments) > 1000 THEN
        RAISE EXCEPTION
            'Cancellation comments cannot exceed 1000 characters.'
            USING ERRCODE = '22023';
    END IF;

    IF p_booking_id IS NULL THEN
        RAISE EXCEPTION 'A booking ID is required.'
            USING ERRCODE = '22023';
    END IF;

    -- Serialize cancellation with payment confirmation and retry operations.
    -- All operations acquire the booking-level advisory lock before locking
    -- the booking row.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(p_booking_id::text, 0)
    );

    -- Lock the booking before accessing its payment or cancellation records.
    SELECT booking.*
    INTO v_booking
    FROM public.trainer_bookings AS booking
    WHERE booking.id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking not found.'
            USING ERRCODE = 'P0002';
    END IF;

    -- Capture the actual cancellation instant after acquiring the booking
    -- lock.
    v_cancelled_at := pg_catalog.clock_timestamp();

    IF (
        v_user_role = 'gym_goer'
        AND v_booking.gym_goer_id <> v_user_id
    )
    OR (
        v_user_role = 'trainer'
        AND v_booking.trainer_id <> v_user_id
    ) THEN
        RAISE EXCEPTION
            'You are not authorised to cancel this booking.'
            USING ERRCODE = '42501';
    END IF;

    IF v_booking.status NOT IN ('pending', 'confirmed') THEN
        RAISE EXCEPTION
            'Only pending or confirmed bookings can be cancelled.'
            USING ERRCODE = '23514';
    END IF;

    IF v_user_role = 'gym_goer'
       AND v_booking.scheduled_start <= v_cancelled_at THEN
        RAISE EXCEPTION
            'Gym-goers can only cancel before the session starts.'
            USING ERRCODE = '23514';
    END IF;

    IF v_user_role = 'trainer' THEN
        IF v_booking.status <> 'confirmed' THEN
            RAISE EXCEPTION
                'Trainers can only cancel confirmed bookings.'
                USING ERRCODE = '23514';
        END IF;

        IF v_booking.scheduled_end <= v_cancelled_at THEN
            RAISE EXCEPTION
                'Trainers can only cancel before the session ends.'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.booking_cancellations AS existing_cancellation
        WHERE existing_cancellation.booking_id = v_booking.id
    ) THEN
        RAISE EXCEPTION
            'This booking already has a cancellation record.'
            USING ERRCODE = '23505';
    END IF;

    -- Use the booking-time policy snapshot. Legacy bookings created before
    -- snapshot support receive an explicitly labelled active-policy fallback.
    v_policy_id := v_booking.cancellation_policy_version_id;
    v_policy_snapshot := v_booking.cancellation_policy_snapshot;

    IF v_policy_snapshot IS NULL THEN

        SELECT policy.id
        INTO v_policy_id
        FROM public.cancellation_policies AS policy
        WHERE policy.status = 'active'
          AND policy.effective_from <= v_cancelled_at
          AND (
              policy.effective_until IS NULL
              OR policy.effective_until > v_cancelled_at
          )
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'No cancellation policy is available for this legacy booking.'
                USING ERRCODE = '55000';
        END IF;

        SELECT pg_catalog.jsonb_build_object(
            'policy_id', v_policy_id,
            'version_number', policy.version_number,
            'policy_name', policy.policy_name,
            'captured_at', v_cancelled_at,
            'legacy_fallback_at_cancellation', true,
            'rules', COALESCE(
                pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                        'initiator', rule.cancellation_initiator,
                        'window_key', rule.window_key,
                        'minimum_hours_before', rule.minimum_hours_before,
                        'maximum_hours_before', rule.maximum_hours_before,
                        'minimum_inclusive', rule.minimum_inclusive,
                        'maximum_inclusive', rule.maximum_inclusive,
                        'refund_percentage', rule.refund_percentage
                    )
                    ORDER BY
                        rule.cancellation_initiator,
                        rule.window_key
                ),
                '[]'::jsonb
            )
        )
        INTO v_policy_snapshot
        FROM public.cancellation_policies AS policy
        LEFT JOIN public.cancellation_policy_rules AS rule
            ON rule.policy_id = policy.id
        WHERE policy.id = v_policy_id
        GROUP BY policy.id;

        IF pg_catalog.jsonb_array_length(
            v_policy_snapshot -> 'rules'
        ) = 0 THEN
            RAISE EXCEPTION
                'The fallback cancellation policy has no rules.'
                USING ERRCODE = '55000';
        END IF;
    END IF;

    v_hours_before :=
        (
            EXTRACT(
                EPOCH FROM (
                    v_booking.scheduled_start - v_cancelled_at
                )
            ) / 3600
        )::numeric(12, 4);

    IF v_user_role = 'gym_goer'
       AND v_booking.scheduled_start <= v_cancelled_at THEN

        v_refund_percentage := 0;

    ELSE

        SELECT
            pg_catalog.count(*),
            pg_catalog.min(
                (rule.value ->> 'refund_percentage')::numeric(5, 2)
            )
        INTO
            v_matching_rule_count,
            v_refund_percentage
        FROM pg_catalog.jsonb_array_elements(
            v_policy_snapshot -> 'rules'
        ) AS rule(value)
        WHERE rule.value ->> 'initiator' = v_user_role
          AND (
              rule.value ->> 'minimum_hours_before' IS NULL
              OR CASE
                  WHEN COALESCE(
                      (rule.value ->> 'minimum_inclusive')::boolean,
                      true
                  )
                  THEN
                      v_hours_before >=
                      (rule.value ->> 'minimum_hours_before')::numeric
                  ELSE
                      v_hours_before >
                      (rule.value ->> 'minimum_hours_before')::numeric
              END
          )
          AND (
              rule.value ->> 'maximum_hours_before' IS NULL
              OR CASE
                  WHEN COALESCE(
                      (rule.value ->> 'maximum_inclusive')::boolean,
                      false
                  )
                  THEN
                      v_hours_before <=
                      (rule.value ->> 'maximum_hours_before')::numeric
                  ELSE
                      v_hours_before <
                      (rule.value ->> 'maximum_hours_before')::numeric
              END
          );

        IF v_matching_rule_count <> 1
           OR v_refund_percentage IS NULL THEN
            RAISE EXCEPTION
                'The booking policy must define exactly one rule for this cancellation window.'
                USING ERRCODE = '55000';
        END IF;
    END IF;

    -- Lock the one successful payment, if any. The original payment status
    -- is never changed by this workflow.
    SELECT payment.*
    INTO v_payment
    FROM public.booking_payments AS payment
    WHERE payment.booking_id = v_booking.id
      AND payment.gym_goer_id = v_booking.gym_goer_id
      AND payment.status = 'successful'
      AND payment.superseded_by IS NULL
    FOR UPDATE;

    v_has_successful_payment := FOUND;

    IF v_has_successful_payment
       AND v_payment.currency IS DISTINCT FROM v_booking.currency THEN
        RAISE EXCEPTION
            'The successful payment currency does not match the booking currency.'
            USING ERRCODE = '23514';
    END IF;

    IF v_has_successful_payment
       AND v_refund_percentage > 0 THEN

        -- Current supported trainer pricing currencies (NGN/GBP/USD/EUR)
        -- use two fractional digits. The amount is stored at six-decimal
        -- scale; provider-specific minor-unit handling remains part of
        -- integration.
        v_refund_amount := pg_catalog.round(
            v_payment.amount * v_refund_percentage / 100,
            2
        );

    ELSE
        v_refund_percentage := 0;
        v_refund_amount := 0;
    END IF;

    -- A tiny positive payment can round to zero at the currency precision.
    -- The cancellation schema represents that as no eligible refund.
    IF v_refund_amount <= 0 THEN
        v_refund_percentage := 0;
        v_refund_amount := 0;
    END IF;

    INSERT INTO public.booking_cancellations (
        booking_id,
        cancelled_by,
        cancelled_by_role,
        cancellation_reason,
        cancellation_comments,
        cancellation_type,
        policy_version_id,
        policy_snapshot,
        cancelled_at,
        hours_before_session,
        refund_eligible,
        refund_percentage,
        eligible_refund_amount,
        currency,
        payment_id
    )
    VALUES (
        v_booking.id,
        v_user_id,
        v_user_role,
        v_reason,
        v_comments,
        CASE
            WHEN v_user_role = 'trainer'
                THEN 'trainer_initiated'
            ELSE 'gym_goer_initiated'
        END,
        v_policy_id,
        v_policy_snapshot,
        v_cancelled_at,
        v_hours_before,
        v_has_successful_payment AND v_refund_amount > 0,
        v_refund_percentage,
        v_refund_amount,
        v_booking.currency,
        CASE
            WHEN v_has_successful_payment AND v_refund_amount > 0
                THEN v_payment.id
            ELSE NULL
        END
    )
    RETURNING id INTO v_cancellation_id;

    UPDATE public.trainer_bookings
    SET
        status = 'cancelled',
        updated_at = v_cancelled_at
    WHERE id = v_booking.id;

    RETURN v_cancellation_id;
END;
$$;


--
-- Name: enforce_payment_refund_status_transition(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_payment_refund_status_transition() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_allowed boolean := false;
    v_status_changed boolean;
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
$$;


--
-- Name: enqueue_booking_refund_notification(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_booking_refund_notification() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$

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

$$;


--
-- Name: increment_refund_status_version(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.increment_refund_status_version() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.status_version := 1;
    ELSIF OLD.refund_status IS DISTINCT FROM NEW.refund_status THEN
        NEW.status_version := OLD.status_version + 1;
    ELSE
        NEW.status_version := OLD.status_version;
    END IF;

    RETURN NEW;
END;
$$;


--
-- Name: initiate_booking_refund(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.initiate_booking_refund(p_cancellation_id uuid, p_refund_reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: prevent_refund_review_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prevent_refund_review_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
    RAISE EXCEPTION
        'Refund review decisions are immutable.'
        USING ERRCODE = '55000';

    RETURN NULL;
END;
$$;


--
-- Name: reject_financial_history_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_financial_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
    RAISE EXCEPTION
        '% is append-only; UPDATE and DELETE are not permitted.',
        TG_TABLE_NAME
        USING ERRCODE = '23514';
END;
$$;


--
-- Name: validate_payment_refund_insert(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_payment_refund_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_cancellation public.booking_cancellations%ROWTYPE;
    v_payment public.booking_payments%ROWTYPE;
BEGIN
    IF NEW.refund_status <> 'awaiting_review'
       OR NEW.provider_reference IS NOT NULL THEN

        RAISE EXCEPTION
            'New refund requests must begin in awaiting_review without a provider reference.'
            USING ERRCODE = '23514';
    END IF;

    SELECT cancellation.*
    INTO v_cancellation
    FROM public.booking_cancellations AS cancellation
    WHERE cancellation.id = NEW.cancellation_id
      AND cancellation.booking_id = NEW.booking_id;

    IF NOT FOUND OR NOT v_cancellation.refund_eligible THEN
        RAISE EXCEPTION
            'A refund must reference an eligible cancellation for the same booking.'
            USING ERRCODE = '23514';
    END IF;

    SELECT payment.*
    INTO v_payment
    FROM public.booking_payments AS payment
    WHERE payment.id = NEW.payment_id
      AND payment.booking_id = NEW.booking_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_payment.status <> 'successful'
       OR v_payment.superseded_by IS NOT NULL THEN

        RAISE EXCEPTION
            'A refund must reference the original successful, non-superseded payment.'
            USING ERRCODE = '23514';
    END IF;

    IF NEW.original_amount IS DISTINCT FROM v_payment.amount
       OR NEW.currency IS DISTINCT FROM v_payment.currency
       OR NEW.provider IS DISTINCT FROM v_payment.provider
       OR NEW.refund_percentage IS DISTINCT FROM v_cancellation.refund_percentage
       OR NEW.refund_amount IS DISTINCT FROM v_cancellation.eligible_refund_amount
       OR v_cancellation.payment_id IS DISTINCT FROM v_payment.id
       OR v_cancellation.currency IS DISTINCT FROM v_payment.currency THEN

        RAISE EXCEPTION
            'Refund amount, percentage, currency and provider must match the cancellation and original payment.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;


--
-- PostgreSQL database dump complete
--

\unrestrict cwWJ0gLSBtzDwks19lgHAoMMeWfmfJKESk9cIhL92AjSQdyj5V8NyqXYwI9ix7g

