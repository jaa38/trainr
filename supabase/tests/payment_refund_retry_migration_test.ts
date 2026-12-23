const migrationUrl = new URL(
  "../migrations/20261220010000_payment_refund_retry_execution.sql",
  import.meta.url,
);

const sql = await Deno.readTextFile(migrationUrl);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function section(start: string, end: string): string {
  const startIndex = sql.indexOf(start);
  const endIndex = sql.indexOf(end, startIndex + start.length);

  assert(startIndex >= 0, `Missing section start: ${start}`);
  assert(endIndex > startIndex, `Missing section end: ${end}`);

  return sql.slice(startIndex, endIndex);
}

Deno.test("migration remains an open transaction draft", () => {
  const leadingSql = sql.replace(
    /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/,
    "",
  );
  assert(/^BEGIN\s*;/i.test(leadingSql), "Migration must begin a transaction.");
  assert(!/^\s*COMMIT\s*;/im.test(sql), "Do not commit the draft migration.");
});

Deno.test("received webhook references have partial conflict indexes", () => {
  assert(
    /ADD COLUMN received_refund_reference text/i.test(sql),
    "Missing received refund reference column.",
  );
  assert(
    /ADD COLUMN received_transaction_reference text/i.test(sql),
    "Missing received transaction reference column.",
  );

  for (
    const [index, column] of [
      [
        "paystack_refund_webhook_conflicts_received_ref_open_idx",
        "received_refund_reference",
      ],
      [
        "paystack_refund_webhook_conflicts_received_transaction_open_idx",
        "received_transaction_reference",
      ],
    ]
  ) {
    assert(sql.includes(index), `Missing index: ${index}`);
    assert(
      new RegExp(
        `ON public\\.paystack_refund_webhook_event_conflicts\\s*\\(${column}\\)`,
        "i",
      ).test(sql),
      `Index ${index} targets the wrong column.`,
    );
  }
});

Deno.test(
  "received conflict references are persisted and checked by retry safeguards",
  () => {
    assert(
      /received_refund_reference,\s*received_transaction_reference/i.test(sql),
      "Conflict insertion does not persist both received references.",
    );

    const refundChecks =
      sql.match(/conflict\.received_refund_reference\s*=/g) ?? [];
    const transactionChecks =
      sql.match(/conflict\.received_transaction_reference\s*=/g) ?? [];

    assert(
      refundChecks.length === 5,
      `Expected 4 received refund-reference checks; found ${refundChecks.length}.`,
    );
    assert(
      transactionChecks.length === 5,
      `Expected 4 received transaction-reference checks; found ${transactionChecks.length}.`,
    );
  },
);

Deno.test(
  "webhook locks distinct payment references before refund references and event insertion",
  () => {
    const webhook = section(
      "CREATE OR REPLACE FUNCTION public.process_paystack_refund_webhook_event(",
      "$function$;",
    );

    const paymentLock = webhook.indexOf("'paystack-payment-reference:'");
    const refundLock = webhook.indexOf("'paystack-refund-reference:'");
    const eventInsert = webhook.indexOf(
      "INSERT INTO public.paystack_refund_webhook_events",
    );

    assert(paymentLock >= 0, "Missing payment-reference advisory lock.");
    assert(
      refundLock > paymentLock,
      "Refund-reference lock must follow payment-reference lock.",
    );
    assert(
      eventInsert > refundLock,
      "Event insertion must follow both reference locks.",
    );

    assert(
      /SELECT DISTINCT reference_value[\s\S]*?ORDER BY reference_value/i.test(
        webhook,
      ),
      "Webhook reference locks must use distinct, deterministic ordering.",
    );
  },
);

Deno.test(
  "retry execution locks payment references before refund references and parent rows",
  () => {
    const execution = section(
      "CREATE OR REPLACE FUNCTION public.execute_payment_refund_retry(",
      "$function$;",
    );

    const paymentLock = execution.indexOf("'paystack-payment-reference:'");
    const refundLock = execution.indexOf("'paystack-refund-reference:'");
    const parentLock = execution.indexOf("FROM public.payment_refunds");

    assert(paymentLock >= 0, "Missing retry payment-reference lock.");
    assert(
      refundLock > paymentLock,
      "Retry refund-reference lock must follow payment lock.",
    );
    assert(
      parentLock > refundLock,
      "Parent refund lookup must follow reference locks.",
    );
  },
);

Deno.test("reviewer authorisation is restricted to authenticated users", () => {
  const authorisation = section(
    "REVOKE ALL ON FUNCTION public.authorise_payment_refund_retry(",
    "CREATE OR REPLACE FUNCTION public.record_payment_refund_attempt_event()",
  );

  assert(
    /FROM PUBLIC, anon, authenticated, service_role/i.test(authorisation),
    "Authorisation function must revoke default access.",
  );
  assert(
    /GRANT EXECUTE ON FUNCTION public\.authorise_payment_refund_retry\([\s\S]*?TO authenticated;/i
      .test(
        authorisation,
      ),
    "Authorisation function must grant authenticated access.",
  );
});

Deno.test("retry execution is restricted to service_role", () => {
  const execution = section(
    "ALTER FUNCTION public.execute_payment_refund_retry(uuid)",
    "CREATE OR REPLACE FUNCTION public.enforce_payment_refund_status_transition()",
  );

  assert(
    /FROM PUBLIC, anon, authenticated, service_role/i.test(execution),
    "Retry execution must revoke all default role access.",
  );
  assert(
    /GRANT EXECUTE ON FUNCTION public\.execute_payment_refund_retry\(uuid\)\s+TO service_role/i
      .test(
        execution,
      ),
    "Retry execution must grant service_role access.",
  );
});

Deno.test("shared reconciliation blocker covers all four evidence sources", () => {
  const helper = section(
    "CREATE OR REPLACE FUNCTION\npublic.has_unresolved_payment_refund_reconciliation_case(",
    "$function$;",
  );

  for (
    const evidenceColumn of [
      "evidence.refund_id",
      "evidence.attempt_id",
      "evidence.webhook_event_id",
      "evidence.webhook_conflict_id",
    ]
  ) {
    assert(
      helper.includes(evidenceColumn),
      `Shared blocker is missing ${evidenceColumn}.`,
    );
  }

  assert(
    /reconciliation_case\.status IN \('open', 'under_review'\)/i.test(helper),
    "Shared blocker must cover open and under-review cases.",
  );
});

Deno.test("all four retry enforcement points invoke the reconciliation blocker", () => {
  const enforcementSections = [
    [
      "CREATE OR REPLACE FUNCTION\npublic.authorise_payment_refund_retry(",
      "$function$;",
      "retry authorisation",
    ],
    [
      "CREATE OR REPLACE FUNCTION public.enforce_payment_refund_attempt_integrity()",
      "$function$;",
      "attempt-integrity trigger",
    ],
    [
      "CREATE OR REPLACE FUNCTION public.execute_payment_refund_retry(",
      "$function$;",
      "retry execution",
    ],
    [
      "CREATE OR REPLACE FUNCTION public.enforce_payment_refund_status_transition()",
      "$function$;",
      "parent status-transition trigger",
    ],
  ];

  for (const [start, end, label] of enforcementSections) {
    const body = section(start, end);
    assert(
      body.includes(
        "public.has_unresolved_payment_refund_reconciliation_case(",
      ),
      `Missing reconciliation blocker in ${label}.`,
    );
  }
});

Deno.test("webhook processing is restricted to service_role", () => {
  const webhook = section(
    "ALTER FUNCTION public.process_paystack_refund_webhook_event(",
    "GRANT EXECUTE ON FUNCTION public.process_paystack_refund_webhook_event",
  );

  assert(
    /FROM PUBLIC, anon, authenticated/i.test(webhook),
    "Webhook function must revoke public and authenticated access.",
  );
});
