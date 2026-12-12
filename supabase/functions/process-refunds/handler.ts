const BATCH_SIZE = 25;
const PROCESSING_GRACE_PERIOD_MS = 2 * 60 * 1000;
const PAYSTACK_BASE_URL = "https://api.paystack.co";

type RefundStatus = "awaiting_integration" | "processing";

type RefundRecord = {
  id: string;
  payment_id: string;
  provider: string;
  original_amount: string | number;
  refund_amount: string | number;
  currency: string;
  refund_status: RefundStatus;
  provider_reference: string | null;
  updated_at: string;
};

type OriginalPayment = {
  id: string;
  provider: string;
  provider_reference: string | null;
  amount: string | number;
  currency: string;
  status: string;
  superseded_by: string | null;
};

type StoreResult<T> = {
  data: T;
  error: { message: string } | null;
};

export type RefundStore = {
  listRefunds: (
    status: RefundStatus,
    updatedBefore: string | null,
    limit: number,
  ) => Promise<StoreResult<RefundRecord[]>>;

  getPayment: (
    paymentId: string,
  ) => Promise<StoreResult<OriginalPayment | null>>;

  claimRefund: (
    refundId: string,
    providerReference: string,
  ) => Promise<StoreResult<boolean>>;

  updateRefundStatus: (
    refundId: string,
    providerReference: string,
    status: "completed" | "failed",
  ) => Promise<StoreResult<boolean>>;
};

export type ProcessorDependencies = {
  getExpectedSecret: () => string | undefined;
  getPaystackSecret: () => string | undefined;
  createStore: () => RefundStore;
  fetch: typeof fetch;
  now: () => Date;
  logError: (message: string, detail?: string) => void;
};

type ProviderRefund = {
  status?: unknown;
  reference?: unknown;
  transaction_reference?: unknown;
  amount?: unknown;
  currency?: unknown;
};

type ProviderResponse = {
  status?: unknown;
  message?: unknown;
  data?: unknown;
};

type Outcome =
  | "completed"
  | "failed"
  | "processing"
  | "reconciliation_required"
  | "skipped";

function jsonResponse(
  body: Record<string, unknown>,
  status = 200,
): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    .test(value);
}

/**
 * Convert NGN to kobo without floating-point arithmetic.
 */
export function nairaToKobo(value: string | number): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());

  if (!match) {
    throw new Error("Invalid NGN refund amount.");
  }

  const naira = BigInt(match[1]);
  const kobo = BigInt((match[2] ?? "").padEnd(2, "0") || "0");
  const total = naira * 100n + kobo;

  if (total <= 0n || total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("NGN refund amount is outside the supported range.");
  }

  return Number(total);
}

export function createPaystackRefundReference(refundId: string): string {
  const normalized = refundId.replaceAll("-", "").toLowerCase();

  if (!/^[a-f0-9]{32}$/.test(normalized)) {
    throw new Error("Invalid refund ID.");
  }

  return `trainr_refund_${normalized}`;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value as Record<string, unknown>;
}

async function parseResponse(
  response: Response,
): Promise<ProviderResponse | null> {
  try {
    return asObject(await response.json()) as ProviderResponse | null;
  } catch {
    return null;
  }
}

function parseProviderRefund(
  value: unknown,
): ProviderRefund | null {
  const record = asObject(value);
  if (!record) return null;

  const transaction = asObject(record.transaction);

  return {
    ...record,
    transaction_reference: record.transaction_reference ??
      transaction?.reference,
  } as ProviderRefund;
}

/**
 * Paystack's refund lookup returns data as a collection.
 * Match the exact reference; never assume the first item is ours.
 */
function findRefundByReference(
  data: unknown,
  reference: string,
): ProviderRefund | null {
  if (!Array.isArray(data)) return null;

  const matches = data
    .map(parseProviderRefund)
    .filter((item): item is ProviderRefund =>
      item !== null && item.reference === reference
    );

  return matches.length === 1 ? matches[0] : null;
}

function validateProviderRefund(
  providerRefund: ProviderRefund,
  refund: RefundRecord,
  payment: OriginalPayment,
): Outcome | null {
  if (providerRefund.reference !== refund.provider_reference) {
    return "reconciliation_required";
  }

  if (
    providerRefund.currency !== "NGN" ||
    refund.currency !== "NGN"
  ) {
    return "reconciliation_required";
  }

  let expectedAmount: number;

  try {
    expectedAmount = nairaToKobo(refund.refund_amount);
  } catch {
    return "reconciliation_required";
  }

  const actualAmount = providerRefund.amount;

  if (
    !(
      typeof actualAmount === "number" ||
      (typeof actualAmount === "string" && /^\d+$/.test(actualAmount))
    ) ||
    Number(actualAmount) !== expectedAmount
  ) {
    return "reconciliation_required";
  }

  if (
    !nonEmpty(providerRefund.transaction_reference) ||
    providerRefund.transaction_reference !== payment.provider_reference
  ) {
    return "reconciliation_required";
  }

  switch (providerRefund.status) {
    case "processed":
      return "completed";
    case "failed":
      return "failed";
    case "pending":
    case "processing":
      return "processing";
    case "needs-attention":
    default:
      return "reconciliation_required";
  }
}

async function updateVerifiedStatus(
  refund: RefundRecord,
  payment: OriginalPayment,
  providerRefund: ProviderRefund,
  store: RefundStore,
): Promise<Outcome> {
  const outcome = validateProviderRefund(providerRefund, refund, payment);

  if (
    outcome === "completed" ||
    outcome === "failed"
  ) {
    const providerReference = refund.provider_reference;

    if (!nonEmpty(providerReference)) {
      return "reconciliation_required";
    }

    const result = await store.updateRefundStatus(
      refund.id,
      providerReference,
      outcome,
    );

    if (result.error || !result.data) {
      return "reconciliation_required";
    }
  }

  return outcome ?? "reconciliation_required";
}

async function getPaystackRefund(
  reference: string,
  secret: string,
  dependencies: ProcessorDependencies,
): Promise<{
  response: Response | null;
  body: ProviderResponse | null;
}> {
  try {
    const url = new URL(`${PAYSTACK_BASE_URL}/refund`);
    url.searchParams.set("reference", reference);

    const response = await dependencies.fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${secret}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });

    return { response, body: await parseResponse(response) };
  } catch {
    return { response: null, body: null };
  }
}

async function submitPaystackRefund(
  refund: RefundRecord,
  payment: OriginalPayment,
  secret: string,
  store: RefundStore,
  dependencies: ProcessorDependencies,
): Promise<Outcome> {
  const reference = refund.provider_reference;

  if (!reference || !nonEmpty(payment.provider_reference)) {
    return "reconciliation_required";
  }

  let amount: number;

  try {
    amount = nairaToKobo(refund.refund_amount);
  } catch {
    return "reconciliation_required";
  }

  try {
    const response = await dependencies.fetch(
      `${PAYSTACK_BASE_URL}/refund`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          transaction: payment.provider_reference,
          amount,
          currency: "NGN",
          reference,
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );

    if (response.status === 409) {
      const existing = await getPaystackRefund(
        reference,
        secret,
        dependencies,
      );

      if (!existing.response?.ok || !existing.body) {
        return "reconciliation_required";
      }

      const match = findRefundByReference(
        existing.body.data,
        reference,
      );

      if (!match) return "reconciliation_required";

      return await updateVerifiedStatus(refund, payment, match, store);
    }

    const body = await parseResponse(response);

    if (!response.ok || body?.status !== true) {
      return "reconciliation_required";
    }

    const providerRefund = parseProviderRefund(body.data);

    if (!providerRefund) {
      return "reconciliation_required";
    }

    return await updateVerifiedStatus(
      refund,
      payment,
      providerRefund,
      store,
    );
  } catch {
    // The provider may have accepted the request before a timeout.
    // Preserve the reference and reconcile on a later invocation.
    return "reconciliation_required";
  }
}

async function processRefund(
  refund: RefundRecord,
  secret: string,
  store: RefundStore,
  dependencies: ProcessorDependencies,
): Promise<Outcome> {
  if (!isUuid(refund.id) || !isUuid(refund.payment_id)) {
    return "reconciliation_required";
  }

  if (
    refund.provider !== "paystack" ||
    refund.currency !== "NGN"
  ) {
    return "reconciliation_required";
  }

  const paymentResult = await store.getPayment(refund.payment_id);

  if (paymentResult.error || !paymentResult.data) {
    return "reconciliation_required";
  }

  const payment = paymentResult.data;

  if (
    payment.id !== refund.payment_id ||
    payment.provider !== "paystack" ||
    payment.currency !== "NGN" ||
    payment.status !== "successful" ||
    payment.superseded_by !== null ||
    !nonEmpty(payment.provider_reference)
  ) {
    return "reconciliation_required";
  }

  let originalKobo: number;
  let refundKobo: number;

  try {
    originalKobo = nairaToKobo(refund.original_amount);
    refundKobo = nairaToKobo(refund.refund_amount);
  } catch {
    return "reconciliation_required";
  }

  let paymentKobo: number;

  try {
    paymentKobo = nairaToKobo(payment.amount);
  } catch {
    return "reconciliation_required";
  }

  if (
    refundKobo > originalKobo ||
    originalKobo !== paymentKobo
  ) {
    return "reconciliation_required";
  }

  if (refund.refund_status === "awaiting_integration") {
    if (refund.provider_reference !== null) {
      return "reconciliation_required";
    }

    const reference = createPaystackRefundReference(refund.id);
    const claim = await store.claimRefund(refund.id, reference);

    if (claim.error || !claim.data) {
      return "skipped";
    }

    const claimedRefund = {
      ...refund,
      refund_status: "processing" as const,
      provider_reference: reference,
    };

    return await submitPaystackRefund(
      claimedRefund,
      payment,
      secret,
      store,
      dependencies,
    );
  }

  if (
    refund.refund_status === "processing" &&
    nonEmpty(refund.provider_reference)
  ) {
    const existing = await getPaystackRefund(
      refund.provider_reference,
      secret,
      dependencies,
    );

    if (existing.response?.ok && existing.body) {
      const match = findRefundByReference(
        existing.body.data,
        refund.provider_reference,
      );

      if (match) {
        return await updateVerifiedStatus(refund, payment, match, store);
      }

      // An empty collection is not proof that the refund does not exist.
      return "reconciliation_required";
    }

    // Do not automatically re-submit after an ambiguous lookup.
    // An operator/reconciliation process must resolve it safely.
    return "reconciliation_required";
  }

  return "skipped";
}

export async function handleRefundProcessorRequest(
  request: Request,
  dependencies: ProcessorDependencies,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  const expectedSecret = dependencies.getExpectedSecret();
  const suppliedSecret = request.headers.get("x-processor-secret");

  if (
    !nonEmpty(expectedSecret) ||
    !nonEmpty(suppliedSecret) ||
    suppliedSecret !== expectedSecret
  ) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }

  const paystackSecret = dependencies.getPaystackSecret();

  if (!nonEmpty(paystackSecret)) {
    dependencies.logError("PAYSTACK_SECRET_KEY is not configured.");
    return jsonResponse(
      { error: "Processor configuration unavailable." },
      500,
    );
  }

  try {
    const store = dependencies.createStore();
    const cutoff = new Date(
      dependencies.now().getTime() - PROCESSING_GRACE_PERIOD_MS,
    ).toISOString();

    const [awaiting, processing] = await Promise.all([
      store.listRefunds("awaiting_integration", null, BATCH_SIZE),
      store.listRefunds("processing", cutoff, BATCH_SIZE),
    ]);

    if (awaiting.error || processing.error) {
      dependencies.logError(
        "Unable to load refund batch.",
        awaiting.error?.message ?? processing.error?.message,
      );
      return jsonResponse({ error: "Unable to load refund batch." }, 500);
    }

    const refunds = [
      ...(awaiting.data ?? []),
      ...(processing.data ?? []),
    ];

    const counts: Record<Outcome, number> = {
      completed: 0,
      failed: 0,
      processing: 0,
      reconciliation_required: 0,
      skipped: 0,
    };

    for (const refund of refunds) {
      const outcome = await processRefund(
        refund,
        paystackSecret,
        store,
        dependencies,
      );

      counts[outcome]++;
    }

    return jsonResponse({
      success: true,
      examined: refunds.length,
      counts,
    });
  } catch (error) {
    dependencies.logError(
      "Unexpected refund processor error.",
      error instanceof Error ? error.message : "Unknown error",
    );

    return jsonResponse(
      { error: "Unexpected refund processor failure." },
      500,
    );
  }
}
