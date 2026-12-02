import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAuth } from '@/providers/AuthProvider';
import { useConversations } from '@/hooks/chat/useConversations';
import { TrainrThemeProvider } from '@/theme/ThemeProvider';
import type { InboxConversation } from '@/types/chat';

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/hooks/chat/useConversations', () => ({
  useConversations: jest.fn(),
}));

import ChatInboxScreen from '../index';

const mockedUseAuth = jest.mocked(useAuth);
const mockedUseConversations = jest.mocked(useConversations);

const conversation: InboxConversation = {
  conversation_id: 'conversation-123',
  other_user_id: 'trainer-123',
  other_first_name: 'Jordan',
  other_last_name: 'Smith',
  other_avatar_url: null,
  last_message_id: 'message-123',
  last_message_body: 'Great work on your latest workout!',
  last_message_sender_id: 'trainer-123',
  last_message_at: '2026-12-01T10:00:00.000Z',
  unread_count: 2,
  conversation_updated_at: '2026-12-01T10:00:00.000Z',
};

const createQueryState = (overrides = {}) => ({
  data: {
    pages: [[conversation]],
    pageParams: [undefined],
  },
  isPending: false,
  isError: false,
  isRefetching: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  refetch: jest.fn(),
  fetchNextPage: jest.fn(),
  ...overrides,
});

let queryState: ReturnType<typeof createQueryState>;

async function renderScreen() {
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      <TrainrThemeProvider>
        <ChatInboxScreen />
      </TrainrThemeProvider>
    </SafeAreaProvider>,
  );
}

describe('Chat inbox screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      user: { id: 'gym-goer-123' },
    } as ReturnType<typeof useAuth>);

    queryState = createQueryState();

    mockedUseConversations.mockReturnValue({
      conversationsQuery: queryState,
    } as unknown as ReturnType<typeof useConversations>);
  });

  it('displays the loading state while conversations are being fetched', async () => {
    queryState = createQueryState({
      data: undefined,
      isPending: true,
    });

    mockedUseConversations.mockReturnValue({
      conversationsQuery: queryState,
    } as unknown as ReturnType<typeof useConversations>);

    const { getByText } = await renderScreen();

    expect(getByText('Loading conversations...')).toBeTruthy();
  });

  it('displays an empty state when there are no conversations', async () => {
    queryState = createQueryState({
      data: {
        pages: [[]],
        pageParams: [undefined],
      },
    });

    mockedUseConversations.mockReturnValue({
      conversationsQuery: queryState,
    } as unknown as ReturnType<typeof useConversations>);

    const { getByText } = await renderScreen();

    expect(getByText('No conversations yet')).toBeTruthy();
    expect(
      getByText(
        'Your conversations with trainers and gym-goers will appear here.',
      ),
    ).toBeTruthy();
  });

  it('displays the participant, latest message and unread count', async () => {
    const { getByText, getByLabelText } = await renderScreen();

    expect(getByText('Jordan Smith')).toBeTruthy();
    expect(
      getByText('Great work on your latest workout!'),
    ).toBeTruthy();
    expect(getByLabelText('2 unread messages')).toBeTruthy();
  });

  it('opens the selected conversation', async () => {
    const { getByLabelText } = await renderScreen();

    fireEvent.press(
      getByLabelText('Open conversation with Jordan Smith'),
    );

    expect(mockPush).toHaveBeenCalledWith(
      '/(tabs)/chat/conversation-123',
    );
  });

  it('displays an error state and retries loading', async () => {
    const refetch = jest.fn();

    queryState = createQueryState({
      data: undefined,
      isError: true,
      refetch,
    });

    mockedUseConversations.mockReturnValue({
      conversationsQuery: queryState,
    } as unknown as ReturnType<typeof useConversations>);

    const { getByText } = await renderScreen();

    expect(getByText('Unable to load conversations')).toBeTruthy();

    fireEvent.press(getByText('Try Again'));

    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
