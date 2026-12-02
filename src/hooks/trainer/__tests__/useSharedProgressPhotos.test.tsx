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

import { getSharedProgressPhotos } from '@/services/progress-photo-sharing';

import {
  sharedProgressPhotoKeys,
  useSharedProgressPhotos,
} from '../useSharedProgressPhotos';

jest.mock('@/services/progress-photo-sharing', () => ({
  getSharedProgressPhotos: jest.fn(),
}));

const mockedGetSharedProgressPhotos =
  getSharedProgressPhotos as jest.MockedFunction<
    typeof getSharedProgressPhotos
  >;

const queryClients: QueryClient[] = [];

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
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

  return { Wrapper };
}

describe('useSharedProgressPhotos', () => {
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

  it('loads shared progress photos for an authenticated trainer', async () => {
    const photos = [
      {
        photo_id: 'photo-1',
        owner_id: 'gym-goer-1',
        storage_path: 'gym-goer-1/photo-1.jpg',
        progress_date: '2026-11-30',
        caption: null,
        shared_at: '2026-11-30T10:00:00.000Z',
        client_first_name: 'Jordan',
        client_last_name: 'Smith',
        client_avatar_url: null,
        clientAvatarUrl: null,
        signedUrl: 'https://example.test/photo-1',
        imageError: false,
      },
    ];

    mockedGetSharedProgressPhotos.mockResolvedValue(photos);

    const { Wrapper } = createWrapper();

    const { result } = await renderHook(
      () => useSharedProgressPhotos('trainer-1'),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(result.current.data).toEqual(photos);
    });

    expect(mockedGetSharedProgressPhotos).toHaveBeenCalledTimes(1);
  });

  it('does not fetch photos when the trainer ID is missing', async () => {
    const { Wrapper } = createWrapper();

    const { result } = await renderHook(
      () => useSharedProgressPhotos(undefined),
      { wrapper: Wrapper },
    );

    expect(result.current.fetchStatus).toBe('idle');
    expect(mockedGetSharedProgressPhotos).not.toHaveBeenCalled();
  });

  it('uses a trainer-specific query key', () => {
    expect(sharedProgressPhotoKeys.trainer('trainer-1')).toEqual([
      'shared-progress-photos',
      'trainer-1',
    ]);
  });

  it('exposes a query error when loading shared photos fails', async () => {
    const error = new Error('Unable to load shared progress photos');

    mockedGetSharedProgressPhotos.mockRejectedValue(error);

    const { Wrapper } = createWrapper();

    const { result } = await renderHook(
      () => useSharedProgressPhotos('trainer-1'),
      { wrapper: Wrapper },
    );

    await waitFor(
      () => {
        expect(result.current.isError).toBe(true);
      },
      { timeout: 3000 },
    );

    expect(result.current.error).toEqual(error);
  });
});
