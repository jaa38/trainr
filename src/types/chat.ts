export type ChatParticipantRole = 'gym_goer' | 'trainer';

export type TrainerRelationshipStatus =
  | 'pending'
  | 'active'
  | 'declined'
  | 'ended';

export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  client_message_id: string;
  body: string;
  created_at: string;
}

export interface ChatConversation {
  id: string;
  gym_goer_id: string;
  trainer_id: string;
  created_at: string;
  updated_at: string;
}

export interface ChatParticipant {
  id: string;
  conversation_id: string;
  user_id: string;
  participant_role: ChatParticipantRole;
  last_read_message_id: string | null;
  last_read_at: string | null;
  created_at: string;
}

export interface InboxConversation {
  conversation_id: string;
  other_user_id: string;
  other_first_name: string | null;
  other_last_name: string | null;
  other_avatar_url: string | null;
  last_message_id: string | null;
  last_message_body: string | null;
  last_message_sender_id: string | null;
  last_message_at: string | null;
  unread_count: number;
  conversation_updated_at: string;
}

export interface TrainerRelationship {
  id: string;
  gym_goer_id: string;
  trainer_id: string;
  status: TrainerRelationshipStatus;
  requested_at: string;
  created_at: string;
  updated_at: string;
  responded_at: string | null;
}

export interface MessagePageCursor {
  createdAt: string;
  messageId: string;
}

export interface ConversationPageCursor {
  updatedAt: string;
  conversationId: string;
}

export interface SendMessageInput {
  conversationId: string;
  body: string;
  clientMessageId?: string;
}

export interface GetMessagesInput {
  conversationId: string;
  cursor?: MessagePageCursor;
  limit?: number;
}

export interface GetConversationsInput {
  cursor?: ConversationPageCursor;
  limit?: number;
}

export const CHAT_MESSAGE_MAX_LENGTH = 2000;
export const CHAT_DEFAULT_PAGE_SIZE = 30;
export const CHAT_MAX_PAGE_SIZE = 50;
