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
  getEligibleProgressPhotoTrainers,
  getProgressPhotoShares,
  shareProgressPhoto,
  revokeProgressPhotoShare,
} from '@/services/progress-photo-sharing';

import {
  progressPhotoSharingKeys,
  useEligibleProgressPhotoTrainers,
  useProgressPhotoShares,
  useProgressPhotoShareMutations,
} from '../useProgressPhotoSharing';

jest.mock('@/services/progress-photo-sharing', () => ({
  getEligibleProgressPhotoTrainers: jest.fn(),
  getProgressPhotoShares: jest.fn(),
  shareProgressPhoto: jest.fn(),
  revokeProgressPhotoShare: jest.fn(),
}));

const mockedGetEligibleTrainers =
  getEligibleProgressPhotoTrainers as jest.MockedFunction<
    typeof getEligibleProgressPhotoTrainers
  >;

const mockedGetPhotoShares =
  getProgressPhotoShares as jest.MockedFunction<
    typeof getProgressPhotoShares
  >;

const mockedSharePhoto =
  shareProgressPhoto as jest.MockedFunction<typeof shareProgressPhoto>;

const mockedRevokeShare =
  revokeProgressPhotoShare as jest.MockedFunction<
    typeof revokeProgressPhotoShare
  >;

const queryClients: QueryClient[] = [];

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
      mutations: {
        retry: false,
        gcTime: 0,
      },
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

describe('useProgressPhotoSharing hooks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await cleanup();

    queryClients.forEach((queryClient) => {
      queryClient.clear();
    });

    queryClients.length = 0;
  });

  describe('useEligibleProgressPhotoTrainers', () => {
    it('loads eligible trainers for an authenticated user', async () => {
      const trainers = [
        {
          trainer_id: 'trainer-1',
          first_name: 'Alex',
          last_name: 'Morgan',
          avatar_url: null,
          avatarUrl: null,
        },
      ];

      mockedGetEligibleTrainers.mockResolvedValue(trainers);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useEligibleProgressPhotoTrainers('user-1', true),
        { wrapper: Wrapper },
      );

      await waitFor(() => {
        expect(result.current.data).toEqual(trainers);
      });

      expect(mockedGetEligibleTrainers).toHaveBeenCalledTimes(1);
    });

    it('does not fetch trainers when the user ID is missing', async () => {
      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useEligibleProgressPhotoTrainers(undefined, true),
        { wrapper: Wrapper },
      );

      expect(result.current.fetchStatus).toBe('idle');
      expect(mockedGetEligibleTrainers).not.toHaveBeenCalled();
    });

    it('does not fetch trainers when the user is not a gym-goer', async () => {
      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useEligibleProgressPhotoTrainers('user-1', false),
        { wrapper: Wrapper },
      );

      expect(result.current.fetchStatus).toBe('idle');
      expect(mockedGetEligibleTrainers).not.toHaveBeenCalled();
    });

    it('uses the user-specific trainer query key', () => {
      expect(progressPhotoSharingKeys.trainers('user-1')).toEqual([
        'progress-photo-sharing',
        'eligible-trainers',
        'user-1',
      ]);
    });
  });

  describe('useProgressPhotoShares', () => {
    it('loads shares for a progress photo', async () => {
      const shares = [
        {
          id: 'share-1',
          photo_id: 'photo-1',
          owner_id: 'user-1',
          trainer_id: 'trainer-1',
          include_caption: false,
          created_at: '2026-11-30T10:00:00.000Z',
          revoked_at: null,
        },
      ];

      mockedGetPhotoShares.mockResolvedValue(shares);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useProgressPhotoShares('photo-1'),
        { wrapper: Wrapper },
      );

      await waitFor(() => {
        expect(result.current.data).toEqual(shares);
      });

      expect(mockedGetPhotoShares).toHaveBeenCalledWith('photo-1');
    });

    it('does not fetch shares when the photo ID is missing', async () => {
      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useProgressPhotoShares(undefined),
        { wrapper: Wrapper },
      );

      expect(result.current.fetchStatus).toBe('idle');
      expect(mockedGetPhotoShares).not.toHaveBeenCalled();
    });

    it('uses the photo-specific query key', () => {
      expect(progressPhotoSharingKeys.photoShares('photo-1')).toEqual([
        'progress-photo-sharing',
        'photo-shares',
        'photo-1',
      ]);
    });
  });

  describe('useProgressPhotoShareMutations', () => {
    it('shares a photo with the selected trainer', async () => {
      mockedSharePhoto.mockResolvedValue('share-1');

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useProgressPhotoShareMutations('photo-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.shareMutation.mutateAsync({
          trainerId: 'trainer-1',
        });
      });

      expect(mockedSharePhoto).toHaveBeenCalledWith(
        'photo-1',
        'trainer-1',
        false,
      );
    });

    it('passes explicit caption consent to the sharing service', async () => {
      mockedSharePhoto.mockResolvedValue('share-2');

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useProgressPhotoShareMutations('photo-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.shareMutation.mutateAsync({
          trainerId: 'trainer-1',
          includeCaption: true,
        });
      });

      expect(mockedSharePhoto).toHaveBeenCalledWith(
        'photo-1',
        'trainer-1',
        true,
      );
    });

    it('invalidates the photo-share query after sharing', async () => {
      mockedSharePhoto.mockResolvedValue('share-1');

      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

      const { result } = await renderHook(
        () => useProgressPhotoShareMutations('photo-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.shareMutation.mutateAsync({
          trainerId: 'trainer-1',
        });
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: progressPhotoSharingKeys.photoShares('photo-1'),
      });
    });

    it('revokes a share for the selected trainer', async () => {
      mockedRevokeShare.mockResolvedValue(true);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useProgressPhotoShareMutations('photo-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.revokeMutation.mutateAsync('trainer-1');
      });

      expect(mockedRevokeShare).toHaveBeenCalledWith(
        'photo-1',
        'trainer-1',
      );
    });

    it('invalidates the photo-share query after revoking', async () => {
      mockedRevokeShare.mockResolvedValue(true);

      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

      const { result } = await renderHook(
        () => useProgressPhotoShareMutations('photo-1'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.revokeMutation.mutateAsync('trainer-1');
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: progressPhotoSharingKeys.photoShares('photo-1'),
      });
    });

    it('rejects sharing when the photo ID is missing', async () => {
      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useProgressPhotoShareMutations(undefined),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await expect(
          result.current.shareMutation.mutateAsync({
            trainerId: 'trainer-1',
          }),
        ).rejects.toThrow('A progress photo is required.');
      });

      expect(mockedSharePhoto).not.toHaveBeenCalled();
    });

    it('rejects revoking when the photo ID is missing', async () => {
      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useProgressPhotoShareMutations(undefined),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await expect(
          result.current.revokeMutation.mutateAsync('trainer-1'),
        ).rejects.toThrow('A progress photo is required.');
      });

      expect(mockedRevokeShare).not.toHaveBeenCalled();
    });
  });
});
