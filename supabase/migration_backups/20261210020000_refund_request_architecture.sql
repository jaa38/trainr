-- TRAINR refund request architecture: stage 1
-- Adds request history and links without replacing RPCs or executing refunds.
BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.payment_refunds
    WHERE refund_status NOT IN ('awaiting_review', 'approved', 'rejected')
  ) THEN
    RAISE EXCEPTION 'Unexpected payment_refunds status; migration stopped.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.refund_reviews rr
    LEFT JOIN public.payment_refunds pr ON pr.id = rr.refund_id
    WHERE pr.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Orphaned refund review found; migration stopped.';
  END IF;
END;
$$;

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
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  CONSTRAINT refund_requests_cancellation_booking_fkey
    FOREIGN KEY (cancellation_id, booking_id)
    REFERENCES public.booking_cancellations(id, booking_id) ON DELETE RESTRICT,
  CONSTRAINT refund_requests_payment_booking_fkey
    FOREIGN KEY (payment_id, booking_id)
    REFERENCES public.booking_payments(id, booking_id) ON DELETE RESTRICT,
  CONSTRAINT refund_requests_submitted_by_fkey
    FOREIGN KEY (submitted_by) REFERENCES public.profiles(id) ON DELETE RESTRICT,
  CONSTRAINT refund_requests_amount_check
    CHECK (original_amount > 0 AND requested_amount > 0 AND requested_amount <= original_amount),
  CONSTRAINT refund_requests_percentage_check
    CHECK (refund_percentage > 0 AND refund_percentage <= 100),
  CONSTRAINT refund_requests_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT refund_requests_status_check
    CHECK (request_status IN ('awaiting_review', 'approved', 'rejected')),
  CONSTRAINT refund_requests_reason_check
    CHECK (length(btrim(request_reason)) BETWEEN 1 AND 500),
  CONSTRAINT refund_requests_status_version_check CHECK (status_version >= 1),
  CONSTRAINT refund_requests_idempotency_key_key UNIQUE (idempotency_key)
);

CREATE INDEX refund_requests_booking_created_at_idx
  ON public.refund_requests (booking_id, created_at DESC);
CREATE INDEX refund_requests_payment_created_at_idx
  ON public.refund_requests (payment_id, created_at DESC);
CREATE INDEX refund_requests_cancellation_created_at_idx
  ON public.refund_requests (cancellation_id, created_at DESC);

CREATE UNIQUE INDEX refund_requests_one_active_per_cancellation
  ON public.refund_requests (cancellation_id)
  WHERE request_status IN ('awaiting_review', 'approved');
CREATE UNIQUE INDEX refund_requests_one_active_per_payment
  ON public.refund_requests (payment_id)
  WHERE request_status IN ('awaiting_review', 'approved');

ALTER TABLE public.payment_refunds
  ADD COLUMN refund_request_id uuid,
  ADD COLUMN legacy_request_only boolean NOT NULL DEFAULT false;
ALTER TABLE public.payment_refunds
  ADD CONSTRAINT payment_refunds_refund_request_id_fkey
  FOREIGN KEY (refund_request_id) REFERENCES public.refund_requests(id) ON DELETE RESTRICT;

ALTER TABLE public.refund_reviews ADD COLUMN request_id uuid;
ALTER TABLE public.refund_reviews
  ADD CONSTRAINT refund_reviews_request_id_fkey
  FOREIGN KEY (request_id) REFERENCES public.refund_requests(id) ON DELETE RESTRICT;

-- Existing reviews retain refund_id and are linked to their backfilled request.
-- New reviews are request-centric and therefore may have refund_id = NULL.
ALTER TABLE public.refund_reviews
  ALTER COLUMN refund_id DROP NOT NULL;
ALTER TABLE public.refund_reviews
  DROP CONSTRAINT refund_reviews_refund_id_key;

CREATE UNIQUE INDEX refund_reviews_one_legacy_review_per_refund
  ON public.refund_reviews (refund_id)
  WHERE refund_id IS NOT NULL;
CREATE UNIQUE INDEX refund_reviews_one_review_per_request
  ON public.refund_reviews (request_id)
  WHERE request_id IS NOT NULL;

-- Preserve original request UUIDs, submitters, reasons, amounts and timestamps.
INSERT INTO public.refund_requests (
  id, cancellation_id, booking_id, payment_id, submitted_by, request_reason,
  original_amount, refund_percentage, requested_amount, currency, request_status,
  idempotency_key, status_version, created_at, updated_at
)
SELECT
  id, cancellation_id, booking_id, payment_id, initiated_by, refund_reason,
  original_amount, refund_percentage, refund_amount, currency, refund_status,
  idempotency_key, status_version, created_at, updated_at
FROM public.payment_refunds;

-- All pre-existing rows are request history, including approved requests.
-- Approval alone is not evidence that a provider refund was executed.
UPDATE public.payment_refunds
SET refund_request_id = id, legacy_request_only = true;

-- Temporarily remove only the immutable-row trigger so the migration can
-- attach each historical review to its backfilled request. The trigger is
-- recreated immediately afterwards; normal application writes remain immutable.
DROP TRIGGER refund_reviews_prevent_mutation ON public.refund_reviews;

UPDATE public.refund_reviews SET request_id = refund_id;

CREATE TRIGGER refund_reviews_prevent_mutation
  BEFORE UPDATE OR DELETE ON public.refund_reviews
  FOR EACH ROW EXECUTE FUNCTION public.prevent_refund_review_mutation();

CREATE TABLE public.refund_request_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.refund_requests(id) ON DELETE RESTRICT,
  actor_id uuid,
  action text NOT NULL,
  previous_status text,
  new_status text,
  remarks text,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);
CREATE INDEX refund_request_audit_logs_request_created_at_idx
  ON public.refund_request_audit_logs (request_id, created_at);

-- Copy audit history, preserving audit UUIDs and timestamps; original rows remain.
INSERT INTO public.refund_request_audit_logs (
  id, request_id, actor_id, action, previous_status, new_status, remarks, created_at
)
SELECT id, refund_id, actor_id, action, previous_status, new_status, remarks, created_at
FROM public.refund_audit_logs;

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
CREATE UNIQUE INDEX payment_refunds_one_per_refund_request
  ON public.payment_refunds (refund_request_id)
  WHERE refund_request_id IS NOT NULL AND legacy_request_only = false;

ALTER TABLE public.refund_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refund_request_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY refund_requests_read_submitter
  ON public.refund_requests
  FOR SELECT TO authenticated
  USING (submitted_by = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.refund_requests FROM anon, authenticated;
GRANT SELECT ON TABLE public.refund_requests TO authenticated;
GRANT ALL ON TABLE public.refund_requests TO service_role;

REVOKE ALL ON TABLE public.refund_request_audit_logs FROM anon, authenticated;
GRANT ALL ON TABLE public.refund_request_audit_logs TO service_role;

GRANT SELECT ON TABLE public.refund_reviews TO service_role;

CREATE TRIGGER refund_request_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.refund_request_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.reject_financial_history_mutation();

DO $$
DECLARE
  old_count bigint;
  request_count bigint;
  review_count bigint;
  old_audit_count bigint;
  request_audit_count bigint;
BEGIN
  SELECT count(*) INTO old_count FROM public.payment_refunds;
  SELECT count(*) INTO request_count FROM public.refund_requests;
  SELECT count(*) INTO review_count FROM public.refund_reviews WHERE request_id IS NOT NULL;
  SELECT count(*) INTO old_audit_count FROM public.refund_audit_logs;
  SELECT count(*) INTO request_audit_count FROM public.refund_request_audit_logs;

  IF old_count <> request_count THEN
    RAISE EXCEPTION 'Request backfill mismatch: payment_refunds %, refund_requests %',
      old_count, request_count;
  END IF;
  IF review_count <> (
    SELECT count(*) FROM public.refund_reviews
  ) THEN
    RAISE EXCEPTION 'Review backfill mismatch: not every existing review was linked.';
  END IF;
  IF old_audit_count <> request_audit_count THEN
    RAISE EXCEPTION 'Audit backfill mismatch: original %, copied %',
      old_audit_count, request_audit_count;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.payment_refunds
    WHERE refund_request_id IS DISTINCT FROM id OR legacy_request_only IS DISTINCT FROM true
  ) THEN
    RAISE EXCEPTION 'Legacy refund linkage/flag verification failed.';
  END IF;
END;
$$;

COMMENT ON TABLE public.refund_requests IS
  'Gym-goer submitted refund requests. Each distinct submission has its own UUID; rejected submissions remain in history.';
COMMENT ON COLUMN public.payment_refunds.legacy_request_only IS
  'True for historical payment_refunds rows retained only as legacy request history; false for actual financial refund lifecycle records.';
COMMENT ON COLUMN public.payment_refunds.refund_request_id IS
  'Originating refund request UUID for a financial refund; legacy rows link to their backfilled request UUID.';
COMMENT ON COLUMN public.refund_reviews.request_id IS
  'Canonical refund request UUID for this immutable reviewer decision; legacy refund_id remains for compatibility.';

COMMIT;
