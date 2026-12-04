import { useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useCallback, useMemo } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  View,
} from 'react-native';

import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Card } from '@/components/Card';
import { EmptyState, ErrorState, Loading } from '@/components/Feedback/States';
import { Screen } from '@/components/Screen';
import { useConversations } from '@/hooks/chat/useConversations';
import { useAuth } from '@/providers/AuthProvider';
import { useTrainrTheme } from '@/theme';
import type { InboxConversation } from '@/types/chat';

function formatConversationTime(value: string | null) {
  if (!value) return '';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const difference = now.getTime() - date.getTime();

  if (difference < 60_000) return 'Just now';

  if (difference < 3_600_000) {
    return `${Math.floor(difference / 60_000)}m`;
  }

  if (difference < 86_400_000) {
    return date.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  if (difference < 7 * 86_400_000) {
    return date.toLocaleDateString('en-GB', {
      weekday: 'short',
    });
  }

  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
}

function getParticipantName(conversation: InboxConversation) {
  const name = [conversation.other_first_name, conversation.other_last_name]
    .filter(Boolean)
    .join(' ')
    .trim();

  return name || 'TRAINR member';
}

function ConversationRow({
  conversation,
  currentUserId,
  onPress,
}: {
  conversation: InboxConversation;
  currentUserId?: string;
  onPress: () => void;
}) {
  const theme = useTrainrTheme();

  const participantName = getParticipantName(conversation);
  const unreadCount = Number(conversation.unread_count) || 0;

  const messagePreview = conversation.last_message_body
    ? conversation.last_message_sender_id === currentUserId
      ? `You: ${conversation.last_message_body}`
      : conversation.last_message_body
    : 'Start a conversation';

  return (
    <Card
      variant="interactive"
      onPress={onPress}
      accessibilityLabel={`Open conversation with ${participantName}`}
      style={{
        padding: theme.spacing.md,
        marginBottom: theme.spacing.md,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.spacing.md,
        }}
      >
        <Avatar
          uri={conversation.other_avatar_url ?? undefined}
          name={participantName}
          size={52}
        />

        <View style={{ flex: 1, minWidth: 0 }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: theme.spacing.sm,
              marginBottom: theme.spacing.xs,
            }}
          >
            <AppText
              variant="bodyMedium"
              weight="600"
              numberOfLines={1}
              style={{ flex: 1 }}
            >
              {participantName}
            </AppText>

            <AppText variant="caption" color={theme.colors.text.secondary}>
              {formatConversationTime(conversation.last_message_at)}
            </AppText>
          </View>

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: theme.spacing.sm,
            }}
          >
            <AppText
              variant="bodySmall"
              color={
                unreadCount > 0 ? theme.colors.text.primary : theme.colors.text.secondary
              }
              weight={unreadCount > 0 ? '600' : '400'}
              numberOfLines={1}
              style={{ flex: 1 }}
            >
              {messagePreview}
            </AppText>

            {unreadCount > 0 ? (
              <View
                accessibilityLabel={`${unreadCount} unread messages`}
                style={{
                  minWidth: 22,
                  height: 22,
                  paddingHorizontal: theme.spacing.xs,
                  borderRadius: theme.radius.pill,
                  backgroundColor: theme.colors.primary,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <AppText variant="caption" color="#FFFFFF" weight="700">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </AppText>
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </Card>
  );
}

export default function ChatInboxScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const theme = useTrainrTheme();
  const { conversationsQuery } = useConversations();

  const { colors, spacing } = theme;

  const conversations = useMemo(
    () => conversationsQuery.data?.pages.flat() ?? [],
    [conversationsQuery.data],
  );

  const openConversation = useCallback(
    (conversationId: string) => {
      router.push(`/(tabs)/chat/${conversationId}` as never);
    },
    [router],
  );

  const renderConversation = useCallback(
    ({ item }: { item: InboxConversation }) => (
      <ConversationRow
        conversation={item}
        currentUserId={user?.id}
        onPress={() => openConversation(item.conversation_id)}
      />
    ),
    [openConversation, user?.id],
  );

  const renderEmptyState = () => {
    if (conversationsQuery.isPending) {
      return <Loading label="Loading conversations..." />;
    }

    if (conversationsQuery.isError) {
      return (
        <ErrorState
          title="Unable to load conversations"
          message="Check your connection and try again."
          onAction={() => void conversationsQuery.refetch()}
        />
      );
    }

    return (
      <EmptyState
        title="No conversations yet"
        message="Your conversations with trainers and gym-goers will appear here."
      />
    );
  };

  return (
    <Screen padded={false}>
      <FlatList
        data={conversations}
        keyExtractor={(item) => item.conversation_id}
        renderItem={renderConversation}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: theme.sizes.screenPadding,
          paddingTop: spacing.lg,
          paddingBottom: spacing.xxxl,
        }}
        ListHeaderComponent={
          <View style={{ marginBottom: spacing.xl }}>
            {/* Header */}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.md,
                marginBottom: spacing.md,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Go back"
                onPress={() => router.back()}
                style={{
                  width: 42,
                  height: 42,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                }}
              >
                <ArrowLeft size={20} color={colors.text.primary} />
              </Pressable>

              <AppText variant="h2" color={colors.text.primary}>
                Chat
              </AppText>
            </View>

            {/* Description */}
            <AppText variant="bodySmall" color={colors.text.secondary}>
              Stay connected with your fitness community.
            </AppText>
          </View>
        }
        ListEmptyComponent={renderEmptyState}
        refreshControl={
          <RefreshControl
            refreshing={conversationsQuery.isRefetching}
            onRefresh={() => void conversationsQuery.refetch()}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        onEndReached={() => {
          if (conversationsQuery.hasNextPage && !conversationsQuery.isFetchingNextPage) {
            void conversationsQuery.fetchNextPage();
          }
        }}
        onEndReachedThreshold={0.4}
        ListFooterComponent={
          conversationsQuery.isFetchingNextPage ? (
            <View style={{ paddingVertical: spacing.lg }}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : null
        }
      />
    </Screen>
  );
}
