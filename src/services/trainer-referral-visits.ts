import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { supabase } from '@/lib/supabase';

const VISIT_SESSION_KEY_PREFIX = 'trainr.referral-visit-session.v1';
const VISIT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

type StoredVisitSession = {
  id: string;
  createdAt: number;
};

function getStorageKey(userId: string): string {
  const normalizedUserId = userId.trim();

  if (!normalizedUserId) {
    throw new Error('A user ID is required for referral attribution.');
  }

  return `${VISIT_SESSION_KEY_PREFIX}.${normalizedUserId}`;
}

function isValidStoredSession(value: unknown): value is StoredVisitSession {
  if (!value || typeof value !== 'object') return false;

  const session = value as StoredVisitSession;

  return (
    typeof session.id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      session.id,
    ) &&
    typeof session.createdAt === 'number' &&
    Number.isFinite(session.createdAt)
  );
}

/**
 * Returns the authenticated gym-goer's current referral visit session.
 * A new UUID is generated after 24 hours or when stored data is invalid.
 */
export async function getOrCreateReferralVisitSessionId(
  userId: string,
  now: number = Date.now(),
): Promise<string> {
  const storageKey = getStorageKey(userId);
  const storedValue = await SecureStore.getItemAsync(storageKey);

  if (storedValue) {
    try {
      const parsed: unknown = JSON.parse(storedValue);

      if (
        isValidStoredSession(parsed) &&
        now >= parsed.createdAt &&
        now - parsed.createdAt < VISIT_SESSION_TTL_MS
      ) {
        return parsed.id;
      }
    } catch {
      // Invalid stored data is replaced with a fresh session.
    }
  }

  const session: StoredVisitSession = {
    id: Crypto.randomUUID(),
    createdAt: now,
  };

  await SecureStore.setItemAsync(storageKey, JSON.stringify(session));

  return session.id;
}

/**
 * Resolves a referral token for the authenticated gym-goer.
 * The database function validates eligibility, expiry, self-referrals
 * and duplicate visits. It returns the trainer ID or null.
 */
export async function resolveTrainerReferralVisit(
  token: string,
  visitSessionId: string,
  expectedTrainerId: string,
): Promise<string | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return null;
  }

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (!uuidPattern.test(visitSessionId) || !uuidPattern.test(expectedTrainerId)) {
    return null;
  }

  const { data, error } = await supabase.rpc('resolve_trainer_referral', {
    p_token: token,
    p_visit_session_id: visitSessionId,
    p_expected_trainer_id: expectedTrainerId,
  });

  if (error) {
    throw error;
  }

  if (typeof data !== 'string' || !data.trim()) {
    return null;
  }

  return data;
}
