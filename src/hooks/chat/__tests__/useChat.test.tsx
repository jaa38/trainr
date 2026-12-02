import React from 'react';
import {
  act,
  cleanup,
  renderHook,
  waitFor,
} from '@testing-library/react-native';
import {
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';

import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import {
  getConversationMessages,
  getConversations,
  markConversationRead,
  sendConversationMessage,
} from '@/services/chat';

import {
  conversationKeys,
  useConversations,
} from '../useConversations';

import {
  conversationMessageKeys,
  useConversationMessages,
  useMarkConversationRead,
  useSendMessage,
} from '../useConversationMessages';

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/services/chat', () => ({
  getConversationMessages: jest.fn(),
  getConversations: jest.fn(),
  markConversationRead: jest.fn(),
  sendConversationMessage: jest.fn(),
}));

jest.mock('@/lib/supabase', () => ({
  supabase: {
    channel: jest.fn(),
    removeChannel: jest.fn(),
  },
}));

const mockedUseAuth = jest.mocked(useAuth);
const mockedGetConversations = jest.mocked(getConversations);
const mockedGetMessages = jest.mocked(getConversationMessages);
const mockedSendMessage = jest.mocked(sendConversationMessage);
const mockedMarkRead = jest.mocked(markConversationRead);
const mockedChannel = jest.mocked(supabase.channel);
const mockedRemoveChannel = jest.mocked(supabase.removeChannel);

const mockInboxConversation = {
  conversation_id: 'conversation-123',
  other_user_id: 'trainer-123',
  other_first_name: 'Alex',
  other_last_name: 'Trainer',
  other_avatar_url: null,
  last_message_id: 'message-123',
  last_message_body: 'Hello',
  last_message_sender_id: 'trainer-123',
  last_message_at: '2026-12-01T10:00:00.000Z',
  unread_count: 1,
  conversation_updated_at: '2026-12-01T10:00:00.000Z',
};

const mockMessage = {
  id: 'message-123',
  conversation_id: 'conversation-123',
  sender_id: 'user-123',
  client_message_id: 'client-message-123',
  body: 'Hello trainer',
  created_at: '2026-12-01T10:00:00.000Z',
};

const queryClients: QueryClient[] = [];

const mockRealtimeChannel = {
  on: jest.fn(),
  subscribe: jest.fn(),
};

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });

  queryClients.push(queryClient);

  function Wrapper({ children }: React.PropsWithChildren) {
    return (
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    );
  }

  return { Wrapper, queryClient };
}

describe('Chat hooks', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      user: { id: 'user-123' },
    } as ReturnType<typeof useAuth>);

    mockRealtimeChannel.on.mockReturnThis();
    mockRealtimeChannel.subscribe.mockReturnThis();

    mockedChannel.mockReturnValue(
      mockRealtimeChannel as never,
    );

    mockedRemoveChannel.mockResolvedValue('ok' as never);
  });

  afterEach(async () => {
    await cleanup();
    queryClients.forEach((client) => client.clear());
    queryClients.length = 0;
  });

  describe('useConversations', () => {
    it('loads the authenticated user inbox', async () => {
      mockedGetConversations.mockResolvedValue([
        mockInboxConversation,
      ]);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useConversations(),
        { wrapper: Wrapper },
      );

      await waitFor(() => {
        expect(result.current.conversationsQuery.data?.pages[0]).toEqual([
          mockInboxConversation,
        ]);
      });

      expect(mockedGetConversations).toHaveBeenCalledWith({
        cursor: undefined,
        limit: 30,
      });
    });

    it('does not fetch when the user is unauthenticated', async () => {
      mockedUseAuth.mockReturnValue({
        user: null,
      } as ReturnType<typeof useAuth>);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useConversations(),
        { wrapper: Wrapper },
      );

      expect(result.current.conversationsQuery.fetchStatus).toBe('idle');
      expect(mockedGetConversations).not.toHaveBeenCalled();
    });

    it('uses a user-specific inbox query key', () => {
      expect(conversationKeys.inbox('user-123')).toEqual([
        'chat-conversations',
        'inbox',
        'user-123',
      ]);
    });

    it('subscribes to new messages and removes the channel on unmount', async () => {
      const { Wrapper } = createWrapper();

      const { unmount } = await renderHook(
        () => useConversations(),
        { wrapper: Wrapper },
      );

      expect(mockedChannel).toHaveBeenCalledWith(
        'chat-inbox:user-123',
      );

      expect(mockRealtimeChannel.on).toHaveBeenCalledWith(
        'postgres_changes',
        expect.objectContaining({
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
        }),
        expect.any(Function),
      );

      await act(async () => {
        unmount();
      });

      expect(mockedRemoveChannel).toHaveBeenCalledWith(
        mockRealtimeChannel,
      );
    });
  });

  describe('useConversationMessages', () => {
    it('loads messages for the selected conversation', async () => {
      mockedGetMessages.mockResolvedValue([mockMessage]);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useConversationMessages('conversation-123'),
        { wrapper: Wrapper },
      );

      await waitFor(() => {
        expect(result.current.messagesQuery.data?.pages[0]).toEqual([
          mockMessage,
        ]);
      });

      expect(mockedGetMessages).toHaveBeenCalledWith({
        conversationId: 'conversation-123',
        cursor: undefined,
        limit: 30,
      });
    });

    it('uses a conversation-specific message query key', () => {
      expect(
        conversationMessageKeys.conversation('conversation-123'),
      ).toEqual([
        'chat-messages',
        'conversation-123',
      ]);
    });

    it('subscribes to messages for the selected conversation', async () => {
      const { Wrapper } = createWrapper();

      const { unmount } = await renderHook(
        () => useConversationMessages('conversation-123'),
        { wrapper: Wrapper },
      );

      expect(mockedChannel).toHaveBeenCalledWith(
        'chat-conversation:conversation-123',
      );

      expect(mockRealtimeChannel.on).toHaveBeenCalledWith(
        'postgres_changes',
        expect.objectContaining({
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: 'conversation_id=eq.conversation-123',
        }),
        expect.any(Function),
      );

      await act(async () => {
        unmount();
      });

      expect(mockedRemoveChannel).toHaveBeenCalledWith(
        mockRealtimeChannel,
      );
    });
  });

  describe('useSendMessage', () => {
    it('sends a message using the selected conversation ID', async () => {
      mockedSendMessage.mockResolvedValue(mockMessage);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useSendMessage('conversation-123'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.mutateAsync({
          body: 'Hello trainer',
          clientMessageId: 'client-message-123',
        });
      });

      expect(mockedSendMessage).toHaveBeenCalledWith({
        conversationId: 'conversation-123',
        body: 'Hello trainer',
        clientMessageId: 'client-message-123',
      });
    });

    it('invalidates message and inbox queries after sending', async () => {
      mockedSendMessage.mockResolvedValue(mockMessage);

      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = jest.spyOn(
        queryClient,
        'invalidateQueries',
      );

      const { result } = await renderHook(
        () => useSendMessage('conversation-123'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.mutateAsync({
          body: 'Hello trainer',
          clientMessageId: 'client-message-123',
        });
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: conversationMessageKeys.conversation(
          'conversation-123',
        ),
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: conversationKeys.inbox('user-123'),
      });
    });
  });

  describe('useMarkConversationRead', () => {
    it('marks the selected message as read', async () => {
      mockedMarkRead.mockResolvedValue(undefined);

      const { Wrapper } = createWrapper();

      const { result } = await renderHook(
        () => useMarkConversationRead('conversation-123'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.mutateAsync('message-123');
      });

      expect(mockedMarkRead).toHaveBeenCalledWith(
        'conversation-123',
        'message-123',
      );
    });

    it('invalidates the inbox after marking a message as read', async () => {
      mockedMarkRead.mockResolvedValue(undefined);

      const { Wrapper, queryClient } = createWrapper();
      const invalidateSpy = jest.spyOn(
        queryClient,
        'invalidateQueries',
      );

      const { result } = await renderHook(
        () => useMarkConversationRead('conversation-123'),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await result.current.mutateAsync('message-123');
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: conversationKeys.inbox('user-123'),
      });
    });
  });
});
