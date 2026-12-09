import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_BODY_BYTES = 256 * 1024;
const MAX_ID_LENGTH = 255;
const MAX_ARRAY_ITEMS = 100;
const MAX_EVENT_TYPE_LENGTH = 100;

export type JsonObject = Record<string, unknown>;

type EnvReader = (name: string) => string | undefined;
type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{
    data: unknown;
    error: { message?: string } | null;
  }>;
};

type ReceiverDependencies = {
  env: EnvReader;
  createRpcClient: (url: string, serviceRoleKey: string) => RpcClient;
  now?: () => Date;
  log?: (level: "info" | "warn" | "error", fields: JsonObject) => void;
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function jsonResponse(status: number, body: JsonObject): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > maxLength) {
    throw new HttpError(400, `Invalid ${name}`);
  }
  return value;
}

function optionalIdentity(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  return requiredString(value, name, MAX_ID_LENGTH);
}

function identityArray(value: unknown, name: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ARRAY_ITEMS) {
    throw new HttpError(400, `Invalid ${name}`);
  }
  return value.map((item, index) => requiredString(item, `${name}[${index}]`, MAX_ID_LENGTH));
}

function positiveBigintNumber(value: unknown): number {
  // JSON numbers must be safe integers; unsafe values cannot be represented losslessly.
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new HttpError(400, "Invalid event.event_timestamp_ms");
  }
  return value;
}

function parseCsvAllowList(value: string | undefined, normalise?: (value: string) => string): Set<string> {
  return new Set(
    (value ?? "").split(",").map((part) => part.trim()).filter(Boolean).map((part) => normalise ? normalise(part) : part),
  );
}


async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, "Payload too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digestInput = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(digestInput).set(bytes);

  const digest = await crypto.subtle.digest("SHA-256", digestInput);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeLog(
  logger: NonNullable<ReceiverDependencies["log"]>,
  level: "info" | "warn" | "error",
  fields: JsonObject,
) {
  // Deliberately exclude credentials, raw body, and provider payload values.
  logger(level, fields);
}

export function createRevenueCatWebhookHandler(deps: ReceiverDependencies) {
  const log = deps.log ?? ((level, fields) => console[level](JSON.stringify(fields)));

  return async (request: Request): Promise<Response> => {
    const receivedAt = (deps.now ?? (() => new Date()))().toISOString();

    if (request.method !== "POST") {
      return jsonResponse(405, { error: "method_not_allowed" });
    }

    const expectedAuthorization = deps.env("REVENUECAT_WEBHOOK_AUTHORIZATION");
    if (!expectedAuthorization) {
      safeLog(log, "error", { code: "missing_webhook_secret", received_at: receivedAt });
      return jsonResponse(503, { error: "receiver_not_configured" });
    }

    const suppliedAuthorization = request.headers.get("authorization");
    if (!suppliedAuthorization || suppliedAuthorization !== expectedAuthorization) {
      safeLog(log, "warn", { code: "webhook_authentication_failed", received_at: receivedAt });
      return jsonResponse(401, { error: "unauthorized" });
    }

    const contentLength = request.headers.get("content-length");
    if (contentLength !== null) {
      const parsedLength = Number(contentLength);
      if (!Number.isFinite(parsedLength) || parsedLength < 0 || parsedLength > MAX_BODY_BYTES) {
        return jsonResponse(413, { error: "payload_too_large" });
      }
    }

    let rawBytes: Uint8Array;
    try {
      rawBytes = await readBoundedBody(request, MAX_BODY_BYTES);
    } catch (error) {
      if (error instanceof HttpError && error.status === 413) {
        return jsonResponse(413, { error: "payload_too_large" });
      }
      return jsonResponse(400, { error: "invalid_request_body" });
    }
    if (rawBytes.byteLength === 0) return jsonResponse(400, { error: "empty_request_body" });

    const payloadHash = await sha256Hex(rawBytes);
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
    } catch {
      return jsonResponse(400, { error: "invalid_json" });
    }
    if (!isRecord(payload) || !isRecord(payload.event)) {
      return jsonResponse(400, { error: "invalid_webhook_envelope" });
    }

    const event = payload.event;
    let eventId: string;
    let eventType: string;
    let appUserId: string | null;
    let originalAppUserId: string | null;
    let aliases: string[];
    let transferredFrom: string[];
    let transferredTo: string[];
    let eventTimestampMs: number;

    try {
      eventId = requiredString(event.id, "event.id", MAX_ID_LENGTH);
      eventType = requiredString(event.type, "event.type", MAX_EVENT_TYPE_LENGTH);
      appUserId = optionalIdentity(event.app_user_id, "event.app_user_id");
      originalAppUserId = optionalIdentity(event.original_app_user_id, "event.original_app_user_id");
      aliases = identityArray(event.aliases, "event.aliases");
      transferredFrom = identityArray(event.transferred_from, "event.transferred_from");
      transferredTo = identityArray(event.transferred_to, "event.transferred_to");
      eventTimestampMs = positiveBigintNumber(event.event_timestamp_ms);
    } catch (error) {
      if (error instanceof HttpError) return jsonResponse(error.status, { error: "invalid_event", detail: error.message });
      return jsonResponse(400, { error: "invalid_event" });
    }

    const expectedAppIds = parseCsvAllowList(deps.env("REVENUECAT_ALLOWED_APP_IDS"));
    const allowedEnvironments = parseCsvAllowList(
      deps.env("REVENUECAT_ALLOWED_ENVIRONMENTS"),
      (value) => value.toUpperCase(),
    );
    const appId = typeof event.app_id === "string" ? event.app_id : null;
    const environment = typeof event.environment === "string" ? event.environment.toUpperCase() : null;

    // Fail closed until the app and environment allow-lists are deliberately configured.
    if (expectedAppIds.size === 0 || allowedEnvironments.size === 0) {
      safeLog(log, "error", { code: "missing_app_environment_allowlist", event_id: eventId, received_at: receivedAt });
      return jsonResponse(503, { error: "receiver_not_configured" });
    }
    if (!appId || !expectedAppIds.has(appId)) {
      safeLog(log, "warn", { code: "unexpected_app_id", event_id: eventId, received_at: receivedAt });
      return jsonResponse(400, { error: "unexpected_app_id" });
    }
    if (!environment || !allowedEnvironments.has(environment)) {
      safeLog(log, "warn", { code: "unexpected_environment", event_id: eventId, received_at: receivedAt });
      return jsonResponse(400, { error: "unexpected_environment" });
    }

    const supabaseUrl = deps.env("SUPABASE_URL");
    const serviceRoleKey = deps.env("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      safeLog(log, "error", { code: "missing_database_configuration", event_id: eventId, received_at: receivedAt });
      return jsonResponse(503, { error: "receiver_not_configured" });
    }

    let data: unknown;
    let error: { message?: string } | null;
    try {
      const rpcClient = deps.createRpcClient(supabaseUrl, serviceRoleKey);
      const rpcResponse = await rpcClient.rpc("ingest_revenuecat_webhook_event", {
        p_provider_event_id: eventId,
        p_event_type: eventType,
        p_app_user_id: appUserId,
        p_original_app_user_id: originalAppUserId,
        p_aliases: aliases,
        p_transferred_from: transferredFrom,
        p_transferred_to: transferredTo,
        p_event_timestamp_ms: eventTimestampMs,
        p_payload_hash: payloadHash,
        p_payload_snapshot: payload,
      });
      data = rpcResponse.data;
      error = rpcResponse.error;
    } catch {
      safeLog(log, "error", { code: "ingestion_rpc_exception", event_id: eventId, received_at: receivedAt });
      return jsonResponse(503, { error: "temporary_ingestion_failure" });
    }

    if (error) {
      safeLog(log, "error", { code: "ingestion_rpc_failed", event_id: eventId, received_at: receivedAt });
      return jsonResponse(503, { error: "temporary_ingestion_failure" });
    }

    if (!isRecord(data) || typeof data.result !== "string" || typeof data.event_id !== "string") {
      safeLog(log, "error", { code: "invalid_ingestion_rpc_result", event_id: eventId, received_at: receivedAt });
      return jsonResponse(503, { error: "invalid_ingestion_result" });
    }

    const result = data.result;
    if (result === "accepted" || result === "duplicate_processed") {
      safeLog(log, "info", { code: result, event_id: eventId, database_event_id: data.event_id, received_at: receivedAt });
      return jsonResponse(200, { received: true, result });
    }
    if (result === "reconciliation_required" || result === "dead_letter") {
      safeLog(log, "error", { code: result, event_id: eventId, database_event_id: data.event_id, received_at: receivedAt });
      return jsonResponse(200, { received: true, result });
    }

    safeLog(log, "error", { code: "unknown_ingestion_rpc_result", event_id: eventId, received_at: receivedAt });
    return jsonResponse(503, { error: "unknown_ingestion_result" });
  };
}

if (import.meta.main) {
  const handler = createRevenueCatWebhookHandler({
    env: (name) => Deno.env.get(name),
    createRpcClient: (url, serviceRoleKey) =>
      createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      }),
  });
  Deno.serve(handler);
}
