const migrationUrl = new URL(
  "../migrations/20261222010000_trainer_booking_reschedule_entitlement.sql",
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

const trigger = section(
  "CREATE OR REPLACE FUNCTION public.enforce_trainer_booking_transitions()",
  "$function$;",
);

const reschedule = section(
  "CREATE OR REPLACE FUNCTION public.reschedule_trainer_booking(",
  "$function$;",
);

Deno.test("migration remains an open transaction draft", () => {
  assert(/^\s*BEGIN\s*;/im.test(sql), "Migration must begin a transaction.");
  assert(!/^\s*COMMIT\s*;/im.test(sql), "Migration must not commit.");
  assert(!/^\s*ROLLBACK\s*;/im.test(sql), "Migration must not roll back.");
});

Deno.test("legacy bookings are marked as having no free entitlement remaining", () => {
  assert(
    /ADD COLUMN free_reschedule_used_at timestamptz\s+DEFAULT pg_catalog\.transaction_timestamp\(\)/i
      .test(
        sql,
      ),
    "Existing bookings must receive a non-null migration timestamp.",
  );

  assert(
    /ALTER COLUMN free_reschedule_used_at DROP DEFAULT/i.test(sql),
    "The temporary default must be removed for future bookings.",
  );

  assert(
    /COMMENT ON COLUMN public\.trainer_bookings\.free_reschedule_used_at/i.test(
      sql,
    ),
    "The entitlement column must be documented.",
  );
});

Deno.test("trainer transitions cannot modify the entitlement timestamp", () => {
  assert(
    /NEW\.free_reschedule_used_at\s+IS DISTINCT FROM OLD\.free_reschedule_used_at/i
      .test(
        trigger,
      ),
    "Trainer transition guard must protect the entitlement timestamp.",
  );
});

Deno.test("gym-goer cancellation must preserve the entitlement timestamp", () => {
  assert(
    /NEW\.free_reschedule_used_at\s+IS NOT DISTINCT FROM OLD\.free_reschedule_used_at/i
      .test(
        trigger,
      ),
    "Cancellation must not modify the free-reschedule entitlement.",
  );
});

Deno.test("rescheduling consumes an unused entitlement exactly once", () => {
  assert(
    /OLD\.free_reschedule_used_at IS NULL/i.test(trigger),
    "Transition guard must require an unused entitlement.",
  );

  assert(
    /NEW\.free_reschedule_used_at = NEW\.updated_at/i.test(trigger),
    "Transition guard must require the consumption timestamp to match updated_at.",
  );

  assert(
    /IF v_booking\.free_reschedule_used_at IS NOT NULL THEN/i.test(reschedule),
    "RPC must reject an already-consumed entitlement.",
  );

  assert(
    /free_reschedule_used_at = v_rescheduled_at/i.test(reschedule),
    "RPC must record entitlement consumption during the booking update.",
  );
});

Deno.test("free rescheduling requires more than 12 hours before the original session", () => {
  assert(
    /v_booking\.scheduled_start <=\s+pg_catalog\.clock_timestamp\(\) \+ INTERVAL '12 hours'/i
      .test(
        reschedule,
      ),
    "RPC must reject bookings with 12 hours or less remaining.",
  );
});

Deno.test("database derives and validates the new session end time", () => {
  assert(
    /v_scheduled_end :=\s+p_scheduled_start\s+\+\s+pg_catalog\.make_interval\(\s*mins => v_booking\.session_duration_minutes\s*\)/i
      .test(
        reschedule,
      ),
    "RPC must derive the new end time from the stored duration.",
  );

  assert(
    /p_scheduled_end IS DISTINCT FROM v_scheduled_end/i.test(reschedule),
    "RPC must reject a client-supplied end time that disagrees with the stored duration.",
  );
});

Deno.test("reschedule authorisation is bound to the current transaction and exact booking update", () => {
  assert(
    /reschedule_auth\.transaction_id =\s+pg_catalog\.txid_current\(\)/i.test(
      trigger,
    ),
    "Trigger must validate the current transaction ID.",
  );

  for (
    const field of [
      "actor_id",
      "booking_id",
      "scheduled_start",
      "scheduled_end",
      "updated_at",
    ]
  ) {
    assert(
      new RegExp(`reschedule_auth\\.${field}\\s*=`, "i").test(trigger),
      `Trigger must validate authorised ${field}.`,
    );
  }

  assert(
    /DELETE FROM private\.trainer_booking_reschedule_authorizations/i.test(
      reschedule,
    ),
    "RPC must remove its transaction-bound authorisation.",
  );
});

Deno.test("reschedule RPC is restricted to authenticated and service roles", () => {
  const permissions = section(
    "ALTER FUNCTION public.reschedule_trainer_booking(",
    "-- Intentionally left open for local review.",
  );

  assert(
    /REVOKE ALL ON FUNCTION public\.reschedule_trainer_booking\([\s\S]*?FROM PUBLIC, anon, authenticated, service_role/i
      .test(
        permissions,
      ),
    "RPC must revoke default execution privileges.",
  );

  assert(
    /GRANT EXECUTE ON FUNCTION public\.reschedule_trainer_booking\([\s\S]*?TO authenticated, service_role/i
      .test(
        permissions,
      ),
    "RPC must grant execution only to the intended roles.",
  );
});
