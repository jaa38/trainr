import { useQuery } from '@tanstack/react-query';

import { useAuth } from '@/providers/AuthProvider';
import { getTrainerRelationships } from '@/services/chat';

export const relationshipKeys = {
  all: ['trainer-relationships'] as const,
  byUser: (userId: string) =>
    [...relationshipKeys.all, 'user', userId] as const,
};

export function useTrainerRelationships() {
  const { user } = useAuth();
  const userId = user?.id;

  const relationshipsQuery = useQuery({
    queryKey: relationshipKeys.byUser(userId ?? ''),
    queryFn: () => getTrainerRelationships(userId as string),
    enabled: Boolean(userId),
  });

  return {
    relationshipsQuery,
  };
}
