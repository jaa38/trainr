-- TRAINR Sprint 12A — REFUND REQUEST LIFECYCLE REVIEW DRAFT.
-- NOT APPROVED FOR EXECUTION. This draft is a schema + historical backfill +
-- submission-RPC foundation only. It does NOT yet implement the request-based
-- reviewer RPC, approved-request financial-row creation, or replacement
-- financial/request notification triggers. Do not apply to any database.
-- Provider refund execution remains out of scope.

BEGIN;

-- Fail closed if this migration has already been partially or fully applied.
DO $migration_preflight$
DECLARE
  v_refund_count bigint;
  v_review_count bigint;
BEGIN
  IF to_regclass('public.refund_requests') IS NOT NULL THEN
    RAISE EXCEPTION 'public.refund_requests already exists; refusing to run this migration.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'payment_refunds'
      AND column_name IN ('refund_request_id', 'legacy_request_only')
  ) THEN
    RAISE EXCEPTION 'payment_refunds already contains refund-request migration columns.';
  END IF;

  SELECT count(*) INTO v_refund_count FROM public.payment_refunds;
  SELECT count(*) INTO v_review_count FROM public.refund_reviews;

  IF v_review_count > v_refund_count THEN
    RAISE EXCEPTION
      'More review rows (%) than legacy refund rows (%); manual reconciliation required.',
      v_review_count, v_refund_count;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.refund_reviews rr
    LEFT JOIN public.payment_refunds pr ON pr.id = rr.refund_id
    WHERE pr.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Orphaned refund review found; migration stopped.';
  END IF;

  -- The legacy status mapping below deliberately preserves all existing
  -- financial statuses while translating them to request-level decisions.
  IF EXISTS (
    SELECT 1
    FROM public.payment_refunds
    WHERE refund_status NOT IN (
      'awaiting_review', 'approved', 'rejected', 'awaiting_integration',
      'processing', 'completed', 'failed', 'reversed'
    )
  ) THEN
    RAISE EXCEPTION 'Unexpected payment_refunds status; manual mapping required.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.refund_reviews
    GROUP BY refund_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Multiple legacy reviews exist for one refund; manual reconciliation required.';
  END IF;

  -- Do not proceed if the proposed active-request uniqueness would fail.
  IF EXISTS (
    SELECT 1
    FROM public.payment_refunds
    WHERE refund_status IN ('awaiting_review', 'approved')
    GROUP BY cancellation_id
    HAVING count(*) > 1
  ) OR EXISTS (
    SELECT 1
    FROM public.payment_refunds
    WHERE refund_status IN ('awaiting_review', 'approved')
    GROUP BY payment_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate active legacy requests found; manual reconciliation required.';
  END IF;
END;
$migration_preflight$;

-- A request is a user's submission. Its decision status is intentionally
-- separate from the status of any eventual financial refund.
CREATE TABLE public.refund_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cancellation_id uuid NOT NULL,
  booking_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  submitted_by uuid NOT NULL,
  request_reason text NOT NULL,
  original_amount numeric NOT NULL,
  refund_percentage numeric NOT NULL,
  requested_amount numeric NOT NULL,
  currency text NOT NULL,
  request_status text NOT NULL DEFAULT 'awaiting_review',
  idempotency_key uuid NOT NULL DEFAULT gen_random_uuid(),
  status_version integer NOT NULL DEFAULT 1,
  payment_refund_id uuid,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT transaction_timestamp(),

  CONSTRAINT refund_requests_cancellation_booking_fkey
    FOREIGN KEY (cancellation_id, booking_id)
    REFERENCES public.booking_cancellations (id, booking_id)
    ON DELETE RESTRICT,
  CONSTRAINT refund_requests_payment_booking_fkey
    FOREIGN KEY (payment_id, booking_id)
    REFERENCES public.booking_payments (id, booking_id)
    ON DELETE RESTRICT,
  CONSTRAINT refund_requests_submitted_by_fkey
    FOREIGN KEY (submitted_by)
    REFERENCES public.profiles (id)
    ON DELETE RESTRICT,
  CONSTRAINT refund_requests_amount_check
    CHECK (
      original_amount > 0
      AND requested_amount > 0
      AND requested_amount <= original_amount
    ),
  CONSTRAINT refund_requests_percentage_check
    CHECK (refund_percentage > 0 AND refund_percentage <= 100),
  CONSTRAINT refund_requests_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT refund_requests_status_check
    CHECK (request_status IN ('awaiting_review', 'approved', 'rejected')),
  CONSTRAINT refund_requests_reason_check
    CHECK (length(btrim(request_reason)) BETWEEN 1 AND 500),
  CONSTRAINT refund_requests_status_version_check
    CHECK (status_version >= 1),
  CONSTRAINT refund_requests_idempotency_key_key
    UNIQUE (idempotency_key),
  CONSTRAINT refund_requests_payment_refund_id_key
    UNIQUE (payment_refund_id),
  CONSTRAINT refund_requests_payment_refund_id_fkey
    FOREIGN KEY (payment_refund_id)
    REFERENCES public.payment_refunds (id)
    ON DELETE RESTRICT
);

CREATE INDEX refund_requests_booking_created_at_idx
  ON public.refund_requests (booking_id, created_at DESC);
CREATE INDEX refund_requests_payment_created_at_idx
  ON public.refund_requests (payment_id, created_at DESC);
CREATE INDEX refund_requests_cancellation_created_at_idx
  ON public.refund_requests (cancellation_id, created_at DESC);

-- The existing four historical rows are backfilled before active-request
-- indexes are enabled. Rejected requests remain in history; awaiting_review
-- and approved requests remain active until explicitly reconciled/reviewed.
ALTER TABLE public.payment_refunds
  ADD COLUMN refund_request_id uuid,
  ADD COLUMN legacy_request_only boolean NOT NULL DEFAULT true;

ALTER TABLE public.payment_refunds
  ADD CONSTRAINT payment_refunds_refund_request_id_fkey
  FOREIGN KEY (refund_request_id)
  REFERENCES public.refund_requests (id)
  ON DELETE RESTRICT;

-- Legacy statuses are mapped to request decisions only. The original
-- payment_refunds.refund_status values are never rewritten.
INSERT INTO public.refund_requests (
  id,
  cancellation_id,
  booking_id,
  payment_id,
  submitted_by,
  request_reason,
  original_amount,
  refund_percentage,
  requested_amount,
  currency,
  request_status,
  idempotency_key,
  status_version,
  payment_refund_id,
  created_at,
  updated_at
)
SELECT
  pr.id,
  pr.cancellation_id,
  pr.booking_id,
  pr.payment_id,
  pr.initiated_by,
  pr.refund_reason,
  pr.original_amount,
  pr.refund_percentage,
  pr.refund_amount,
  pr.currency,
  CASE pr.refund_status
    WHEN 'awaiting_review' THEN 'awaiting_review'
    WHEN 'rejected' THEN 'rejected'
    ELSE 'approved'
  END,
  pr.idempotency_key,
  pr.status_version,
  NULL, -- Historical approvals are not proof of a financial execution.
  pr.created_at,
  pr.updated_at
FROM public.payment_refunds pr;

-- Link old payment_refunds rows to their historical request UUIDs, but mark
-- them request-history-only. No legacy row is treated as a new financial
-- refund, regardless of whether its old status was approved or completed.
UPDATE public.payment_refunds
SET refund_request_id = id,
    legacy_request_only = true;

-- New financial rows should default to non-legacy. The RPC/trigger migration
-- will explicitly set and validate the request linkage before creating one.
ALTER TABLE public.payment_refunds
  ALTER COLUMN legacy_request_only SET DEFAULT false;

-- Preserve the old refund_id relationship for compatibility while making
-- request_id the canonical relationship for new review decisions.
ALTER TABLE public.refund_reviews
  ADD COLUMN request_id uuid;

ALTER TABLE public.refund_reviews
  ADD CONSTRAINT refund_reviews_request_id_fkey
  FOREIGN KEY (request_id)
  REFERENCES public.refund_requests (id)
  ON DELETE RESTRICT;

ALTER TABLE public.refund_reviews
  ALTER COLUMN refund_id DROP NOT NULL;

-- Temporarily disable only the immutable-review trigger while attaching
-- the canonical request FK. Recreate it immediately in the same transaction.
DROP TRIGGER refund_reviews_prevent_mutation ON public.refund_reviews;

UPDATE public.refund_reviews
SET request_id = refund_id;

CREATE TRIGGER refund_reviews_prevent_mutation
  BEFORE UPDATE OR DELETE ON public.refund_reviews
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_refund_review_mutation();

-- Replace the former all-row uniqueness with explicit legacy and request
-- uniqueness. Historical review rows retain their original refund_id.
ALTER TABLE public.refund_reviews
  DROP CONSTRAINT refund_reviews_refund_id_key;

CREATE UNIQUE INDEX refund_reviews_one_legacy_review_per_refund
  ON public.refund_reviews (refund_id)
  WHERE refund_id IS NOT NULL;
CREATE UNIQUE INDEX refund_reviews_one_review_per_request
  ON public.refund_reviews (request_id)
  WHERE request_id IS NOT NULL;

-- Keep financial audit history exclusively in refund_audit_logs.
-- Do not copy financial lifecycle events into request history: the two logs
-- describe different entities and must not be conflated.
CREATE TABLE public.refund_request_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL
    REFERENCES public.refund_requests (id)
    ON DELETE RESTRICT,
  actor_id uuid,
  action text NOT NULL,
  previous_status text,
  new_status text,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);

CREATE INDEX refund_request_audit_logs_request_created_at_idx
  ON public.refund_request_audit_logs (request_id, created_at);

-- Import one request-origin event for every historical row. If a historical
-- immutable review exists, also import its decision as a request audit event.
-- Original financial audit rows, IDs and timestamps remain untouched.
INSERT INTO public.refund_request_audit_logs (
  request_id, actor_id, action, previous_status, new_status, remarks, created_at
)
SELECT
  rr.id,
  rr.submitted_by,
  'legacy_request_imported',
  NULL,
  rr.request_status,
  'Historical request reconstructed from the pre-separation payment_refunds record; no provider outcome inferred.',
  rr.created_at
FROM public.refund_requests rr;

INSERT INTO public.refund_request_audit_logs (
  request_id, actor_id, action, previous_status, new_status, remarks, created_at
)
SELECT
  rv.request_id,
  rv.reviewer_id,
  CASE rv.decision
    WHEN 'approved' THEN 'refund_request_approved'
    ELSE 'refund_request_rejected'
  END,
  'awaiting_review',
  rv.decision,
  rv.decision_reason,
  rv.reviewed_at
FROM public.refund_reviews rv
WHERE rv.request_id IS NOT NULL;

-- Add the reverse link only after the request table exists. It is populated
-- for future financial refunds by the controlled reviewer/financial RPC.
-- Historical payment_refunds rows deliberately remain request-only.

-- Keep uniqueness for actual financial refunds while allowing historical
-- request-only rows to coexist with a later, properly approved financial row.
ALTER TABLE public.payment_refunds
  DROP CONSTRAINT payment_refunds_cancellation_id_key;
ALTER TABLE public.payment_refunds
  DROP CONSTRAINT payment_refunds_one_per_payment;

CREATE UNIQUE INDEX payment_refunds_one_financial_refund_per_cancellation
  ON public.payment_refunds (cancellation_id)
  WHERE legacy_request_only = false;
CREATE UNIQUE INDEX payment_refunds_one_financial_refund_per_payment
  ON public.payment_refunds (payment_id)
  WHERE legacy_request_only = false;
CREATE UNIQUE INDEX payment_refunds_one_financial_refund_per_request
  ON public.payment_refunds (refund_request_id)
  WHERE refund_request_id IS NOT NULL AND legacy_request_only = false;

-- A request can have only one active review lifecycle per cancellation/payment.
CREATE UNIQUE INDEX refund_requests_one_active_per_cancellation
  ON public.refund_requests (cancellation_id)
  WHERE request_status IN ('awaiting_review', 'approved');
CREATE UNIQUE INDEX refund_requests_one_active_per_payment
  ON public.refund_requests (payment_id)
  WHERE request_status IN ('awaiting_review', 'approved');

-- Participant read access mirrors the existing payment_refunds participant
-- model: gym-goer and trainer can see requests for their own booking.
ALTER TABLE public.refund_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_request_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY refund_requests_read_booking_participants
  ON public.refund_requests
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.trainer_bookings tb
      WHERE tb.id = refund_requests.booking_id
        AND (
          tb.gym_goer_id = (SELECT auth.uid())
          OR tb.trainer_id = (SELECT auth.uid())
        )
    )
  );

REVOKE ALL ON TABLE public.refund_requests FROM anon, authenticated;
GRANT SELECT ON TABLE public.refund_requests TO authenticated;
GRANT ALL ON TABLE public.refund_requests TO service_role;

REVOKE ALL ON TABLE public.refund_request_audit_logs FROM anon, authenticated;
GRANT ALL ON TABLE public.refund_request_audit_logs TO service_role;

-- Keep review decisions non-writable by clients. The reviewer RPC migration
-- will own the controlled insert path.
REVOKE ALL ON TABLE public.refund_reviews FROM anon, authenticated;
GRANT SELECT ON TABLE public.refund_reviews TO service_role;

CREATE TRIGGER refund_request_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.refund_request_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_financial_history_mutation();

-- Validate the backfill without assuming a fixed number of historical rows.
DO $backfill_validation$
DECLARE
  v_legacy_count bigint;
  v_request_count bigint;
  v_review_count bigint;
  v_linked_review_count bigint;
  v_financial_audit_count bigint;
  v_expected_request_audit_count bigint;
  v_request_audit_count bigint;
BEGIN
  SELECT count(*) INTO v_legacy_count FROM public.payment_refunds;
  SELECT count(*) INTO v_request_count FROM public.refund_requests;
  SELECT count(*) INTO v_review_count FROM public.refund_reviews;
  SELECT count(*) INTO v_linked_review_count
  FROM public.refund_reviews
  WHERE request_id IS NOT NULL;
  SELECT count(*) INTO v_financial_audit_count FROM public.refund_audit_logs;
  SELECT
    (SELECT count(*) FROM public.refund_requests)
    + (SELECT count(*) FROM public.refund_reviews WHERE request_id IS NOT NULL)
  INTO v_expected_request_audit_count;
  SELECT count(*) INTO v_request_audit_count FROM public.refund_request_audit_logs;

  IF v_legacy_count <> v_request_count THEN
    RAISE EXCEPTION
      'Request backfill mismatch: payment_refunds %, refund_requests %',
      v_legacy_count, v_request_count;
  END IF;

  IF v_review_count <> v_linked_review_count THEN
    RAISE EXCEPTION
      'Review backfill mismatch: total %, linked %',
      v_review_count, v_linked_review_count;
  END IF;

  IF v_request_audit_count <> v_expected_request_audit_count THEN
    RAISE EXCEPTION
      'Request audit import mismatch: expected %, found %',
      v_expected_request_audit_count, v_request_audit_count;
  END IF;

  -- The migration must not alter the existing financial audit row count.
  IF (SELECT count(*) FROM public.refund_audit_logs) <> v_financial_audit_count THEN
    RAISE EXCEPTION 'Financial audit history changed during request backfill.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.payment_refunds pr
    LEFT JOIN public.refund_requests rr ON rr.id = pr.id
    WHERE rr.id IS NULL
       OR pr.refund_request_id IS DISTINCT FROM pr.id
       OR pr.legacy_request_only IS DISTINCT FROM true
       OR rr.payment_refund_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Legacy request/financial separation validation failed.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.refund_reviews rv
    WHERE rv.request_id IS DISTINCT FROM rv.refund_id
  ) THEN
    RAISE EXCEPTION 'Historical review request linkage validation failed.';
  END IF;
END;
$backfill_validation$;

COMMENT ON TABLE public.refund_requests IS
  'Gym-goer-submitted refund requests. Each distinct submission has its own UUID; rejected submissions remain in history. Request approval is not proof of provider execution.';
COMMENT ON COLUMN public.refund_requests.payment_refund_id IS
  'Nullable link to the separate financial refund record created through the controlled approval workflow.';
COMMENT ON COLUMN public.payment_refunds.legacy_request_only IS
  'True for historical payment_refunds rows retained as request history only; false for financial refund lifecycle records.';
COMMENT ON COLUMN public.payment_refunds.refund_request_id IS
  'Originating refund request UUID for a financial refund; historical rows link to their backfilled request UUID.';
COMMENT ON COLUMN public.refund_reviews.request_id IS
  'Canonical refund request UUID for this immutable reviewer decision; legacy refund_id remains for compatibility.';
COMMENT ON TABLE public.refund_request_audit_logs IS
  'Append-only audit history for refund request creation, review decisions, resubmission and financial-refund linkage.';


-- FOUNDATION ONLY: this replaces the legacy submission RPC with a
-- request-only contract. Do not apply until the missing reviewer RPC,
-- financial-row validation/creation, and notification-trigger changes have
-- been implemented and reviewed in the same migration.
DROP FUNCTION public.initiate_booking_refund(uuid, text);

CREATE FUNCTION public.initiate_booking_refund(
  p_cancellation_id uuid,
  p_refund_reason text,
  p_idempotency_key uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_user_role text;
  v_reason text;
  v_existing_request public.refund_requests%ROWTYPE;
  v_cancellation public.booking_cancellations%ROWTYPE;
  v_booking public.trainer_bookings%ROWTYPE;
  v_booking_id uuid;
  v_payment public.booking_payments%ROWTYPE;
  v_request_id uuid;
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
     OR p_idempotency_key IS NULL
     OR v_reason IS NULL
     OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION
      'A cancellation ID, idempotency key and refund reason (up to 500 characters) are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize retries using the same key before checking its original request.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'refund-request-idempotency:' || p_idempotency_key::text,
      0
    )
  );

  SELECT rr.*
  INTO v_existing_request
  FROM public.refund_requests AS rr
  WHERE rr.idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_request.submitted_by IS DISTINCT FROM v_user_id
       OR v_existing_request.cancellation_id IS DISTINCT FROM p_cancellation_id
       OR v_existing_request.request_reason IS DISTINCT FROM v_reason THEN
      RAISE EXCEPTION
        'This idempotency key has already been used for a different refund request.'
        USING ERRCODE = '23505';
    END IF;

    -- An exact retry returns the original ID even if the request has since
    -- been approved or rejected, or eligibility has subsequently changed.
    RETURN v_existing_request.id;
  END IF;

  SELECT cancellation.booking_id
  INTO v_booking_id
  FROM public.booking_cancellations AS cancellation
  WHERE cancellation.id = p_cancellation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cancellation record not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Preserve the existing booking-level serialization used by the live RPC.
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
    RAISE EXCEPTION 'Cancellation record not found for this booking.'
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
    RAISE EXCEPTION 'This cancellation has no eligible refund.'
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

  -- Includes backfilled legacy approved requests. Those records continue to
  -- block a new request until explicitly reconciled; rejected history does not.
  IF EXISTS (
    SELECT 1
    FROM public.refund_requests AS active_request
    WHERE active_request.request_status IN ('awaiting_review', 'approved')
      AND (
        active_request.cancellation_id = v_cancellation.id
        OR active_request.payment_id = v_payment.id
      )
  ) THEN
    RAISE EXCEPTION
      'An active refund request already exists for this cancellation or payment.'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.refund_requests (
    cancellation_id,
    booking_id,
    payment_id,
    submitted_by,
    request_reason,
    original_amount,
    refund_percentage,
    requested_amount,
    currency,
    request_status,
    idempotency_key,
    status_version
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
    p_idempotency_key,
    1
  )
  RETURNING id INTO v_request_id;

  INSERT INTO public.refund_request_audit_logs (
    request_id,
    actor_id,
    action,
    previous_status,
    new_status,
    remarks
  )
  VALUES (
    v_request_id,
    v_user_id,
    'refund_request_created',
    NULL,
    'awaiting_review',
    v_reason
  );

  -- Request notification is separate from the payment_refunds financial
  -- notification trigger. All three writes commit or roll back together.
  INSERT INTO public.notification_outbox (
    event_type,
    recipient_id,
    entity_type,
    entity_id,
    payload,
    idempotency_key
  )
  VALUES (
    'refund_initiated',
    v_user_id,
    'booking',
    v_booking.id,
    pg_catalog.jsonb_build_object(
      'booking_id', v_booking.id,
      'refund_id', v_request_id,
      'refund_request_id', v_request_id,
      'payment_refund_id', NULL,
      'payment_id', v_payment.id,
      'refund_amount', v_cancellation.eligible_refund_amount,
      'currency', v_payment.currency,
      'request_status', 'awaiting_review',
      'refund_status', NULL,
      'status_version', 1,
      'scheduled_start', v_booking.scheduled_start
    ),
    'refund-request:' || v_request_id::text || ':1:awaiting_review'
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN v_request_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.initiate_booking_refund(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.initiate_booking_refund(uuid, text, uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.initiate_booking_refund(uuid, text, uuid)
  TO postgres;

COMMENT ON FUNCTION public.initiate_booking_refund(uuid, text, uuid) IS
  'Creates a gym-goer refund request only. Returns refund_requests.id; does not create a financial refund or call a payment provider.';

COMMIT;
