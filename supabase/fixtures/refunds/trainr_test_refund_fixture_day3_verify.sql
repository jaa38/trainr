-- TRAINR Sprint 16 — Day 3 final fixture verification.
-- Target ONLY: trainr-test / qlkxkemyvrlljohgrvox.
-- READ ONLY: SELECT statements and assertions only.
-- Preserves the single tested attempt and append-only event.
-- No provider refund is submitted by this script.

DO $verify$
DECLARE
  v_count bigint;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION
      'Expected SQL Editor postgres context; current_user=%', current_user;
  END IF;

  -- Parent refund: original financial identity remains unchanged.
  SELECT count(*) INTO v_count
  FROM public.payment_refunds
  WHERE id = '00000000-0000-4000-8000-000000000016'
    AND refund_status = 'awaiting_integration'
    AND refund_amount = 2500
    AND original_amount = 2500
    AND refund_percentage = 100
    AND currency = 'NGN'
    AND provider = 'paystack'
    AND provider_reference IS NULL
    AND status_version = 1
    AND cancellation_id = '16000000-0000-4000-8000-000000000030'
    AND booking_id = '16000000-0000-4000-8000-000000000010'
    AND payment_id = '16000000-0000-4000-8000-000000000020'
    AND initiated_by = '16000000-0000-4000-8000-000000000001'
    AND idempotency_key = '16000000-0000-4000-8000-000000000040';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Parent refund verification failed; matching rows=%', v_count;
  END IF;

  -- Exactly one retained queued attempt; no provider submission references.
  SELECT count(*) INTO v_count
  FROM public.payment_refund_attempts
  WHERE id = 'b3843d90-481b-41f1-b64f-d3e08effcf20'
    AND refund_id = '00000000-0000-4000-8000-000000000016'
    AND attempt_number = 1
    AND provider = 'paystack'
    AND amount = 2500
    AND currency = 'NGN'
    AND attempt_status = 'queued'
    AND provider_reference IS NULL
    AND transaction_reference IS NULL;

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Retained attempt verification failed; matching rows=%', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.payment_refund_attempts
  WHERE refund_id = '00000000-0000-4000-8000-000000000016';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one attempt for fixture refund; found %', v_count;
  END IF;

  -- Exactly one immutable attempt_created event.
  SELECT count(*) INTO v_count
  FROM public.payment_refund_attempt_events
  WHERE id = 'ac2b222e-ea77-499c-b524-d5ea78abd53f'
    AND attempt_id = 'b3843d90-481b-41f1-b64f-d3e08effcf20'
    AND event_sequence = 27
    AND event_type = 'attempt_created'
    AND previous_status IS NULL
    AND new_status = 'queued'
    AND provider_reference IS NULL
    AND transaction_reference IS NULL
    AND provider_status IS NULL
    AND submitted_at IS NULL
    AND failure_confirmed_at IS NULL
    AND last_reconciled_at IS NULL
    AND event_source = 'database_attempt_trigger';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Retained attempt event verification failed; matching rows=%', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.payment_refund_attempt_events e
  JOIN public.payment_refund_attempts a ON a.id = e.attempt_id
  WHERE a.refund_id = '00000000-0000-4000-8000-000000000016';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one event for fixture refund; found %', v_count;
  END IF;

  -- Supporting booking, payment, cancellation and profiles.
  SELECT count(*) INTO v_count
  FROM public.trainer_bookings
  WHERE id = '16000000-0000-4000-8000-000000000010'
    AND status = 'cancelled'
    AND gym_goer_id = '16000000-0000-4000-8000-000000000001';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Fixture booking verification failed; matching rows=%', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.booking_payments
  WHERE id = '16000000-0000-4000-8000-000000000020'
    AND booking_id = '16000000-0000-4000-8000-000000000010'
    AND status = 'successful';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Fixture payment verification failed; matching rows=%', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.booking_cancellations
  WHERE id = '16000000-0000-4000-8000-000000000030'
    AND booking_id = '16000000-0000-4000-8000-000000000010'
    AND payment_id = '16000000-0000-4000-8000-000000000020'
    AND cancelled_by = '16000000-0000-4000-8000-000000000001'
    AND cancellation_type = 'gym_goer_initiated'
    AND policy_version_id IS NULL;

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Fixture cancellation verification failed; matching rows=%', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.profiles
  WHERE id IN (
    '16000000-0000-4000-8000-000000000001',
    '16000000-0000-4000-8000-000000000002'
  );

  IF v_count <> 2 THEN
    RAISE EXCEPTION 'Expected two fixture profiles; found %', v_count;
  END IF;

  -- No audit or notification records are expected in this fixture state.
  SELECT count(*) INTO v_count
  FROM public.refund_audit_logs
  WHERE refund_id = '00000000-0000-4000-8000-000000000016';

  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Unexpected fixture refund audit rows: %', v_count;
  END IF;

  SELECT count(*) INTO v_count
  FROM public.notification_outbox;

  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Expected empty notification outbox; found % rows', v_count;
  END IF;

  RAISE NOTICE
    'Day 3 fixture verified. One queued attempt and one attempt_created event retained. No provider refund submitted.';
END;
$verify$;

-- Read-only fixture-scoped inventory for manual review.
SELECT 'parent_refund' AS fixture_component, count(*) AS actual_rows, 1 AS expected_rows
FROM public.payment_refunds
WHERE id = '00000000-0000-4000-8000-000000000016'

UNION ALL

SELECT 'refund_attempt', count(*), 1
FROM public.payment_refund_attempts
WHERE refund_id = '00000000-0000-4000-8000-000000000016'

UNION ALL

SELECT 'attempt_event', count(*), 1
FROM public.payment_refund_attempt_events e
JOIN public.payment_refund_attempts a ON a.id = e.attempt_id
WHERE a.refund_id = '00000000-0000-4000-8000-000000000016'

UNION ALL

SELECT 'booking', count(*), 1
FROM public.trainer_bookings
WHERE id = '16000000-0000-4000-8000-000000000010'

UNION ALL

SELECT 'booking_payment', count(*), 1
FROM public.booking_payments
WHERE id = '16000000-0000-4000-8000-000000000020'

UNION ALL

SELECT 'booking_cancellation', count(*), 1
FROM public.booking_cancellations
WHERE id = '16000000-0000-4000-8000-000000000030'

UNION ALL

SELECT 'fixture_profiles', count(*), 2
FROM public.profiles
WHERE id IN (
  '16000000-0000-4000-8000-000000000001',
  '16000000-0000-4000-8000-000000000002'
)

UNION ALL

SELECT 'refund_audit_logs', count(*), 0
FROM public.refund_audit_logs
WHERE refund_id = '00000000-0000-4000-8000-000000000016'

UNION ALL

SELECT 'notification_outbox', count(*), 0
FROM public.notification_outbox;
