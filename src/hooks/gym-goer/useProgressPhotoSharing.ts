import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  getEligibleProgressPhotoTrainers,
  getProgressPhotoShares,
  shareProgressPhoto,
  revokeProgressPhotoShare,
} from '@/services/progress-photo-sharing';

export const progressPhotoSharingKeys = {
  all: ['progress-photo-sharing'] as const,

  trainers: (userId: string) =>
    [...progressPhotoSharingKeys.all, 'eligible-trainers', userId] as const,

  photoShares: (photoId: string) =>
    [...progressPhotoSharingKeys.all, 'photo-shares', photoId] as const,
};

export function useEligibleProgressPhotoTrainers(
  userId: string | undefined,
  isGymGoer: boolean,
) {
  return useQuery({
    queryKey: progressPhotoSharingKeys.trainers(userId ?? ''),
    queryFn: getEligibleProgressPhotoTrainers,
    enabled: Boolean(userId) && isGymGoer,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: true,
    refetchOnReconnect: true,
  });
}

export function useProgressPhotoShares(
  photoId: string | undefined,
) {
  return useQuery({
    queryKey: progressPhotoSharingKeys.photoShares(photoId ?? ''),
    queryFn: () => {
      if (!photoId) {
        throw new Error('A progress photo is required.');
      }

      return getProgressPhotoShares(photoId);
    },
    enabled: Boolean(photoId),
    staleTime: 30 * 1000,
    refetchOnMount: true,
    refetchOnReconnect: true,
  });
}

export function useProgressPhotoShareMutations(photoId: string | undefined) {
  const queryClient = useQueryClient();

  const invalidatePhotoShares = async () => {
    if (!photoId) return;

    await queryClient.invalidateQueries({
      queryKey: progressPhotoSharingKeys.photoShares(photoId),
    });
  };

  const shareMutation = useMutation({
    mutationFn: ({
      trainerId,
      includeCaption = false,
    }: {
      trainerId: string;
      includeCaption?: boolean;
    }) => {
      if (!photoId) {
        throw new Error('A progress photo is required.');
      }

      return shareProgressPhoto(photoId, trainerId, includeCaption);
    },
    onSuccess: invalidatePhotoShares,
  });

  const revokeMutation = useMutation({
    mutationFn: (trainerId: string) => {
      if (!photoId) {
        throw new Error('A progress photo is required.');
      }

      return revokeProgressPhotoShare(photoId, trainerId);
    },
    onSuccess: invalidatePhotoShares,
  });

  return {
    shareMutation,
    revokeMutation,
  };
}
