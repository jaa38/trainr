import { supabase } from '@/lib/supabase';
import { getProfileImageUrl } from '@/services/profile-images';
import { getProgressPhotoUrl } from '@/services/progress-photos';

import {
  getEligibleProgressPhotoTrainers,
  getProgressPhotoShares,
  getSharedProgressPhotos,
  revokeProgressPhotoShare,
  shareProgressPhoto,
} from '../progress-photo-sharing';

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

jest.mock('@/services/progress-photos', () => ({
  getProgressPhotoUrl: jest.fn(),
}));

const mockedGetUser = jest.mocked(supabase.auth.getUser);
const mockedFrom = jest.mocked(supabase.from);
const mockedRpc = jest.mocked(supabase.rpc);
const mockedGetProfileImageUrl = jest.mocked(getProfileImageUrl);
const mockedGetProgressPhotoUrl = jest.mocked(getProgressPhotoUrl);

const mockUser = {
  id: 'gym-goer-123',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-01-01T00:00:00.000Z',
};

const mockTrainer = {
  trainer_id: 'trainer-123',
  first_name: 'Alex',
  last_name: 'Morgan',
  avatar_url: 'trainer-123/avatar.jpg',
};

const mockShare = {
  id: 'share-123',
  photo_id: 'photo-123',
  owner_id: mockUser.id,
  trainer_id: 'trainer-123',
  include_caption: false,
  created_at: '2026-11-30T10:00:00.000Z',
  revoked_at: null,
};

const mockSharedPhoto = {
  photo_id: 'photo-123',
  owner_id: mockUser.id,
  storage_path: `${mockUser.id}/photo-123.jpg`,
  progress_date: '2026-11-29',
  caption: null,
  shared_at: '2026-11-30T10:00:00.000Z',
  client_first_name: 'Jordan',
  client_last_name: 'Smith',
  client_avatar_url: 'gym-goer-123/avatar.jpg',
};

function mockQuery(response: { data: unknown; error: unknown }) {
  const query: Record<string, any> = {};

  query.select = jest.fn(() => query);
  query.eq = jest.fn(() => query);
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

describe('progress photo sharing service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthenticatedUser();

    mockedGetProfileImageUrl.mockResolvedValue(
      'https://example.test/trainer-avatar',
    );

    mockedGetProgressPhotoUrl.mockResolvedValue(
      'https://example.test/shared-progress-photo',
    );
  });

  describe('getEligibleProgressPhotoTrainers', () => {
    it('retrieves eligible trainers and resolves their avatar URLs', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockTrainer],
        error: null,
      } as never);

      const result = await getEligibleProgressPhotoTrainers();

      expect(mockedRpc).toHaveBeenCalledWith(
        'list_eligible_progress_photo_trainers',
      );

      expect(mockedGetProfileImageUrl).toHaveBeenCalledWith(
        mockTrainer.avatar_url,
      );

      expect(result).toEqual([
        {
          ...mockTrainer,
          avatarUrl: 'https://example.test/trainer-avatar',
        },
      ]);
    });

    it('returns trainers without avatars when avatar resolution fails', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockTrainer],
        error: null,
      } as never);

      mockedGetProfileImageUrl.mockRejectedValue(
        new Error('Avatar unavailable'),
      );

      const result = await getEligibleProgressPhotoTrainers();

      expect(result[0].avatarUrl).toBeNull();
    });

    it('returns an empty array when no eligible trainers exist', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await expect(
        getEligibleProgressPhotoTrainers(),
      ).resolves.toEqual([]);
    });

    it('rejects unauthenticated users', async () => {
      mockedGetUser.mockResolvedValue({
        data: { user: null },
        error: null,
      } as never);

      await expect(
        getEligibleProgressPhotoTrainers(),
      ).rejects.toThrow('Please sign in to continue.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('reports eligible-trainer RPC errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Permission denied' },
      } as never);

      await expect(
        getEligibleProgressPhotoTrainers(),
      ).rejects.toThrow(
        'Unable to load eligible trainers. Please try again.',
      );
    });
  });

  describe('getProgressPhotoShares', () => {
    it('retrieves sharing records for the requested photo', async () => {
      const query = mockQuery({
        data: [mockShare],
        error: null,
      });

      const result = await getProgressPhotoShares('photo-123');

      expect(mockedFrom).toHaveBeenCalledWith('progress_photo_shares');
      expect(query.eq).toHaveBeenCalledWith('photo_id', 'photo-123');
      expect(query.order).toHaveBeenCalledWith('created_at', {
        ascending: false,
      });
      expect(result).toEqual([mockShare]);
    });

    it('rejects an empty photo ID', async () => {
      await expect(
        getProgressPhotoShares(''),
      ).rejects.toThrow('A valid progress photo is required.');

      expect(mockedFrom).not.toHaveBeenCalled();
    });

    it('reports sharing-record query errors', async () => {
      mockQuery({
        data: null,
        error: { message: 'Permission denied' },
      });

      await expect(
        getProgressPhotoShares('photo-123'),
      ).rejects.toThrow(
        'Unable to load photo sharing settings. Please try again.',
      );
    });
  });

  describe('shareProgressPhoto', () => {
    it('creates a share with caption access disabled by default', async () => {
      mockedRpc.mockResolvedValue({
        data: 'share-123',
        error: null,
      } as never);

      const result = await shareProgressPhoto(
        'photo-123',
        'trainer-123',
      );

      expect(mockedRpc).toHaveBeenCalledWith(
        'create_progress_photo_share',
        {
          p_photo_id: 'photo-123',
          p_trainer_id: 'trainer-123',
          p_include_caption: false,
        },
      );

      expect(result).toBe('share-123');
    });

    it('allows explicit caption-sharing consent', async () => {
      mockedRpc.mockResolvedValue({
        data: 'share-123',
        error: null,
      } as never);

      await shareProgressPhoto(
        'photo-123',
        'trainer-123',
        true,
      );

      expect(mockedRpc).toHaveBeenCalledWith(
        'create_progress_photo_share',
        expect.objectContaining({
          p_include_caption: true,
        }),
      );
    });

    it('rejects missing photo or trainer IDs', async () => {
      await expect(
        shareProgressPhoto('', 'trainer-123'),
      ).rejects.toThrow('A valid photo and trainer are required.');

      await expect(
        shareProgressPhoto('photo-123', ''),
      ).rejects.toThrow('A valid photo and trainer are required.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('rejects invalid caption-sharing preferences', async () => {
      await expect(
        shareProgressPhoto(
          'photo-123',
          'trainer-123',
          'yes' as unknown as boolean,
        ),
      ).rejects.toThrow('Invalid caption-sharing preference.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('reports share creation errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Trainer unavailable' },
      } as never);

      await expect(
        shareProgressPhoto('photo-123', 'trainer-123'),
      ).rejects.toThrow(
        'Unable to share this photo. Check that the trainer is still eligible and try again.',
      );
    });
  });

  describe('revokeProgressPhotoShare', () => {
    it('revokes an existing trainer share', async () => {
      mockedRpc.mockResolvedValue({
        data: true,
        error: null,
      } as never);

      await expect(
        revokeProgressPhotoShare('photo-123', 'trainer-123'),
      ).resolves.toBe(true);

      expect(mockedRpc).toHaveBeenCalledWith(
        'revoke_progress_photo_share',
        {
          p_photo_id: 'photo-123',
          p_trainer_id: 'trainer-123',
        },
      );
    });

    it('returns false when no sharing record was revoked', async () => {
      mockedRpc.mockResolvedValue({
        data: false,
        error: null,
      } as never);

      await expect(
        revokeProgressPhotoShare('photo-123', 'trainer-123'),
      ).resolves.toBe(false);
    });

    it('reports revocation errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Permission denied' },
      } as never);

      await expect(
        revokeProgressPhotoShare('photo-123', 'trainer-123'),
      ).rejects.toThrow(
        'Unable to revoke photo sharing. Please try again.',
      );
    });
  });

  describe('getSharedProgressPhotos', () => {
    it('retrieves trainer-shared photos and generates signed URLs', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockSharedPhoto],
        error: null,
      } as never);

      const result = await getSharedProgressPhotos();

      expect(mockedRpc).toHaveBeenCalledWith(
        'get_shared_progress_photos',
      );

      expect(mockedGetProgressPhotoUrl).toHaveBeenCalledWith(
        mockSharedPhoto.storage_path,
      );

      expect(mockedGetProfileImageUrl).toHaveBeenCalledWith(
        mockSharedPhoto.client_avatar_url,
      );

      expect(result).toEqual([
        {
          ...mockSharedPhoto,
          clientAvatarUrl: 'https://example.test/trainer-avatar',
          signedUrl: 'https://example.test/shared-progress-photo',
          imageError: false,
        },
      ]);
    });

    it('keeps shared photo metadata when signed URL generation fails', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockSharedPhoto],
        error: null,
      } as never);

      mockedGetProgressPhotoUrl.mockRejectedValue(
        new Error('Signed URL unavailable'),
      );

      const result = await getSharedProgressPhotos();

      expect(result).toEqual([
        {
          ...mockSharedPhoto,
          clientAvatarUrl: 'https://example.test/trainer-avatar',
          signedUrl: null,
          imageError: true,
        },
      ]);
    });

    it('keeps the shared photo available when client avatar resolution fails', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockSharedPhoto],
        error: null,
      } as never);

      mockedGetProfileImageUrl.mockRejectedValue(
        new Error('Client avatar unavailable'),
      );

      const result = await getSharedProgressPhotos();

      expect(result).toEqual([
        {
          ...mockSharedPhoto,
          clientAvatarUrl: null,
          signedUrl: 'https://example.test/shared-progress-photo',
          imageError: false,
        },
      ]);
    });

    it('returns an empty array when no photos are shared', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await expect(
        getSharedProgressPhotos(),
      ).resolves.toEqual([]);
    });

    it('reports trainer shared-photo RPC errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Permission denied' },
      } as never);

      await expect(
        getSharedProgressPhotos(),
      ).rejects.toThrow(
        'Unable to load shared progress photos. Please try again.',
      );
    });
  });
});
