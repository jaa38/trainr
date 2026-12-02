import { supabase } from '@/lib/supabase';
import { getProfileImageUrl } from '@/services/profile-images';

import {
  createAchievementShare,
  getAchievementShares,
  getSharedAchievements,
  revokeAchievementShare,
} from '../achievement-sharing';

jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
    from: jest.fn(),
    rpc: jest.fn(),
  },
}));

jest.mock('@/services/profile-images', () => ({
  getProfileImageUrl: jest.fn(),
}));

const mockedGetUser = jest.mocked(supabase.auth.getUser);
const mockedFrom = jest.mocked(supabase.from);
const mockedRpc = jest.mocked(supabase.rpc);
const mockedGetProfileImageUrl = jest.mocked(getProfileImageUrl);

const mockUser = {
  id: 'gym-goer-123',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-01-01T00:00:00.000Z',
};

const mockShare = {
  id: 'share-123',
  owner_id: mockUser.id,
  trainer_id: 'trainer-123',
  achievement_type: 'personal_record' as const,
  source_id: 'workout-set-123',
  achievement_snapshot: {
    achievement_type: 'personal_record' as const,
    title: 'Bench Press',
    record_type: 'max_weight' as const,
    record_value: 100,
    measurement_unit: 'kg' as const,
    exercise_category: 'strength' as const,
    source_category: null,
    achieved_at: '2026-11-29T10:00:00.000Z',
    comparison_distance_meters: null,
  },
  created_at: '2026-11-30T10:00:00.000Z',
  shared_at: '2026-11-30T10:00:00.000Z',
  revoked_at: null,
};

const mockSharedAchievement = {
  share_id: 'share-123',
  owner_id: mockUser.id,
  achievement_type: 'personal_record' as const,
  achievement_snapshot: mockShare.achievement_snapshot,
  shared_at: '2026-11-30T10:00:00.000Z',
  client_first_name: 'Jordan',
  client_last_name: 'Smith',
  client_avatar_url: 'gym-goer-123/avatar.jpg',
};

function mockQuery(response: { data: unknown; error: unknown }) {
  const query: Record<string, any> = {};

  query.select = jest.fn(() => query);
  query.order = jest.fn(() => query);
  query.then = (
    resolve: (value: typeof response) => unknown,
    reject?: (reason: unknown) => unknown,
  ) => Promise.resolve(response).then(resolve, reject);

  mockedFrom.mockReturnValue(query as never);

  return query;
}

function mockAuthenticatedUser() {
  mockedGetUser.mockResolvedValue({
    data: { user: mockUser },
    error: null,
  } as never);
}

describe('achievement sharing service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthenticatedUser();

    mockedGetProfileImageUrl.mockResolvedValue(
      'https://example.test/client-avatar',
    );
  });

  describe('getAchievementShares', () => {
    it('retrieves the authenticated gym-goer sharing records', async () => {
      const query = mockQuery({
        data: [mockShare],
        error: null,
      });

      const result = await getAchievementShares();

      expect(mockedFrom).toHaveBeenCalledWith('achievement_shares');
      expect(query.select).toHaveBeenCalled();
      expect(query.order).toHaveBeenCalledWith('created_at', {
        ascending: false,
      });
      expect(result).toEqual([mockShare]);
    });

    it('returns an empty array when no shares exist', async () => {
      mockQuery({ data: null, error: null });

      await expect(getAchievementShares()).resolves.toEqual([]);
    });

    it('rejects unauthenticated users', async () => {
      mockedGetUser.mockResolvedValue({
        data: { user: null },
        error: null,
      } as never);

      await expect(getAchievementShares()).rejects.toThrow(
        'Please sign in to continue.',
      );

      expect(mockedFrom).not.toHaveBeenCalled();
    });

    it('reports sharing-record query errors', async () => {
      mockQuery({
        data: null,
        error: { message: 'Permission denied' },
      });

      await expect(getAchievementShares()).rejects.toThrow(
        'Unable to load achievement sharing settings. Please try again.',
      );
    });
  });

  describe('createAchievementShare', () => {
    it('shares a personal record using its underlying workout set ID', async () => {
      mockedRpc.mockResolvedValue({
        data: 'share-123',
        error: null,
      } as never);

      const workoutSetId = 'workout-set-123';

      const result = await createAchievementShare({
        achievement_type: 'personal_record',
        source_id: workoutSetId,
        trainer_id: 'trainer-123',
      });

      expect(mockedRpc).toHaveBeenCalledWith(
        'create_achievement_share',
        {
          p_achievement_type: 'personal_record',
          p_source_id: workoutSetId,
          p_trainer_id: 'trainer-123',
        },
      );

      expect(result).toBe('share-123');
    });

    it('shares a completed fitness goal', async () => {
      mockedRpc.mockResolvedValue({
        data: 'share-456',
        error: null,
      } as never);

      await createAchievementShare({
        achievement_type: 'completed_goal',
        source_id: 'goal-123',
        trainer_id: 'trainer-123',
      });

      expect(mockedRpc).toHaveBeenCalledWith(
        'create_achievement_share',
        {
          p_achievement_type: 'completed_goal',
          p_source_id: 'goal-123',
          p_trainer_id: 'trainer-123',
        },
      );
    });

    it('rejects an invalid achievement type', async () => {
      await expect(
        createAchievementShare({
          achievement_type: 'invalid' as never,
          source_id: 'source-123',
          trainer_id: 'trainer-123',
        }),
      ).rejects.toThrow('Please select a valid achievement type.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('rejects missing source or trainer IDs', async () => {
      await expect(
        createAchievementShare({
          achievement_type: 'completed_goal',
          source_id: '',
          trainer_id: 'trainer-123',
        }),
      ).rejects.toThrow('A valid achievement is required.');

      await expect(
        createAchievementShare({
          achievement_type: 'completed_goal',
          source_id: 'goal-123',
          trainer_id: '',
        }),
      ).rejects.toThrow('A valid trainer ID is required.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated users', async () => {
      mockedGetUser.mockResolvedValue({
        data: { user: null },
        error: null,
      } as never);

      await expect(
        createAchievementShare({
          achievement_type: 'completed_goal',
          source_id: 'goal-123',
          trainer_id: 'trainer-123',
        }),
      ).rejects.toThrow('Please sign in to continue.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('reports RPC errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Trainer unavailable' },
      } as never);

      await expect(
        createAchievementShare({
          achievement_type: 'completed_goal',
          source_id: 'goal-123',
          trainer_id: 'trainer-123',
        }),
      ).rejects.toThrow(
        'Unable to share this achievement. Check that the achievement is eligible and the trainer is still available, then try again.',
      );
    });
  });

  describe('revokeAchievementShare', () => {
    it('revokes an existing achievement share', async () => {
      mockedRpc.mockResolvedValue({
        data: true,
        error: null,
      } as never);

      await expect(
        revokeAchievementShare('share-123'),
      ).resolves.toBe(true);

      expect(mockedRpc).toHaveBeenCalledWith(
        'revoke_achievement_share',
        {
          p_share_id: 'share-123',
        },
      );
    });

    it('returns false when no share was revoked', async () => {
      mockedRpc.mockResolvedValue({
        data: false,
        error: null,
      } as never);

      await expect(
        revokeAchievementShare('share-123'),
      ).resolves.toBe(false);
    });

    it('rejects an empty share ID', async () => {
      await expect(
        revokeAchievementShare(''),
      ).rejects.toThrow('A valid achievement share ID is required.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('reports revocation errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Permission denied' },
      } as never);

      await expect(
        revokeAchievementShare('share-123'),
      ).rejects.toThrow(
        'Unable to revoke achievement sharing. Please try again.',
      );
    });
  });

  describe('getSharedAchievements', () => {
    it('retrieves shared achievements and resolves client avatar URLs', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockSharedAchievement],
        error: null,
      } as never);

      const result = await getSharedAchievements();

      expect(mockedRpc).toHaveBeenCalledWith('get_shared_achievements');

      expect(mockedGetProfileImageUrl).toHaveBeenCalledWith(
        mockSharedAchievement.client_avatar_url,
      );

      expect(result).toEqual([
        {
          ...mockSharedAchievement,
          client_avatar_url: 'https://example.test/client-avatar',
        },
      ]);
    });

    it('keeps shared achievement data when avatar resolution fails', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockSharedAchievement],
        error: null,
      } as never);

      mockedGetProfileImageUrl.mockRejectedValue(
        new Error('Avatar unavailable'),
      );

      const result = await getSharedAchievements();

      expect(result).toEqual([
        {
          ...mockSharedAchievement,
          client_avatar_url: null,
        },
      ]);
    });

    it('returns an empty array when no achievements are shared', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await expect(getSharedAchievements()).resolves.toEqual([]);
    });

    it('rejects unauthenticated users', async () => {
      mockedGetUser.mockResolvedValue({
        data: { user: null },
        error: null,
      } as never);

      await expect(getSharedAchievements()).rejects.toThrow(
        'Please sign in to continue.',
      );

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('reports trainer shared-achievement RPC errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Permission denied' },
      } as never);

      await expect(getSharedAchievements()).rejects.toThrow(
        'Unable to load shared achievements. Please try again.',
      );
    });
  });
});
