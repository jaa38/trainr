import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createRevenueCatWebhookHandler } from "../index.ts";

const SECRET = "test-only-secret";
const APP_ID = "trainr-test-app-id";

function makeDeps(
  rpcResult: unknown = { result: "accepted", event_id: "db-event-1" },
  rpcError: { message: string } | null = null,
  rpcThrows = false,
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const logs: Array<{ level: string; fields: Record<string, unknown> }> = [];
  const envValues: Record<string, string> = {
    REVENUECAT_WEBHOOK_AUTHORIZATION: SECRET,
    REVENUECAT_ALLOWED_APP_IDS: APP_ID,
    REVENUECAT_ALLOWED_ENVIRONMENTS: "SANDBOX",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  };
  const handler = createRevenueCatWebhookHandler({
    env: (name) => envValues[name],
    createRpcClient: () => ({
      rpc: async (name, args) => {
        calls.push({ name, args });
        if (rpcThrows) throw new Error("simulated RPC transport failure");
        return { data: rpcResult, error: rpcError };
      },
    }),
    now: () => new Date("2026-12-08T12:00:00.000Z"),
    log: (level, fields) => logs.push({ level, fields }),
  });
  return { handler, calls, logs, envValues };
}

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    api_version: "1.0",
    event: {
      id: "evt_123",
      type: "INITIAL_PURCHASE",
      app_id: APP_ID,
      environment: "SANDBOX",
      app_user_id: "00000000-0000-4000-8000-000000000001",
      original_app_user_id: "00000000-0000-4000-8000-000000000001",
      aliases: [],
      transferred_from: [],
      transferred_to: [],
      event_timestamp_ms: 1796731200000,
      ...overrides,
    },
  };
}

function request(body: unknown, authorization = SECRET, method = "POST") {
  return new Request("https://example.test/revenuecat-webhook", {
    method,
    headers: { authorization, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

Deno.test("rejects non-POST methods", async () => {
  const { handler, calls } = makeDeps();
  const response = await handler(new Request("https://example.test", { method: "GET" }));
  assertEquals(response.status, 405);
  assertEquals(calls.length, 0);
});

Deno.test("rejects invalid authorization before parsing or RPC", async () => {
  const { handler, calls } = makeDeps();
  const response = await handler(request(validPayload(), "wrong"));
  assertEquals(response.status, 401);
  assertEquals(calls.length, 0);
});

Deno.test("rejects malformed JSON", async () => {
  const { handler, calls } = makeDeps();
  const response = await handler(request("{not-json"));
  assertEquals(response.status, 400);
  assertEquals(calls.length, 0);
});

Deno.test("rejects missing event envelope", async () => {
  const { handler } = makeDeps();
  const response = await handler(request({ api_version: "1.0" }));
  assertEquals(response.status, 400);
});

Deno.test("passes exact ten-argument RPC mapping and full root snapshot", async () => {
  const { handler, calls } = makeDeps();
  const payload = validPayload();
  const response = await handler(request(payload));
  assertEquals(response.status, 200);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].name, "ingest_revenuecat_webhook_event");
  assertEquals(Object.keys(calls[0].args).length, 10);
  assertEquals(calls[0].args.p_provider_event_id, "evt_123");
  assertEquals(calls[0].args.p_event_type, "INITIAL_PURCHASE");
  assertEquals(calls[0].args.p_event_timestamp_ms, 1796731200000);
  assertEquals(calls[0].args.p_payload_snapshot, payload);
  assertEquals(typeof calls[0].args.p_payload_hash, "string");
  assertEquals((calls[0].args.p_payload_hash as string).length, 64);
});

Deno.test("normalises absent optional IDs and arrays without inventing identifiers", async () => {
  const { handler, calls } = makeDeps();
  const response = await handler(request(validPayload({
    app_user_id: null,
    original_app_user_id: undefined,
    aliases: null,
    transferred_from: undefined,
    transferred_to: null,
  })));
  assertEquals(response.status, 200);
  assertEquals(calls[0].args.p_app_user_id, null);
  assertEquals(calls[0].args.p_original_app_user_id, null);
  assertEquals(calls[0].args.p_aliases, []);
  assertEquals(calls[0].args.p_transferred_from, []);
  assertEquals(calls[0].args.p_transferred_to, []);
});

Deno.test("rejects missing or invalid event timestamp", async () => {
  const { handler, calls } = makeDeps();
  const response = await handler(request(validPayload({ event_timestamp_ms: 0 })));
  assertEquals(response.status, 400);
  assertEquals(calls.length, 0);
});

Deno.test("rejects unexpected app and environment before RPC", async () => {
  const first = makeDeps();
  const appResponse = await first.handler(request(validPayload({ app_id: "other-app" })));
  assertEquals(appResponse.status, 400);
  assertEquals(first.calls.length, 0);

  const second = makeDeps();
  const envResponse = await second.handler(request(validPayload({ environment: "PRODUCTION" })));
  assertEquals(envResponse.status, 400);
  assertEquals(second.calls.length, 0);
});

Deno.test("returns 503 when database RPC fails so provider can retry", async () => {
  const { handler } = makeDeps(null, { message: "database unavailable" });
  const response = await handler(request(validPayload()));
  assertEquals(response.status, 503);
});

Deno.test("acknowledges durable accepted and duplicate outcomes", async () => {
  for (const result of ["accepted", "duplicate_processed"]) {
    const { handler } = makeDeps({ result, event_id: "db-event-1" });
    const response = await handler(request(validPayload()));
    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(body.result, result);
  }
});

Deno.test("acknowledges durably recorded terminal/reconciliation outcomes", async () => {
  for (const result of ["reconciliation_required", "dead_letter"]) {
    const { handler } = makeDeps({ result, event_id: "db-event-1" });
    const response = await handler(request(validPayload()));
    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(body.result, result);
  }
});

Deno.test("returns 503 for malformed or unknown RPC results", async () => {
  const malformed = makeDeps({ result: "accepted" });
  assertEquals((await malformed.handler(request(validPayload()))).status, 503);

  const unknown = makeDeps({ result: "unexpected_state", event_id: "db-event-1" });
  assertEquals((await unknown.handler(request(validPayload()))).status, 503);
});

Deno.test("does not log raw payload or authorization secret", async () => {
  const { handler, logs } = makeDeps();
  await handler(request(validPayload()));
  const serialized = JSON.stringify(logs);
  assertEquals(serialized.includes(SECRET), false);
  assertEquals(serialized.includes("INITIAL_PURCHASE"), false);
  assertStringIncludes(serialized, "evt_123");
});


Deno.test("normalises environment allow-list values without changing app ID matching", async () => {
  const { handler, envValues, calls } = makeDeps();
  envValues.REVENUECAT_ALLOWED_ENVIRONMENTS = " sandbox ";
  const response = await handler(request(validPayload()));
  assertEquals(response.status, 200);
  assertEquals(calls.length, 1);
});

Deno.test("rejects invalid identity arrays before RPC", async () => {
  const { handler, calls } = makeDeps();
  const response = await handler(request(validPayload({ aliases: ["valid", ""] })));
  assertEquals(response.status, 400);
  assertEquals(calls.length, 0);
});

Deno.test("rejects oversized bodies before RPC", async () => {
  const { handler, calls } = makeDeps();
  const oversized = "x".repeat(256 * 1024 + 1);
  const response = await handler(request(oversized));
  assertEquals(response.status, 413);
  assertEquals(calls.length, 0);
});

Deno.test("returns retryable 503 when RPC client throws", async () => {
  const { handler, calls } = makeDeps(undefined, null, true);
  const response = await handler(request(validPayload()));
  assertEquals(response.status, 503);
  assertEquals(calls.length, 1);
});
