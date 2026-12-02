import * as Crypto from 'expo-crypto';

import { supabase } from '@/lib/supabase';
import {
  CHAT_DEFAULT_PAGE_SIZE,
  CHAT_MAX_PAGE_SIZE,
  CHAT_MESSAGE_MAX_LENGTH,
  type ChatMessage,
  type ConversationPageCursor,
  type GetConversationsInput,
  type GetMessagesInput,
  type InboxConversation,
  type MessagePageCursor,
  type SendMessageInput,
  type TrainerRelationship,
} from '@/types/chat';

type ChatMessageRpcRow = Omit<ChatMessage, 'id'> & {
  id?: string;
  message_id?: string;
};

function mapChatMessage(row: ChatMessageRpcRow): ChatMessage {
  const id = row.id ?? row.message_id;

  if (!id) {
    throw new Error('The message response did not contain a valid ID.');
  }

  return {
    id,
    conversation_id: row.conversation_id,
    sender_id: row.sender_id,
    client_message_id: row.client_message_id,
    body: row.body,
    created_at: row.created_at,
  };
}

function throwIfError(
  error: { message: string } | null,
  fallbackMessage: string,
): void {
  if (error) {
    throw new Error(fallbackMessage);
  }
}

function normalisePageSize(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return CHAT_DEFAULT_PAGE_SIZE;
  }

  return Math.min(
    CHAT_MAX_PAGE_SIZE,
    Math.max(1, Math.floor(limit)),
  );
}

function normaliseMessageBody(body: string): string {
  const normalisedBody = body.trim();

  if (!normalisedBody) {
    throw new Error('Please enter a message.');
  }

  if (normalisedBody.length > CHAT_MESSAGE_MAX_LENGTH) {
    throw new Error(
      `Messages cannot exceed ${CHAT_MESSAGE_MAX_LENGTH} characters.`,
    );
  }

  return normalisedBody;
}

export async function createOrGetConversation(
  otherUserId: string,
): Promise<string> {
  if (!otherUserId.trim()) {
    throw new Error('A valid user is required to start a conversation.');
  }

  const { data, error } = await supabase.rpc(
    'create_or_get_conversation',
    {
      p_other_user_id: otherUserId,
    },
  );

  throwIfError(error, 'Unable to start this conversation. Please try again.');

  if (typeof data !== 'string') {
    throw new Error('Unable to retrieve the conversation.');
  }

  return data;
}

export async function sendConversationMessage(
  input: SendMessageInput,
): Promise<ChatMessage> {
  const body = normaliseMessageBody(input.body);
  const clientMessageId = input.clientMessageId ?? Crypto.randomUUID();

  if (!input.conversationId.trim()) {
    throw new Error('A valid conversation is required.');
  }

  const { data, error } = await supabase.rpc(
    'send_conversation_message',
    {
      p_conversation_id: input.conversationId,
      p_client_message_id: clientMessageId,
      p_body: body,
    },
  );

  throwIfError(error, 'Unable to send your message. Please try again.');

  const messages = data as ChatMessageRpcRow[] | null;
  const row = messages?.[0];
  const message = row ? mapChatMessage(row) : undefined;

  if (!message) {
    throw new Error('The message could not be confirmed.');
  }

  return message;
}

export async function getConversationMessages(
  input: GetMessagesInput,
): Promise<ChatMessage[]> {
  if (!input.conversationId.trim()) {
    throw new Error('A valid conversation is required.');
  }

  const cursor: MessagePageCursor | undefined = input.cursor;

  const { data, error } = await supabase.rpc(
    'get_conversation_messages',
    {
      p_conversation_id: input.conversationId,
      p_before_created_at: cursor?.createdAt ?? null,
      p_before_message_id: cursor?.messageId ?? null,
      p_limit: normalisePageSize(input.limit),
    },
  );

  throwIfError(error, 'Unable to load messages. Please try again.');

  return ((data ?? []) as ChatMessageRpcRow[]).map(mapChatMessage);
}

export async function getConversations(
  input: GetConversationsInput = {},
): Promise<InboxConversation[]> {
  const cursor: ConversationPageCursor | undefined = input.cursor;

  const { data, error } = await supabase.rpc(
    'get_conversations',
    {
      p_before_updated_at: cursor?.updatedAt ?? null,
      p_before_conversation_id: cursor?.conversationId ?? null,
      p_limit: normalisePageSize(input.limit),
    },
  );

  throwIfError(error, 'Unable to load your conversations. Please try again.');

  return (data ?? []) as InboxConversation[];
}

export async function markConversationRead(
  conversationId: string,
  messageId: string,
): Promise<void> {
  if (!conversationId.trim() || !messageId.trim()) {
    throw new Error('A valid conversation and message are required.');
  }

  const { error } = await supabase.rpc('mark_conversation_read', {
    p_conversation_id: conversationId,
    p_message_id: messageId,
  });

  throwIfError(error, 'Unable to update the read receipt. Please try again.');
}

export async function getTrainerRelationships(
  userId: string,
): Promise<TrainerRelationship[]> {
  if (!userId.trim()) {
    throw new Error('A valid user is required to load trainer relationships.');
  }

  const { data, error } = await supabase
    .from('trainer_relationships')
    .select(
      'id, gym_goer_id, trainer_id, status, requested_at, created_at, updated_at, responded_at',
    )
    .or(`gym_goer_id.eq.${userId},trainer_id.eq.${userId}`)
    .order('requested_at', { ascending: false });

  throwIfError(error, 'Unable to load trainer relationships. Please try again.');

  return (data ?? []) as TrainerRelationship[];
}

export async function requestTrainerRelationship(
  trainerId: string,
): Promise<string> {
  if (!trainerId.trim()) {
    throw new Error('A valid trainer is required.');
  }

  const { data, error } = await supabase.rpc(
    'request_trainer_relationship',
    {
      p_trainer_id: trainerId,
    },
  );

  throwIfError(error, 'Unable to send the trainer relationship request.');

  if (typeof data !== 'string') {
    throw new Error('Unable to confirm the relationship request.');
  }

  return data;
}

export async function respondToTrainerRelationship(
  relationshipId: string,
  response: 'accepted' | 'declined',
): Promise<void> {
  if (!relationshipId.trim()) {
    throw new Error('A valid relationship is required.');
  }

  const { error } = await supabase.rpc(
    'respond_to_trainer_relationship',
    {
      p_relationship_id: relationshipId,
      p_response: response,
    },
  );

  throwIfError(error, 'Unable to update the trainer relationship.');
}

export async function endTrainerRelationship(
  relationshipId: string,
): Promise<void> {
  if (!relationshipId.trim()) {
    throw new Error('A valid relationship is required.');
  }

  const { error } = await supabase.rpc('end_trainer_relationship', {
    p_relationship_id: relationshipId,
  });

  throwIfError(error, 'Unable to end the trainer relationship.');
}
