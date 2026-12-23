const migrationUrl = new URL(
  "../migrations/20261221010000_payment_refund_reconciliation_cases.sql",
  import.meta.url,
);

const sql = await Deno.readTextFile(migrationUrl);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function section(start: string, end: string): string {
  const startIndex = sql.indexOf(start);
  const endIndex = sql.indexOf(end, startIndex + start.length);

  assert(startIndex >= 0, `Missing section start: ${start}`);
  assert(endIndex > startIndex, `Missing section end: ${end}`);

  return sql.slice(startIndex, endIndex);
}

Deno.test("migration remains an open transaction draft", () => {
  const leadingSql = sql.replace(
    /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/,
    "",
  );

  assert(/^BEGIN\s*;/i.test(leadingSql), "Migration must begin a transaction.");
  assert(!/^\s*COMMIT\s*;/im.test(sql), "Do not commit the draft migration.");
});

Deno.test("case identity has a unique required deduplication key", () => {
  const cases = section(
    "CREATE TABLE public.reconciliation_cases",
    "COMMENT ON TABLE public.reconciliation_cases",
  );

  assert(
    /deduplication_key text NOT NULL/i.test(cases),
    "Case deduplication key must be required.",
  );
  assert(
    /UNIQUE\s*\(deduplication_key\)/i.test(cases),
    "Case deduplication key must be unique.",
  );
  assert(
    /length\(pg_catalog\.btrim\(deduplication_key\)\)\s*BETWEEN 1 AND 255/i
      .test(cases),
    "Deduplication key must be bounded and nonblank.",
  );
});

Deno.test("case lifecycle supports only open and under_review", () => {
  const cases = section(
    "CREATE TABLE public.reconciliation_cases",
    "COMMENT ON TABLE public.reconciliation_cases",
  );

  assert(
    /status IN \('open', 'under_review'\)/i.test(cases),
    "Unexpected case status allowlist.",
  );
  assert(
    !/\b(resolved|dismissed|resolved_at|dismissed_at|resolution_note)\b/i.test(
      cases,
    ),
    "Human terminal-resolution fields must remain out of scope.",
  );
});

Deno.test("case lifecycle trigger enforces transitions and versioning", () => {
  const lifecycle = section(
    "CREATE OR REPLACE FUNCTION public.enforce_reconciliation_case_update()",
    "-- ============================================================================\n-- 2. RECONCILIATION CASE EVIDENCE",
  );

  assert(
    /OLD\.status = 'open' AND NEW\.status = 'under_review'/i.test(lifecycle),
    "Missing open-to-under_review transition.",
  );
  assert(
    /OLD\.status = 'under_review' AND NEW\.status = 'open'/i.test(lifecycle),
    "Missing under_review-to-open transition.",
  );
  assert(
    /NEW\.status_version := OLD\.status_version \+ 1/i.test(lifecycle),
    "Status changes must increment the version.",
  );
  assert(
    /NEW\.status_version := OLD\.status_version/i.test(lifecycle),
    "Unchanged status must preserve the version.",
  );
  assert(
    /NEW\.updated_at := pg_catalog\.statement_timestamp\(\)/i.test(lifecycle),
    "Case updates must refresh updated_at.",
  );
  assert(
    /NEW\.deduplication_key IS DISTINCT FROM OLD\.deduplication_key/i.test(
      lifecycle,
    ),
    "Deduplication identity must be immutable.",
  );
});

Deno.test("case lifecycle function has restricted execution privileges", () => {
  const lifecycle = section(
    "ALTER FUNCTION public.enforce_reconciliation_case_update()",
    "CREATE TRIGGER reconciliation_cases_enforce_update",
  );

  assert(
    /OWNER TO postgres/i.test(lifecycle),
    "Lifecycle function owner must be postgres.",
  );
  assert(
    /FROM PUBLIC, anon, authenticated, service_role/i.test(lifecycle),
    "Lifecycle function must revoke direct execution privileges.",
  );
});

Deno.test("evidence permits exactly one of four source types", () => {
  const evidence = section(
    "CREATE TABLE public.reconciliation_case_evidence",
    "COMMENT ON TABLE public.reconciliation_case_evidence",
  );

  for (
    const column of [
      "refund_id",
      "attempt_id",
      "webhook_event_id",
      "webhook_conflict_id",
    ]
  ) {
    assert(
      new RegExp(`\\b${column}\\s+uuid`, "i").test(evidence),
      `Missing evidence source: ${column}.`,
    );
  }

  assert(
    /num_nonnulls\(\s*refund_id,\s*attempt_id,\s*webhook_event_id,\s*webhook_conflict_id\s*\)\s*=\s*1/i
      .test(
        evidence,
      ),
    "Evidence must reference exactly one source.",
  );
  assert(
    /UNIQUE\s*\(case_id,\s*id\)/i.test(evidence),
    "Evidence must expose the composite case identity key.",
  );
});

Deno.test("event evidence foreign key enforces same-case ownership", () => {
  assert(
    /FOREIGN KEY\s*\(case_id,\s*evidence_id\)\s*REFERENCES public\.reconciliation_case_evidence\(case_id,\s*id\)\s*ON DELETE RESTRICT/i
      .test(
        sql,
      ),
    "Missing composite case/evidence foreign key.",
  );

  assert(
    /event_type\s*<>\s*'evidence_linked'\s+OR\s+evidence_id\s+IS\s+NOT\s+NULL/i
      .test(sql),
    "Evidence-linked events must identify an evidence record.",
  );
});

Deno.test("event history has a restricted event allowlist and unique sequence", () => {
  const events = section(
    "CREATE TABLE public.reconciliation_case_events",
    "COMMENT ON TABLE public.reconciliation_case_events",
  );

  for (
    const event of [
      "case_opened",
      "evidence_linked",
      "status_changed",
      "note_added",
    ]
  ) {
    assert(events.includes(`'${event}'`), `Missing event type: ${event}.`);
  }

  assert(
    !/\bcase_resolved\b|\bcase_dismissed\b/.test(events),
    "Terminal event types must remain out of scope.",
  );
  assert(
    /UNIQUE\s*\(case_id,\s*event_sequence\)/i.test(events),
    "Event sequence must be unique per case.",
  );
  assert(
    !/CREATE INDEX reconciliation_case_events_case_sequence_idx/i.test(sql),
    "Redundant event sequence index must not return.",
  );
});

Deno.test("evidence and event history are append-only", () => {
  assert(
    /CREATE TRIGGER reconciliation_case_evidence_prevent_mutation\s+BEFORE UPDATE OR DELETE/i
      .test(
        sql,
      ),
    "Missing evidence immutability trigger.",
  );
  assert(
    /CREATE TRIGGER reconciliation_case_events_prevent_mutation\s+BEFORE UPDATE OR DELETE/i
      .test(
        sql,
      ),
    "Missing event immutability trigger.",
  );
});

Deno.test("all reconciliation tables enable RLS and revoke direct access", () => {
  for (
    const table of [
      "reconciliation_cases",
      "reconciliation_case_evidence",
      "reconciliation_case_events",
    ]
  ) {
    assert(
      new RegExp(
        `ALTER TABLE public\\.${table}\\s+ENABLE ROW LEVEL SECURITY`,
        "i",
      ).test(sql),
      `RLS is not enabled on ${table}.`,
    );
  }

  assert(
    /FROM PUBLIC, anon, authenticated, service_role/i.test(
      section(
        "REVOKE ALL ON TABLE",
        "-- Controlled access will be introduced",
      ),
    ),
    "Direct table privileges must be revoked.",
  );
});
