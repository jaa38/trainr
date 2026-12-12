import type { RefundStore } from "./handler.ts";

type SupabaseAdmin = {
  from: (table: string) => any;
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

export function createRefundStore(
  admin: SupabaseAdmin,
): RefundStore {
  return {
    async listRefunds(status, updatedBefore, limit) {
      let query = admin
        .from("payment_refunds")
        .select(
          "id,payment_id,provider,original_amount,refund_amount,currency,refund_status,provider_reference,updated_at",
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
        error: error ? { message: errorMessage(error)! } : null,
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
        error: error ? { message: errorMessage(error)! } : null,
      };
    },

    async claimRefund(refundId, providerReference) {
      const { data, error } = await admin
        .from("payment_refunds")
        .update({
          refund_status: "processing",
          provider_reference: providerReference,
        })
        .eq("id", refundId)
        .eq("legacy_request_only", false)
        .eq("provider", "paystack")
        .eq("refund_status", "awaiting_integration")
        .is("provider_reference", null)
        .select("id")
        .maybeSingle();

      return {
        data: Boolean(data?.id),
        error: error ? { message: errorMessage(error)! } : null,
      };
    },

    async updateRefundStatus(refundId, providerReference, status) {
      const { data, error } = await admin
        .from("payment_refunds")
        .update({ refund_status: status })
        .eq("id", refundId)
        .eq("legacy_request_only", false)
        .eq("provider", "paystack")
        .eq("refund_status", "processing")
        .eq("provider_reference", providerReference)
        .select("id")
        .maybeSingle();

      return {
        data: Boolean(data?.id),
        error: error ? { message: errorMessage(error)! } : null,
      };
    },
  };
}
