--
-- PostgreSQL database dump
--

\restrict lIFGZmku2TacBlOjLobMi3imGyJj4WqdfVqZYLWDcn3RUc0kf4QjaKPJNjAIqNU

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

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: notification_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_type text NOT NULL,
    recipient_id uuid NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    idempotency_key text NOT NULL,
    scheduled_for timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    locked_at timestamp with time zone,
    locked_by text,
    sent_at timestamp with time zone,
    expo_ticket_id text,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notification_outbox_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT notification_outbox_entity_type_check CHECK ((entity_type = ANY (ARRAY['booking'::text, 'workout_assignment'::text, 'trainer_feedback'::text, 'workout_log'::text, 'conversation'::text]))),
    CONSTRAINT notification_outbox_event_type_check CHECK ((event_type = ANY (ARRAY['booking_requested'::text, 'booking_confirmed'::text, 'booking_declined'::text, 'booking_cancelled'::text, 'booking_reschedule_requested'::text, 'session_reminder'::text, 'session_completed'::text, 'workout_assigned'::text, 'trainer_feedback_created'::text, 'post_session_followup'::text, 'payment_succeeded'::text, 'payment_failed'::text, 'refund_initiated'::text, 'refund_approved'::text, 'refund_awaiting_integration'::text, 'refund_processing'::text, 'refund_completed'::text, 'refund_failed'::text, 'refund_rejected'::text, 'refund_reversed'::text, 'new_chat_message'::text]))),
    CONSTRAINT notification_outbox_idempotency_not_empty CHECK ((char_length(TRIM(BOTH FROM idempotency_key)) > 0)),
    CONSTRAINT notification_outbox_lock_consistency CHECK ((((status = 'processing'::text) AND (locked_at IS NOT NULL)) OR ((status <> 'processing'::text) AND (locked_at IS NULL)))),
    CONSTRAINT notification_outbox_max_attempts_check CHECK ((max_attempts > 0)),
    CONSTRAINT notification_outbox_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT notification_outbox_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'sent'::text, 'failed'::text, 'cancelled'::text])))
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    role text NOT NULL,
    first_name text,
    last_name text,
    avatar_url text,
    phone text,
    date_of_birth date,
    onboarding_completed boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    account_type_selected boolean DEFAULT false NOT NULL,
    CONSTRAINT profiles_role_check CHECK ((role = ANY (ARRAY['gym_goer'::text, 'trainer'::text])))
);


--
-- Name: booking_cancellations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_cancellations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    cancelled_by uuid NOT NULL,
    cancelled_by_role text NOT NULL,
    cancellation_reason text NOT NULL,
    cancellation_comments text,
    cancellation_type text NOT NULL,
    policy_version_id uuid,
    policy_snapshot jsonb NOT NULL,
    cancelled_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    hours_before_session numeric(12,4),
    refund_eligible boolean DEFAULT false NOT NULL,
    refund_percentage numeric(5,2) DEFAULT 0 NOT NULL,
    eligible_refund_amount numeric(20,6) DEFAULT 0 NOT NULL,
    currency text NOT NULL,
    payment_id uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT booking_cancellations_actor_type_check CHECK ((((cancelled_by_role = 'gym_goer'::text) AND (cancellation_type = 'gym_goer_initiated'::text)) OR ((cancelled_by_role = 'trainer'::text) AND (cancellation_type = 'trainer_initiated'::text)) OR ((cancelled_by_role = 'admin'::text) AND (cancellation_type = 'admin_initiated'::text)))),
    CONSTRAINT booking_cancellations_cancellation_type_check CHECK ((cancellation_type = ANY (ARRAY['gym_goer_initiated'::text, 'trainer_initiated'::text, 'admin_initiated'::text]))),
    CONSTRAINT booking_cancellations_cancelled_by_role_check CHECK ((cancelled_by_role = ANY (ARRAY['gym_goer'::text, 'trainer'::text, 'admin'::text]))),
    CONSTRAINT booking_cancellations_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT booking_cancellations_eligible_refund_amount_check CHECK ((eligible_refund_amount >= (0)::numeric)),
    CONSTRAINT booking_cancellations_policy_snapshot_check CHECK ((jsonb_typeof(policy_snapshot) = 'object'::text)),
    CONSTRAINT booking_cancellations_refund_consistency_check CHECK (((refund_eligible AND (refund_percentage > (0)::numeric) AND (eligible_refund_amount > (0)::numeric) AND (payment_id IS NOT NULL)) OR ((NOT refund_eligible) AND (refund_percentage = (0)::numeric) AND (eligible_refund_amount = (0)::numeric) AND (payment_id IS NULL)))),
    CONSTRAINT booking_cancellations_refund_percentage_check CHECK (((refund_percentage >= (0)::numeric) AND (refund_percentage <= (100)::numeric)))
);


--
-- Name: booking_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    booking_id uuid NOT NULL,
    gym_goer_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    currency text NOT NULL,
    provider text DEFAULT 'paystack'::text NOT NULL,
    provider_reference text,
    status text DEFAULT 'pending'::text NOT NULL,
    authorization_url text,
    paid_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    idempotency_key uuid,
    initialization_status text DEFAULT 'not_started'::text NOT NULL,
    superseded_by uuid,
    superseded_at timestamp with time zone,
    supersession_reason text,
    CONSTRAINT booking_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT booking_payments_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT booking_payments_initialization_status_check CHECK ((initialization_status = ANY (ARRAY['not_started'::text, 'initializing'::text, 'initialized'::text, 'reconciliation_required'::text]))),
    CONSTRAINT booking_payments_provider_check CHECK ((provider = 'paystack'::text)),
    CONSTRAINT booking_payments_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'successful'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT booking_payments_supersession_consistency_check CHECK ((((superseded_by IS NULL) AND (superseded_at IS NULL) AND (supersession_reason IS NULL)) OR ((superseded_by IS NOT NULL) AND (superseded_by <> id) AND (superseded_at IS NOT NULL) AND (supersession_reason IS NOT NULL))))
);


--
-- Name: cancellation_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cancellation_policies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    policy_name text NOT NULL,
    version_number integer NOT NULL,
    description text,
    status text DEFAULT 'inactive'::text NOT NULL,
    effective_from timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    effective_until timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT cancellation_policies_effective_window_check CHECK (((effective_until IS NULL) OR (effective_until > effective_from))),
    CONSTRAINT cancellation_policies_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text, 'retired'::text]))),
    CONSTRAINT cancellation_policies_version_number_check CHECK ((version_number > 0))
);


--
-- Name: cancellation_policy_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cancellation_policy_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    policy_id uuid NOT NULL,
    cancellation_initiator text NOT NULL,
    window_key text NOT NULL,
    minimum_hours_before numeric(10,4),
    maximum_hours_before numeric(10,4),
    minimum_inclusive boolean DEFAULT true NOT NULL,
    maximum_inclusive boolean DEFAULT false NOT NULL,
    refund_percentage numeric(5,2) NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT cancellation_policy_rules_bounds_check CHECK ((((minimum_hours_before IS NULL) OR (minimum_hours_before >= (0)::numeric)) AND ((maximum_hours_before IS NULL) OR (maximum_hours_before >= (0)::numeric)) AND ((minimum_hours_before IS NULL) OR (maximum_hours_before IS NULL) OR (minimum_hours_before < maximum_hours_before)))),
    CONSTRAINT cancellation_policy_rules_cancellation_initiator_check CHECK ((cancellation_initiator = ANY (ARRAY['gym_goer'::text, 'trainer'::text]))),
    CONSTRAINT cancellation_policy_rules_refund_percentage_check CHECK (((refund_percentage >= (0)::numeric) AND (refund_percentage <= (100)::numeric)))
);


--
-- Name: gym_goer_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.gym_goer_profiles (
    user_id uuid NOT NULL,
    experience_level text,
    preferred_training text[] DEFAULT '{}'::text[] NOT NULL,
    location text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    budget_min numeric,
    budget_max numeric,
    budget_currency text DEFAULT 'NGN'::text NOT NULL,
    primary_goal text,
    training_format text,
    training_frequency smallint,
    training_preferences text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT gym_goer_budget_currency_valid CHECK ((budget_currency = ANY (ARRAY['NGN'::text, 'GBP'::text, 'USD'::text, 'EUR'::text]))),
    CONSTRAINT gym_goer_budget_nonnegative CHECK ((((budget_min IS NULL) OR (budget_min >= (0)::numeric)) AND ((budget_max IS NULL) OR (budget_max >= (0)::numeric)))),
    CONSTRAINT gym_goer_budget_range_valid CHECK (((budget_min IS NULL) OR (budget_max IS NULL) OR (budget_min <= budget_max))),
    CONSTRAINT gym_goer_primary_goal_valid CHECK (((primary_goal IS NULL) OR (primary_goal = ANY (ARRAY['build_muscle'::text, 'lose_weight'::text, 'improve_fitness'::text, 'increase_strength'::text, 'improve_health'::text, 'improve_endurance'::text, 'improve_flexibility'::text, 'sports_performance'::text])))),
    CONSTRAINT gym_goer_training_format_valid CHECK (((training_format IS NULL) OR (training_format = ANY (ARRAY['online'::text, 'in_person'::text, 'both'::text])))),
    CONSTRAINT gym_goer_training_frequency_valid CHECK (((training_frequency IS NULL) OR ((training_frequency >= 1) AND (training_frequency <= 7)))),
    CONSTRAINT gym_goer_training_preferences_valid CHECK ((training_preferences <@ ARRAY['strength'::text, 'cardio'::text, 'hiit'::text, 'functional_training'::text, 'flexibility'::text]))
);


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    outbox_id uuid,
    user_id uuid NOT NULL,
    event_type text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    is_read boolean DEFAULT false NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notifications_event_type_check CHECK ((event_type = ANY (ARRAY['booking_requested'::text, 'booking_confirmed'::text, 'booking_declined'::text, 'booking_cancelled'::text, 'booking_reschedule_requested'::text, 'payment_succeeded'::text, 'payment_failed'::text, 'session_reminder'::text, 'session_completed'::text, 'workout_assigned'::text, 'trainer_feedback_created'::text, 'post_session_followup'::text, 'refund_initiated'::text, 'refund_approved'::text, 'refund_awaiting_integration'::text, 'refund_processing'::text, 'refund_completed'::text, 'refund_failed'::text, 'refund_rejected'::text, 'refund_reversed'::text, 'new_chat_message'::text]))),
    CONSTRAINT notifications_read_state_check CHECK ((((is_read = false) AND (read_at IS NULL)) OR ((is_read = true) AND (read_at IS NOT NULL))))
);


--
-- Name: payment_refunds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_refunds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    cancellation_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    payment_id uuid NOT NULL,
    initiated_by uuid NOT NULL,
    refund_reason text NOT NULL,
    original_amount numeric(20,6) NOT NULL,
    refund_percentage numeric(5,2) NOT NULL,
    refund_amount numeric(20,6) NOT NULL,
    currency text NOT NULL,
    refund_status text DEFAULT 'awaiting_review'::text NOT NULL,
    provider text DEFAULT 'paystack'::text NOT NULL,
    provider_reference text,
    idempotency_key uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    status_version integer DEFAULT 1 NOT NULL,
    CONSTRAINT payment_refunds_check CHECK (((refund_amount > (0)::numeric) AND (refund_amount <= original_amount))),
    CONSTRAINT payment_refunds_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT payment_refunds_original_amount_check CHECK ((original_amount > (0)::numeric)),
    CONSTRAINT payment_refunds_provider_check CHECK ((provider = 'paystack'::text)),
    CONSTRAINT payment_refunds_refund_percentage_check CHECK (((refund_percentage > (0)::numeric) AND (refund_percentage <= (100)::numeric))),
    CONSTRAINT payment_refunds_refund_status_check CHECK ((refund_status = ANY (ARRAY['awaiting_review'::text, 'approved'::text, 'awaiting_integration'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'rejected'::text, 'reversed'::text]))),
    CONSTRAINT payment_refunds_status_version_check CHECK ((status_version >= 1))
);


--
-- Name: refund_audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refund_audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    refund_id uuid NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    previous_status text,
    new_status text,
    remarks text,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT refund_audit_logs_metadata_check CHECK (((previous_status IS NULL) OR (previous_status = ANY (ARRAY['awaiting_review'::text, 'approved'::text, 'awaiting_integration'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'rejected'::text, 'reversed'::text])))),
    CONSTRAINT refund_audit_logs_new_status_check CHECK (((new_status IS NULL) OR (new_status = ANY (ARRAY['awaiting_review'::text, 'approved'::text, 'awaiting_integration'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'rejected'::text, 'reversed'::text]))))
);


--
-- Name: refund_reviewers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refund_reviewers (
    user_id uuid NOT NULL,
    reviewer_type text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT refund_reviewers_reviewer_type_check CHECK ((reviewer_type = ANY (ARRAY['platform_admin'::text, 'operations_staff'::text])))
);


--
-- Name: refund_reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refund_reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    refund_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    decision text NOT NULL,
    decision_reason text,
    reviewed_status_version integer NOT NULL,
    reviewed_at timestamp with time zone DEFAULT transaction_timestamp() NOT NULL,
    CONSTRAINT refund_reviews_decision_check CHECK ((decision = ANY (ARRAY['approved'::text, 'rejected'::text]))),
    CONSTRAINT refund_reviews_reason_length_check CHECK (((decision_reason IS NULL) OR (length(decision_reason) <= 1000))),
    CONSTRAINT refund_reviews_rejection_reason_check CHECK (((decision <> 'rejected'::text) OR ((decision_reason IS NOT NULL) AND (length(btrim(decision_reason)) > 0)))),
    CONSTRAINT refund_reviews_reviewed_status_version_check CHECK ((reviewed_status_version >= 2))
);


--
-- Name: trainer_bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trainer_bookings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    gym_goer_id uuid NOT NULL,
    trainer_id uuid NOT NULL,
    scheduled_start timestamp with time zone NOT NULL,
    scheduled_end timestamp with time zone NOT NULL,
    session_rate numeric(10,2) NOT NULL,
    currency text DEFAULT 'NGN'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    session_rate_id uuid,
    session_type text,
    training_format text,
    session_duration_minutes integer,
    cancellation_policy_version_id uuid,
    cancellation_policy_snapshot jsonb,
    CONSTRAINT trainer_bookings_cancellation_policy_snapshot_check CHECK ((((cancellation_policy_version_id IS NULL) AND (cancellation_policy_snapshot IS NULL)) OR ((cancellation_policy_version_id IS NOT NULL) AND (cancellation_policy_snapshot IS NOT NULL) AND (jsonb_typeof(cancellation_policy_snapshot) = 'object'::text)))),
    CONSTRAINT trainer_bookings_different_users CHECK ((gym_goer_id <> trainer_id)),
    CONSTRAINT trainer_bookings_session_duration_check CHECK (((session_duration_minutes IS NULL) OR (session_duration_minutes = ANY (ARRAY[30, 45, 60, 90])))),
    CONSTRAINT trainer_bookings_session_duration_matches_interval CHECK (((session_duration_minutes IS NULL) OR (scheduled_end = (scheduled_start + make_interval(mins => session_duration_minutes))))),
    CONSTRAINT trainer_bookings_session_rate_check CHECK ((session_rate >= (0)::numeric)),
    CONSTRAINT trainer_bookings_session_snapshot_complete CHECK ((((session_rate_id IS NULL) AND (session_type IS NULL) AND (training_format IS NULL) AND (session_duration_minutes IS NULL)) OR ((session_rate_id IS NOT NULL) AND (session_type IS NOT NULL) AND (training_format IS NOT NULL) AND (session_duration_minutes IS NOT NULL)))),
    CONSTRAINT trainer_bookings_session_type_check CHECK (((session_type IS NULL) OR (session_type = ANY (ARRAY['one_to_one'::text, 'group_training'::text, 'online_training'::text])))),
    CONSTRAINT trainer_bookings_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'declined'::text, 'cancelled'::text, 'completed'::text]))),
    CONSTRAINT trainer_bookings_training_format_check CHECK (((training_format IS NULL) OR (training_format = ANY (ARRAY['online'::text, 'in_person'::text, 'both'::text])))),
    CONSTRAINT trainer_bookings_valid_time CHECK ((scheduled_end > scheduled_start))
);


--
-- Name: trainer_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trainer_profiles (
    user_id uuid NOT NULL,
    professional_bio text,
    qualifications text[] DEFAULT '{}'::text[] NOT NULL,
    specialities text[] DEFAULT '{}'::text[] NOT NULL,
    years_experience integer,
    location text,
    availability jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    coaching_approach text,
    certifications text[] DEFAULT '{}'::text[] NOT NULL,
    is_published boolean DEFAULT false NOT NULL,
    published_at timestamp with time zone,
    timezone text DEFAULT 'Africa/Lagos'::text NOT NULL,
    training_formats text[] DEFAULT '{}'::text[] NOT NULL,
    professional_title text,
    CONSTRAINT trainer_profiles_years_experience_check CHECK ((years_experience >= 0))
);


--
-- Name: trainer_session_rates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trainer_session_rates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trainer_id uuid NOT NULL,
    session_type text,
    session_duration_minutes integer NOT NULL,
    session_rate numeric(10,2) NOT NULL,
    currency text DEFAULT 'NGN'::text NOT NULL,
    training_format text,
    status text DEFAULT 'active'::text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    requires_confirmation boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT trainer_session_rates_confirmation_check CHECK ((requires_confirmation OR ((session_type IS NOT NULL) AND (training_format IS NOT NULL)))),
    CONSTRAINT trainer_session_rates_currency_check CHECK ((currency = ANY (ARRAY['NGN'::text, 'GBP'::text, 'USD'::text, 'EUR'::text]))),
    CONSTRAINT trainer_session_rates_default_must_be_active CHECK (((NOT is_default) OR (status = 'active'::text))),
    CONSTRAINT trainer_session_rates_duration_check CHECK ((session_duration_minutes = ANY (ARRAY[30, 45, 60, 90]))),
    CONSTRAINT trainer_session_rates_format_check CHECK (((training_format IS NULL) OR (training_format = ANY (ARRAY['online'::text, 'in_person'::text, 'both'::text])))),
    CONSTRAINT trainer_session_rates_price_check CHECK ((session_rate > (0)::numeric)),
    CONSTRAINT trainer_session_rates_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text]))),
    CONSTRAINT trainer_session_rates_type_check CHECK (((session_type IS NULL) OR (session_type = ANY (ARRAY['one_to_one'::text, 'group_training'::text, 'online_training'::text]))))
);


--
-- PostgreSQL database dump complete
--

\unrestrict lIFGZmku2TacBlOjLobMi3imGyJj4WqdfVqZYLWDcn3RUc0kf4QjaKPJNjAIqNU

