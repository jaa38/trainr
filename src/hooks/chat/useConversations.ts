import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { supabase } from '@/lib/supabase';
import { getConversations } from '@/services/chat';
import { useAuth } from '@/providers/AuthProvider';
import {
  CHAT_DEFAULT_PAGE_SIZE,
  type ConversationPageCursor,
} from '@/types/chat';

export const conversationKeys = {
  all: ['chat-conversations'] as const,
  inbox: (userId: string) =>
    [...conversationKeys.all, 'inbox', userId] as const,
};

export function useConversations() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?.id;

  const conversationsQuery = useInfiniteQuery({
    queryKey: conversationKeys.inbox(userId ?? ''),
    queryFn: ({ pageParam }) =>
      getConversations({
        cursor: pageParam,
        limit: CHAT_DEFAULT_PAGE_SIZE,
      }),
    initialPageParam: undefined as ConversationPageCursor | undefined,
    getNextPageParam: (lastPage) => {
      if (lastPage.length < CHAT_DEFAULT_PAGE_SIZE) {
        return undefined;
      }

      const oldestConversation = lastPage[lastPage.length - 1];

      return {
        updatedAt: oldestConversation.conversation_updated_at,
        conversationId: oldestConversation.conversation_id,
      };
    },
    enabled: Boolean(userId),
  });

  useEffect(() => {
    if (!userId) return;

    const channel = supabase
      .channel(`chat-inbox:${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
        },
        () => {
          void queryClient.invalidateQueries({
            queryKey: conversationKeys.inbox(userId),
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [queryClient, userId]);

  return {
    conversationsQuery,
  };
}
