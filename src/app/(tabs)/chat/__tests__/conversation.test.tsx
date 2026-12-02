import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAuth } from '@/providers/AuthProvider';
import {
  useConversationMessages,
  useMarkConversationRead,
  useSendMessage,
} from '@/hooks/chat/useConversationMessages';
import { TrainrThemeProvider } from '@/theme/ThemeProvider';
import type { ChatMessage, InboxConversation } from '@/types/chat';

const mockBack = jest.fn();
const mockMutate = jest.fn();
const mockMutateAsync = jest.fn();
const mockRandomUUID = jest.fn(() => 'client-message-retry-123');

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({
    conversationId: 'conversation-123',
  }),
  useRouter: () => ({
    back: mockBack,
  }),
}));

jest.mock('expo-crypto', () => ({
  randomUUID: () => mockRandomUUID(),
}));

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/hooks/chat/useConversationMessages', () => ({
  useConversationMessages: jest.fn(),
  useMarkConversationRead: jest.fn(),
  useSendMessage: jest.fn(),
}));

import ConversationScreen from '../[conversationId]';

const mockedUseAuth = jest.mocked(useAuth);
const mockedUseConversationMessages = jest.mocked(useConversationMessages);
const mockedUseMarkConversationRead = jest.mocked(useMarkConversationRead);
const mockedUseSendMessage = jest.mocked(useSendMessage);

const conversation: InboxConversation = {
  conversation_id: 'conversation-123',
  other_user_id: 'trainer-123',
  other_first_name: 'Jordan',
  other_last_name: 'Smith',
  other_avatar_url: null,
  last_message_id: 'message-new',
  last_message_body: 'Your latest workout looks great!',
  last_message_sender_id: 'trainer-123',
  last_message_at: '2026-12-01T10:05:00.000Z',
  unread_count: 1,
  conversation_updated_at: '2026-12-01T10:05:00.000Z',
};

const olderMessage: ChatMessage = {
  id: 'message-old',
  conversation_id: 'conversation-123',
  sender_id: 'gym-goer-123',
  client_message_id: 'client-old',
  body: 'I completed my workout today.',
  created_at: '2026-12-01T10:00:00.000Z',
};

const latestMessage: ChatMessage = {
  id: 'message-new',
  conversation_id: 'conversation-123',
  sender_id: 'trainer-123',
  client_message_id: 'client-new',
  body: 'Your latest workout looks great!',
  created_at: '2026-12-01T10:05:00.000Z',
};

const createMessagesQuery = (overrides = {}) => ({
  data: {
    pages: [[latestMessage, olderMessage]],
    pageParams: [undefined],
  },
  isPending: false,
  isError: false,
  isSuccess: true,
  isFetchingNextPage: false,
  hasNextPage: false,
  isRefetchError: false,
  refetch: jest.fn(),
  fetchNextPage: jest.fn(),
  ...overrides,
});

let messagesQuery: ReturnType<typeof createMessagesQuery>;
let queryClient: QueryClient;

async function renderScreen() {
  return render(
    <QueryClientProvider client={queryClient}>
      <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      <TrainrThemeProvider>
        <ConversationScreen />
      </TrainrThemeProvider>
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
}

describe('Conversation screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });

    queryClient.setQueryData(
      ['chat-conversations', 'inbox', 'gym-goer-123'],
      {
        pages: [[conversation]],
        pageParams: [undefined],
      },
    );

    mockedUseAuth.mockReturnValue({
      user: { id: 'gym-goer-123' },
    } as ReturnType<typeof useAuth>);

    messagesQuery = createMessagesQuery();

    mockedUseConversationMessages.mockReturnValue({
      messagesQuery,
    } as unknown as ReturnType<typeof useConversationMessages>);

    mockedUseSendMessage.mockReturnValue({
      mutateAsync: mockMutateAsync,
      isPending: false,
    } as unknown as ReturnType<typeof useSendMessage>);

    mockedUseMarkConversationRead.mockReturnValue({
      mutate: mockMutate,
    } as unknown as ReturnType<typeof useMarkConversationRead>);

    mockMutateAsync.mockResolvedValue(latestMessage);
  });

  it('displays a loading state while messages are fetched', async () => {
    messagesQuery = createMessagesQuery({
      data: undefined,
      isPending: true,
      isSuccess: false,
    });

    mockedUseConversationMessages.mockReturnValue({
      messagesQuery,
    } as unknown as ReturnType<typeof useConversationMessages>);

    const { getByText } = await renderScreen();

    expect(getByText('Loading messages...')).toBeTruthy();
  });

  it('displays an error state and retries message loading', async () => {
    const refetch = jest.fn();

    messagesQuery = createMessagesQuery({
      data: undefined,
      isPending: false,
      isError: true,
      isSuccess: false,
      refetch,
    });

    mockedUseConversationMessages.mockReturnValue({
      messagesQuery,
    } as unknown as ReturnType<typeof useConversationMessages>);

    const { getByText } = await renderScreen();

    expect(getByText('Unable to load messages')).toBeTruthy();

    await fireEvent.press(getByText('Try Again'));

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('displays the participant and conversation messages', async () => {
    const { getByText } = await renderScreen();

    expect(getByText('Jordan Smith')).toBeTruthy();
    expect(getByText('I completed my workout today.')).toBeTruthy();
    expect(getByText('Your latest workout looks great!')).toBeTruthy();
  });

  it('marks the latest message as read', async () => {
    await renderScreen();

    await waitFor(() => {
      expect(mockMutate).toHaveBeenCalledWith('message-new');
    });
  });

  it('sends a trimmed message with a client-generated ID', async () => {
    const { getByLabelText } = await renderScreen();

    await fireEvent.changeText(
      getByLabelText('Message'),
      '  Great, thank you!  ',
    );

    await fireEvent.press(getByLabelText('Send message'));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({
        body: 'Great, thank you!',
        clientMessageId: 'client-message-retry-123',
      });
    });
  });

  it('reuses the same client message ID when retrying a failed send', async () => {
    mockMutateAsync
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockResolvedValueOnce(latestMessage);

    const { getByLabelText, getByText } = await renderScreen();

    await fireEvent.changeText(
      getByLabelText('Message'),
      'Please check this update.',
    );

    await fireEvent.press(getByLabelText('Send message'));

    await waitFor(() => {
      expect(
        getByText(
          'Your message could not be sent. Check your connection and try again.',
        ),
      ).toBeTruthy();
    });

    await fireEvent.press(getByLabelText('Send message'));

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledTimes(2);
    });

    expect(mockMutateAsync).toHaveBeenNthCalledWith(1, {
      body: 'Please check this update.',
      clientMessageId: 'client-message-retry-123',
    });

    expect(mockMutateAsync).toHaveBeenNthCalledWith(2, {
      body: 'Please check this update.',
      clientMessageId: 'client-message-retry-123',
    });
  });

  it('navigates back when the back control is pressed', async () => {
    const { getByLabelText } = await renderScreen();

    await fireEvent.press(getByLabelText('Go back'));

    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});
