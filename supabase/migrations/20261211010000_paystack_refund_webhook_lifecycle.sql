BEGIN;

-- Dedicated event ledger for Paystack refund webhook deliveries.
-- Charge webhook events remain in paystack_webhook_events.

CREATE TABLE public.paystack_refund_webhook_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    event_key text NOT NULL UNIQUE,
    event_type text NOT NULL,

    refund_reference text,
    transaction_reference text,

    amount_kobo bigint,
    currency text,
    provider_status text,

    processing_status text NOT NULL DEFAULT 'received'
        CHECK (
            processing_status IN (
                'received',
                'processing',
                'processed',
                'reconciliation_required'
            )
        ),

    received_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    processed_at timestamptz,
    error_message text,

    CONSTRAINT paystack_refund_webhook_events_key_check
        CHECK (
            length(event_key) BETWEEN 1 AND 255
        ),

    CONSTRAINT paystack_refund_webhook_events_type_check
        CHECK (
            event_type IN (
                'refund.pending',
                'refund.processing',
                'refund.needs-attention',
                'refund.processed',
                'refund.failed'
            )
        ),

    CONSTRAINT paystack_refund_webhook_events_amount_check
        CHECK (
            amount_kobo IS NULL OR amount_kobo > 0
        ),

    CONSTRAINT paystack_refund_webhook_events_currency_check
        CHECK (
            currency IS NULL OR currency ~ '^[A-Z]{3}$'
        )
);

CREATE INDEX paystack_refund_webhook_events_refund_reference_idx
    ON public.paystack_refund_webhook_events (refund_reference);

CREATE INDEX paystack_refund_webhook_events_transaction_reference_idx
    ON public.paystack_refund_webhook_events (transaction_reference);

CREATE INDEX paystack_refund_webhook_events_status_idx
    ON public.paystack_refund_webhook_events (processing_status);

ALTER TABLE public.paystack_refund_webhook_events
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.paystack_refund_webhook_events
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.paystack_refund_webhook_events
    TO service_role;

COMMENT ON TABLE public.paystack_refund_webhook_events IS
    'Private, idempotent event ledger for Paystack refund webhook deliveries and reconciliation.';

COMMENT ON COLUMN public.paystack_refund_webhook_events.refund_reference IS
    'Paystack refund reference, distinct from the original transaction reference.';

COMMENT ON COLUMN public.paystack_refund_webhook_events.transaction_reference IS
    'Paystack reference for the original booking payment.';

COMMENT ON COLUMN public.paystack_refund_webhook_events.amount_kobo IS
    'Refund amount reported by Paystack in the smallest currency unit.';

COMMIT;
