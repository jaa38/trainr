import React from 'react';
import {
  cleanup,
  renderHook,
  waitFor,
} from '@testing-library/react-native';
import {
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';

import { useAuth } from '@/providers/AuthProvider';
import {
  getTrainerRelationships,
} from '@/services/chat';
import type { TrainerRelationship } from '@/types/chat';

import {
  relationshipKeys,
  useTrainerRelationships,
} from '../useTrainerRelationships';

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/services/chat', () => ({
  getTrainerRelationships: jest.fn(),
}));

const mockedUseAuth = jest.mocked(useAuth);
const mockedGetRelationships = jest.mocked(getTrainerRelationships);

const mockRelationship: TrainerRelationship = {
  id: 'relationship-123',
  gym_goer_id: 'gym-goer-123',
  trainer_id: 'trainer-123',
  status: 'active',
  requested_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
  responded_at: '2026-12-01T10:05:00.000Z',
};

const queryClients: QueryClient[] = [];

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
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

describe('useTrainerRelationships', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      user: { id: 'gym-goer-123' },
    } as ReturnType<typeof useAuth>);
  });

  afterEach(async () => {
    await cleanup();
    queryClients.forEach((client) => client.clear());
    queryClients.length = 0;
  });

  it('loads relationships for the authenticated user', async () => {
    mockedGetRelationships.mockResolvedValue([mockRelationship]);

    const { Wrapper } = createWrapper();
    const { result } = await renderHook(
      () => useTrainerRelationships(),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(result.current.relationshipsQuery.data).toEqual([
        mockRelationship,
      ]);
    });

    expect(mockedGetRelationships).toHaveBeenCalledWith('gym-goer-123');
  });

  it('does not fetch relationships when unauthenticated', async () => {
    mockedUseAuth.mockReturnValue({
      user: null,
    } as ReturnType<typeof useAuth>);

    const { Wrapper } = createWrapper();
    const { result } = await renderHook(
      () => useTrainerRelationships(),
      { wrapper: Wrapper },
    );

    expect(result.current.relationshipsQuery.fetchStatus).toBe('idle');
    expect(mockedGetRelationships).not.toHaveBeenCalled();
  });

  it('uses a user-specific query key', () => {
    expect(relationshipKeys.byUser('gym-goer-123')).toEqual([
      'trainer-relationships',
      'user',
      'gym-goer-123',
    ]);
  });

  it('exposes retrieval errors through the query state', async () => {
    mockedGetRelationships.mockRejectedValue(
      new Error('Unable to load relationships'),
    );

    const { Wrapper } = createWrapper();
    const { result } = await renderHook(
      () => useTrainerRelationships(),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(result.current.relationshipsQuery.isError).toBe(true);
    });

    expect(result.current.relationshipsQuery.error).toEqual(
      new Error('Unable to load relationships'),
    );
  });
});
