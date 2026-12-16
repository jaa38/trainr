const BATCH_SIZE = 25;
const PROCESSING_GRACE_PERIOD_MS = 2 * 60 * 1000;
const PAYSTACK_BASE_URL = "https://api.paystack.co";

type RefundStatus = "awaiting_integration" | "processing";
type AttemptStatus =
  | "queued"
  | "submitting"
  | "processing"
  | "failed"
  | "succeeded"
  | "reconciliation_required";

type RefundRecord = {
  id: string;
  payment_id: string;
  provider: string;
  original_amount: string | number;
  refund_amount: string | number;
  currency: string;
  refund_status: RefundStatus;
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

type RefundAttempt = {
  attempt_id: string;
  attempt_number: number;
  refund_id: string;
  attempt_status: AttemptStatus;
  provider_reference: string | null;
  amount: string | number;
  currency: string;
  transaction_reference: string;
  reused?: boolean;
};

type RefundAttemptClaim = {
  attempt_id: string;
  claimed: boolean;
  duplicate: boolean;
  submit_allowed: boolean;
};

type RefundAttemptOutcome = {
  attempt_id: string;
  attempt_status: AttemptStatus;
  duplicate: boolean;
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

  createRefundAttempt: (
    refundId: string,
  ) => Promise<StoreResult<RefundAttempt | null>>;

  getRefundAttempt: (
    refundId: string,
  ) => Promise<StoreResult<RefundAttempt | null>>;

  claimRefundAttempt: (
    attemptId: string,
    providerReference: string,
    transactionReference: string,
  ) => Promise<StoreResult<RefundAttemptClaim | null>>;

  recordRefundAttemptOutcome: (args: {
    attemptId: string;
    providerReference: string;
    transactionReference: string;
    providerStatus: string;
    amountKobo: number;
    currency: string;
    correlationId?: string | null;
  }) => Promise<StoreResult<RefundAttemptOutcome | null>>;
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

/**
 * Provider references are unique to an execution attempt, not the parent
 * refund request. This prevents a later, separately authorised attempt from
 * reusing the identity of an earlier provider submission.
 */
export function createPaystackRefundReference(attemptId: string): string {
  const normalized = attemptId.replaceAll("-", "").toLowerCase();

  if (!/^[a-f0-9]{32}$/.test(normalized)) {
    throw new Error("Invalid refund attempt ID.");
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

function parseProviderRefund(value: unknown): ProviderRefund | null {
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
  attempt: RefundAttempt,
  payment: OriginalPayment,
): Outcome | null {
  if (
    providerRefund.reference !== attempt.provider_reference ||
    providerRefund.currency !== attempt.currency ||
    attempt.currency !== "NGN" ||
    payment.currency !== "NGN"
  ) {
    return "reconciliation_required";
  }

  let expectedAmount: number;

  try {
    expectedAmount = nairaToKobo(attempt.amount);
  } catch {
    return "reconciliation_required";
  }

  const actualAmount = providerRefund.amount;

  if (
    !(
      typeof actualAmount === "number" ||
      (typeof actualAmount === "string" && /^\d+$/.test(actualAmount))
    ) ||
    !Number.isSafeInteger(Number(actualAmount)) ||
    Number(actualAmount) !== expectedAmount
  ) {
    return "reconciliation_required";
  }

  if (
    !nonEmpty(providerRefund.transaction_reference) ||
    providerRefund.transaction_reference !== attempt.transaction_reference ||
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

function amountKoboFromProvider(value: unknown): number | null {
  if (
    !(
      typeof value === "number" ||
      (typeof value === "string" && /^\d+$/.test(value))
    )
  ) {
    return null;
  }

  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

async function recordVerifiedOutcome(
  providerRefund: ProviderRefund,
  attempt: RefundAttempt,
  payment: OriginalPayment,
  store: RefundStore,
): Promise<Outcome> {
  if (!nonEmpty(attempt.provider_reference)) {
    return "reconciliation_required";
  }

  const outcome = validateProviderRefund(providerRefund, attempt, payment);
  const providerStatus = providerRefund.status;

  if (!outcome || !nonEmpty(providerStatus)) {
    return "reconciliation_required";
  }

  const supportedProviderStatus = [
    "pending",
    "processing",
    "processed",
    "failed",
    "needs-attention",
  ].includes(providerStatus);

  if (
    !supportedProviderStatus ||
    (outcome === "reconciliation_required" &&
      providerStatus !== "needs-attention")
  ) {
    return "reconciliation_required";
  }

  const amountKobo = amountKoboFromProvider(providerRefund.amount);
  if (amountKobo === null) {
    return "reconciliation_required";
  }

  const result = await store.recordRefundAttemptOutcome({
    attemptId: attempt.attempt_id,
    providerReference: attempt.provider_reference,
    transactionReference: attempt.transaction_reference,
    providerStatus,
    amountKobo,
    currency: attempt.currency,
  });

  if (
    result.error ||
    !result.data ||
    result.data.attempt_id !== attempt.attempt_id
  ) {
    return "reconciliation_required";
  }

  switch (result.data.attempt_status) {
    case "succeeded":
      return "completed";
    case "failed":
      return "failed";
    case "processing":
    case "submitting":
      return "processing";
    case "reconciliation_required":
      return "reconciliation_required";
    case "queued":
    default:
      return "reconciliation_required";
  }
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

async function reconcileAttempt(
  attempt: RefundAttempt,
  payment: OriginalPayment,
  secret: string,
  store: RefundStore,
  dependencies: ProcessorDependencies,
): Promise<Outcome> {
  if (!nonEmpty(attempt.provider_reference)) {
    return "reconciliation_required";
  }

  const existing = await getPaystackRefund(
    attempt.provider_reference,
    secret,
    dependencies,
  );

  if (!existing.response?.ok || !existing.body) {
    return "reconciliation_required";
  }

  const match = findRefundByReference(
    existing.body.data,
    attempt.provider_reference,
  );

  if (!match) {
    // An empty collection is not proof that the provider did not accept it.
    return "reconciliation_required";
  }

  return await recordVerifiedOutcome(match, attempt, payment, store);
}

async function submitPaystackRefund(
  attempt: RefundAttempt,
  payment: OriginalPayment,
  secret: string,
  store: RefundStore,
  dependencies: ProcessorDependencies,
): Promise<Outcome> {
  let amount: number;

  try {
    amount = nairaToKobo(attempt.amount);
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
          currency: attempt.currency,
          reference: attempt.provider_reference,
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );

    if (response.status === 409) {
      return await reconcileAttempt(
        attempt,
        payment,
        secret,
        store,
        dependencies,
      );
    }

    const body = await parseResponse(response);

    if (!response.ok || body?.status !== true) {
      // Do not infer a safe retry from a failed or ambiguous HTTP response.
      return "reconciliation_required";
    }

    const providerRefund = parseProviderRefund(body.data);

    if (!providerRefund) {
      return "reconciliation_required";
    }

    return await recordVerifiedOutcome(
      providerRefund,
      attempt,
      payment,
      store,
    );
  } catch {
    // Paystack may have accepted the request before a timeout.
    // A later invocation must reconcile by GET, never POST again.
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

  if (refund.provider !== "paystack" || refund.currency !== "NGN") {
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
  let paymentKobo: number;

  try {
    originalKobo = nairaToKobo(refund.original_amount);
    refundKobo = nairaToKobo(refund.refund_amount);
    paymentKobo = nairaToKobo(payment.amount);
  } catch {
    return "reconciliation_required";
  }

  if (refundKobo > originalKobo || originalKobo !== paymentKobo) {
    return "reconciliation_required";
  }

  let attemptResult: StoreResult<RefundAttempt | null>;

  if (refund.refund_status === "awaiting_integration") {
    attemptResult = await store.createRefundAttempt(refund.id);
  } else {
    attemptResult = await store.getRefundAttempt(refund.id);
  }

  if (attemptResult.error || !attemptResult.data) {
    return "reconciliation_required";
  }

  const attempt = attemptResult.data;

  if (
    attempt.refund_id !== refund.id ||
    !isUuid(attempt.attempt_id) ||
    attempt.currency !== refund.currency ||
    attempt.transaction_reference !== payment.provider_reference ||
    (attempt.attempt_status === "queued"
      ? attempt.provider_reference !== null &&
        attempt.provider_reference !== createPaystackRefundReference(
            attempt.attempt_id,
          )
      : !nonEmpty(attempt.provider_reference))
  ) {
    return "reconciliation_required";
  }

  try {
    if (nairaToKobo(attempt.amount) !== refundKobo) {
      return "reconciliation_required";
    }
  } catch {
    return "reconciliation_required";
  }

  if (attempt.attempt_status === "queued") {
    const expectedReference = createPaystackRefundReference(
      attempt.attempt_id,
    );

    if (
      attempt.provider_reference !== null &&
      attempt.provider_reference !== expectedReference
    ) {
      return "reconciliation_required";
    }

    const providerAttempt: RefundAttempt = {
      ...attempt,
      provider_reference: expectedReference,
      transaction_reference: payment.provider_reference,
    };

    const claim = await store.claimRefundAttempt(
      attempt.attempt_id,
      expectedReference,
      payment.provider_reference,
    );

    if (claim.error || !claim.data) {
      return "reconciliation_required";
    }

    if (claim.data.attempt_id !== attempt.attempt_id) {
      return "reconciliation_required";
    }

    if (claim.data.submit_allowed === false) {
      // A duplicate/reused claim is never permission to submit.
      return await reconcileAttempt(
        providerAttempt,
        payment,
        secret,
        store,
        dependencies,
      );
    }

    // Only an unambiguous, newly acquired claim authorizes the POST.
    // Treat contradictory RPC results as unsafe rather than inferring
    // permission from submit_allowed alone.
    if (
      claim.data.submit_allowed !== true ||
      claim.data.claimed !== true ||
      claim.data.duplicate !== false
    ) {
      return "reconciliation_required";
    }

    return await submitPaystackRefund(
      providerAttempt,
      payment,
      secret,
      store,
      dependencies,
    );
  }

  if (
    attempt.attempt_status === "submitting" ||
    attempt.attempt_status === "processing"
  ) {
    return await reconcileAttempt(
      attempt,
      payment,
      secret,
      store,
      dependencies,
    );
  }

  if (
    attempt.attempt_status === "failed" ||
    attempt.attempt_status === "succeeded" ||
    attempt.attempt_status === "reconciliation_required"
  ) {
    return attempt.attempt_status === "succeeded"
      ? "completed"
      : attempt.attempt_status === "failed"
      ? "failed"
      : "reconciliation_required";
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
