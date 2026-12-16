import {
  createPaystackRefundReference,
  handleRefundProcessorRequest,
  nairaToKobo,
  type ProcessorDependencies,
  type RefundStore,
} from "./handler.ts";

function assertEquals(actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);

  if (a !== e) {
    throw new Error(`Assertion failed.\nExpected: ${e}\nActual:   ${a}`);
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertThrows(fn: () => unknown): void {
  let threw = false;

  try {
    fn();
  } catch {
    threw = true;
  }

  if (!threw) throw new Error("Expected function to throw.");
}

const REFUND_ID = "123e4567-e89b-42d3-a456-426614174000";
const PAYMENT_ID = "223e4567-e89b-42d3-a456-426614174000";
const ATTEMPT_ID = "323e4567-e89b-42d3-a456-426614174000";
const PAYMENT_REFERENCE = "paystack_transaction_123";
const REFUND_REFERENCE = createPaystackRefundReference(ATTEMPT_ID);

type AttemptStatus =
  | "queued"
  | "submitting"
  | "processing"
  | "failed"
  | "succeeded"
  | "reconciliation_required";

type TestState = {
  refundStatus: "awaiting_integration" | "processing";
  attemptStatus: AttemptStatus;
  fetchCalls: { method: string; url: string; body?: string }[];
  claim: {
    attempt_id: string;
    claimed: boolean;
    duplicate: boolean;
    submit_allowed: boolean;
  };
  payment: {
    id: string;
    provider: string;
    provider_reference: string | null;
    amount: string;
    currency: string;
    status: string;
    superseded_by: string | null;
  };
  outcomeCalls: Record<string, unknown>[];
  createAttemptCalls: string[];
  getAttemptCalls: string[];
};

function createState(): TestState {
  return {
    refundStatus: "awaiting_integration",
    attemptStatus: "queued",
    fetchCalls: [],
    claim: {
      attempt_id: ATTEMPT_ID,
      claimed: true,
      duplicate: false,
      submit_allowed: true,
    },
    payment: {
      id: PAYMENT_ID,
      provider: "paystack",
      provider_reference: PAYMENT_REFERENCE,
      amount: "150.00",
      currency: "NGN",
      status: "successful",
      superseded_by: null,
    },
    outcomeCalls: [],
    createAttemptCalls: [],
    getAttemptCalls: [],
  };
}

function createRefund() {
  return {
    id: REFUND_ID,
    payment_id: PAYMENT_ID,
    provider: "paystack",
    original_amount: "150.00",
    refund_amount: "100.00",
    currency: "NGN",
    refund_status: "awaiting_integration" as const,
    updated_at: "2026-12-11T00:00:00.000Z",
  };
}

function createAttempt(state: TestState) {
  return {
    attempt_id: ATTEMPT_ID,
    attempt_number: 1,
    refund_id: REFUND_ID,
    attempt_status: state.attemptStatus,
    provider_reference: state.attemptStatus === "queued"
      ? null
      : REFUND_REFERENCE,
    amount: "100.00",
    currency: "NGN",
    transaction_reference: PAYMENT_REFERENCE,
  };
}

function providerRefund(
  status = "processed",
  overrides: Record<string, unknown> = {},
) {
  return {
    status,
    reference: REFUND_REFERENCE,
    amount: 10000,
    currency: "NGN",
    transaction: { reference: PAYMENT_REFERENCE },
    ...overrides,
  };
}

function processedResponse(): Response {
  return Response.json({
    status: true,
    message: "Refund processed",
    data: providerRefund(),
  });
}

function createDependencies(
  state: TestState,
  providerResponse?: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Response | Promise<Response>,
): ProcessorDependencies {
  const store: RefundStore = {
    listRefunds(status) {
      if (status === "awaiting_integration") {
        return Promise.resolve({
          data: state.refundStatus === "awaiting_integration"
            ? [createRefund()]
            : [],
          error: null,
        });
      }

      return Promise.resolve({
        data: state.refundStatus === "processing"
          ? [{
            ...createRefund(),
            refund_status: "processing",
          }]
          : [],
        error: null,
      });
    },

    getPayment() {
      return Promise.resolve({ data: state.payment, error: null });
    },

    createRefundAttempt(refundId) {
      state.createAttemptCalls.push(refundId);
      state.refundStatus = "processing";
      return Promise.resolve({
        data: createAttempt(state),
        error: null,
      });
    },

    getRefundAttempt(refundId) {
      state.getAttemptCalls.push(refundId);
      return Promise.resolve({
        data: createAttempt(state),
        error: null,
      });
    },

    claimRefundAttempt(
      attemptId,
      providerReference,
      transactionReference,
    ) {
      assertEquals(attemptId, ATTEMPT_ID);
      assertEquals(providerReference, REFUND_REFERENCE);
      assertEquals(transactionReference, PAYMENT_REFERENCE);

      if (state.claim.submit_allowed) {
        state.attemptStatus = "submitting";
        state.refundStatus = "processing";
      }

      return Promise.resolve({ data: state.claim, error: null });
    },

    recordRefundAttemptOutcome(args) {
      state.outcomeCalls.push(args);

      const nextStatus: AttemptStatus = args.providerStatus === "processed"
        ? "succeeded"
        : args.providerStatus === "failed"
        ? "failed"
        : args.providerStatus === "pending" ||
            args.providerStatus === "processing"
        ? "processing"
        : "reconciliation_required";

      state.attemptStatus = nextStatus;

      return Promise.resolve({
        data: {
          attempt_id: ATTEMPT_ID,
          attempt_status: nextStatus,
          duplicate: false,
        },
        error: null,
      });
    },
  };

  return {
    getExpectedSecret: () => "test-processor-secret",
    getPaystackSecret: () => "test-paystack-secret",
    createStore: () => store,
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      state.fetchCalls.push({
        method,
        url,
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (providerResponse) return await providerResponse(input, init);

      throw new Error("Unexpected provider request in test.");
    },
    now: () => new Date("2026-12-11T12:00:00.000Z"),
    logError: () => {},
  };
}

function processorRequest(secret = "test-processor-secret"): Request {
  return new Request("https://trainr.test/process-refunds", {
    method: "POST",
    headers: { "x-processor-secret": secret },
  });
}

Deno.test("nairaToKobo converts exact NGN amounts", () => {
  assertEquals(nairaToKobo("100.00"), 10000);
  assertEquals(nairaToKobo("10.5"), 1050);
  assertEquals(nairaToKobo("10"), 1000);
  assertEquals(nairaToKobo(0.01), 1);
});

Deno.test("nairaToKobo rejects invalid and unsafe amounts", () => {
  for (
    const value of [
      "0",
      "-10.00",
      "1.234",
      "1e3",
      "NaN",
      "Infinity",
      "90071992547409.92",
    ]
  ) {
    assertThrows(() => nairaToKobo(value));
  }
});

Deno.test("creates a stable Paystack reference from an attempt UUID", () => {
  assertEquals(
    createPaystackRefundReference(ATTEMPT_ID),
    REFUND_REFERENCE,
  );
  assertThrows(() => createPaystackRefundReference("not-a-uuid"));
  assert(
    REFUND_REFERENCE !==
      createPaystackRefundReference(REFUND_ID),
    "Distinct attempts must not reuse a refund-level provider reference.",
  );
});

Deno.test("rejects unauthorised processor requests before creating a store", async () => {
  const state = createState();
  const dependencies = createDependencies(state);
  let storeCreated = false;

  dependencies.createStore = () => {
    storeCreated = true;
    throw new Error("Store should not be created.");
  };

  const response = await handleRefundProcessorRequest(
    processorRequest("wrong-secret"),
    dependencies,
  );

  assertEquals(response.status, 401);
  assertEquals(storeCreated, false);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("rejects methods other than POST", async () => {
  const dependencies = createDependencies(createState());

  const response = await handleRefundProcessorRequest(
    new Request("https://trainr.test/process-refunds", {
      method: "GET",
    }),
    dependencies,
  );

  assertEquals(response.status, 405);
});

Deno.test("rejects missing Paystack configuration before creating the store", async () => {
  const state = createState();
  const dependencies = createDependencies(state);
  dependencies.getPaystackSecret = () => undefined;
  let storeCreated = false;
  dependencies.createStore = () => {
    storeCreated = true;
    throw new Error("Store should not be created.");
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  assertEquals(response.status, 500);
  assertEquals(storeCreated, false);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("submits a queued attempt and records a verified processed refund", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () => processedResponse());

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.success, true);
  assertEquals(body.examined, 1);
  assertEquals(body.counts.completed, 1);
  assertEquals(state.createAttemptCalls, [REFUND_ID]);
  assertEquals(state.getAttemptCalls, []);
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "POST");
  assertEquals(JSON.parse(state.fetchCalls[0].body ?? "{}"), {
    transaction: PAYMENT_REFERENCE,
    amount: 10000,
    currency: "NGN",
    reference: REFUND_REFERENCE,
  });
  assertEquals(state.outcomeCalls.length, 1);
  assertEquals(state.outcomeCalls[0], {
    attemptId: ATTEMPT_ID,
    providerReference: REFUND_REFERENCE,
    transactionReference: PAYMENT_REFERENCE,
    providerStatus: "processed",
    amountKobo: 10000,
    currency: "NGN",
  });
  assertEquals(state.attemptStatus, "succeeded");
});

Deno.test("rejects an attempt amount that differs from the approved refund amount", async () => {
  const state = createState();
  const dependencies = createDependencies(state);
  const createStore = dependencies.createStore;

  dependencies.createStore = () => {
    const store = createStore();
    const createAttempt = store.createRefundAttempt;
    store.createRefundAttempt = async (refundId) => {
      const result = await createAttempt(refundId);
      return {
        ...result,
        data: result.data ? { ...result.data, amount: "99.00" } : null,
      };
    };
    return store;
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("does not submit when claim explicitly denies submission and lookup is empty", async () => {
  const state = createState();
  state.claim = {
    attempt_id: ATTEMPT_ID,
    claimed: false,
    duplicate: true,
    submit_allowed: false,
  };

  const dependencies = createDependencies(state, (_input, init) => {
    assertEquals(init?.method ?? "GET", "GET");
    return Response.json({ status: true, data: [] });
  });

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "GET");
  assertEquals(state.outcomeCalls.length, 0);
});

Deno.test("fails closed when claim response has inconsistent attempt identity", async () => {
  const state = createState();
  state.claim = {
    attempt_id: "423e4567-e89b-42d3-a456-426614174000",
    claimed: true,
    duplicate: false,
    submit_allowed: true,
  };

  const dependencies = createDependencies(state, () => processedResponse());
  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("fails closed when claim says submission is allowed but not claimed", async () => {
  const state = createState();
  state.claim = {
    attempt_id: ATTEMPT_ID,
    claimed: false,
    duplicate: true,
    submit_allowed: true,
  };

  const dependencies = createDependencies(state, () => processedResponse());
  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("rejects a mismatch between recorded original and payment amounts", async () => {
  const state = createState();
  state.payment.amount = "151.00";
  const dependencies = createDependencies(state, () => processedResponse());

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 0);
  assertEquals(state.createAttemptCalls.length, 0);
});

Deno.test("does not automatically resubmit after an ambiguous provider timeout", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () => {
    throw new Error("Simulated network timeout.");
  });

  const firstResponse = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const firstBody = await firstResponse.json();

  assertEquals(firstResponse.status, 200);
  assertEquals(firstBody.counts.reconciliation_required, 1);
  assertEquals(state.refundStatus, "processing");
  assertEquals(state.attemptStatus, "submitting");
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "POST");
  assertEquals(state.outcomeCalls.length, 0);

  // The next scheduled invocation sees the existing processing parent and
  // must reconcile with GET rather than repeat the ambiguous POST.
  const secondDependencies = createDependencies(state, (_input, init) => {
    assertEquals(init?.method ?? "GET", "GET");
    return Response.json({ status: true, data: [] });
  });
  const secondResponse = await handleRefundProcessorRequest(
    processorRequest(),
    secondDependencies,
  );
  const secondBody = await secondResponse.json();

  assertEquals(secondResponse.status, 200);
  assertEquals(secondBody.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 2);
  assertEquals(state.fetchCalls[1].method, "GET");
});

Deno.test("persists verified needs-attention evidence as reconciliation_required", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () =>
    Response.json({
      status: true,
      data: providerRefund("needs-attention"),
    }));

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.outcomeCalls.length, 1);
  assertEquals(state.outcomeCalls[0].providerStatus, "needs-attention");
  assertEquals(state.attemptStatus, "reconciliation_required");
});

Deno.test("does not persist an unsupported provider status", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () =>
    Response.json({
      status: true,
      data: providerRefund("unexpected-provider-state"),
    }));

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.outcomeCalls.length, 0);
  assertEquals(state.attemptStatus, "submitting");
});

Deno.test("does not process superseded original payments", async () => {
  const state = createState();
  state.payment.superseded_by = "another-payment-id";
  const dependencies = createDependencies(state, () => processedResponse());

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 0);
  assertEquals(state.createAttemptCalls.length, 0);
});

Deno.test("reconciles a duplicate provider reference using an exact GET match", async () => {
  const state = createState();
  state.claim = {
    attempt_id: ATTEMPT_ID,
    claimed: false,
    duplicate: true,
    submit_allowed: false,
  };

  const dependencies = createDependencies(state, (_input, init) => {
    assertEquals(init?.method ?? "GET", "GET");
    return Response.json({
      status: true,
      data: [providerRefund()],
    });
  });

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.completed, 1);
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "GET");
  assertEquals(state.outcomeCalls.length, 1);
  assertEquals(state.attemptStatus, "succeeded");
});

Deno.test("requires reconciliation when provider lookup returns a mismatched amount", async () => {
  const state = createState();
  state.claim = {
    attempt_id: ATTEMPT_ID,
    claimed: false,
    duplicate: true,
    submit_allowed: false,
  };

  const dependencies = createDependencies(state, () =>
    Response.json({
      status: true,
      data: [providerRefund("processed", { amount: 9999 })],
    }));

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.outcomeCalls.length, 0);
});

Deno.test("requires reconciliation when provider lookup has duplicate exact references", async () => {
  const state = createState();
  state.claim = {
    attempt_id: ATTEMPT_ID,
    claimed: false,
    duplicate: true,
    submit_allowed: false,
  };

  const dependencies = createDependencies(state, () =>
    Response.json({
      status: true,
      data: [providerRefund(), providerRefund()],
    }));

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.outcomeCalls.length, 0);
});

Deno.test("requires reconciliation when provider lookup is empty and never resubmits", async () => {
  const state = createState();
  state.refundStatus = "processing";
  state.attemptStatus = "submitting";

  const dependencies = createDependencies(state, (_input, init) => {
    assertEquals(init?.method ?? "GET", "GET");
    return Response.json({ status: true, data: [] });
  });

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "GET");
});

Deno.test("existing processing attempt is reconciled without another POST", async () => {
  const state = createState();
  state.refundStatus = "processing";
  state.attemptStatus = "processing";

  const dependencies = createDependencies(state, (_input, init) => {
    assertEquals(init?.method ?? "GET", "GET");
    return Response.json({
      status: true,
      data: [providerRefund("processed")],
    });
  });

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.examined, 1);
  assertEquals(body.counts.completed, 1);
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "GET");
  assertEquals(state.getAttemptCalls, [REFUND_ID]);
  assertEquals(state.attemptStatus, "succeeded");
});

Deno.test("terminal failed attempt is not submitted or reconciled again", async () => {
  const state = createState();
  state.refundStatus = "processing";
  state.attemptStatus = "failed";
  const dependencies = createDependencies(state);

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.failed, 1);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("terminal succeeded attempt is counted completed without provider calls", async () => {
  const state = createState();
  state.refundStatus = "processing";
  state.attemptStatus = "succeeded";
  const dependencies = createDependencies(state);

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.completed, 1);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("attempt identity mismatch fails closed before provider submission", async () => {
  const state = createState();
  const dependencies = createDependencies(state);
  const originalCreate = dependencies.createStore;

  dependencies.createStore = () => {
    const store = originalCreate();
    const original = store.createRefundAttempt;
    store.createRefundAttempt = async (refundId) => {
      const result = await original(refundId);
      return {
        ...result,
        data: result.data ? { ...result.data, refund_id: PAYMENT_ID } : null,
      };
    };
    return store;
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 0);
});

Deno.test("provider result with mismatched transaction reference is not recorded", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () =>
    Response.json({
      status: true,
      data: providerRefund("processed", {
        transaction: { reference: "different-transaction" },
      }),
    }));

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.outcomeCalls.length, 0);
});

Deno.test("outcome response with a different attempt ID fails closed", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () => processedResponse());
  const originalCreateStore = dependencies.createStore;

  dependencies.createStore = () => {
    const store = originalCreateStore();

    store.recordRefundAttemptOutcome = (args) => {
      state.outcomeCalls.push(args);
      return Promise.resolve({
        data: {
          attempt_id: "423e4567-e89b-42d3-a456-426614174000",
          attempt_status: "succeeded",
          duplicate: false,
        },
        error: null,
      });
    };

    return store;
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "POST");
  assertEquals(state.outcomeCalls.length, 1);
  assertEquals(state.attemptStatus, "submitting");
});

Deno.test("outcome RPC error after provider success fails closed", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () => processedResponse());
  const originalCreateStore = dependencies.createStore;

  dependencies.createStore = () => {
    const store = originalCreateStore();

    store.recordRefundAttemptOutcome = (args) => {
      state.outcomeCalls.push(args);
      return Promise.resolve({
        data: null,
        error: { message: "database unavailable" },
      });
    };

    return store;
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );
  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls.length, 1);
  assertEquals(state.fetchCalls[0].method, "POST");
  assertEquals(state.outcomeCalls.length, 1);
  assertEquals(state.attemptStatus, "submitting");
});
