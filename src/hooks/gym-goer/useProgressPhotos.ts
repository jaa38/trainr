import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  deleteProgressPhoto,
  getProgressPhotoUrl,
  getProgressPhotos,
  pickAndUploadProgressPhoto,
} from '@/services/progress-photos';
import type {
  CreateProgressPhotoInput,
  ProgressPhoto,
} from '@/types/progress-photos';

export type ProgressPhotoWithUrl = ProgressPhoto & {
  signedUrl: string | null;
  imageError: boolean;
};

export const progressPhotoKeys = {
  all: ['progress-photos'] as const,
  gallery: (userId: string) => [...progressPhotoKeys.all, 'gallery', userId] as const,
};

async function getPhotosWithSignedUrls(): Promise<ProgressPhotoWithUrl[]> {
  const photos = await getProgressPhotos();

  return Promise.all(
    photos.map(async (photo): Promise<ProgressPhotoWithUrl> => {
      try {
        const signedUrl = await getProgressPhotoUrl(photo.storage_path);

        return {
          ...photo,
          signedUrl,
          imageError: false,
        };
      } catch {
        return {
          ...photo,
          signedUrl: null,
          imageError: true,
        };
      }
    }),
  );
}

export function useProgressPhotos(userId: string | undefined) {
  const queryClient = useQueryClient();

  const galleryQuery = useQuery({
    queryKey: progressPhotoKeys.gallery(userId ?? ''),
    queryFn: getPhotosWithSignedUrls,
    enabled: Boolean(userId),
    staleTime: 4 * 60 * 1000,
    refetchInterval: 4 * 60 * 1000,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
  });

  const uploadMutation = useMutation({
    mutationFn: (input: CreateProgressPhotoInput = {}) =>
      pickAndUploadProgressPhoto(input),
    onSuccess: async (photo) => {
      if (!photo || !userId) return;

      await queryClient.invalidateQueries({
        queryKey: progressPhotoKeys.gallery(userId),
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (photoId: string) => deleteProgressPhoto(photoId),
    onSuccess: async () => {
      if (!userId) return;

      await queryClient.invalidateQueries({
        queryKey: progressPhotoKeys.gallery(userId),
      });
    },
  });

  return {
    galleryQuery,
    uploadMutation,
    deleteMutation,
  };
}
