import type { RefundStore } from "./handler.ts";

type SupabaseResult<T = unknown> = {
  data: T;
  error: unknown;
};

type SupabaseAdmin = {
  from: (table: string) => any;
  rpc: (
    functionName: string,
    args: Record<string, unknown>,
  ) => Promise<SupabaseResult>;
};

export type RefundAttempt = {
  attempt_id: string;
  attempt_number: number;
  refund_id: string;
  attempt_status:
    | "queued"
    | "submitting"
    | "processing"
    | "failed"
    | "succeeded"
    | "reconciliation_required";
  provider_reference: string | null;
  amount: string | number;
  currency: string;
  transaction_reference: string;
  reused?: boolean;
  provider_status?: string | null;
  submitted_at?: string | null;
  created_at?: string;
  updated_at?: string;
  last_reconciled_at?: string | null;
};

export type RefundAttemptClaim = {
  attempt_id: string;
  claimed: boolean;
  duplicate: boolean;
  submit_allowed: boolean;
};

export type RefundAttemptOutcome = {
  attempt_id: string;
  attempt_status: RefundAttempt["attempt_status"];
  duplicate: boolean;
};

function errorMessage(error: unknown): string | null {
  if (!error) return null;

  if (
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }

  return "Unknown Supabase database error.";
}

function normalizeError(error: unknown): { message: string } | null {
  const message = errorMessage(error);
  return message ? { message } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseAttempt(
  value: unknown,
  fallbackRefundId?: string,
): RefundAttempt | null {
  if (!isRecord(value)) return null;

  const validStatuses = new Set([
    "queued",
    "submitting",
    "processing",
    "failed",
    "succeeded",
    "reconciliation_required",
  ]);

  if (
    typeof value.attempt_id !== "string" ||
    typeof value.attempt_number !== "number" ||
    !Number.isSafeInteger(value.attempt_number) ||
    typeof (value.refund_id ?? fallbackRefundId) !== "string" ||
    typeof value.attempt_status !== "string" ||
    !validStatuses.has(value.attempt_status) ||
    (value.attempt_status === "queued"
      ? value.provider_reference !== null &&
        typeof value.provider_reference !== "string"
      : typeof value.provider_reference !== "string" ||
        value.provider_reference.trim() === "") ||
    typeof value.amount !== "string" && typeof value.amount !== "number" ||
    typeof value.currency !== "string" ||
    typeof value.transaction_reference !== "string"
  ) {
    return null;
  }

  return {
    ...value,
    refund_id: value.refund_id ?? fallbackRefundId,
  } as RefundAttempt;
}

function parseClaim(value: unknown): RefundAttemptClaim | null {
  if (!isRecord(value)) return null;

  if (
    typeof value.attempt_id !== "string" ||
    typeof value.claimed !== "boolean" ||
    typeof value.duplicate !== "boolean" ||
    typeof value.submit_allowed !== "boolean"
  ) {
    return null;
  }

  return value as RefundAttemptClaim;
}

function parseOutcome(value: unknown): RefundAttemptOutcome | null {
  if (!isRecord(value)) return null;

  const validStatuses = new Set([
    "queued",
    "submitting",
    "processing",
    "failed",
    "succeeded",
    "reconciliation_required",
  ]);

  if (
    typeof value.attempt_id !== "string" ||
    typeof value.attempt_status !== "string" ||
    !validStatuses.has(value.attempt_status) ||
    typeof value.duplicate !== "boolean"
  ) {
    return null;
  }

  return value as RefundAttemptOutcome;
}

function unwrapRpcObject(data: unknown): unknown {
  if (Array.isArray(data)) return data.length === 1 ? data[0] : null;
  return data;
}

export function createRefundStore(
  admin: SupabaseAdmin,
): RefundStore {
  return {
    async listRefunds(status, updatedBefore, limit) {
      let query = admin
        .from("payment_refunds")
        .select(
          "id,payment_id,provider,original_amount,refund_amount,currency,refund_status,updated_at",
        )
        .eq("refund_status", status)
        .eq("legacy_request_only", false)
        .eq("provider", "paystack")
        .order("updated_at", { ascending: true })
        .limit(limit);

      if (updatedBefore) {
        query = query.lt("updated_at", updatedBefore);
      }

      const { data, error } = await query;

      return {
        data: data ?? [],
        error: normalizeError(error),
      };
    },

    async getPayment(paymentId) {
      const { data, error } = await admin
        .from("booking_payments")
        .select(
          "id,provider,provider_reference,amount,currency,status,superseded_by",
        )
        .eq("id", paymentId)
        .maybeSingle();

      return {
        data: data ?? null,
        error: normalizeError(error),
      };
    },

    async createRefundAttempt(refundId) {
      const { data, error } = await admin.rpc(
        "create_payment_refund_attempt",
        { p_refund_id: refundId },
      );

      if (error) {
        return { data: null, error: normalizeError(error) };
      }

      const attempt = parseAttempt(unwrapRpcObject(data));

      return attempt ? { data: attempt, error: null } : {
        data: null,
        error: {
          message: "create_payment_refund_attempt returned an invalid result.",
        },
      };
    },

    async getRefundAttempt(refundId) {
      const { data, error } = await admin.rpc(
        "get_payment_refund_attempt_for_processing",
        { p_refund_id: refundId },
      );

      if (error) {
        return { data: null, error: normalizeError(error) };
      }

      const unwrapped = unwrapRpcObject(data);

      if (unwrapped === null) {
        return { data: null, error: null };
      }

      const attempt = parseAttempt(unwrapped, refundId);
      
      return attempt ? { data: attempt, error: null } : {
        data: null,
        error: {
          message:
            "get_payment_refund_attempt_for_processing returned an invalid result.",
        },
      };
    },

    async claimRefundAttempt(
      attemptId,
      providerReference,
      transactionReference,
    ) {
      const { data, error } = await admin.rpc(
        "claim_payment_refund_attempt",
        {
          p_attempt_id: attemptId,
          p_provider_reference: providerReference,
          p_transaction_reference: transactionReference,
        },
      );

      if (error) {
        return { data: null, error: normalizeError(error) };
      }

      const claim = parseClaim(unwrapRpcObject(data));

      return claim ? { data: claim, error: null } : {
        data: null,
        error: {
          message: "claim_payment_refund_attempt returned an invalid result.",
        },
      };
    },

    async recordRefundAttemptOutcome(args) {
      const { data, error } = await admin.rpc(
        "record_payment_refund_attempt_outcome",
        {
          p_attempt_id: args.attemptId,
          p_provider_reference: args.providerReference,
          p_transaction_reference: args.transactionReference,
          p_provider_status: args.providerStatus,
          p_amount_kobo: args.amountKobo,
          p_currency: args.currency,
          p_correlation_id: args.correlationId ?? null,
        },
      );

      if (error) {
        return { data: null, error: normalizeError(error) };
      }

      const outcome = parseOutcome(unwrapRpcObject(data));

      return outcome ? { data: outcome, error: null } : {
        data: null,
        error: {
          message:
            "record_payment_refund_attempt_outcome returned an invalid result.",
        },
      };
    },
  };
}
