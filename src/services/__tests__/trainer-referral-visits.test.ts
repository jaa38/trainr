import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { supabase } from '@/lib/supabase';

import {
  getOrCreateReferralVisitSessionId,
  resolveTrainerReferralVisit,
} from '../trainer-referral-visits';

jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
}));

jest.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: jest.fn(),
  },
}));

const mockRandomUUID = Crypto.randomUUID as jest.MockedFunction<
  typeof Crypto.randomUUID
>;

const mockGetItemAsync = SecureStore.getItemAsync as jest.MockedFunction<
  typeof SecureStore.getItemAsync
>;

const mockSetItemAsync = SecureStore.setItemAsync as jest.MockedFunction<
  typeof SecureStore.setItemAsync
>;

const mockRpc = supabase.rpc as jest.Mock;

const USER_ID = 'gym-goer-123';
const SESSION_ID = '123e4567-e89b-42d3-a456-426614174000';
const TRAINER_ID = '223e4567-e89b-42d3-a456-426614174000';
const TOKEN = 'a'.repeat(64);
const NOW = 1_800_000_000_000;

describe('trainer-referral-visits', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('getOrCreateReferralVisitSessionId', () => {
    it('creates and stores a new session when none exists', async () => {
      mockGetItemAsync.mockResolvedValue(null);
      mockRandomUUID.mockReturnValue(SESSION_ID);

      const result = await getOrCreateReferralVisitSessionId(USER_ID, NOW);

      expect(result).toBe(SESSION_ID);
      expect(mockSetItemAsync).toHaveBeenCalledWith(
        `trainr.referral-visit-session.v1.${USER_ID}`,
        JSON.stringify({ id: SESSION_ID, createdAt: NOW }),
      );
    });

    it('reuses a valid session within 24 hours', async () => {
      mockGetItemAsync.mockResolvedValue(
        JSON.stringify({
          id: SESSION_ID,
          createdAt: NOW - 60_000,
        }),
      );

      const result = await getOrCreateReferralVisitSessionId(USER_ID, NOW);

      expect(result).toBe(SESSION_ID);
      expect(mockSetItemAsync).not.toHaveBeenCalled();
      expect(mockRandomUUID).not.toHaveBeenCalled();
    });

    it('creates a new session after 24 hours', async () => {
      mockGetItemAsync.mockResolvedValue(
        JSON.stringify({
          id: SESSION_ID,
          createdAt: NOW - 24 * 60 * 60 * 1000,
        }),
      );
      mockRandomUUID.mockReturnValue(SESSION_ID);

      await getOrCreateReferralVisitSessionId(USER_ID, NOW);

      expect(mockSetItemAsync).toHaveBeenCalled();
    });

    it('replaces invalid stored data', async () => {
      mockGetItemAsync.mockResolvedValue('not-json');
      mockRandomUUID.mockReturnValue(SESSION_ID);

      const result = await getOrCreateReferralVisitSessionId(USER_ID, NOW);

      expect(result).toBe(SESSION_ID);
      expect(mockSetItemAsync).toHaveBeenCalled();
    });

    it('uses a separate storage key for each user', async () => {
      mockGetItemAsync.mockResolvedValue(null);
      mockRandomUUID.mockReturnValue(SESSION_ID);

      await getOrCreateReferralVisitSessionId('user-one', NOW);
      await getOrCreateReferralVisitSessionId('user-two', NOW);

      expect(mockSetItemAsync).toHaveBeenNthCalledWith(
        1,
        'trainr.referral-visit-session.v1.user-one',
        expect.any(String),
      );
      expect(mockSetItemAsync).toHaveBeenNthCalledWith(
        2,
        'trainr.referral-visit-session.v1.user-two',
        expect.any(String),
      );
    });

    it('rejects an empty user ID', async () => {
      await expect(
        getOrCreateReferralVisitSessionId('  ', NOW),
      ).rejects.toThrow('A user ID is required');

      expect(mockGetItemAsync).not.toHaveBeenCalled();
    });
  });

  describe('resolveTrainerReferralVisit', () => {
    it('resolves a valid referral token for the expected trainer', async () => {
      mockRpc.mockResolvedValue({
        data: TRAINER_ID,
        error: null,
      });

      const result = await resolveTrainerReferralVisit(
        TOKEN,
        SESSION_ID,
        TRAINER_ID,
      );

      expect(result).toBe(TRAINER_ID);
      expect(mockRpc).toHaveBeenCalledWith('resolve_trainer_referral', {
        p_token: TOKEN,
        p_visit_session_id: SESSION_ID,
        p_expected_trainer_id: TRAINER_ID,
      });
    });

    it('returns null for an invalid token without calling the RPC', async () => {
      const result = await resolveTrainerReferralVisit(
        'invalid',
        SESSION_ID,
        TRAINER_ID,
      );

      expect(result).toBeNull();
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('returns null for an invalid session ID', async () => {
      const result = await resolveTrainerReferralVisit(
        TOKEN,
        'invalid',
        TRAINER_ID,
      );

      expect(result).toBeNull();
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('returns null for an invalid expected trainer ID', async () => {
      const result = await resolveTrainerReferralVisit(
        TOKEN,
        SESSION_ID,
        'invalid',
      );

      expect(result).toBeNull();
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('returns null when the referral cannot be resolved', async () => {
      mockRpc.mockResolvedValue({ data: null, error: null });

      const result = await resolveTrainerReferralVisit(
        TOKEN,
        SESSION_ID,
        TRAINER_ID,
      );

      expect(result).toBeNull();
    });

    it('propagates database errors', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: new Error('Database unavailable'),
      });

      await expect(
        resolveTrainerReferralVisit(TOKEN, SESSION_ID, TRAINER_ID),
      ).rejects.toThrow('Database unavailable');
    });
  });
});
