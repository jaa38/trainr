const MAX_WEBHOOK_BODY_BYTES = 1_048_576;

const jsonResponse = (
  body: Record<string, unknown>,
  status = 200,
) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

/**
 * Read the request incrementally so an oversized webhook body is rejected
 * before the complete body is buffered in memory.
 */
async function readBodyWithLimit(
  req: Request,
): Promise<Uint8Array | null> {
  if (!req.body) {
    return new Uint8Array();
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;

      if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
        await reader.cancel();
        return null;
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function sha256BytesHex(value: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    toOwnedArrayBuffer(value),
  );
  return toHex(new Uint8Array(digest));
}

async function sha256Hex(value: string): Promise<string> {
  return await sha256BytesHex(new TextEncoder().encode(value));
}

async function verifyPaystackSignatureBytes(
  bodyBytes: Uint8Array,
  signature: string | null,
  secretKey: string,
): Promise<boolean> {
  if (!signature || !/^[a-f0-9]{128}$/i.test(signature)) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secretKey),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );

  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    toOwnedArrayBuffer(bodyBytes),
  );
  const expected = toHex(new Uint8Array(digest));
  let difference = 0;
  const normalizedSignature = signature.toLowerCase();

  for (let i = 0; i < expected.length; i++) {
    difference |= expected.charCodeAt(i) ^
      normalizedSignature.charCodeAt(i);
  }

  return difference === 0;
}

export async function verifyPaystackSignature(
  rawBody: string,
  signature: string | null,
  secretKey: string,
): Promise<boolean> {
  return await verifyPaystackSignatureBytes(
    new TextEncoder().encode(rawBody),
    signature,
    secretKey,
  );
}

type WebhookEvent = {
  event?: unknown;
  data?: {
    id?: unknown;
    reference?: unknown;
    refund_reference?: unknown;
    transaction_reference?: unknown;
    status?: unknown;
    amount?: unknown;
    currency?: unknown;
  };
};

export type WebhookProcessor = (args: {
  eventKey: string;
  eventType: string;
  reference: string | null;
  refundReference: string | null;
  transactionReference: string | null;
  amountKobo: number | null;
  currency: string | null;
  providerStatus: string | null;
  rawPayload: string;
  payloadHash: string;
  providerEventId: string | null;
}) => Promise<{
  data: unknown;
  error: { message: string } | null;
}>;

type WebhookDependencies = {
  getSecretKey: () => string | undefined;
  processChargeEvent: WebhookProcessor;
  processRefundEvent: WebhookProcessor;
};

export async function handlePaystackWebhook(
  req: Request,
  dependencies: WebhookDependencies,
): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  const secretKey = dependencies.getSecretKey();

  if (!secretKey) {
    console.error("PAYSTACK_SECRET_KEY is not configured.");
    return jsonResponse({ error: "Webhook is not configured." }, 500);
  }

  let bodyBytes: Uint8Array | null;

  try {
    bodyBytes = await readBodyWithLimit(req);
  } catch {
    return jsonResponse({ error: "Unable to read request body." }, 400);
  }

  if (bodyBytes === null) {
    return jsonResponse(
      { error: "Webhook payload exceeds the 1 MB limit." },
      413,
    );
  }

  let rawBody: string;

  try {
    rawBody = new TextDecoder("utf-8", {
      fatal: true,
      // Preserve a UTF-8 BOM as part of the signed payload, if present.
      ignoreBOM: true,
    }).decode(bodyBytes);
  } catch {
    return jsonResponse({ error: "Webhook payload must be valid UTF-8." }, 400);
  }

  let validSignature: boolean;

  try {
    validSignature = await verifyPaystackSignatureBytes(
      bodyBytes,
      req.headers.get("x-paystack-signature"),
      secretKey,
    );
  } catch {
    return jsonResponse({ error: "Unable to verify webhook signature." }, 500);
  }

  if (!validSignature) {
    return jsonResponse({ error: "Invalid webhook signature." }, 401);
  }

  let event: WebhookEvent;

  try {
    event = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  if (
    !event ||
    typeof event !== "object" ||
    Array.isArray(event)
  ) {
    return jsonResponse(
      { error: "Invalid webhook payload structure." },
      400,
    );
  }

  if (
    typeof event.event !== "string" ||
    event.event.length === 0 ||
    event.event.length > 100
  ) {
    return jsonResponse({ error: "Invalid event type." }, 400);
  }

  const data = event.data;

  const REFUND_EVENT_TYPES = new Set([
    "refund.pending",
    "refund.processing",
    "refund.needs-attention",
    "refund.processed",
    "refund.failed",
  ]);

  const isRefundEvent = REFUND_EVENT_TYPES.has(event.event);

  if (event.event.startsWith("refund.") && !isRefundEvent) {
    return jsonResponse({ error: "Unsupported refund event type." }, 400);
  }

  const reference = !isRefundEvent &&
      typeof data?.reference === "string"
    ? data.reference
    : null;

  const refundReference = isRefundEvent &&
      typeof data?.refund_reference === "string"
    ? data.refund_reference
    : null;

  const transactionReference = isRefundEvent &&
      typeof data?.transaction_reference === "string"
    ? data.transaction_reference
    : null;

  // Preserve the provider's original value. The database validates and
  // normalizes constrained columns while retaining the raw payload as evidence.
  const currency = typeof data?.currency === "string" ? data.currency : null;

  const providerStatus = typeof data?.status === "string" ? data.status : null;

  const amountValue = typeof data?.amount === "number"
    ? data.amount
    : isRefundEvent &&
        typeof data?.amount === "string" &&
        /^\d+$/.test(data.amount)
    ? Number(data.amount)
    : null;

  const amountKobo = typeof amountValue === "number" &&
      Number.isSafeInteger(amountValue) && amountValue > 0
    ? amountValue
    : null;

  // Hash every exact signed body, including events with a provider event ID.
  // This hash is retained as evidence and is also the fallback event identity.
  const payloadHash = await sha256BytesHex(bodyBytes);

  const providerEventId =
    (typeof data?.id === "number" && Number.isSafeInteger(data.id)) ||
      (typeof data?.id === "string" && data.id.length > 0)
      ? String(data.id)
      : null;

  let eventIdentity = providerEventId ?? payloadHash;

  // Keep the event key within the database's 255-character limit.
  const eventKeyPrefix = `${event.event}:`;
  const maximumIdentityLength = 255 - eventKeyPrefix.length;

  if (eventIdentity.length > maximumIdentityLength) {
    eventIdentity = await sha256Hex(eventIdentity);
  }

  const eventKey = `${eventKeyPrefix}${eventIdentity}`;

  // Paystack refund processing requires an uppercase ISO currency code.
  // Keep the original signed payload and parsed currency unchanged as evidence.
  const processingCurrency = isRefundEvent &&
      typeof currency === "string" &&
      /^[A-Za-z]{3}$/.test(currency)
    ? currency.toUpperCase()
    : currency;

  try {
    const processor = isRefundEvent
      ? dependencies.processRefundEvent
      : dependencies.processChargeEvent;

    const { data: result, error } = await processor({
      eventKey,
      eventType: event.event,
      reference,
      refundReference,
      transactionReference,
      amountKobo,
      currency: processingCurrency,
      providerStatus,
      rawPayload: rawBody,
      payloadHash,
      providerEventId,
    });

    if (error) {
      console.error("Paystack webhook processing failed:", error.message);
      return jsonResponse({ error: "Unable to process webhook event." }, 500);
    }

    const row = Array.isArray(result) ? result[0] : result;

    if (!row || typeof row !== "object") {
      return jsonResponse(
        { error: "Unexpected webhook processing result." },
        500,
      );
    }

    const outcome = row as {
      event_status?: string;
      duplicate?: boolean;
      message?: string;
    };

    if (
      outcome.event_status !== "processed" &&
      outcome.event_status !== "reconciliation_required"
    ) {
      return jsonResponse(
        {
          error:
            "Webhook processing did not reach a recognised terminal state.",
        },
        500,
      );
    }

    return jsonResponse({
      received: true,
      duplicate: outcome.duplicate === true,
      eventStatus: outcome.event_status ?? "unknown",
      message: outcome.message ?? "Event recorded.",
    });
  } catch (error) {
    console.error(
      "Paystack webhook processing threw an error:",
      error instanceof Error ? error.message : "Unknown error",
    );
    return jsonResponse({ error: "Unable to process webhook event." }, 500);
  }
}
