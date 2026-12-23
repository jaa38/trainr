import {
  handlePaystackWebhook,
  verifyPaystackSignature,
  type WebhookProcessor,
} from "./handler.ts";

const secret = "test_paystack_secret";

async function sign(body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );

  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body),
  );

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256(body: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body),
  );

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function mockProcessor(
  result: unknown = [{
    event_status: "processed",
    duplicate: false,
    message: "Event recorded",
  }],
  failure: { message: string } | null = null,
): WebhookProcessor {
  return () => Promise.resolve({ data: result, error: failure });
}

function dependencies(processor: WebhookProcessor = mockProcessor()) {
  return {
    getSecretKey: () => secret,
    processChargeEvent: processor,
    processRefundEvent: processor,
  };
}

Deno.test("accepts a valid Paystack HMAC signature", async () => {
  const body = '{"event":"charge.success","data":{"reference":"test-ref"}}';
  const signature = await sign(body);

  if (!(await verifyPaystackSignature(body, signature, secret))) {
    throw new Error("Expected the signature to be valid");
  }
});

Deno.test("rejects a signature generated for a different body", async () => {
  const signature = await sign('{"event":"charge.success"}');

  if (
    await verifyPaystackSignature(
      '{"event":"charge.failed"}',
      signature,
      secret,
    )
  ) {
    throw new Error("Expected the signature to be rejected");
  }
});

Deno.test("rejects missing and malformed signatures", async () => {
  if (await verifyPaystackSignature("{}", null, secret)) {
    throw new Error("Missing signature must be rejected");
  }

  if (await verifyPaystackSignature("{}", "invalid", secret)) {
    throw new Error("Malformed signature must be rejected");
  }
});

Deno.test("rejects requests that are not POST", async () => {
  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", { method: "GET" }),
    dependencies(),
  );

  if (response.status !== 405) {
    throw new Error(`Expected 405, got ${response.status}`);
  }
});

Deno.test("rejects a request with an invalid signature", async () => {
  let processorCalled = false;

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": "invalid" },
      body: "{}",
    }),
    dependencies(() => {
      processorCalled = true;
      return Promise.resolve({ data: null, error: null });
    }),
  );

  if (response.status !== 401 || processorCalled) {
    throw new Error("Invalid signatures must be rejected before processing");
  }
});

Deno.test("sends a valid signed event to the processor", async () => {
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 12345,
      reference: "trainr_test_reference",
      status: "success",
      amount: 2000000,
      currency: "NGN",
    },
  });

  const signature = await sign(body);
  let received: Record<string, unknown> | undefined;

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": signature },
      body,
    }),
    dependencies((args) => {
      received = args as unknown as Record<string, unknown>;
      return Promise.resolve({
        data: [{
          event_status: "processed",
          duplicate: false,
          message: "Event recorded",
        }],
        error: null,
      });
    }),
  );

  const result = await response.json();

  if (response.status !== 200 || result.received !== true) {
    throw new Error("Expected the signed event to be acknowledged");
  }

  if (
    received?.eventKey !== "charge.success:12345" ||
    received?.reference !== "trainr_test_reference" ||
    received?.amountKobo !== 2000000
  ) {
    throw new Error("Expected the event details to reach the processor");
  }
});

Deno.test("routes charge events exclusively to the charge processor", async () => {
  let chargeCalls = 0;
  let refundCalls = 0;

  const deps = dependencies();
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 12347,
      reference: "trainr_charge_routing_test",
      status: "success",
      amount: 200000,
      currency: "NGN",
    },
  });

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    {
      ...deps,
      processChargeEvent: () => {
        chargeCalls++;
        return Promise.resolve({
          data: [{ event_status: "processed" }],
          error: null,
        });
      },
      processRefundEvent: () => {
        refundCalls++;
        return Promise.resolve({
          data: [{ event_status: "processed" }],
          error: null,
        });
      },
    },
  );

  if (response.status !== 200 || chargeCalls !== 1 || refundCalls !== 0) {
    throw new Error("Charge events must call only the charge processor");
  }
});

Deno.test("routes refund events exclusively to the refund processor", async () => {
  let chargeCalls = 0;
  let refundCalls = 0;

  const deps = dependencies();
  const body = JSON.stringify({
    event: "refund.processed",
    data: {
      id: 12348,
      refund_reference: "trainr_refund_routing_test",
      transaction_reference: "trainr_payment_routing_test",
      status: "processed",
      amount: 200000,
      currency: "NGN",
    },
  });

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    {
      ...deps,
      processChargeEvent: () => {
        chargeCalls++;
        return Promise.resolve({
          data: [{ event_status: "processed" }],
          error: null,
        });
      },
      processRefundEvent: () => {
        refundCalls++;
        return Promise.resolve({
          data: [{ event_status: "processed" }],
          error: null,
        });
      },
    },
  );

  if (response.status !== 200 || refundCalls !== 1 || chargeCalls !== 0) {
    throw new Error("Refund events must call only the refund processor");
  }
});

Deno.test("returns a retryable error when database processing fails", async () => {
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 12346,
      reference: "trainr_test_reference_2",
      status: "success",
      amount: 2000000,
      currency: "NGN",
    },
  });

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies(
      mockProcessor(null, { message: "Database unavailable" }),
    ),
  );

  if (response.status !== 500) {
    throw new Error(`Expected 500, got ${response.status}`);
  }
});

Deno.test("acknowledges a duplicate webhook event", async () => {
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 12347,
      reference: "trainr_duplicate_reference",
      status: "success",
      amount: 2000000,
      currency: "NGN",
    },
  });

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies(
      mockProcessor([{
        event_status: "processed",
        duplicate: true,
        message: "Event was already recorded",
      }]),
    ),
  );

  const result = await response.json();

  if (
    response.status !== 200 ||
    result.received !== true ||
    result.duplicate !== true
  ) {
    throw new Error("Expected the duplicate event to be acknowledged");
  }
});

Deno.test("exposes reconciliation-required webhook outcomes", async () => {
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 12348,
      reference: "trainr_late_success_reference",
      status: "success",
      amount: 2000000,
      currency: "NGN",
    },
  });

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies(
      mockProcessor([{
        event_status: "reconciliation_required",
        payment_id: "payment-test-id",
        payment_status: "failed",
        duplicate: false,
        message:
          "Superseded payment succeeded late; manual reconciliation is required",
      }]),
    ),
  );

  const result = await response.json();

  if (
    response.status !== 200 ||
    result.eventStatus !== "reconciliation_required" ||
    !String(result.message).includes("reconciliation")
  ) {
    throw new Error("Expected reconciliation outcome to be visible");
  }
});

Deno.test("rejects an unexpected database processing result", async () => {
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 12349,
      reference: "trainr_unexpected_result_reference",
      status: "success",
      amount: 2000000,
      currency: "NGN",
    },
  });

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies(mockProcessor(null)),
  );

  if (response.status !== 500) {
    throw new Error(`Expected 500, got ${response.status}`);
  }
});

Deno.test("returns a retryable error for incomplete processing outcomes", async () => {
  for (const status of ["received", "processing"]) {
    const body = JSON.stringify({
      event: "charge.success",
      data: {
        id: 12350,
        reference: `trainr_incomplete_${status}`,
        status: "success",
        amount: 2000000,
        currency: "NGN",
      },
    });

    const response = await handlePaystackWebhook(
      new Request("https://example.test/webhook", {
        method: "POST",
        headers: { "x-paystack-signature": await sign(body) },
        body,
      }),
      dependencies(
        mockProcessor([{
          event_status: status,
          duplicate: false,
          message: "Event processing is incomplete",
        }]),
      ),
    );

    if (response.status !== 500) {
      throw new Error(
        `Expected 500 for ${status}, got ${response.status}`,
      );
    }
  }
});

Deno.test("parses all supported Paystack refund event types", async () => {
  const eventTypes = [
    "refund.pending",
    "refund.processing",
    "refund.needs-attention",
    "refund.processed",
    "refund.failed",
  ];

  for (const eventType of eventTypes) {
    const body = JSON.stringify({
      event: eventType,
      data: {
        id: 90001,
        refund_reference: "refund_trainr_90001",
        transaction_reference: "trainr_payment_90001",
        status: eventType.split(".")[1],
        amount: "125000",
        currency: "ngn",
      },
    });

    let received: Parameters<WebhookProcessor>[0] | undefined;

    const response = await handlePaystackWebhook(
      new Request("https://example.test/webhook", {
        method: "POST",
        headers: { "x-paystack-signature": await sign(body) },
        body,
      }),
      dependencies((args) => {
        received = args;
        return Promise.resolve({
          data: [{
            event_status: "processed",
            duplicate: false,
            message: "Event recorded",
          }],
          error: null,
        });
      }),
    );

    if (response.status !== 200) {
      throw new Error(`${eventType}: expected 200, got ${response.status}`);
    }

    if (
      received?.eventType !== eventType ||
      received.refundReference !== "refund_trainr_90001" ||
      received.transactionReference !== "trainr_payment_90001" ||
      received.reference !== null ||
      received.amountKobo !== 125000 ||
      received.currency !== "NGN"
    ) {
      throw new Error(`Unexpected parsed payload for ${eventType}`);
    }

    if (received.eventKey !== `${eventType}:90001`) {
      throw new Error(`Unexpected event key for ${eventType}`);
    }
  }
});

Deno.test("parses numeric refund amounts without changing their value", async () => {
  const body = JSON.stringify({
    event: "refund.processed",
    data: {
      id: 90002,
      refund_reference: "refund_trainr_90002",
      transaction_reference: "trainr_payment_90002",
      status: "processed",
      amount: 250000,
      currency: "NGN",
    },
  });

  let received: Parameters<WebhookProcessor>[0] | undefined;

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies((args) => {
      received = args;
      return Promise.resolve({
        data: [{ event_status: "processed", duplicate: false }],
        error: null,
      });
    }),
  );

  if (response.status !== 200 || received?.amountKobo !== 250000) {
    throw new Error("Expected numeric refund amount to be preserved");
  }
});

Deno.test("keeps missing and malformed refund amounts null", async () => {
  const amounts = ["not-a-number", "1.5", "-100", ""];

  for (const amount of amounts) {
    const body = JSON.stringify({
      event: "refund.needs-attention",
      data: {
        id: 90003,
        refund_reference: "refund_trainr_90003",
        transaction_reference: "trainr_payment_90003",
        status: "needs-attention",
        amount,
        currency: "NGN",
      },
    });

    let received: Parameters<WebhookProcessor>[0] | undefined;

    const response = await handlePaystackWebhook(
      new Request("https://example.test/webhook", {
        method: "POST",
        headers: { "x-paystack-signature": await sign(body) },
        body,
      }),
      dependencies((args) => {
        received = args;
        return Promise.resolve({
          data: [{ event_status: "reconciliation_required" }],
          error: null,
        });
      }),
    );

    if (response.status !== 200 || received?.amountKobo !== null) {
      throw new Error(`Expected malformed amount "${amount}" to be null`);
    }
  }

  const missingAmountBody = JSON.stringify({
    event: "refund.pending",
    data: {
      id: 90004,
      transaction_reference: "trainr_payment_90004",
      status: "pending",
      currency: "NGN",
    },
  });

  let missingAmount: Parameters<WebhookProcessor>[0] | undefined;

  const missingResponse = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: {
        "x-paystack-signature": await sign(missingAmountBody),
      },
      body: missingAmountBody,
    }),
    dependencies((args) => {
      missingAmount = args;
      return Promise.resolve({
        data: [{
          event_status: "reconciliation_required",
          duplicate: false,
          message: "Incomplete refund payload",
        }],
        error: null,
      });
    }),
  );

  if (
    missingResponse.status !== 200 ||
    missingAmount?.amountKobo !== null ||
    missingAmount.refundReference !== null ||
    missingAmount.transactionReference !== "trainr_payment_90004"
  ) {
    throw new Error(
      "Incomplete refund events must be retained for reconciliation",
    );
  }
});

Deno.test("preserves existing charge event parsing", async () => {
  const body = JSON.stringify({
    event: "charge.success",
    data: {
      id: 90005,
      reference: "trainr_charge_90005",
      refund_reference: "should_not_be_used",
      transaction_reference: "should_not_be_used",
      status: "success",
      amount: 300000,
      currency: "ngn",
    },
  });

  let received: Parameters<WebhookProcessor>[0] | undefined;

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies((args) => {
      received = args;
      return Promise.resolve({
        data: [{ event_status: "processed", duplicate: false }],
        error: null,
      });
    }),
  );

  if (
    response.status !== 200 ||
    received?.reference !== "trainr_charge_90005" ||
    received.refundReference !== null ||
    received.transactionReference !== null ||
    received.amountKobo !== 300000 ||
    received.currency !== "ngn"
  ) {
    throw new Error("Existing charge event parsing has changed");
  }
});

Deno.test("rejects unsupported refund event types before processing", async () => {
  let processorCalled = false;

  const body = JSON.stringify({
    event: "refund.unknown",
    data: {
      id: 90006,
      refund_reference: "refund_unknown",
    },
  });

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies(() => {
      processorCalled = true;
      return Promise.resolve({ data: null, error: null });
    }),
  );

  if (response.status !== 400 || processorCalled) {
    throw new Error(
      "Unsupported refund events must be rejected before processing",
    );
  }
});

Deno.test("hashes oversized event IDs to respect the database key limit", async () => {
  const oversizedId = "x".repeat(300);

  const body = JSON.stringify({
    event: "refund.processed",
    data: {
      id: oversizedId,
      refund_reference: "refund_trainr_90007",
      transaction_reference: "trainr_payment_90007",
      status: "processed",
      amount: 125000,
      currency: "NGN",
    },
  });

  let received: Parameters<WebhookProcessor>[0] | undefined;

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies((args) => {
      received = args;
      return Promise.resolve({
        data: [{ event_status: "processed", duplicate: false }],
        error: null,
      });
    }),
  );

  if (
    response.status !== 200 ||
    !received?.eventKey ||
    received.eventKey.length > 255 ||
    received.eventKey === `refund.processed:${oversizedId}` ||
    received.providerEventId !== oversizedId
  ) {
    throw new Error("Oversized event ID was not safely hashed");
  }
});

Deno.test("hashes every exact signed payload and forwards webhook evidence", async () => {
  const body = JSON.stringify({
    event: "refund.processed",
    data: {
      id: 90008,
      refund_reference: "refund_trainr_evidence",
      transaction_reference: "trainr_payment_evidence",
      status: "processed",
      amount: 125000,
      currency: "ngn",
    },
  });

  let received: Parameters<WebhookProcessor>[0] | undefined;

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies((args) => {
      received = args;
      return Promise.resolve({
        data: [{ event_status: "processed", duplicate: false }],
        error: null,
      });
    }),
  );

  if (
    response.status !== 200 ||
    received?.rawPayload !== body ||
    received.payloadHash !== await sha256(body) ||
    received.providerEventId !== "90008" ||
    received.eventKey !== "refund.processed:90008" ||
    received.currency !== "NGN"
  ) {
    throw new Error(
      "Expected exact raw payload, SHA-256, provider ID and currency evidence",
    );
  }
});

Deno.test("uses the payload hash as event identity when provider ID is absent", async () => {
  const body = JSON.stringify({
    event: "refund.pending",
    data: {
      refund_reference: "refund_without_event_id",
      transaction_reference: "trainr_payment_without_event_id",
      status: "pending",
      amount: 125000,
      currency: "NGN",
    },
  });

  let received: Parameters<WebhookProcessor>[0] | undefined;

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      headers: { "x-paystack-signature": await sign(body) },
      body,
    }),
    dependencies((args) => {
      received = args;
      return Promise.resolve({
        data: [{ event_status: "processed", duplicate: false }],
        error: null,
      });
    }),
  );

  const expectedHash = await sha256(body);

  if (
    response.status !== 200 ||
    received?.providerEventId !== null ||
    received.payloadHash !== expectedHash ||
    received.eventKey !== `refund.pending:${expectedHash}` ||
    received.rawPayload !== body
  ) {
    throw new Error(
      "Missing provider ID must fall back to the exact payload hash",
    );
  }
});

Deno.test("rejects webhook bodies larger than 1 MiB before processing", async () => {
  let processorCalled = false;
  const body = "x".repeat(1_048_577);

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      body,
    }),
    dependencies(() => {
      processorCalled = true;
      return Promise.resolve({ data: null, error: null });
    }),
  );

  if (response.status !== 413 || processorCalled) {
    throw new Error("Oversized webhook bodies must be rejected with 413");
  }
});

Deno.test("rejects invalid UTF-8 after reading the request body", async () => {
  let processorCalled = false;
  const body = new Uint8Array([0x7b, 0xff, 0x7d]);

  const response = await handlePaystackWebhook(
    new Request("https://example.test/webhook", {
      method: "POST",
      body,
    }),
    dependencies(() => {
      processorCalled = true;
      return Promise.resolve({ data: null, error: null });
    }),
  );

  if (response.status !== 400 || processorCalled) {
    throw new Error("Invalid UTF-8 must be rejected before processing");
  }
});

Deno.test("rejects unknown or missing database event statuses", async () => {
  for (
    const outcome of [
      { event_status: "unknown", duplicate: false },
      { duplicate: false },
    ]
  ) {
    const body = JSON.stringify({
      event: "charge.success",
      data: {
        id: 12351,
        reference: "trainr_unknown_outcome",
        status: "success",
        amount: 2000000,
        currency: "NGN",
      },
    });

    const response = await handlePaystackWebhook(
      new Request("https://example.test/webhook", {
        method: "POST",
        headers: { "x-paystack-signature": await sign(body) },
        body,
      }),
      dependencies(mockProcessor([outcome])),
    );

    if (response.status !== 500) {
      throw new Error(
        `Expected 500 for invalid event status, got ${response.status}`,
      );
    }
  }
});

Deno.test("rejects non-object JSON payloads", async () => {
  const invalidPayloads = [
    "null",
    "[]",
    '"text"',
    "42",
  ];

  let chargeCalls = 0;
  let refundCalls = 0;

  for (const body of invalidPayloads) {
    const response = await handlePaystackWebhook(
      new Request("https://example.test/webhook", {
        method: "POST",
        headers: { "x-paystack-signature": await sign(body) },
        body,
      }),
      {
        getSecretKey: () => secret,
        processChargeEvent: () => {
          chargeCalls++;
          return Promise.resolve({ data: null, error: null });
        },
        processRefundEvent: () => {
          refundCalls++;
          return Promise.resolve({ data: null, error: null });
        },
      },
    );

    if (response.status !== 400) {
      throw new Error(
        `Expected 400 for ${body}, got ${response.status}`,
      );
    }
  }

  if (chargeCalls !== 0 || refundCalls !== 0) {
    throw new Error("Invalid JSON structures must not reach either processor");
  }
});
