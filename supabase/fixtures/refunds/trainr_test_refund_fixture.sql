-- TRAINR Sprint 16 — isolated refund fixture bootstrap (REVIEW DRAFT)
-- Target ONLY: trainr-test / qlkxkemyvrlljohgrvox (PostgreSQL 17.12).
-- This is not a production migration. Do not run against tijimeixsquuctrlcvkl.
-- Run in the trainr-test SQL Editor as postgres, after reviewing the full file.
--
-- Safety design:
--   * Preserves the existing Day 2 payment_refund_attempts table and row(s).
--   * Preserves the existing parent refund ID and amount.
--   * Adds only the supporting fixture schema/data needed for isolated tests.
--   * Does not create or submit any Paystack refund.
--   * Does not apply the Sprint 16 Day 3 or consolidated RPC/webhook migration.
--
-- IMPORTANT REVIEW REQUIREMENTS:
--   1. Reconfirm auth.users has no pre-existing rows with the two fixture UUIDs.
--   2. Reconfirm the minimal payment_refunds table has the expected five-column shape.
--   3. The original production INSERT validator is included from
--      20261122103000_cancellation_refund_schema.sql.
--   4. Parent status-version, transition, audit and notification functions have been
--      compared with their original production definitions. Re-review the complete
--      fixture and verification script before isolated execution.
--   5. Do not add request-history dependencies from
--      20261210050000_trainr_refund_request_lifecycle.sql.

BEGIN;

DO $preflight$
DECLARE
  v_project text := current_database();
  v_cols text[];
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Run this fixture as postgres in the isolated SQL Editor; current_user=%', current_user;
  END IF;

  IF to_regclass('public.payment_refunds') IS NULL
     OR to_regclass('public.payment_refund_attempts') IS NULL THEN
    RAISE EXCEPTION 'Expected Day 2 parent and attempt ledger tables are missing.';
  END IF;

  SELECT array_agg(column_name ORDER BY ordinal_position)
    INTO v_cols
  FROM information_schema.columns
  WHERE table_schema='public' AND table_name='payment_refunds';

  IF v_cols IS DISTINCT FROM ARRAY['id','refund_amount','currency','provider','refund_status']::text[] THEN
    RAISE EXCEPTION 'Unexpected payment_refunds fixture shape: %', v_cols;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.payment_refunds
    WHERE id='00000000-0000-4000-8000-000000000016'
      AND refund_amount=2500
      AND currency='NGN'
      AND provider='paystack'
      AND refund_status='awaiting_integration'
  ) THEN
    RAISE EXCEPTION 'Expected Day 2 test refund is missing or has changed.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM auth.users
    WHERE id IN (
      '16000000-0000-4000-8000-000000000001',
      '16000000-0000-4000-8000-000000000002'
    )
    OR lower(email) IN (
      'trainr-sprint16-gymgoer@example.invalid',
      'trainr-sprint16-trainer@example.invalid'
    )
  ) THEN
    RAISE EXCEPTION
      'A fixture auth.users UUID or email already exists; inspect before proceeding.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema='public'
      AND table_name IN ('profiles','trainer_bookings','booking_payments',
        'booking_cancellations','refund_audit_logs','notification_outbox','cancellation_policies')
  ) THEN
    RAISE EXCEPTION 'One or more supporting tables already exist; reconcile schema before running.';
  END IF;
END;
$preflight$;

-- Fixed identities are test-only. No production identity or provider credentials.
INSERT INTO auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
  is_sso_user, is_anonymous
) VALUES
(
  '16000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
  'trainr-sprint16-gymgoer@example.invalid', '', transaction_timestamp(),
  transaction_timestamp(), transaction_timestamp(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{"fixture":true}'::jsonb, false, false
),
(
  '16000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
  'trainr-sprint16-trainer@example.invalid', '', transaction_timestamp(),
  transaction_timestamp(), transaction_timestamp(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{"fixture":true}'::jsonb, false, false
);

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('gym_goer','trainer')),
  first_name text,
  last_name text,
  avatar_url text,
  phone text,
  date_of_birth date,
  onboarding_completed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  account_type_selected boolean NOT NULL DEFAULT false
);

INSERT INTO public.profiles (id, role, first_name, last_name, onboarding_completed, account_type_selected)
VALUES
 ('16000000-0000-4000-8000-000000000001','gym_goer','Sprint16','GymGoer',true,true),
 ('16000000-0000-4000-8000-000000000002','trainer','Sprint16','Trainer',true,true);

CREATE TABLE public.trainer_bookings (
  id uuid PRIMARY KEY,
  gym_goer_id uuid NOT NULL,
  trainer_id uuid NOT NULL,
  scheduled_start timestamptz NOT NULL,
  scheduled_end timestamptz NOT NULL,
  session_rate numeric(10,2) NOT NULL CHECK (session_rate >= 0),
  currency text NOT NULL DEFAULT 'NGN',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','confirmed','declined','cancelled','completed')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trainer_bookings_different_users CHECK (gym_goer_id <> trainer_id),
  CONSTRAINT trainer_bookings_valid_time CHECK (scheduled_end > scheduled_start),
  CONSTRAINT trainer_bookings_gym_goer_fkey FOREIGN KEY (gym_goer_id)
    REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT trainer_bookings_trainer_fkey FOREIGN KEY (trainer_id)
    REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT trainer_bookings_id_gym_goer_unique UNIQUE (id,gym_goer_id)
);

CREATE TABLE public.booking_payments (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL,
  gym_goer_id uuid NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  provider text NOT NULL DEFAULT 'paystack' CHECK (provider='paystack'),
  provider_reference text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','successful','failed','cancelled')),
  authorization_url text,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key uuid,
  initialization_status text NOT NULL DEFAULT 'not_started'
    CHECK (initialization_status IN ('not_started','initializing','initialized','reconciliation_required')),
  superseded_by uuid,
  superseded_at timestamptz,
  supersession_reason text,
  CONSTRAINT booking_payments_booking_fkey FOREIGN KEY (booking_id)
    REFERENCES public.trainer_bookings(id) ON DELETE RESTRICT,
  CONSTRAINT booking_payments_gym_goer_fkey FOREIGN KEY (gym_goer_id)
    REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT booking_payments_booking_gym_goer_fkey FOREIGN KEY (booking_id,gym_goer_id)
    REFERENCES public.trainer_bookings(id,gym_goer_id) ON DELETE RESTRICT,
  CONSTRAINT booking_payments_id_booking_unique UNIQUE (id,booking_id),
  CONSTRAINT booking_payments_superseded_by_fkey FOREIGN KEY (superseded_by)
    REFERENCES public.booking_payments(id) ON DELETE RESTRICT,
  CONSTRAINT booking_payments_supersession_consistency_check CHECK (
    (superseded_by IS NULL AND superseded_at IS NULL AND supersession_reason IS NULL)
    OR (superseded_by IS NOT NULL AND superseded_by <> id
        AND superseded_at IS NOT NULL AND supersession_reason IS NOT NULL)
  )
);

CREATE TABLE public.cancellation_policies (
  id uuid PRIMARY KEY,
  status text NOT NULL DEFAULT 'active',
  effective_from timestamptz NOT NULL DEFAULT transaction_timestamp(),
  effective_until timestamptz
);

CREATE TABLE public.booking_cancellations (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL UNIQUE REFERENCES public.trainer_bookings(id) ON DELETE RESTRICT,
  cancelled_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  cancelled_by_role text NOT NULL CHECK (cancelled_by_role IN ('gym_goer','trainer','admin')),
  cancellation_reason text NOT NULL,
  cancellation_comments text,
  cancellation_type text NOT NULL CHECK (cancellation_type IN ('gym_goer_initiated','trainer_initiated','admin_initiated')),
  policy_version_id uuid REFERENCES public.cancellation_policies(id) ON DELETE RESTRICT,
  policy_snapshot jsonb NOT NULL CHECK (jsonb_typeof(policy_snapshot)='object'),
  cancelled_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  hours_before_session numeric(12,4),
  refund_eligible boolean NOT NULL DEFAULT false,
  refund_percentage numeric(5,2) NOT NULL DEFAULT 0 CHECK (refund_percentage BETWEEN 0 AND 100),
  eligible_refund_amount numeric(20,6) NOT NULL DEFAULT 0 CHECK (eligible_refund_amount >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  payment_id uuid,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  CONSTRAINT booking_cancellations_id_booking_unique UNIQUE (id,booking_id),
  CONSTRAINT booking_cancellations_payment_booking_fkey FOREIGN KEY (payment_id,booking_id)
    REFERENCES public.booking_payments(id,booking_id) ON DELETE RESTRICT,
  CONSTRAINT booking_cancellations_actor_type_check CHECK (
    (cancelled_by_role='gym_goer' AND cancellation_type='gym_goer_initiated') OR
    (cancelled_by_role='trainer' AND cancellation_type='trainer_initiated') OR
    (cancelled_by_role='admin' AND cancellation_type='admin_initiated')
  ),
  CONSTRAINT booking_cancellations_refund_consistency_check CHECK (
    (refund_eligible AND refund_percentage>0 AND eligible_refund_amount>0 AND payment_id IS NOT NULL)
    OR (NOT refund_eligible AND refund_percentage=0 AND eligible_refund_amount=0 AND payment_id IS NULL)
  )
);

CREATE TABLE public.refund_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id uuid NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  previous_status text,
  new_status text,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  CONSTRAINT refund_audit_logs_refund_fkey FOREIGN KEY (refund_id)
    REFERENCES public.payment_refunds(id) ON DELETE RESTRICT,
  CONSTRAINT refund_audit_logs_actor_fkey FOREIGN KEY (actor_id)
    REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT refund_audit_logs_previous_status_check CHECK (previous_status IS NULL OR previous_status IN
    ('awaiting_review','approved','awaiting_integration','processing','completed','failed','rejected','reversed')),
  CONSTRAINT refund_audit_logs_new_status_check CHECK (new_status IS NULL OR new_status IN
    ('awaiting_review','approved','awaiting_integration','processing','completed','failed','rejected','reversed'))
);
CREATE INDEX refund_audit_logs_refund_created_idx ON public.refund_audit_logs(refund_id,created_at);

CREATE TABLE public.notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL CHECK (event_type IN (
    'booking_requested','booking_confirmed','booking_declined','booking_cancelled',
    'booking_reschedule_requested','session_reminder','session_completed','workout_assigned',
    'trainer_feedback_created','post_session_followup','payment_succeeded','payment_failed',
    'refund_initiated','refund_approved','refund_rejected','refund_awaiting_integration',
    'refund_processing','refund_completed','refund_failed','refund_reversed','new_chat_message'
  )),
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN
    ('booking','workout_assignment','trainer_feedback','workout_log','conversation')),
  entity_id uuid NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload)='object'),
  idempotency_key text NOT NULL UNIQUE CHECK (length(btrim(idempotency_key))>0),
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','sent','failed','cancelled')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count>=0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts>0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  sent_at timestamptz,
  expo_ticket_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_outbox_lock_consistency_check CHECK
    ((status='processing' AND locked_at IS NOT NULL) OR (status<>'processing' AND locked_at IS NULL))
);

-- Expand the minimal Day 2 parent fixture to the audited production column contract.
ALTER TABLE public.payment_refunds
  ADD COLUMN cancellation_id uuid,
  ADD COLUMN booking_id uuid,
  ADD COLUMN payment_id uuid,
  ADD COLUMN initiated_by uuid,
  ADD COLUMN refund_reason text,
  ADD COLUMN original_amount numeric(20,6),
  ADD COLUMN refund_percentage numeric(5,2),
  ADD COLUMN provider_reference text,
  ADD COLUMN idempotency_key uuid,
  ADD COLUMN created_at timestamptz,
  ADD COLUMN updated_at timestamptz,
  ADD COLUMN status_version integer;

-- Stable fixture IDs; all references remain inside trainr-test.
INSERT INTO public.trainer_bookings (
  id,gym_goer_id,trainer_id,scheduled_start,scheduled_end,session_rate,currency,status
) VALUES (
  '16000000-0000-4000-8000-000000000010',
  '16000000-0000-4000-8000-000000000001',
  '16000000-0000-4000-8000-000000000002',
  transaction_timestamp()+interval '2 days',
  transaction_timestamp()+interval '2 days 1 hour',
  2500,'NGN','cancelled'
);

INSERT INTO public.booking_payments (
  id,booking_id,gym_goer_id,amount,currency,provider,provider_reference,
  status,paid_at,initialization_status
) VALUES (
  '16000000-0000-4000-8000-000000000020',
  '16000000-0000-4000-8000-000000000010',
  '16000000-0000-4000-8000-000000000001',
  2500,'NGN','paystack','trainr_test_original_txn_16000000000000000000000000000020',
  'successful',transaction_timestamp(),'initialized'
);

INSERT INTO public.booking_cancellations (
  id,booking_id,cancelled_by,cancelled_by_role,cancellation_reason,
  cancellation_type,policy_snapshot,cancelled_at,hours_before_session,
  refund_eligible,refund_percentage,eligible_refund_amount,currency,payment_id
) VALUES (
  '16000000-0000-4000-8000-000000000030',
  '16000000-0000-4000-8000-000000000010',
  '16000000-0000-4000-8000-000000000001',
  'gym_goer','Sprint 16 isolated refund lifecycle fixture','gym_goer_initiated',
  '{"fixture":true,"policy":"test-only"}'::jsonb,transaction_timestamp(),48,
  true,100,2500,'NGN','16000000-0000-4000-8000-000000000020'
);

DO $parent_fixture$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.payment_refunds
  SET cancellation_id='16000000-0000-4000-8000-000000000030',
      booking_id='16000000-0000-4000-8000-000000000010',
      payment_id='16000000-0000-4000-8000-000000000020',
      initiated_by='16000000-0000-4000-8000-000000000001',
      refund_reason='Sprint 16 isolated refund lifecycle fixture',
      original_amount=2500,
      refund_percentage=100,
      provider_reference=NULL,
      idempotency_key='16000000-0000-4000-8000-000000000040',
      created_at=transaction_timestamp(),
      updated_at=transaction_timestamp(),
      status_version=1
  WHERE id='00000000-0000-4000-8000-000000000016'
    AND refund_status='awaiting_integration'
    AND refund_amount=2500
    AND currency='NGN'
    AND provider='paystack';

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_rows <> 1 THEN
    RAISE EXCEPTION
      'Expected to update exactly one Day 2 parent refund; updated % row(s).',
      v_rows;
  END IF;
END;
$parent_fixture$;

ALTER TABLE public.payment_refunds
  ALTER COLUMN id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN provider SET DEFAULT 'paystack',
  ALTER COLUMN refund_status SET DEFAULT 'awaiting_review',
  ALTER COLUMN idempotency_key SET DEFAULT gen_random_uuid(),
  ALTER COLUMN created_at SET DEFAULT transaction_timestamp(),
  ALTER COLUMN updated_at SET DEFAULT transaction_timestamp(),
  ALTER COLUMN status_version SET DEFAULT 1,
  ALTER COLUMN cancellation_id SET NOT NULL,
  ALTER COLUMN booking_id SET NOT NULL,
  ALTER COLUMN payment_id SET NOT NULL,
  ALTER COLUMN initiated_by SET NOT NULL,
  ALTER COLUMN refund_reason SET NOT NULL,
  ALTER COLUMN original_amount SET NOT NULL,
  ALTER COLUMN refund_percentage SET NOT NULL,
  ALTER COLUMN idempotency_key SET NOT NULL,
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN updated_at SET NOT NULL,
  ALTER COLUMN status_version SET NOT NULL;

ALTER TABLE public.payment_refunds
  ADD CONSTRAINT payment_refunds_cancellation_id_key UNIQUE(cancellation_id),
  ADD CONSTRAINT payment_refunds_payment_id_key UNIQUE(payment_id),
  ADD CONSTRAINT payment_refunds_idempotency_key_key UNIQUE(idempotency_key),
  ADD CONSTRAINT payment_refunds_provider_reference_key UNIQUE(provider_reference),
  ADD CONSTRAINT payment_refunds_cancellation_booking_fkey
    FOREIGN KEY(cancellation_id,booking_id) REFERENCES public.booking_cancellations(id,booking_id) ON DELETE RESTRICT,
  ADD CONSTRAINT payment_refunds_payment_booking_fkey
    FOREIGN KEY(payment_id,booking_id) REFERENCES public.booking_payments(id,booking_id) ON DELETE RESTRICT,
  ADD CONSTRAINT payment_refunds_initiated_by_fkey
    FOREIGN KEY(initiated_by) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ADD CONSTRAINT payment_refunds_original_amount_check CHECK(original_amount>0),
  ADD CONSTRAINT payment_refunds_percentage_check CHECK(refund_percentage>0 AND refund_percentage<=100),
  ADD CONSTRAINT payment_refunds_amount_bounds_check CHECK(refund_amount>0 AND refund_amount<=original_amount),
  ADD CONSTRAINT payment_refunds_status_version_check CHECK(status_version>=1),
  ADD CONSTRAINT payment_refunds_status_check CHECK(refund_status IN
    ('awaiting_review','approved','awaiting_integration','processing','completed','failed','rejected','reversed'));

-- Keep the parent status version database-controlled, as in production.
-- Production-equivalent validation of newly inserted refunds.
CREATE OR REPLACE FUNCTION public.validate_payment_refund_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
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
$function$;

ALTER FUNCTION public.validate_payment_refund_insert()
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.validate_payment_refund_insert()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER payment_refunds_validate_insert
BEFORE INSERT ON public.payment_refunds
FOR EACH ROW
EXECUTE FUNCTION public.validate_payment_refund_insert();

CREATE OR REPLACE FUNCTION public.increment_refund_status_version()
RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $function$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.status_version:=1;
  ELSIF OLD.refund_status IS DISTINCT FROM NEW.refund_status THEN
    NEW.status_version:=OLD.status_version+1;
  ELSE
    NEW.status_version:=OLD.status_version;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_payment_refund_status_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.enqueue_booking_refund_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE
  v_event_type text;
  v_gym_goer_id uuid;
  v_scheduled_start timestamptz;
BEGIN
  IF TG_OP='UPDATE' AND NEW.refund_status IS NOT DISTINCT FROM OLD.refund_status THEN RETURN NEW; END IF;
  v_event_type:=CASE NEW.refund_status
    WHEN 'awaiting_review' THEN 'refund_initiated'
    WHEN 'approved' THEN 'refund_approved'
    WHEN 'awaiting_integration' THEN 'refund_awaiting_integration'
    WHEN 'processing' THEN 'refund_processing'
    WHEN 'completed' THEN 'refund_completed'
    WHEN 'failed' THEN 'refund_failed'
    WHEN 'rejected' THEN 'refund_rejected'
    WHEN 'reversed' THEN 'refund_reversed'
    ELSE NULL END;
  IF v_event_type IS NULL THEN RETURN NEW; END IF;
  SELECT b.gym_goer_id,b.scheduled_start INTO v_gym_goer_id,v_scheduled_start
  FROM public.trainer_bookings AS b WHERE b.id=NEW.booking_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cannot enqueue refund notification: booking % was not found.',NEW.booking_id; END IF;
  INSERT INTO public.notification_outbox(event_type,recipient_id,entity_type,entity_id,payload,idempotency_key)
  VALUES(v_event_type,v_gym_goer_id,'booking',NEW.booking_id,
    pg_catalog.jsonb_build_object('booking_id',NEW.booking_id,'refund_id',NEW.id,
      'payment_id',NEW.payment_id,'refund_amount',NEW.refund_amount,'currency',NEW.currency,
      'refund_status',NEW.refund_status,'status_version',NEW.status_version,'scheduled_start',v_scheduled_start),
    'refund:'||NEW.id::text||':'||NEW.status_version::text||':'||NEW.refund_status)
  ON CONFLICT(idempotency_key) DO NOTHING;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reject_financial_history_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $function$
BEGIN
  RAISE EXCEPTION 'Financial history table % is append-only.',TG_TABLE_NAME USING ERRCODE='23514';
END;
$function$;

-- Match production ownership and direct-execution restrictions.
ALTER FUNCTION public.increment_refund_status_version()
OWNER TO postgres;
REVOKE ALL ON FUNCTION public.increment_refund_status_version()
FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.enforce_payment_refund_status_transition()
OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_payment_refund_status_transition()
FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.enqueue_booking_refund_notification()
OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_booking_refund_notification()
FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.reject_financial_history_mutation()
OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reject_financial_history_mutation()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER booking_cancellations_append_only
BEFORE UPDATE OR DELETE ON public.booking_cancellations
FOR EACH ROW
EXECUTE FUNCTION public.reject_financial_history_mutation();

CREATE TRIGGER increment_refund_status_version_before_update
BEFORE INSERT OR UPDATE ON public.payment_refunds
FOR EACH ROW EXECUTE FUNCTION public.increment_refund_status_version();
CREATE TRIGGER payment_refunds_status_transition
BEFORE UPDATE ON public.payment_refunds
FOR EACH ROW EXECUTE FUNCTION public.enforce_payment_refund_status_transition();
CREATE TRIGGER enqueue_booking_refund_notification_after_change
AFTER INSERT OR UPDATE ON public.payment_refunds
FOR EACH ROW EXECUTE FUNCTION public.enqueue_booking_refund_notification();
CREATE TRIGGER refund_audit_logs_append_only
BEFORE UPDATE OR DELETE ON public.refund_audit_logs
FOR EACH ROW EXECUTE FUNCTION public.reject_financial_history_mutation();

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trainer_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cancellation_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_outbox ENABLE ROW LEVEL SECURITY;

-- Test-only owner execution is intentional. Production grants/policies are NOT reproduced
-- here; the consolidated migration performs its own explicit ACL hardening assertions.

COMMIT;
