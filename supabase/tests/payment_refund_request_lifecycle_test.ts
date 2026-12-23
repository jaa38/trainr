const migrationUrl = new URL(
  "../migrations/20261210050000_trainr_refund_request_lifecycle.sql",
  import.meta.url,
);

const reviewerMigrationUrl = new URL(
  "../migrations/20261210010000_refund_reviewer_approval_rejection.sql",
  import.meta.url,
);

const sql = await Deno.readTextFile(migrationUrl);
const reviewerSql = await Deno.readTextFile(reviewerMigrationUrl);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function section(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);

  assert(startIndex >= 0, `Missing section start: ${start}`);
  assert(endIndex > startIndex, `Missing section end: ${end}`);

  return source.slice(startIndex, endIndex);
}

Deno.test("refund request submission requires authenticated Gym-Goer ownership", () => {
  const submission = section(
    sql,
    "CREATE FUNCTION public.initiate_booking_refund(",
    "$function$;",
  );

  assert(
    /SECURITY DEFINER/i.test(submission),
    "Submission must use SECURITY DEFINER.",
  );
  assert(
    /SET search_path TO ''/i.test(submission),
    "Submission must use an empty search_path.",
  );
  assert(
    /auth\.uid\(\)/i.test(submission),
    "Submission must identify the authenticated user.",
  );
  assert(
    /gym_goer/i.test(submission),
    "Submission must enforce the Gym-Goer role.",
  );
  assert(
    /booking\.gym_goer_id/i.test(submission),
    "Submission must verify booking ownership.",
  );
});

Deno.test("refund request submission enforces idempotency", () => {
  const submission = section(
    sql,
    "CREATE FUNCTION public.initiate_booking_refund(",
    "$function$;",
  );

  assert(
    /p_idempotency_key/i.test(submission),
    "Missing idempotency key input.",
  );
  assert(
    /pg_advisory_xact_lock/i.test(submission),
    "Missing idempotency transaction lock.",
  );
  assert(
    /idempotency_key/i.test(submission),
    "Missing persisted idempotency lookup.",
  );
  assert(
    /different|mismatch|does not match/i.test(submission),
    "Missing conflicting idempotency-key reuse protection.",
  );
});

Deno.test("refund requests validate cancellation and payment eligibility", () => {
  const submission = section(
    sql,
    "CREATE FUNCTION public.initiate_booking_refund(",
    "$function$;",
  );

  assert(
    /refund_eligible/i.test(submission),
    "Missing refund eligibility check.",
  );
  assert(
    /eligible_refund_amount/i.test(submission),
    "Missing eligible amount validation.",
  );
  assert(/currency/i.test(submission), "Missing currency validation.");
  assert(
    /FOR UPDATE/i.test(submission),
    "Expected locked records during request creation.",
  );
  assert(
    /refund_request_created/i.test(submission),
    "Missing refund request creation audit event.",
  );
});

Deno.test("reviewer registry restricts reviewer types and backend provisioning", () => {
  assert(
    /reviewer_type\s+text[\s\S]*?CHECK\s*\(\s*reviewer_type\s+IN\s*\(\s*'platform_admin'\s*,\s*'operations_staff'\s*\)/i
      .test(
        reviewerSql,
      ),
    "Reviewer registry must allow only platform_admin and operations_staff.",
  );

  assert(
    /GRANT\s+SELECT\s*,\s*INSERT\s*,\s*UPDATE\s+ON\s+TABLE\s+public\.refund_reviewers\s+TO\s+service_role/i
      .test(
        reviewerSql,
      ),
    "Reviewer registry must grant provisioning privileges only to service_role.",
  );
});

Deno.test("review decisions require an active authorised reviewer", () => {
  const review = section(
    sql,
    "CREATE FUNCTION public.review_booking_refund_request(",
    "$function$;",
  );

  assert(
    /auth\.uid\(\)/i.test(review),
    "Review must identify the authenticated reviewer.",
  );
  assert(
    /refund_reviewers/i.test(review),
    "Review must consult the reviewer registry.",
  );
  assert(
    /reviewer\.is_active\s*=\s*true/i.test(review),
    "Review must require an active reviewer.",
  );
  assert(
    /FOR SHARE/i.test(review),
    "Reviewer authorisation lookup must be locked.",
  );
});

Deno.test("review decisions enforce expected version and awaiting-review state", () => {
  const review = section(
    sql,
    "CREATE FUNCTION public.review_booking_refund_request(",
    "$function$;",
  );

  assert(
    /p_expected_status_version/i.test(review),
    "Missing expected status version.",
  );
  assert(/FOR UPDATE/i.test(review), "Review must lock the refund request.");
  assert(
    /status_version/i.test(review),
    "Review must validate request version.",
  );
  assert(
    /request_status\s*<>\s*'awaiting_review'/i.test(review),
    "Review must reject requests outside awaiting_review.",
  );
  assert(
    /'approved'\s*,\s*'rejected'/i.test(review),
    "Review must restrict decisions to approved or rejected.",
  );
});

Deno.test("approval creates one linked financial refund; rejection does not", () => {
  const review = section(
    sql,
    "CREATE FUNCTION public.review_booking_refund_request(",
    "$function$;",
  );

  const approvalIndex = review.indexOf("IF p_decision = 'approved' THEN");
  const refundInsertIndex = review.indexOf(
    "INSERT INTO public.payment_refunds",
    approvalIndex,
  );
  const rejectionIndex = review.indexOf("ELSE", refundInsertIndex);

  assert(approvalIndex >= 0, "Missing approval branch.");
  assert(
    refundInsertIndex > approvalIndex,
    "Financial refund must be created in approval branch.",
  );
  assert(
    rejectionIndex > refundInsertIndex,
    "Missing rejection branch after approval.",
  );
  assert(
    /'awaiting_integration'/i.test(review),
    "New financial refund must begin awaiting_integration.",
  );
  assert(
    /legacy_request_only[\s\S]*?false/i.test(review),
    "New financial refund must be classified as non-legacy.",
  );
});

Deno.test("request creation, review and financial linkage write audit events", () => {
  assert(
    /'refund_request_created'/i.test(sql),
    "Missing request creation audit event.",
  );
  assert(
    /'refund_request_approved'/i.test(sql),
    "Missing approval audit event.",
  );
  assert(
    /'refund_request_rejected'/i.test(sql),
    "Missing rejection audit event.",
  );
  assert(
    /'financial_refund_linked'/i.test(sql),
    "Missing financial refund linkage audit event.",
  );
});

Deno.test("refund request audit history is append-only and not directly accessible", () => {
  assert(
    /CREATE TRIGGER refund_request_audit_logs_append_only\s+BEFORE UPDATE OR DELETE ON public\.refund_request_audit_logs/i
      .test(
        sql,
      ),
    "Audit log must reject UPDATE and DELETE.",
  );

  assert(
    /EXECUTE FUNCTION public\.reject_financial_history_mutation\(\)/i.test(sql),
    "Audit trigger must use the shared financial-history protection function.",
  );

  assert(
    /REVOKE ALL ON TABLE public\.refund_request_audit_logs\s+FROM PUBLIC, anon, authenticated, service_role/i
      .test(
        sql,
      ),
    "Direct audit-log privileges must be revoked from application roles.",
  );
});

Deno.test("historical refund rows remain request-history-only", () => {
  assert(
    /ADD COLUMN refund_request_id uuid/i.test(sql),
    "Missing legacy request linkage column.",
  );
  assert(
    /ADD COLUMN legacy_request_only boolean NOT NULL DEFAULT true/i.test(sql),
    "Missing legacy classification column.",
  );
  assert(
    /SET refund_request_id = id,\s*legacy_request_only = true/i.test(sql),
    "Historical rows must be linked and classified as request-history-only.",
  );
  assert(
    /ALTER COLUMN legacy_request_only SET DEFAULT false/i.test(sql),
    "New financial rows must default to non-legacy.",
  );
});

Deno.test("legacy request linkage and classification are immutable", () => {
  const protection = section(
    sql,
    "CREATE OR REPLACE FUNCTION public.protect_payment_refund_request_link()",
    "CREATE TRIGGER payment_refunds_protect_request_link",
  );

  assert(
    /NEW\.refund_request_id IS DISTINCT FROM OLD\.refund_request_id/i.test(
      protection,
    ),
    "Refund request linkage must be immutable.",
  );
  assert(
    /NEW\.legacy_request_only IS DISTINCT FROM OLD\.legacy_request_only/i.test(
      protection,
    ),
    "Legacy classification must be immutable.",
  );
});

Deno.test("financial refund linkage requires one matching approved request", () => {
  const validation = section(
    sql,
    "CREATE OR REPLACE FUNCTION public.validate_payment_refund_insert()",
    "$function$;",
  );

  assert(
    /request_status\s*<>\s*'approved'/i.test(validation),
    "Only approved requests may link.",
  );
  assert(
    /payment_refund_id IS NOT NULL/i.test(validation),
    "Existing linkage must be rejected.",
  );
  assert(
    /cancellation_id/i.test(validation),
    "Cancellation identity must match.",
  );
  assert(/booking_id/i.test(validation), "Booking identity must match.");
  assert(/payment_id/i.test(validation), "Payment identity must match.");
  assert(/requested_amount/i.test(validation), "Refund amount must match.");
  assert(/currency/i.test(validation), "Refund currency must match.");
});

Deno.test("migration includes legacy backfill consistency assertions", () => {
  assert(
    /Request backfill mismatch/i.test(sql),
    "Missing historical request count validation.",
  );
  assert(
    /Review backfill mismatch/i.test(sql),
    "Missing historical review count validation.",
  );
  assert(
    /Legacy request\/financial separation validation failed/i.test(sql),
    "Missing legacy/financial separation assertion.",
  );
  assert(
    /Historical review request linkage validation failed/i.test(sql),
    "Missing historical review linkage assertion.",
  );
});

Deno.test("migration drops the actual historical refund uniqueness constraints", () => {
  assert(
    /DROP CONSTRAINT payment_refunds_cancellation_id_key/i.test(sql),
    "Migration must drop the existing cancellation uniqueness constraint.",
  );
  assert(
    /DROP CONSTRAINT payment_refunds_payment_id_key/i.test(sql),
    "Migration must drop the existing payment uniqueness constraint.",
  );
  assert(
    !/DROP CONSTRAINT payment_refunds_one_per_payment/i.test(sql),
    "Migration must not reference the nonexistent payment constraint.",
  );
});
