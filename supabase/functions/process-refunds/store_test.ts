import { createRefundStore } from "./store.ts";

function assertEquals(actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);

  if (a !== e) {
    throw new Error(`Assertion failed.\nExpected: ${e}\nActual:   ${a}`);
  }
}

function assert(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) throw new Error(message);
}

function createMockAdmin(options: {
  rpcResults?: Record<
    string,
    { data: unknown; error: unknown }
  >;
  listRefundsResult?: { data: unknown; error: unknown };
} = {}) {
  const queries: {
    table: string;
    operations: [string, ...unknown[]][];
  }[] = [];

  const rpcCalls: {
    functionName: string;
    args: Record<string, unknown>;
  }[] = [];

  const admin = {
    from(table: string) {
      const record = {
        table,
        operations: [] as [string, ...unknown[]][],
      };

      queries.push(record);

      const query: Record<string, unknown> = {};

      for (
        const method of [
          "select",
          "eq",
          "order",
          "limit",
          "lt",
          "update",
          "is",
          "not",
        ]
      ) {
        query[method] = (...args: unknown[]) => {
          record.operations.push([method, ...args]);
          return query;
        };
      }

      query.maybeSingle = () =>
        Promise.resolve({
          data: { id: "payment-test-id" },
          error: null,
        });

      query.then = (
        resolve: (value: unknown) => unknown,
        reject?: (reason: unknown) => unknown,
      ) =>
        Promise.resolve(
          options.listRefundsResult ?? {
            data: [],
            error: null,
          },
        ).then(resolve, reject);

      return query;
    },

    rpc(
      functionName: string,
      args: Record<string, unknown>,
    ) {
      rpcCalls.push({ functionName, args });

      return Promise.resolve(
        options.rpcResults?.[functionName] ?? {
          data: null,
          error: null,
        },
      );
    },
  };

  return { admin, queries, rpcCalls };
}

function assertHasOperation(
  operations: [string, ...unknown[]][],
  expected: [string, ...unknown[]],
): void {
  const found = operations.some(
    (operation) => JSON.stringify(operation) === JSON.stringify(expected),
  );

  if (!found) {
    throw new Error(
      `Missing query operation: ${JSON.stringify(expected)}\n` +
        `Actual operations: ${JSON.stringify(operations)}`,
    );
  }
}

const attempt = {
  attempt_id: "attempt-test-id",
  attempt_number: 1,
  refund_id: "refund-test-id",
  attempt_status: "queued",
  provider_reference: null,
  amount: "1250.00",
  currency: "NGN",
  transaction_reference: "paystack-transaction-reference",
};

Deno.test("listRefunds excludes legacy and non-Paystack rows", async () => {
  const { admin, queries } = createMockAdmin();
  const store = createRefundStore(admin);

  const result = await store.listRefunds(
    "awaiting_integration",
    null,
    25,
  );

  assertEquals(result.error, null);
  assertEquals(queries.length, 1);
  assertEquals(queries[0].table, "payment_refunds");

  assertHasOperation(
    queries[0].operations,
    ["eq", "refund_status", "awaiting_integration"],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "legacy_request_only", false],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "provider", "paystack"],
  );
});

Deno.test("listRefunds reports malformed non-array data", async () => {
  const { admin } = createMockAdmin({
    listRefundsResult: {
      data: { unexpected: "object" },
      error: null,
    },
  });
  const store = createRefundStore(admin);

  const result = await store.listRefunds(
    "awaiting_integration",
    null,
    25,
  );

  assertEquals(result.data, []);
  assertEquals(
    result.error,
    { message: "listRefunds returned an invalid result." },
  );
});

Deno.test("listRefunds applies updatedBefore only when supplied", async () => {
  const { admin, queries } = createMockAdmin();
  const store = createRefundStore(admin);

  await store.listRefunds("processing", "2026-12-14T10:00:00.000Z", 10);

  assertEquals(queries.length, 1);
  assertHasOperation(
    queries[0].operations,
    ["lt", "updated_at", "2026-12-14T10:00:00.000Z"],
  );
  assertHasOperation(queries[0].operations, ["limit", 10]);
});

Deno.test("getPayment remains a read-only booking payment lookup", async () => {
  const { admin, queries } = createMockAdmin();
  const store = createRefundStore(admin);

  const result = await store.getPayment("payment-test-id");

  assertEquals(result.error, null);
  assertEquals(result.data, { id: "payment-test-id" });
  assertEquals(queries.length, 1);
  assertEquals(queries[0].table, "booking_payments");
  assertHasOperation(
    queries[0].operations,
    ["eq", "id", "payment-test-id"],
  );
  assertHasOperation(
    queries[0].operations,
    [
      "select",
      "id,provider,provider_reference,amount,currency,status,superseded_by",
    ],
  );
});

Deno.test("createRefundAttempt calls the creation RPC and parses its result", async () => {
  const { admin, rpcCalls } = createMockAdmin({
    rpcResults: {
      create_payment_refund_attempt: {
        data: attempt,
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.createRefundAttempt("refund-test-id");

  assertEquals(result.error, null);
  assertEquals(result.data, attempt);
  assertEquals(rpcCalls, [{
    functionName: "create_payment_refund_attempt",
    args: { p_refund_id: "refund-test-id" },
  }]);
});

Deno.test("createRefundAttempt accepts a queued attempt before provider reference assignment", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      create_payment_refund_attempt: {
        data: attempt,
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.createRefundAttempt("refund-test-id");

  assertEquals(result.error, null);
  assertEquals(result.data?.attempt_status, "queued");
  assertEquals(result.data?.provider_reference, null);
});

Deno.test("createRefundAttempt rejects a non-queued attempt without a provider reference", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      create_payment_refund_attempt: {
        data: {
          ...attempt,
          attempt_status: "processing",
          provider_reference: null,
        },
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.createRefundAttempt("refund-test-id");

  assertEquals(result.data, null);
  assertEquals(
    result.error,
    {
      message: "create_payment_refund_attempt returned an invalid result.",
    },
  );
});

Deno.test("getRefundAttempt returns null when the RPC has no attempt", async () => {
  const { admin, rpcCalls } = createMockAdmin({
    rpcResults: {
      get_payment_refund_attempt_for_processing: {
        data: null,
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.getRefundAttempt("refund-test-id");

  assertEquals(result.data, null);
  assertEquals(result.error, null);
  assertEquals(rpcCalls, [{
    functionName: "get_payment_refund_attempt_for_processing",
    args: { p_refund_id: "refund-test-id" },
  }]);
});

Deno.test("getRefundAttempt restores refund ID omitted by the read RPC", async () => {
  const rpcAttempt = {
    attempt_id: "attempt-test-id",
    attempt_number: 1,
    attempt_status: "processing",
    provider_reference: "trainr_refund_attempttestid",
    transaction_reference: "paystack-transaction-reference",
    amount: "1250.00",
    currency: "NGN",
    provider_status: "pending",
    submitted_at: "2026-12-14T10:00:00Z",
    created_at: "2026-12-14T09:59:00Z",
    updated_at: "2026-12-14T10:00:00Z",
    last_reconciled_at: null,
  };
  const { admin } = createMockAdmin({
    rpcResults: {
      get_payment_refund_attempt_for_processing: {
        data: rpcAttempt,
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.getRefundAttempt("refund-test-id");

  assertEquals(result.error, null);
  assertEquals(result.data?.refund_id, "refund-test-id");
  assertEquals(result.data?.attempt_id, "attempt-test-id");
  assertEquals(result.data?.attempt_status, "processing");
});

Deno.test("claimRefundAttempt calls the claim RPC with exact attempt identity", async () => {
  const claim = {
    attempt_id: "attempt-test-id",
    claimed: true,
    duplicate: false,
    submit_allowed: true,
  };
  const { admin, rpcCalls } = createMockAdmin({
    rpcResults: {
      claim_payment_refund_attempt: {
        data: claim,
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.claimRefundAttempt(
    "attempt-test-id",
    "trainr_refund_attempttestid",
    "paystack-transaction-reference",
  );

  assertEquals(result.data, claim);
  assertEquals(result.error, null);
  assertEquals(rpcCalls, [{
    functionName: "claim_payment_refund_attempt",
    args: {
      p_attempt_id: "attempt-test-id",
      p_provider_reference: "trainr_refund_attempttestid",
      p_transaction_reference: "paystack-transaction-reference",
    },
  }]);
});

Deno.test("recordRefundAttemptOutcome calls the outcome RPC with exact evidence", async () => {
  const outcome = {
    attempt_id: "attempt-test-id",
    attempt_status: "succeeded",
    duplicate: false,
  };
  const { admin, rpcCalls } = createMockAdmin({
    rpcResults: {
      record_payment_refund_attempt_outcome: {
        data: outcome,
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.recordRefundAttemptOutcome({
    attemptId: "attempt-test-id",
    providerReference: "trainr_refund_attempttestid",
    transactionReference: "paystack-transaction-reference",
    providerStatus: "processed",
    amountKobo: 125000,
    currency: "NGN",
    correlationId: "paystack-correlation-id",
  });

  assertEquals(result.data, outcome);
  assertEquals(result.error, null);
  assertEquals(rpcCalls, [{
    functionName: "record_payment_refund_attempt_outcome",
    args: {
      p_attempt_id: "attempt-test-id",
      p_provider_reference: "trainr_refund_attempttestid",
      p_transaction_reference: "paystack-transaction-reference",
      p_provider_status: "processed",
      p_amount_kobo: 125000,
      p_currency: "NGN",
      p_correlation_id: "paystack-correlation-id",
    },
  }]);
});

Deno.test("recordRefundAttemptOutcome sends null when correlation ID is omitted", async () => {
  const { admin, rpcCalls } = createMockAdmin({
    rpcResults: {
      record_payment_refund_attempt_outcome: {
        data: {
          attempt_id: "attempt-test-id",
          attempt_status: "processing",
          duplicate: false,
        },
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.recordRefundAttemptOutcome({
    attemptId: "attempt-test-id",
    providerReference: "trainr_refund_attempttestid",
    transactionReference: "paystack-transaction-reference",
    providerStatus: "pending",
    amountKobo: 125000,
    currency: "NGN",
  });

  assertEquals(result.error, null);
  assertEquals(
    rpcCalls[0].args.p_correlation_id,
    null,
  );
});

Deno.test("RPC errors are returned without attempting to parse data", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      create_payment_refund_attempt: {
        data: attempt,
        error: { message: "database unavailable" },
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.createRefundAttempt("refund-test-id");

  assertEquals(result.data, null);
  assertEquals(result.error, { message: "database unavailable" });
});

Deno.test("invalid create RPC results fail closed", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      create_payment_refund_attempt: {
        data: { ...attempt, attempt_number: "1" },
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.createRefundAttempt("refund-test-id");

  assertEquals(result.data, null);
  assertEquals(
    result.error,
    {
      message: "create_payment_refund_attempt returned an invalid result.",
    },
  );
});

Deno.test("invalid claim RPC results fail closed when submit_allowed is missing", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      claim_payment_refund_attempt: {
        data: {
          attempt_id: "attempt-test-id",
          claimed: true,
          duplicate: false,
        },
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.claimRefundAttempt(
    "attempt-test-id",
    "trainr_refund_attempttestid",
    "paystack-transaction-reference",
  );

  assertEquals(result.data, null);
  assertEquals(
    result.error,
    {
      message: "claim_payment_refund_attempt returned an invalid result.",
    },
  );
});

Deno.test("invalid outcome RPC results fail closed", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      record_payment_refund_attempt_outcome: {
        data: {
          attempt_id: "attempt-test-id",
          attempt_status: "unknown",
          duplicate: false,
        },
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.recordRefundAttemptOutcome({
    attemptId: "attempt-test-id",
    providerReference: "trainr_refund_attempttestid",
    transactionReference: "paystack-transaction-reference",
    providerStatus: "processed",
    amountKobo: 125000,
    currency: "NGN",
  });

  assertEquals(result.data, null);
  assertEquals(
    result.error,
    {
      message:
        "record_payment_refund_attempt_outcome returned an invalid result.",
    },
  );
});

Deno.test("store uses RPCs for attempt mutations and never queries attempt tables", async () => {
  const { admin, queries, rpcCalls } = createMockAdmin({
    rpcResults: {
      create_payment_refund_attempt: {
        data: attempt,
        error: null,
      },
      claim_payment_refund_attempt: {
        data: {
          attempt_id: "attempt-test-id",
          claimed: true,
          duplicate: false,
          submit_allowed: true,
        },
        error: null,
      },
      record_payment_refund_attempt_outcome: {
        data: {
          attempt_id: "attempt-test-id",
          attempt_status: "succeeded",
          duplicate: false,
        },
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  await store.createRefundAttempt("refund-test-id");
  await store.claimRefundAttempt(
    "attempt-test-id",
    "trainr_refund_attempttestid",
    "paystack-transaction-reference",
  );
  await store.recordRefundAttemptOutcome({
    attemptId: "attempt-test-id",
    providerReference: "trainr_refund_attempttestid",
    transactionReference: "paystack-transaction-reference",
    providerStatus: "processed",
    amountKobo: 125000,
    currency: "NGN",
  });

  assertEquals(queries.length, 0);
  assertEquals(
    rpcCalls.map((call) => call.functionName),
    [
      "create_payment_refund_attempt",
      "claim_payment_refund_attempt",
      "record_payment_refund_attempt_outcome",
    ],
  );
  assert(
    !queries.some((query) =>
      query.table === "payment_refund_attempts" ||
      query.table === "payment_refund_attempt_events"
    ),
    "Attempt tables must not be accessed directly.",
  );
});

Deno.test("getRefundAttempt rejects an attempt belonging to another refund", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      get_payment_refund_attempt_for_processing: {
        data: {
          ...attempt,
          refund_id: "another-refund-id",
          attempt_status: "processing",
          provider_reference: "trainr_refund_attempttestid",
        },
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.getRefundAttempt("refund-test-id");

  assertEquals(result.data, null);
  assertEquals(
    result.error,
    {
      message:
        "get_payment_refund_attempt_for_processing returned an invalid result.",
    },
  );
});

Deno.test("getRefundAttempt rejects multiple RPC records", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      get_payment_refund_attempt_for_processing: {
        data: [attempt, attempt],
        error: null,
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.getRefundAttempt("refund-test-id");

  assertEquals(result.data, null);
  assertEquals(
    result.error,
    {
      message:
        "get_payment_refund_attempt_for_processing returned multiple records.",
    },
  );
});

Deno.test("getRefundAttempt returns RPC errors without parsing data", async () => {
  const { admin } = createMockAdmin({
    rpcResults: {
      get_payment_refund_attempt_for_processing: {
        data: attempt,
        error: { message: "refund attempt lookup unavailable" },
      },
    },
  });
  const store = createRefundStore(admin);

  const result = await store.getRefundAttempt("refund-test-id");

  assertEquals(result.data, null);
  assertEquals(
    result.error,
    { message: "refund attempt lookup unavailable" },
  );
});
