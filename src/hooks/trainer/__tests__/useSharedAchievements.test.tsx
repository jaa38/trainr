import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { getSharedAchievements } from '@/services/achievement-sharing';

import { sharedAchievementKeys, useSharedAchievements } from '../useSharedAchievements';

jest.mock('@/services/achievement-sharing', () => ({
  getSharedAchievements: jest.fn(),
}));

const mockedGetSharedAchievements = jest.mocked(getSharedAchievements);

const queryClients: QueryClient[] = [];

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  });

  queryClients.push(queryClient);

  function Wrapper({ children }: React.PropsWithChildren) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }

  return { Wrapper };
}

describe('useSharedAchievements', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await cleanup();
    queryClients.forEach((client) => client.clear());
    queryClients.length = 0;
  });

  it('loads achievements shared with an authenticated trainer', async () => {
    const achievements = [
      {
        share_id: 'share-1',
        owner_id: 'gym-goer-1',
        achievement_type: 'completed_goal' as const,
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
        shared_at: '2026-11-30T10:00:00.000Z',
        client_first_name: 'Jordan',
        client_last_name: 'Smith',
        client_avatar_url: null,
      },
    ];

    mockedGetSharedAchievements.mockResolvedValue(achievements);

    const { Wrapper } = createWrapper();
    const { result } = await renderHook(() => useSharedAchievements('trainer-1'), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(achievements);
    });

    expect(mockedGetSharedAchievements).toHaveBeenCalledTimes(1);
  });

  it('does not fetch achievements when the trainer ID is missing', async () => {
    const { Wrapper } = createWrapper();
    const { result } = await renderHook(() => useSharedAchievements(undefined), {
      wrapper: Wrapper,
    });

    expect(result.current.fetchStatus).toBe('idle');
    expect(mockedGetSharedAchievements).not.toHaveBeenCalled();
  });

  it('uses a trainer-specific query key', () => {
    expect(sharedAchievementKeys.trainer('trainer-1')).toEqual([
      'shared-achievements',
      'trainer-1',
    ]);
  });

  it('exposes a query error when loading shared achievements fails', async () => {
    const error = new Error('Unable to load shared achievements');

    mockedGetSharedAchievements.mockRejectedValue(error);

    const { Wrapper } = createWrapper();
    const { result } = await renderHook(() => useSharedAchievements('trainer-1'), {
      wrapper: Wrapper,
    });

    await waitFor(
      () => {
        expect(result.current.isError).toBe(true);
      },
      { timeout: 5000 },
    );

    expect(result.current.error).toEqual(error);
  });
});
