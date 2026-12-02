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

import { useAuth } from '@/providers/AuthProvider';
import {
  endTrainerRelationship,
  requestTrainerRelationship,
  respondToTrainerRelationship,
} from '@/services/chat';

import { conversationKeys } from '../useConversations';
import { relationshipKeys } from '../useTrainerRelationships';
import { useTrainerRelationshipMutations } from '../useTrainerRelationshipMutations';

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/services/chat', () => ({
  endTrainerRelationship: jest.fn(),
  requestTrainerRelationship: jest.fn(),
  respondToTrainerRelationship: jest.fn(),
}));

const mockedUseAuth = jest.mocked(useAuth);
const mockedRequest = jest.mocked(requestTrainerRelationship);
const mockedRespond = jest.mocked(respondToTrainerRelationship);
const mockedEnd = jest.mocked(endTrainerRelationship);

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

describe('useTrainerRelationshipMutations', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      user: { id: 'user-123' },
    } as ReturnType<typeof useAuth>);
  });

  afterEach(async () => {
    await cleanup();
    queryClients.forEach((client) => client.clear());
    queryClients.length = 0;
  });

  it('requests a trainer relationship', async () => {
    mockedRequest.mockResolvedValue('relationship-123');

    const { Wrapper } = createWrapper();
    const { result } = await renderHook(
      () => useTrainerRelationshipMutations(),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.requestMutation.mutateAsync('trainer-123');
    });

    expect(mockedRequest).toHaveBeenCalledWith('trainer-123');
    await waitFor(() => {
      expect(result.current.requestMutation.data).toBe('relationship-123');
    });
  });

  it('invalidates the authenticated inbox after requesting a relationship', async () => {
    mockedRequest.mockResolvedValue('relationship-123');

    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

    const { result } = await renderHook(
      () => useTrainerRelationshipMutations(),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.requestMutation.mutateAsync('trainer-123');
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: conversationKeys.inbox('user-123'),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relationshipKeys.byUser('user-123'),
    });
  });

  it.each(['accepted', 'declined'] as const)(
    'allows a trainer to respond with %s',
    async (response) => {
      mockedRespond.mockResolvedValue(undefined);

      const { Wrapper } = createWrapper();
      const { result } = await renderHook(
        () => useTrainerRelationshipMutations(),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.respondMutation.mutateAsync({
          relationshipId: 'relationship-123',
          response,
        });
      });

      expect(mockedRespond).toHaveBeenCalledWith(
        'relationship-123',
        response,
      );
    },
  );

  it('invalidates the authenticated inbox after responding to a relationship', async () => {
    mockedRespond.mockResolvedValue(undefined);

    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

    const { result } = await renderHook(
      () => useTrainerRelationshipMutations(),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.respondMutation.mutateAsync({
        relationshipId: 'relationship-123',
        response: 'accepted',
      });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: conversationKeys.inbox('user-123'),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relationshipKeys.byUser('user-123'),
    });
  });

  it('ends a trainer relationship', async () => {
    mockedEnd.mockResolvedValue(undefined);

    const { Wrapper } = createWrapper();
    const { result } = await renderHook(
      () => useTrainerRelationshipMutations(),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.endMutation.mutateAsync('relationship-123');
    });

    expect(mockedEnd).toHaveBeenCalledWith('relationship-123');
  });

  it('invalidates the authenticated inbox after ending a relationship', async () => {
    mockedEnd.mockResolvedValue(undefined);

    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

    const { result } = await renderHook(
      () => useTrainerRelationshipMutations(),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.endMutation.mutateAsync('relationship-123');
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: conversationKeys.inbox('user-123'),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: relationshipKeys.byUser('user-123'),
    });
  });

  it('does not invalidate the inbox when a relationship request fails', async () => {
    mockedRequest.mockRejectedValue(new Error('Request failed'));

    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

    const { result } = await renderHook(
      () => useTrainerRelationshipMutations(),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await expect(
        result.current.requestMutation.mutateAsync('trainer-123'),
      ).rejects.toThrow('Request failed');
    });

    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('does not invalidate an inbox when no authenticated user exists', async () => {
    mockedUseAuth.mockReturnValue({
      user: null,
    } as ReturnType<typeof useAuth>);

    mockedRequest.mockResolvedValue('relationship-123');

    const { Wrapper, queryClient } = createWrapper();
    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

    const { result } = await renderHook(
      () => useTrainerRelationshipMutations(),
      { wrapper: Wrapper },
    );

    await act(async () => {
      await result.current.requestMutation.mutateAsync('trainer-123');
    });

    expect(mockedRequest).toHaveBeenCalledWith('trainer-123');
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
