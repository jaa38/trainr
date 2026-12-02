import { useMutation, useQueryClient } from '@tanstack/react-query';

import {
  endTrainerRelationship,
  requestTrainerRelationship,
  respondToTrainerRelationship,
} from '@/services/chat';
import { useAuth } from '@/providers/AuthProvider';

import { conversationKeys } from './useConversations';
import { relationshipKeys } from './useTrainerRelationships';

export function useTrainerRelationshipMutations() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const invalidateRelationshipData = async () => {
    if (!user?.id) return;

    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: conversationKeys.inbox(user.id),
      }),
      queryClient.invalidateQueries({
        queryKey: relationshipKeys.byUser(user.id),
      }),
    ]);
  };

  const requestMutation = useMutation({
    mutationFn: (trainerId: string) =>
      requestTrainerRelationship(trainerId),
    onSuccess: invalidateRelationshipData,
  });

  const respondMutation = useMutation({
    mutationFn: ({
      relationshipId,
      response,
    }: {
      relationshipId: string;
      response: 'accepted' | 'declined';
    }) => respondToTrainerRelationship(relationshipId, response),
    onSuccess: invalidateRelationshipData,
  });

  const endMutation = useMutation({
    mutationFn: (relationshipId: string) =>
      endTrainerRelationship(relationshipId),
    onSuccess: invalidateRelationshipData,
  });

  return {
    requestMutation,
    respondMutation,
    endMutation,
  };
}
