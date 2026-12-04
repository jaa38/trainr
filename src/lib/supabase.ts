import "react-native-url-polyfill/auto";

import { createClient } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabasePublishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error(
    "Missing Supabase environment variables. Check your .env file.",
  );
}

const secureStorage = {
  getItem: async (key: string): Promise<string | null> => {
    try {
      const value = await SecureStore.getItemAsync(key);

      if (key.includes("code-verifier")) {
        console.log("[TRAINR Auth] SecureStore read:", {
          keyType: key.includes("-flow-") ? "flow-specific" : "legacy",
          found: value !== null,
        });
      }

      return value ?? null;
    } catch (error) {
      if (key.includes("code-verifier")) {
        console.error("[TRAINR Auth] SecureStore read failed:", {
          keyType: key.includes("-flow-") ? "flow-specific" : "legacy",
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }

      throw error;
    }
  },

  setItem: async (key: string, value: string): Promise<void> => {
    try {
      await SecureStore.setItemAsync(key, value);

      if (key.includes("code-verifier")) {
        const storedValue = await SecureStore.getItemAsync(key);

        console.log("[TRAINR Auth] SecureStore write:", {
          keyType: key.includes("-flow-") ? "flow-specific" : "legacy",
          persisted: storedValue !== null,
        });
      }
    } catch (error) {
      if (key.includes("code-verifier")) {
        console.error("[TRAINR Auth] SecureStore write failed:", {
          keyType: key.includes("-flow-") ? "flow-specific" : "legacy",
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }

      throw error;
    }
  },

  removeItem: async (key: string): Promise<void> => {
    await SecureStore.deleteItemAsync(key);
  },
};

export const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  auth: {
    flowType: "pkce",
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: Platform.OS === "web",
    ...(Platform.OS !== "web" ? { storage: secureStorage } : {}),
  },
});
