import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, Send } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native';

import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Button';
import { EmptyState, ErrorState, Loading } from '@/components/Feedback/States';
import { Input } from '@/components/Input';
import { Screen } from '@/components/Screen';
import {
  useConversationMessages,
  useMarkConversationRead,
  useSendMessage,
} from '@/hooks/chat/useConversationMessages';
import { conversationKeys } from '@/hooks/chat/useConversations';
import { useAuth } from '@/providers/AuthProvider';
import { useTrainrTheme } from '@/theme';
import { CHAT_MESSAGE_MAX_LENGTH, type ChatMessage } from '@/types/chat';

function formatMessageTime(value: string) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return '';

  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getParticipantName(
  firstName: string | null | undefined,
  lastName: string | null | undefined,
) {
  return [firstName, lastName].filter(Boolean).join(' ').trim() || 'TRAINR member';
}

function MessageBubble({
  message,
  isOwnMessage,
}: {
  message: ChatMessage;
  isOwnMessage: boolean;
}) {
  const theme = useTrainrTheme();

  return (
    <View
      style={{
        alignSelf: isOwnMessage ? 'flex-end' : 'flex-start',
        maxWidth: '82%',
        marginBottom: theme.spacing.sm,
      }}
    >
      <View
        style={{
          paddingHorizontal: theme.spacing.md,
          paddingVertical: theme.spacing.sm,
          borderRadius: theme.radius.lg,
          borderBottomRightRadius: isOwnMessage ? theme.spacing.xs : theme.radius.lg,
          borderBottomLeftRadius: isOwnMessage ? theme.radius.lg : theme.spacing.xs,
          backgroundColor: isOwnMessage
            ? theme.colors.primary
            : theme.colors.surface.default,
          borderWidth: isOwnMessage ? 0 : 1,
          borderColor: theme.colors.border.default,
        }}
      >
        <AppText
          variant="body"
          color={isOwnMessage ? '#FFFFFF' : theme.colors.text.primary}
        >
          {message.body}
        </AppText>
      </View>

      <AppText
        variant="caption"
        color={theme.colors.text.secondary}
        align={isOwnMessage ? 'right' : 'left'}
        style={{
          marginTop: theme.spacing.xs,
          paddingHorizontal: theme.spacing.xs,
        }}
      >
        {formatMessageTime(message.created_at)}
      </AppText>
    </View>
  );
}

export default function ConversationScreen() {
  const { conversationId } = useLocalSearchParams<{
    conversationId: string;
  }>();

  const router = useRouter();
  const theme = useTrainrTheme();
  const { user } = useAuth();

  const id = typeof conversationId === 'string' ? conversationId : '';

  const queryClient = useQueryClient();

  const { messagesQuery } = useConversationMessages(id);

  const inboxQueryKey = conversationKeys.inbox(user?.id ?? '');

  const conversationsData = queryClient.getQueryData<{
    pages: {
      conversation_id: string;
      other_first_name: string | null;
      other_last_name: string | null;
      other_avatar_url: string | null;
    }[][];
  }>(inboxQueryKey);
  const sendMessage = useSendMessage(id);
  const markRead = useMarkConversationRead(id);

  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);

  const pendingMessageRef = useRef<{
    body: string;
    clientMessageId: string;
  } | null>(null);

  const lastMarkedMessageRef = useRef<string | null>(null);
  const listRef = useRef<FlatList<ChatMessage>>(null);

  const messages = useMemo(
    () => messagesQuery.data?.pages.flat() ?? [],
    [messagesQuery.data],
  );

  const latestMessage = messages[0];

  const conversation = useMemo(
    () => conversationsData?.pages.flat().find((item) => item.conversation_id === id),
    [conversationsData, id],
  );

  const participantName = getParticipantName(
    conversation?.other_first_name,
    conversation?.other_last_name,
  );

  useEffect(() => {
    if (
      !messagesQuery.isSuccess ||
      !latestMessage ||
      !user?.id ||
      lastMarkedMessageRef.current === latestMessage.id
    ) {
      return;
    }

    lastMarkedMessageRef.current = latestMessage.id;
    markRead.mutate(latestMessage.id);
  }, [latestMessage, markRead.mutate, messagesQuery.isSuccess, user?.id]);

  const handleDraftChange = useCallback((value: string) => {
    setDraft(value);
    setSendError(null);

    if (pendingMessageRef.current?.body !== value.trim()) {
      pendingMessageRef.current = null;
    }
  }, []);

  const handleSend = useCallback(async () => {
    const body = draft.trim();

    if (!body || sendMessage.isPending) return;

    const pendingMessage =
      pendingMessageRef.current?.body === body
        ? pendingMessageRef.current
        : {
            body,
            clientMessageId: Crypto.randomUUID(),
          };

    pendingMessageRef.current = pendingMessage;
    setSendError(null);

    try {
      await sendMessage.mutateAsync({
        body,
        clientMessageId: pendingMessage.clientMessageId,
      });

      pendingMessageRef.current = null;
      setDraft('');
    } catch {
      setSendError(
        'Your message could not be sent. Check your connection and try again.',
      );
    }
  }, [draft, sendMessage]);

  const renderMessage = useCallback(
    ({ item }: { item: ChatMessage }) => (
      <MessageBubble message={item} isOwnMessage={item.sender_id === user?.id} />
    ),
    [user?.id],
  );

  if (!id) {
    return (
      <Screen>
        <ErrorState
          title="Conversation unavailable"
          message="No valid conversation was selected."
          actionLabel="Go back"
          onAction={() => router.back()}
        />
      </Screen>
    );
  }

  if (messagesQuery.isPending) {
    return (
      <Screen>
        <Loading label="Loading messages..." />
      </Screen>
    );
  }

  if (messagesQuery.isError && !messagesQuery.data) {
    return (
      <Screen>
        <ErrorState
          title="Unable to load messages"
          message="Check your connection and try again."
          actionLabel="Try Again"
          onAction={() => void messagesQuery.refetch()}
        />
      </Screen>
    );
  }

  return (
    <Screen padded={false} keyboardAvoiding>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: theme.sizes.screenPadding,
          paddingVertical: theme.spacing.md,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border.default,
          gap: theme.spacing.md,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={() => router.back()}
          hitSlop={10}
          style={{
            width: 40,
            height: 40,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ArrowLeft size={22} color={theme.colors.text.primary} />
        </Pressable>

        <Avatar
          uri={conversation?.other_avatar_url ?? undefined}
          name={participantName}
          size={42}
        />

        <View style={{ flex: 1 }}>
          <AppText variant="bodyMedium" weight="600">
            {participantName}
          </AppText>

          <AppText variant="caption" color={theme.colors.text.secondary}>
            TRAINR member
          </AppText>
        </View>
      </View>

      <FlatList
        ref={listRef}
        inverted
        data={messages}
        keyExtractor={(item) => item.id}
        renderItem={renderMessage}
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: theme.sizes.screenPadding,
          paddingVertical: theme.spacing.lg,
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onEndReached={() => {
          if (messagesQuery.hasNextPage && !messagesQuery.isFetchingNextPage) {
            void messagesQuery.fetchNextPage();
          }
        }}
        onEndReachedThreshold={0.35}
        ListHeaderComponent={
          messagesQuery.isFetchingNextPage ? (
            <View style={{ paddingVertical: theme.spacing.md }}>
              <ActivityIndicator color={theme.colors.primary} />
            </View>
          ) : null
        }
        ListEmptyComponent={
          <View
            style={{
              flex: 1,
              justifyContent: 'center',
              transform: [{ scaleY: -1 }],
            }}
          >
            <EmptyState
              title="Start a conversation"
              message={`Send ${participantName} a message to get started.`}
            />
          </View>
        }
        ListFooterComponent={
          messagesQuery.isRefetchError ? (
            <AppText variant="caption" color={theme.colors.text.error} align="center">
              Unable to refresh messages.
            </AppText>
          ) : null
        }
      />

      <View
        style={{
          paddingHorizontal: theme.sizes.screenPadding,
          paddingTop: theme.spacing.sm,
          paddingBottom: theme.spacing.md,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border.default,
          backgroundColor: theme.colors.background.primary,
        }}
      >
        {sendError ? (
          <AppText
            variant="caption"
            color={theme.colors.text.error}
            style={{ marginBottom: theme.spacing.xs }}
            accessibilityLiveRegion="polite"
          >
            {sendError}
          </AppText>
        ) : null}

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-end',
            gap: theme.spacing.sm,
          }}
        >
          <View style={{ flex: 1 }}>
            <Input
              accessibilityLabel="Message"
              placeholder="Write a message..."
              value={draft}
              onChangeText={handleDraftChange}
              multiline
              maxLength={CHAT_MESSAGE_MAX_LENGTH}
              editable={!sendMessage.isPending}
              returnKeyType="send"
              blurOnSubmit={false}
              onSubmitEditing={() => void handleSend()}
              style={{
                maxHeight: 110,
                textAlignVertical: 'center',
              }}
            />
          </View>

          <Button
            size="medium"
            onPress={() => void handleSend()}
            disabled={!draft.trim() || sendMessage.isPending}
            loading={sendMessage.isPending}
            accessibilityLabel="Send message"
            style={{
              minWidth: 48,
              paddingHorizontal: theme.spacing.md,
            }}
          >
            <Send size={18} color="#FFFFFF" />
          </Button>
        </View>

        <AppText
          variant="caption"
          color={theme.colors.text.secondary}
          align="right"
          style={{ marginTop: theme.spacing.xs }}
        >
          {draft.length}/{CHAT_MESSAGE_MAX_LENGTH}
        </AppText>
      </View>
    </Screen>
  );
}
