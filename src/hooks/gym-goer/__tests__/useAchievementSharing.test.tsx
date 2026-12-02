import React from 'react';
import {
  act,
  cleanup,
  renderHook,
  waitFor,
} from '@testing-library/react-native';
import {
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';

import {
  createAchievementShare,
  getAchievementShares,
  revokeAchievementShare,
} from '@/services/achievement-sharing';

import {
  achievementSharingKeys,
  useAchievementShares,
  useAchievementShareMutations,
} from '../useAchievementSharing';

jest.mock('@/services/achievement-sharing', () => ({
  createAchievementShare: jest.fn(),
  getAchievementShares: jest.fn(),
  revokeAchievementShare: jest.fn(),
}));

const mockedGetShares = jest.mocked(getAchievementShares);
const mockedCreateShare = jest.mocked(createAchievementShare);
const mockedRevokeShare = jest.mocked(revokeAchievementShare);

const queryClients: QueryClient[] = [];

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });

  queryClients.push(queryClient);

  function Wrapper({ children }: React.PropsWithChildren) {
    return (
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    );
  }

  return { Wrapper, queryClient };
}

describe('useAchievementSharing hooks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await cleanup();
    queryClients.forEach((client) => client.clear());
    queryClients.length = 0;
  });

  describe('useAchievementShares', () => {
    it('loads achievement shares for an authenticated gym-goer', async () => {
      const shares = [
        {
          id: 'share-1',
          owner_id: 'user-1',
          trainer_id: 'trainer-1',
          achievement_type: 'completed_goal' as const,
          source_id: 'goal-1',
          achievement_snapshot: {
            achievement_type: 'completed_goal' as const,
            title: 'Run 5km',
            goal_type: 'cardio_target' as const,
            target_value: 5,
            current_value: 5,
            measurement_unit: 'km',
            start_date: '2026-11-01',
            target_date: '2026-11-30',
            achieved_at: '2026-11-30T10:00:00.000Z',
          },
          created_at: '2026-11-30T10:00:00.000Z',
          shared_at: '2026-11-30T10:00:00.000Z',
          revoked_at: null,
        },
      ];

      mockedGetShares.mockResolvedValue(shares);

      const { Wrapper } = createWrapper();
      const { result } = await renderHook(
        () => useAchievementShares('user-1'),
        { wrapper: Wrapper },
      );

      await waitFor(() => {
        expect(result.current.data).toEqual(shares);
      });

      expect(mockedGetShares).toHaveBeenCalledTimes(1);
    });

    it('does not fetch shares when the user ID is missing', async () => {
      const { Wrapper } = createWrapper();
      const { result } = await renderHook(
        () => useAchievementShares(undefined),
        { wrapper: Wrapper },
      );

      expect(result.current.fetchStatus).toBe('idle');
      expect(mockedGetShares).not.toHaveBeenCalled();
    });

    it('uses a user-specific query key', () => {
      expect(achievementSharingKeys.owner('user-1')).toEqual([
        'achievement-sharing',
        'owner',
        'user-1',
      ]);
    });
  });

  describe('useAchievementShareMutations', () => {
    it('creates a personal-record share', async () => {
      mockedCreateShare.mockResolvedValue('share-1');

      const { Wrapper } = createWrapper();
      const { result } = await renderHook(
        () => useAchievementShareMutations('user-1'),
        { wrapper: Wrapper },
      );

      const input = {
        achievement_type: 'personal_record' as const,
        source_id: 'workout-set-1',
        trainer_id: 'trainer-1',
      };

      await act(async () => {
        await result.current.shareMutation.mutateAsync(input);
      });

      expect(mockedCreateShare).toHaveBeenCalledWith(input);
    });

    it('creates a completed-goal share', async () => {
      mockedCreateShare.mockResolvedValue('share-2');

      const { Wrapper } = createWrapper();
      const { result } = await renderHook(
        () => useAchievementShareMutations('user-1'),
        { wrapper: Wrapper },
      );

      const input = {
        achievement_type: 'completed_goal' as const,
        source_id: 'goal-1',
        trainer_id: 'trainer-1',
      };

      await act(async () => {
        await result.current.shareMutation.mutateAsync(input);
      });

      expect(mockedCreateShare).toHaveBeenCalledWith(input);
    });

    it('invalidates owner shares after creating a share', async () => {
      mockedCreateShare.mockResolvedValue('share-1');

      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

      const { result } = await renderHook(
        () => useAchievementShareMutations('user-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.shareMutation.mutateAsync({
          achievement_type: 'completed_goal',
          source_id: 'goal-1',
          trainer_id: 'trainer-1',
        });
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: achievementSharingKeys.owner('user-1'),
      });
    });

    it('revokes an achievement share', async () => {
      mockedRevokeShare.mockResolvedValue(true);

      const { Wrapper } = createWrapper();
      const { result } = await renderHook(
        () => useAchievementShareMutations('user-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.revokeMutation.mutateAsync('share-1');
      });

      expect(mockedRevokeShare).toHaveBeenCalledWith('share-1');
    });

    it('invalidates owner shares after revoking a share', async () => {
      mockedRevokeShare.mockResolvedValue(true);

      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

      const { result } = await renderHook(
        () => useAchievementShareMutations('user-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.revokeMutation.mutateAsync('share-1');
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: achievementSharingKeys.owner('user-1'),
      });
    });

    it('does not invalidate owner shares when the user ID is missing', async () => {
      mockedCreateShare.mockResolvedValue('share-1');

      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

      const { result } = await renderHook(
        () => useAchievementShareMutations(undefined),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.shareMutation.mutateAsync({
          achievement_type: 'completed_goal',
          source_id: 'goal-1',
          trainer_id: 'trainer-1',
        });
      });

      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });
});
