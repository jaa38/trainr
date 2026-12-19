-- TRAINR Sprint 16 — isolated fixture verification (READ ONLY).
-- Target ONLY: trainr-test / qlkxkemyvrlljohgrvox.
-- Run only after reviewing and applying trainr_test_refund_fixture.sql.
-- This script performs SELECTs and assertions only. It does not mutate data.

DO $verify$
DECLARE
  v_count bigint;
  v_status text;
  v_table text;
  v_function text;
  v_expected_security boolean;
  v_actual_security boolean;
  v_owner text;
  v_config text[];
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION
      'Expected SQL Editor postgres context; current_user=%', current_user;
  END IF;

  -- Required fixture tables.
  FOREACH v_table IN ARRAY ARRAY[
    'profiles',
    'trainer_bookings',
    'booking_payments',
    'booking_cancellations',
    'cancellation_policies',
    'payment_refunds',
    'payment_refund_attempts',
    'refund_audit_logs',
    'notification_outbox'
  ]
  LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      RAISE EXCEPTION 'Required fixture table public.% is missing.', v_table;
    END IF;
  END LOOP;

  -- The attempt event ledger belongs to the subsequent Day 3 migration.
  IF to_regclass('public.payment_refund_attempt_events') IS NOT NULL THEN
    RAISE EXCEPTION
      'Attempt event table exists before the event-history migration; inspect migration state.';
  END IF;

  -- Parent refund fixture: preserve the Day 2 refund and its financial identity.
  SELECT count(*) INTO v_count
  FROM public.payment_refunds
  WHERE id='00000000-0000-4000-8000-000000000016'
    AND refund_status='awaiting_integration'
    AND refund_amount=2500
    AND original_amount=2500
    AND refund_percentage=100
    AND currency='NGN'
    AND provider='paystack'
    AND provider_reference IS NULL
    AND status_version=1
    AND cancellation_id='16000000-0000-4000-8000-000000000030'
    AND booking_id='16000000-0000-4000-8000-000000000010'
    AND payment_id='16000000-0000-4000-8000-000000000020'
    AND initiated_by='16000000-0000-4000-8000-000000000001'
    AND idempotency_key='16000000-0000-4000-8000-000000000040';

  IF v_count <> 1 THEN
    RAISE EXCEPTION
      'Parent refund fixture assertion failed; matching rows=%', v_count;
  END IF;

  -- Original payment and cancellation eligibility.
  SELECT count(*) INTO v_count
  FROM public.booking_payments p
  JOIN public.booking_cancellations c ON c.payment_id=p.id
  JOIN public.payment_refunds r ON r.cancellation_id=c.id
  WHERE r.id='00000000-0000-4000-8000-000000000016'
    AND p.id='16000000-0000-4000-8000-000000000020'
    AND p.status='successful'
    AND p.initialization_status='initialized'
    AND p.provider='paystack'
    AND p.currency=r.currency
    AND p.amount=r.original_amount
    AND p.superseded_by IS NULL
    AND p.provider_reference IS NOT NULL
    AND btrim(p.provider_reference)<>''
    AND c.refund_eligible
    AND c.refund_percentage=r.refund_percentage
    AND c.eligible_refund_amount=r.refund_amount
    AND c.currency=r.currency;

  IF v_count <> 1 THEN
    RAISE EXCEPTION
      'Payment/cancellation eligibility assertion failed; matching rows=%', v_count;
  END IF;

  -- No attempt should exist before Day 3 lifecycle tests.
  SELECT count(*) INTO v_count
  FROM public.payment_refund_attempts
  WHERE refund_id='00000000-0000-4000-8000-000000000016';

  IF v_count <> 0 THEN
    RAISE EXCEPTION
      'Expected zero attempts before Day 3 lifecycle tests; found %', v_count;
  END IF;

  -- RLS must be enabled on all fixture financial/supporting tables.
  SELECT count(*) INTO v_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public'
    AND c.relname = ANY(ARRAY[
      'profiles',
      'trainer_bookings',
      'booking_payments',
      'booking_cancellations',
      'cancellation_policies',
      'payment_refunds',
      'payment_refund_attempts',
      'refund_audit_logs',
      'notification_outbox'
    ])
    AND c.relkind='r'
    AND c.relrowsecurity;

  IF v_count <> 9 THEN
    RAISE EXCEPTION
      'Expected RLS enabled on all 9 fixture tables; found %', v_count;
  END IF;

  -- Required enabled triggers: four parent refund, one cancellation,
  -- one audit-history and two attempt-ledger triggers.
  SELECT count(*) INTO v_count
  FROM pg_trigger t
  JOIN pg_class c ON c.oid=t.tgrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public'
    AND NOT t.tgisinternal
    AND t.tgenabled='O'
    AND (
      (c.relname='payment_refunds' AND t.tgname IN (
        'payment_refunds_validate_insert',
        'increment_refund_status_version_before_update',
        'payment_refunds_status_transition',
        'enqueue_booking_refund_notification_after_change'
      ))
      OR
      (c.relname='booking_cancellations'
        AND t.tgname='booking_cancellations_append_only')
      OR
      (c.relname='refund_audit_logs'
        AND t.tgname='refund_audit_logs_append_only')
      OR
      (c.relname='payment_refund_attempts' AND t.tgname IN (
        'payment_refund_attempts_10_enforce_integrity',
        'payment_refund_attempts_90_set_updated_at'
      ))
    );

  IF v_count <> 8 THEN
    RAISE EXCEPTION
      'Expected 8 enabled fixture triggers; found %', v_count;
  END IF;

  -- Verify the five critical trigger functions.
  -- SECURITY DEFINER is expected only where production source specifies it.
  FOR v_function, v_expected_security IN
    SELECT * FROM (VALUES
      ('validate_payment_refund_insert', true),
      ('increment_refund_status_version', false),
      ('enforce_payment_refund_status_transition', true),
      ('enqueue_booking_refund_notification', true),
      ('reject_financial_history_mutation', false)
    ) AS expected(function_name, security_definer)
  LOOP
    SELECT
      owner_role.rolname,
      p.prosecdef,
      p.proconfig
    INTO
      v_owner,
      v_actual_security,
      v_config
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_roles owner_role ON owner_role.oid=p.proowner
    WHERE n.nspname='public'
      AND p.proname=v_function
      AND p.pronargs=0;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Required trigger function public.%() is missing.', v_function;
    END IF;

    IF v_owner <> 'postgres' THEN
      RAISE EXCEPTION
        'Function public.%() owner is %, expected postgres.',
        v_function, v_owner;
    END IF;

    IF v_actual_security IS DISTINCT FROM v_expected_security THEN
      RAISE EXCEPTION
        'Function public.%() SECURITY DEFINER mismatch; expected % got %.',
        v_function, v_expected_security, v_actual_security;
    END IF;

    IF NOT COALESCE(v_config, ARRAY[]::text[]) @> ARRAY['search_path=""'] THEN
      RAISE EXCEPTION
        'Function public.%() does not have an explicitly empty search_path: %',
        v_function, v_config;
    END IF;

    IF has_function_privilege('anon',
         'public.' || v_function || '()', 'EXECUTE')
       OR has_function_privilege('authenticated',
         'public.' || v_function || '()', 'EXECUTE')
       OR has_function_privilege('service_role',
         'public.' || v_function || '()', 'EXECUTE') THEN
      RAISE EXCEPTION
        'Unexpected EXECUTE privilege on public.%() for anon/authenticated/service_role.',
        v_function;
    END IF;

    IF NOT has_function_privilege('postgres',
         'public.' || v_function || '()', 'EXECUTE') THEN
      RAISE EXCEPTION
        'Expected postgres to retain EXECUTE on public.%().', v_function;
    END IF;
  END LOOP;

  -- No refund notification should have been emitted before lifecycle tests.
  SELECT count(*) INTO v_count
  FROM public.notification_outbox
  WHERE idempotency_key LIKE 'refund:%';

  IF v_count <> 0 THEN
    RAISE EXCEPTION
      'Unexpected refund notification rows before lifecycle tests: %', v_count;
  END IF;

  SELECT refund_status INTO v_status
  FROM public.payment_refunds
  WHERE id='00000000-0000-4000-8000-000000000016';

  RAISE NOTICE
    'Fixture verified. Parent status=%, attempts=0. No provider refund submitted.',
    v_status;
END;
$verify$;

-- Read-only row inventory for manual review.
SELECT 'payment_refunds' AS table_name, count(*) AS rows
FROM public.payment_refunds
UNION ALL
SELECT 'payment_refund_attempts', count(*)
FROM public.payment_refund_attempts
UNION ALL
SELECT 'refund_audit_logs', count(*)
FROM public.refund_audit_logs
UNION ALL
SELECT 'notification_outbox', count(*)
FROM public.notification_outbox;
