import { createRefundStore } from "./store.ts";

function assertEquals(actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);

  if (a !== e) {
    throw new Error(`Assertion failed.\nExpected: ${e}\nActual:   ${a}`);
  }
}

function createMockAdmin() {
  const queries: Array<{
    table: string;
    operations: Array<[string, ...unknown[]]>;
  }> = [];

  const admin = {
    from(table: string) {
      const record = {
        table,
        operations: [] as Array<[string, ...unknown[]]>,
      };

      queries.push(record);

      const query: Record<string, (...args: any[]) => any> = {};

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

      query.maybeSingle = async () => ({
        data: { id: "refund-test-id" },
        error: null,
      });

      query.then = (
        resolve: (value: unknown) => unknown,
        reject?: (reason: unknown) => unknown,
      ) =>
        Promise.resolve({
          data: [],
          error: null,
        }).then(resolve, reject);

      return query;
    },
  };

  return { admin, queries };
}

function assertHasOperation(
  operations: Array<[string, ...unknown[]]>,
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

Deno.test("claimRefund only claims eligible non-legacy Paystack rows", async () => {
  const { admin, queries } = createMockAdmin();
  const store = createRefundStore(admin);

  const result = await store.claimRefund(
    "refund-test-id",
    "trainr_refund_test",
  );

  assertEquals(result.data, true);
  assertEquals(result.error, null);

  assertHasOperation(
    queries[0].operations,
    ["eq", "id", "refund-test-id"],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "legacy_request_only", false],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "provider", "paystack"],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "refund_status", "awaiting_integration"],
  );
  assertHasOperation(
    queries[0].operations,
    ["is", "provider_reference", null],
  );
});

Deno.test("updateRefundStatus requires the exact provider reference", async () => {
  const { admin, queries } = createMockAdmin();
  const store = createRefundStore(admin);

  const result = await store.updateRefundStatus(
    "refund-test-id",
    "trainr_refund_test",
    "completed",
  );

  assertEquals(result.data, true);
  assertEquals(result.error, null);

  assertHasOperation(
    queries[0].operations,
    ["eq", "id", "refund-test-id"],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "legacy_request_only", false],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "provider", "paystack"],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "refund_status", "processing"],
  );
  assertHasOperation(
    queries[0].operations,
    ["eq", "provider_reference", "trainr_refund_test"],
  );
});
