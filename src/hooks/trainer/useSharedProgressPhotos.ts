import { useQuery } from '@tanstack/react-query';

import { getSharedProgressPhotos } from '@/services/progress-photo-sharing';

export const sharedProgressPhotoKeys = {
  all: ['shared-progress-photos'] as const,
  trainer: (trainerId: string) =>
    [...sharedProgressPhotoKeys.all, trainerId] as const,
};

export function useSharedProgressPhotos(trainerId: string | undefined) {
  return useQuery({
    queryKey: sharedProgressPhotoKeys.trainer(trainerId ?? ''),
    queryFn: getSharedProgressPhotos,
    enabled: Boolean(trainerId),
    staleTime: 30_000,
    retry: 1,
    refetchOnMount: true,
    refetchOnReconnect: true,
  });
}
