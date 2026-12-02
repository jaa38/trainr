import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect } from 'react';

import { supabase } from '@/lib/supabase';
import {
  getConversationMessages,
  markConversationRead,
  sendConversationMessage,
} from '@/services/chat';
import { useAuth } from '@/providers/AuthProvider';
import {
  CHAT_DEFAULT_PAGE_SIZE,
  type MessagePageCursor,
  type SendMessageInput,
} from '@/types/chat';
import { conversationKeys } from './useConversations';

export const conversationMessageKeys = {
  all: ['chat-messages'] as const,
  conversation: (conversationId: string) =>
    [...conversationMessageKeys.all, conversationId] as const,
};

export function useConversationMessages(conversationId: string) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const messagesQuery = useInfiniteQuery({
    queryKey: conversationMessageKeys.conversation(conversationId),
    queryFn: ({ pageParam }) =>
      getConversationMessages({
        conversationId,
        cursor: pageParam,
        limit: CHAT_DEFAULT_PAGE_SIZE,
      }),
    initialPageParam: undefined as MessagePageCursor | undefined,
    getNextPageParam: (lastPage) => {
      if (lastPage.length < CHAT_DEFAULT_PAGE_SIZE) {
        return undefined;
      }

      const oldestMessage = lastPage[lastPage.length - 1];

      return {
        createdAt: oldestMessage.created_at,
        messageId: oldestMessage.id,
      };
    },
    enabled: Boolean(user?.id && conversationId),
  });

  useEffect(() => {
    if (!user?.id || !conversationId) return;

    const channel = supabase
      .channel(`chat-conversation:${conversationId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `conversation_id=eq.${conversationId}`,
        },
        () => {
          void queryClient.invalidateQueries({
            queryKey: conversationMessageKeys.conversation(conversationId),
          });

          void queryClient.invalidateQueries({
            queryKey: conversationKeys.inbox(user.id),
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [conversationId, queryClient, user?.id]);

  return {
    messagesQuery,
  };
}

export function useSendMessage(conversationId: string) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (
      input: Omit<SendMessageInput, 'conversationId'>,
    ) =>
      sendConversationMessage({
        ...input,
        conversationId,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: conversationMessageKeys.conversation(conversationId),
        }),
        ...(user?.id
          ? [
              queryClient.invalidateQueries({
                queryKey: conversationKeys.inbox(user.id),
              }),
            ]
          : []),
      ]);
    },
  });
}

export function useMarkConversationRead(conversationId: string) {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (messageId: string) =>
      markConversationRead(conversationId, messageId),
    onSuccess: async () => {
      if (!user?.id) return;

      await queryClient.invalidateQueries({
        queryKey: conversationKeys.inbox(user.id),
      });
    },
  });
}
