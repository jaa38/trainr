import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  createAchievementShare,
  getAchievementShares,
  revokeAchievementShare,
} from '@/services/achievement-sharing';

import type { CreateAchievementShareInput } from '@/types/achievement-sharing';

// =========================================================
// QUERY KEYS
// =========================================================

export const achievementSharingKeys = {
  all: ['achievement-sharing'] as const,

  owner: (userId: string) =>
    [...achievementSharingKeys.all, 'owner', userId] as const,
};

// =========================================================
// OWNER: RETRIEVE SHARES
// =========================================================

export function useAchievementShares(userId: string | undefined) {
  return useQuery({
    queryKey: achievementSharingKeys.owner(userId ?? ''),
    queryFn: getAchievementShares,
    enabled: Boolean(userId),
    staleTime: 30 * 1000,
    refetchOnMount: true,
    refetchOnReconnect: true,
  });
}

// =========================================================
// OWNER: SHARE AND REVOKE MUTATIONS
// =========================================================

export function useAchievementShareMutations(
  userId: string | undefined,
) {
  const queryClient = useQueryClient();

  const invalidateAchievementShares = async () => {
    if (!userId) return;

    await queryClient.invalidateQueries({
      queryKey: achievementSharingKeys.owner(userId),
    });
  };

  const shareMutation = useMutation({
    mutationFn: (input: CreateAchievementShareInput) =>
      createAchievementShare(input),
    onSuccess: invalidateAchievementShares,
  });

  const revokeMutation = useMutation({
    mutationFn: (shareId: string) => revokeAchievementShare(shareId),
    onSuccess: invalidateAchievementShares,
  });

  return {
    shareMutation,
    revokeMutation,
  };
}
