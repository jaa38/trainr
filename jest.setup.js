globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Safe placeholders for tests that initialise the Supabase client.
// These are not real project credentials and must not be used in production.
process.env.EXPO_PUBLIC_SUPABASE_URL ??= "https://example.supabase.co";
process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??= "test-publishable-key";
