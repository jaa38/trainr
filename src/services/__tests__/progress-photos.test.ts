import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';

import { supabase } from '@/lib/supabase';
import {
  deleteProgressPhoto,
  getLocalProgressDate,
  getProgressPhotoUrl,
  getProgressPhotos,
  pickAndUploadProgressPhoto,
} from '../progress-photos';

jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
    from: jest.fn(),
    rpc: jest.fn(),
    storage: {
      from: jest.fn(),
    },
  },
}));

jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));

jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(),
}));

const mockedGetUser = jest.mocked(supabase.auth.getUser);
const mockedFrom = jest.mocked(supabase.from);
const mockedRpc = jest.mocked(supabase.rpc);
const mockedStorageFrom = jest.mocked(supabase.storage.from);
const mockedRequestPermission = jest.mocked(
  ImagePicker.requestMediaLibraryPermissionsAsync,
);
const mockedLaunchPicker = jest.mocked(ImagePicker.launchImageLibraryAsync);
const mockedRandomUUID = jest.mocked(Crypto.randomUUID);

const mockUser = {
  id: 'gym-goer-123',
  app_metadata: {},
  user_metadata: {},
  aud: 'authenticated',
  created_at: '2026-01-01T00:00:00.000Z',
};

const mockPhoto = {
  id: 'photo-123',
  user_id: mockUser.id,
  storage_path: `${mockUser.id}/photo-123.jpg`,
  progress_date: '2026-11-29',
  caption: null,
  deleted_at: null,
  created_at: '2026-11-29T10:00:00.000Z',
  updated_at: '2026-11-29T10:00:00.000Z',
};

function mockQuery(response: { data: unknown; error: unknown }) {
  const query: Record<string, any> = {};
  const chain = jest.fn(() => query);

  query.select = jest.fn(() => query);
  query.eq = chain;
  query.is = chain;
  query.order = chain;
  query.insert = jest.fn(() => query);
  query.single = jest.fn(() => Promise.resolve(response));
  query.then = (
    resolve: (value: typeof response) => unknown,
    reject?: (reason: unknown) => unknown,
  ) => Promise.resolve(response).then(resolve, reject);

  mockedFrom.mockReturnValue(query as never);

  return query;
}

function mockStorage(response: {
  upload?: { error: unknown };
  remove?: { error: unknown };
  signedUrl?: { data: { signedUrl: string } | null; error: unknown };
}) {
  const storage = {
    upload: jest.fn().mockResolvedValue(response.upload ?? { error: null }),
    remove: jest.fn().mockResolvedValue(response.remove ?? { error: null }),
    createSignedUrl: jest.fn().mockResolvedValue(
      response.signedUrl ?? {
        data: { signedUrl: 'https://example.test/signed-photo' },
        error: null,
      },
    ),
  };

  mockedStorageFrom.mockReturnValue(storage as never);

  return storage;
}

function mockAuthenticatedUser() {
  mockedGetUser.mockResolvedValue({
    data: { user: mockUser },
    error: null,
  } as never);
}

describe('progress photos', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthenticatedUser();

    mockedRequestPermission.mockResolvedValue({
      granted: true,
      canAskAgain: true,
      status: 'granted',
      expires: 'never',
    } as never);

    mockedRandomUUID.mockReturnValue('photo-123');
  });

  describe('getLocalProgressDate', () => {
    it('returns a local calendar date in YYYY-MM-DD format', () => {
      const date = new Date(2026, 10, 9, 23, 30);

      expect(getLocalProgressDate(date)).toBe('2026-11-09');
    });
  });

  describe('getProgressPhotos', () => {
    it('retrieves only the authenticated user’s active photos', async () => {
      const query = mockQuery({
        data: [mockPhoto],
        error: null,
      });

      await expect(getProgressPhotos()).resolves.toEqual([mockPhoto]);

      expect(mockedFrom).toHaveBeenCalledWith('progress_photos');
      expect(query.eq).toHaveBeenCalledWith('user_id', mockUser.id);
      expect(query.is).toHaveBeenCalledWith('deleted_at', null);
      expect(query.order).toHaveBeenCalledWith('progress_date', {
        ascending: false,
      });
    });

    it('returns an empty array when no photos exist', async () => {
      mockQuery({ data: null, error: null });

      await expect(getProgressPhotos()).resolves.toEqual([]);
    });

    it('rejects unauthenticated users', async () => {
      mockedGetUser.mockResolvedValue({
        data: { user: null },
        error: null,
      } as never);

      await expect(getProgressPhotos()).rejects.toThrow(
        'Please sign in to continue.',
      );

      expect(mockedFrom).not.toHaveBeenCalled();
    });

    it('reports database errors', async () => {
      mockQuery({
        data: null,
        error: { message: 'Permission denied' },
      });

      await expect(getProgressPhotos()).rejects.toThrow(
        'Unable to load your progress photos. Please try again.',
      );
    });
  });

  describe('pickAndUploadProgressPhoto', () => {
    const mockAsset = {
      uri: 'file:///progress-photo.jpg',
      fileName: 'progress-photo.jpg',
      mimeType: 'image/jpeg',
      fileSize: 1024,
    };

    beforeEach(() => {
      mockedLaunchPicker.mockResolvedValue({
        canceled: false,
        assets: [mockAsset],
      } as never);

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(1024)),
      }) as jest.Mock;
    });

    it('creates metadata before uploading the image', async () => {
      const query = mockQuery({
        data: mockPhoto,
        error: null,
      });

      const storage = mockStorage({});
      const insertSpy = jest.spyOn(query, 'insert');
      const uploadSpy = storage.upload;

      const result = await pickAndUploadProgressPhoto({
        progressDate: '2026-11-29',
        caption: '  Week one  ',
      });

      expect(result).toEqual(mockPhoto);
      expect(query.insert).toHaveBeenCalledWith({
        id: 'photo-123',
        user_id: mockUser.id,
        storage_path: `${mockUser.id}/photo-123.jpg`,
        progress_date: '2026-11-29',
        caption: 'Week one',
      });

      expect(insertSpy).toHaveBeenCalledTimes(1);
      expect(uploadSpy).toHaveBeenCalledTimes(1);
      expect(mockedStorageFrom).toHaveBeenCalledWith('progress-photos');
      expect(storage.upload).toHaveBeenCalledWith(
        `${mockUser.id}/photo-123.jpg`,
        expect.any(ArrayBuffer),
        {
          contentType: 'image/jpeg',
          upsert: false,
        },
      );
    });

    it('returns null when the picker is cancelled', async () => {
      mockedLaunchPicker.mockResolvedValue({
        canceled: true,
        assets: [],
      } as never);

      await expect(pickAndUploadProgressPhoto()).resolves.toBeNull();

      expect(mockedFrom).not.toHaveBeenCalled();
    });

    it('rejects a future progress date before opening the picker', async () => {
      await expect(
        pickAndUploadProgressPhoto({ progressDate: '2999-01-01' }),
      ).rejects.toThrow('Progress date cannot be in the future.');

      expect(mockedLaunchPicker).not.toHaveBeenCalled();
    });

    it('rejects an invalid calendar date', async () => {
      await expect(
        pickAndUploadProgressPhoto({ progressDate: '2026-02-30' }),
      ).rejects.toThrow('Please provide a valid progress date.');

      expect(mockedLaunchPicker).not.toHaveBeenCalled();
    });

    it('rejects unsupported image formats', async () => {
      mockedLaunchPicker.mockResolvedValue({
        canceled: false,
        assets: [
          {
            ...mockAsset,
            mimeType: 'image/gif',
            fileName: 'progress-photo.gif',
          },
        ],
      } as never);

      await expect(pickAndUploadProgressPhoto()).rejects.toThrow(
        'Choose a JPEG, PNG or WebP image.',
      );

      expect(mockedFrom).not.toHaveBeenCalled();
    });

    it('rejects files larger than 5 MB before reading them', async () => {
      mockedLaunchPicker.mockResolvedValue({
        canceled: false,
        assets: [
          {
            ...mockAsset,
            fileSize: 5 * 1024 * 1024 + 1,
          },
        ],
      } as never);

      await expect(pickAndUploadProgressPhoto()).rejects.toThrow(
        'Choose an image no larger than 5 MB.',
      );

      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('attempts the deletion workflow when Storage upload fails', async () => {
      mockQuery({ data: mockPhoto, error: null });
      mockStorage({
        upload: { error: { message: 'Upload failed' } },
      });

      mockedRpc
        .mockResolvedValueOnce({
          data: mockPhoto.storage_path,
          error: null,
        } as never)
        .mockResolvedValueOnce({
          data: true,
          error: null,
        } as never);

      await expect(pickAndUploadProgressPhoto()).rejects.toThrow(
        'Unable to upload your progress photo. Please try again.',
      );

      expect(mockedRpc).toHaveBeenNthCalledWith(
        1,
        'request_progress_photo_deletion',
        { p_photo_id: 'photo-123' },
      );

      expect(mockedRpc).toHaveBeenNthCalledWith(
        2,
        'finalize_progress_photo_deletion',
        { p_photo_id: 'photo-123' },
      );
    });

    it('does not create metadata when photo-library permission is denied', async () => {
      mockedRequestPermission.mockResolvedValue({
        granted: false,
        canAskAgain: true,
        status: 'denied',
        expires: 'never',
      } as never);

      await expect(pickAndUploadProgressPhoto()).rejects.toThrow(
        'TRAINR needs photo library permission',
      );

      expect(mockedFrom).not.toHaveBeenCalled();
    });
  });

  describe('getProgressPhotoUrl', () => {
    it('creates a five-minute signed URL', async () => {
      const storage = mockStorage({});

      await expect(
        getProgressPhotoUrl(mockPhoto.storage_path),
      ).resolves.toBe('https://example.test/signed-photo');

      expect(storage.createSignedUrl).toHaveBeenCalledWith(
        mockPhoto.storage_path,
        300,
      );
    });

    it('rejects an empty storage path', async () => {
      await expect(getProgressPhotoUrl('')).rejects.toThrow(
        'A valid progress photo is required.',
      );
    });
  });

  describe('deleteProgressPhoto', () => {
    it('requests deletion, removes the Storage object, then finalises metadata', async () => {
      const storage = mockStorage({});

      mockedRpc
        .mockResolvedValueOnce({
          data: mockPhoto.storage_path,
          error: null,
        } as never)
        .mockResolvedValueOnce({
          data: true,
          error: null,
        } as never);

      await expect(deleteProgressPhoto(mockPhoto.id)).resolves.toBeUndefined();

      expect(mockedRpc).toHaveBeenNthCalledWith(
        1,
        'request_progress_photo_deletion',
        { p_photo_id: mockPhoto.id },
      );

      expect(storage.remove).toHaveBeenCalledWith([mockPhoto.storage_path]);

      expect(mockedRpc).toHaveBeenNthCalledWith(
        2,
        'finalize_progress_photo_deletion',
        { p_photo_id: mockPhoto.id },
      );
    });

    it('does not finalise deletion if Storage removal fails', async () => {
      mockStorage({
        remove: { error: { message: 'Storage unavailable' } },
      });

      mockedRpc.mockResolvedValueOnce({
        data: mockPhoto.storage_path,
        error: null,
      } as never);

      await expect(deleteProgressPhoto(mockPhoto.id)).rejects.toThrow(
        'Your photo is marked for deletion, but its file could not be removed.',
      );

      expect(mockedRpc).toHaveBeenCalledTimes(1);
    });


    it('retries a pending deletion after Storage removal initially fails', async () => {
      const storage = mockStorage({});

      mockedRpc
        .mockResolvedValueOnce({
          data: mockPhoto.storage_path,
          error: null,
        } as never)
        .mockResolvedValueOnce({
          data: mockPhoto.storage_path,
          error: null,
        } as never)
        .mockResolvedValueOnce({
          data: true,
          error: null,
        } as never);

      storage.remove
        .mockResolvedValueOnce({
          error: { message: 'Storage unavailable' },
        })
        .mockResolvedValueOnce({ error: null });

      await expect(deleteProgressPhoto(mockPhoto.id)).rejects.toThrow(
        'Your photo is marked for deletion, but its file could not be removed.',
      );

      expect(mockedRpc).toHaveBeenCalledTimes(1);

      await expect(deleteProgressPhoto(mockPhoto.id)).resolves.toBeUndefined();

      expect(mockedRpc).toHaveBeenNthCalledWith(
        2,
        'request_progress_photo_deletion',
        { p_photo_id: mockPhoto.id },
      );

      expect(storage.remove).toHaveBeenCalledTimes(2);
      expect(storage.remove).toHaveBeenNthCalledWith(
        1,
        [mockPhoto.storage_path],
      );
      expect(storage.remove).toHaveBeenNthCalledWith(
        2,
        [mockPhoto.storage_path],
      );

      expect(mockedRpc).toHaveBeenNthCalledWith(
        3,
        'finalize_progress_photo_deletion',
        { p_photo_id: mockPhoto.id },
      );
    });

    it('surfaces finalisation failure after Storage removal succeeds', async () => {
      const storage = mockStorage({});

      mockedRpc
        .mockResolvedValueOnce({
          data: mockPhoto.storage_path,
          error: null,
        } as never)
        .mockResolvedValueOnce({
          data: null,
          error: { message: 'Database unavailable' },
        } as never);

      await expect(deleteProgressPhoto(mockPhoto.id)).rejects.toThrow(
        'The photo file was removed, but its record could not be finalised.',
      );

      expect(storage.remove).toHaveBeenCalledWith([mockPhoto.storage_path]);

      expect(mockedRpc).toHaveBeenNthCalledWith(
        2,
        'finalize_progress_photo_deletion',
        { p_photo_id: mockPhoto.id },
      );
    });

    it('rejects an empty photo ID', async () => {
      await expect(deleteProgressPhoto('')).rejects.toThrow(
        'A valid progress photo is required.',
      );

      expect(mockedRpc).not.toHaveBeenCalled();
    });
  });
});
