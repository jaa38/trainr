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
const PAYMENT_REFERENCE = "paystack_transaction_123";
const REFUND_REFERENCE = "trainr_refund_123e4567e89b42d3a456426614174000";

type TestState = {
  refundStatus: "awaiting_integration" | "processing";
  providerReference: string | null;
  updatedStatus: string | null;
  claimed: boolean;
  fetchCalls: number;
  payment: {
    id: string;
    provider: string;
    provider_reference: string | null;
    amount: string;
    currency: string;
    status: string;
    superseded_by: string | null;
  };
};

function createState(): TestState {
  return {
    refundStatus: "awaiting_integration",
    providerReference: null,
    updatedStatus: null,
    claimed: true,
    fetchCalls: 0,
    payment: {
      id: PAYMENT_ID,
      provider: "paystack",
      provider_reference: PAYMENT_REFERENCE,
      amount: "150.00",
      currency: "NGN",
      status: "successful",
      superseded_by: null,
    },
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
    provider_reference: null,
    updated_at: "2026-12-11T00:00:00.000Z",
  };
}

function createDependencies(
  state: TestState,
  providerResponse?: () => Response | Promise<Response>,
): ProcessorDependencies {
  const store: RefundStore = {
    async listRefunds(status) {
      if (status === "awaiting_integration") {
        return {
          data: state.refundStatus === "awaiting_integration"
            ? [createRefund()]
            : [],
          error: null,
        };
      }

      if (state.refundStatus === "processing") {
        return {
          data: [{
            ...createRefund(),
            refund_status: "processing",
            provider_reference: state.providerReference,
          }],
          error: null,
        };
      }

      return { data: [], error: null };
    },

    async getPayment() {
      return { data: state.payment, error: null };
    },

    async claimRefund(_refundId, reference) {
      if (!state.claimed) return { data: false, error: null };

      state.refundStatus = "processing";
      state.providerReference = reference;
      return { data: true, error: null };
    },

    async updateRefundStatus(_refundId, _providerReference, status) {
      state.updatedStatus = status;
      state.refundStatus = "processing";
      return { data: true, error: null };
    },
  };

  return {
    getExpectedSecret: () => "test-processor-secret",
    getPaystackSecret: () => "test-paystack-secret",
    createStore: () => store,
    fetch: async () => {
      state.fetchCalls++;

      if (providerResponse) return await providerResponse();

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

function processedResponse(): Response {
  return Response.json({
    status: true,
    message: "Refund processed",
    data: {
      status: "processed",
      reference: REFUND_REFERENCE,
      amount: 10000,
      currency: "NGN",
      transaction: { reference: PAYMENT_REFERENCE },
    },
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

Deno.test("creates a stable Paystack reference from a refund UUID", () => {
  assertEquals(
    createPaystackRefundReference(REFUND_ID),
    REFUND_REFERENCE,
  );
  assertThrows(() => createPaystackRefundReference("not-a-uuid"));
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
  assertEquals(state.fetchCalls, 0);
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

Deno.test("submits and records a verified processed refund", async () => {
  const state = createState();
  const dependencies = createDependencies(state, processedResponse);

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.success, true);
  assertEquals(body.examined, 1);
  assertEquals(body.counts.completed, 1);
  assertEquals(state.providerReference, REFUND_REFERENCE);
  assertEquals(state.updatedStatus, "completed");
  assertEquals(state.fetchCalls, 1);
});

Deno.test("does not submit when the conditional claim fails", async () => {
  const state = createState();
  state.claimed = false;

  const dependencies = createDependencies(state, processedResponse);

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.skipped, 1);
  assertEquals(state.fetchCalls, 0);
  assertEquals(state.updatedStatus, null);
});

Deno.test("rejects a mismatch between recorded original and payment amounts", async () => {
  const state = createState();
  state.payment.amount = "151.00";

  const dependencies = createDependencies(state, processedResponse);

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls, 0);
  assertEquals(state.providerReference, null);
});

Deno.test("does not automatically resubmit after an ambiguous provider timeout", async () => {
  const state = createState();
  const dependencies = createDependencies(state, async () => {
    throw new Error("Simulated network timeout.");
  });

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.refundStatus, "processing");
  assertEquals(state.providerReference, REFUND_REFERENCE);
  assertEquals(state.updatedStatus, null);
  assertEquals(state.fetchCalls, 1);
});

Deno.test("keeps needs-attention refunds in processing for reconciliation", async () => {
  const state = createState();
  const dependencies = createDependencies(state, () =>
    Response.json({
      status: true,
      data: {
        status: "needs-attention",
        reference: REFUND_REFERENCE,
        amount: 10000,
        currency: "NGN",
        transaction: { reference: PAYMENT_REFERENCE },
      },
    }));

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.updatedStatus, null);
  assertEquals(state.refundStatus, "processing");
});

Deno.test("does not process superseded original payments", async () => {
  const state = createState();
  state.payment.superseded_by = "another-payment-id";

  const dependencies = createDependencies(state, processedResponse);

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls, 0);
});

Deno.test("Paystack 409 reconciles an existing refund by exact reference", async () => {
  const state = createState();
  const dependencies = createDependencies(state);

  dependencies.fetch = async (_input, init) => {
    state.fetchCalls++;

    if (init?.method === "POST") {
      return new Response(
        JSON.stringify({ status: false, message: "Duplicate reference" }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );
    }

    return Response.json({
      status: true,
      data: [{
        status: "processed",
        reference: REFUND_REFERENCE,
        amount: 10000,
        currency: "NGN",
        transaction_reference: PAYMENT_REFERENCE,
      }],
    });
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.completed, 1);
  assertEquals(state.fetchCalls, 2);
  assertEquals(state.updatedStatus, "completed");
});

Deno.test("Paystack 409 with mismatched amount requires reconciliation", async () => {
  const state = createState();
  const dependencies = createDependencies(state);

  dependencies.fetch = async (_input, init) => {
    state.fetchCalls++;

    if (init?.method === "POST") {
      return new Response("{}", { status: 409 });
    }

    return Response.json({
      status: true,
      data: [{
        status: "processed",
        reference: REFUND_REFERENCE,
        amount: 9999,
        currency: "NGN",
        transaction_reference: PAYMENT_REFERENCE,
      }],
    });
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls, 2);
  assertEquals(state.updatedStatus, null);
  assertEquals(state.refundStatus, "processing");
});

Deno.test("Paystack 409 with an empty lookup does not resubmit", async () => {
  const state = createState();
  const dependencies = createDependencies(state);

  dependencies.fetch = async (_input, init) => {
    state.fetchCalls++;

    if (init?.method === "POST") {
      return new Response("{}", { status: 409 });
    }

    return Response.json({ status: true, data: [] });
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.counts.reconciliation_required, 1);
  assertEquals(state.fetchCalls, 2);
  assertEquals(state.updatedStatus, null);
  assertEquals(state.refundStatus, "processing");
});

Deno.test("existing processing refund is reconciled without another POST", async () => {
  const state = createState();
  state.refundStatus = "processing";
  state.providerReference = REFUND_REFERENCE;

  const dependencies = createDependencies(state);

  dependencies.fetch = async (_input, init) => {
    state.fetchCalls++;

    if (init?.method === "POST") {
      throw new Error("Existing processing refund must not be resubmitted.");
    }

    return Response.json({
      status: true,
      data: [{
        status: "processed",
        reference: REFUND_REFERENCE,
        amount: 10000,
        currency: "NGN",
        transaction_reference: PAYMENT_REFERENCE,
      }],
    });
  };

  const response = await handleRefundProcessorRequest(
    processorRequest(),
    dependencies,
  );

  const body = await response.json();

  assertEquals(response.status, 200);
  assertEquals(body.examined, 1);
  assertEquals(body.counts.completed, 1);
  assertEquals(state.fetchCalls, 1);
  assertEquals(state.updatedStatus, "completed");
});
