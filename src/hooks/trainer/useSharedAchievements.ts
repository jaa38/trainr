import { useQuery } from '@tanstack/react-query';

import { getSharedAchievements } from '@/services/achievement-sharing';

// =========================================================
// QUERY KEYS
// =========================================================

export const sharedAchievementKeys = {
  all: ['shared-achievements'] as const,

  trainer: (trainerId: string) =>
    [...sharedAchievementKeys.all, trainerId] as const,
};

// =========================================================
// TRAINER: RETRIEVE SHARED ACHIEVEMENTS
// =========================================================

export function useSharedAchievements(trainerId: string | undefined) {
  return useQuery({
    queryKey: sharedAchievementKeys.trainer(trainerId ?? ''),
    queryFn: getSharedAchievements,
    enabled: Boolean(trainerId),
    staleTime: 30_000,
    retry: 1,
    refetchOnMount: true,
    refetchOnReconnect: true,
  });
}
