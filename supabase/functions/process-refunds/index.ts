import { createClient } from "npm:@supabase/supabase-js@2";
import { handleRefundProcessorRequest } from "./handler.ts";
import { createRefundStore } from "./store.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

if (!supabaseUrl || !serviceRoleKey) {
  throw new Error(
    "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.",
  );
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

Deno.serve((request: Request) =>
  handleRefundProcessorRequest(request, {
    getExpectedSecret: () => Deno.env.get("REFUND_PROCESSOR_SECRET"),
    getPaystackSecret: () => Deno.env.get("PAYSTACK_SECRET_KEY"),
    createStore: () => createRefundStore(admin),
    fetch,
    now: () => new Date(),
    logError: (message, detail) => {
      console.error(message, detail ?? "");
    },
  })
);
