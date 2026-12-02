import * as Crypto from 'expo-crypto';

import { supabase } from '@/lib/supabase';
import {
  createOrGetConversation,
  endTrainerRelationship,
  getConversationMessages,
  getConversations,
  getTrainerRelationships,
  markConversationRead,
  requestTrainerRelationship,
  respondToTrainerRelationship,
  sendConversationMessage,
} from '../chat';

jest.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: jest.fn(),
    from: jest.fn(),
  },
}));

jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(),
}));

const mockedRpc = jest.mocked(supabase.rpc);
const mockedFrom = jest.mocked(supabase.from);
const mockedRandomUUID = jest.mocked(Crypto.randomUUID);
const mockTrainerRelationship = {
  id: 'relationship-123',
  gym_goer_id: 'gym-goer-123',
  trainer_id: 'trainer-123',
  status: 'active' as const,
  requested_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
  responded_at: '2026-12-01T10:05:00.000Z',
};

function mockRelationshipQuery(result: {
  data: unknown;
  error: { message: string } | null;
}) {
  const order = jest.fn().mockResolvedValue(result);
  const or = jest.fn().mockReturnValue({ order });
  const select = jest.fn().mockReturnValue({ or });

  mockedFrom.mockReturnValue({ select } as never);

  return { select, or, order };
}


const mockMessage = {
  id: 'message-123',
  conversation_id: 'conversation-123',
  sender_id: 'gym-goer-123',
  client_message_id: 'client-message-123',
  body: 'Hello trainer',
  created_at: '2026-12-01T10:00:00.000Z',
};

const mockRpcMessage = {
  message_id: 'message-123',
  conversation_id: 'conversation-123',
  sender_id: 'gym-goer-123',
  client_message_id: 'client-message-123',
  body: 'Hello trainer',
  created_at: '2026-12-01T10:00:00.000Z',
};

const mockInboxConversation = {
  conversation_id: 'conversation-123',
  other_user_id: 'trainer-123',
  other_first_name: 'Alex',
  other_last_name: 'Trainer',
  other_avatar_url: null,
  last_message_id: mockMessage.id,
  last_message_body: mockMessage.body,
  last_message_sender_id: mockMessage.sender_id,
  last_message_at: mockMessage.created_at,
  unread_count: 1,
  conversation_updated_at: mockMessage.created_at,
};

describe('chat service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedRandomUUID.mockReturnValue('generated-client-message-id');
  });

  describe('createOrGetConversation', () => {
    it('creates or retrieves a conversation through the RPC', async () => {
      mockedRpc.mockResolvedValue({
        data: 'conversation-123',
        error: null,
      } as never);

      await expect(
        createOrGetConversation('trainer-123'),
      ).resolves.toBe('conversation-123');

      expect(mockedRpc).toHaveBeenCalledWith(
        'create_or_get_conversation',
        { p_other_user_id: 'trainer-123' },
      );
    });

    it('rejects an empty user ID without calling the RPC', async () => {
      await expect(createOrGetConversation('  ')).rejects.toThrow(
        'A valid user is required to start a conversation.',
      );

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('reports RPC errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Not eligible' },
      } as never);

      await expect(
        createOrGetConversation('trainer-123'),
      ).rejects.toThrow(
        'Unable to start this conversation. Please try again.',
      );
    });
  });

  describe('sendConversationMessage', () => {
    it('sends a trimmed message using a generated client ID', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockRpcMessage],
        error: null,
      } as never);

      await expect(
        sendConversationMessage({
          conversationId: 'conversation-123',
          body: '  Hello trainer  ',
        }),
      ).resolves.toEqual(mockMessage);

      expect(mockedRandomUUID).toHaveBeenCalledTimes(1);
      expect(mockedRpc).toHaveBeenCalledWith(
        'send_conversation_message',
        {
          p_conversation_id: 'conversation-123',
          p_client_message_id: 'generated-client-message-id',
          p_body: 'Hello trainer',
        },
      );
    });

    it('reuses a supplied client ID for retry-safe sending', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockRpcMessage],
        error: null,
      } as never);

      await sendConversationMessage({
        conversationId: 'conversation-123',
        body: 'Hello trainer',
        clientMessageId: 'retry-client-id',
      });

      expect(mockedRandomUUID).not.toHaveBeenCalled();
      expect(mockedRpc).toHaveBeenCalledWith(
        'send_conversation_message',
        expect.objectContaining({
          p_client_message_id: 'retry-client-id',
        }),
      );
    });

    it('rejects empty messages', async () => {
      await expect(
        sendConversationMessage({
          conversationId: 'conversation-123',
          body: '   ',
        }),
      ).rejects.toThrow('Please enter a message.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('rejects messages exceeding 2,000 characters', async () => {
      await expect(
        sendConversationMessage({
          conversationId: 'conversation-123',
          body: 'a'.repeat(2001),
        }),
      ).rejects.toThrow('Messages cannot exceed 2000 characters.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('rejects an empty conversation ID', async () => {
      await expect(
        sendConversationMessage({
          conversationId: ' ',
          body: 'Hello',
        }),
      ).rejects.toThrow('A valid conversation is required.');

      expect(mockedRpc).not.toHaveBeenCalled();
    });

    it('reports RPC errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Permission denied' },
      } as never);

      await expect(
        sendConversationMessage({
          conversationId: 'conversation-123',
          body: 'Hello',
        }),
      ).rejects.toThrow(
        'Unable to send your message. Please try again.',
      );
    });

    it('rejects an empty RPC response', async () => {
      mockedRpc.mockResolvedValue({
        data: [],
        error: null,
      } as never);

      await expect(
        sendConversationMessage({
          conversationId: 'conversation-123',
          body: 'Hello',
        }),
      ).rejects.toThrow('The message could not be confirmed.');
    });
  });

  describe('getConversationMessages', () => {
    it('loads the first page with the default page size', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockRpcMessage],
        error: null,
      } as never);

      await expect(
        getConversationMessages({
          conversationId: 'conversation-123',
        }),
      ).resolves.toEqual([mockMessage]);

      expect(mockedRpc).toHaveBeenCalledWith(
        'get_conversation_messages',
        {
          p_conversation_id: 'conversation-123',
          p_before_created_at: null,
          p_before_message_id: null,
          p_limit: 30,
        },
      );
    });

    it('passes both pagination cursor values', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockRpcMessage],
        error: null,
      } as never);

      await getConversationMessages({
        conversationId: 'conversation-123',
        cursor: {
          createdAt: '2026-12-01T10:00:00.000Z',
          messageId: 'message-123',
        },
        limit: 20,
      });

      expect(mockedRpc).toHaveBeenCalledWith(
        'get_conversation_messages',
        {
          p_conversation_id: 'conversation-123',
          p_before_created_at: '2026-12-01T10:00:00.000Z',
          p_before_message_id: 'message-123',
          p_limit: 20,
        },
      );
    });

    it('caps the page size at 50', async () => {
      mockedRpc.mockResolvedValue({
        data: [],
        error: null,
      } as never);

      await getConversationMessages({
        conversationId: 'conversation-123',
        limit: 100,
      });

      expect(mockedRpc).toHaveBeenCalledWith(
        'get_conversation_messages',
        expect.objectContaining({ p_limit: 50 }),
      );
    });

    it('enforces a minimum page size of 1', async () => {
      mockedRpc.mockResolvedValue({
        data: [],
        error: null,
      } as never);

      await getConversationMessages({
        conversationId: 'conversation-123',
        limit: 0,
      });

      expect(mockedRpc).toHaveBeenCalledWith(
        'get_conversation_messages',
        expect.objectContaining({ p_limit: 1 }),
      );
    });

    it('returns an empty array when no messages exist', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await expect(
        getConversationMessages({
          conversationId: 'conversation-123',
        }),
      ).resolves.toEqual([]);
    });
  });

  describe('getConversations', () => {
    it('loads the inbox using the default page size', async () => {
      mockedRpc.mockResolvedValue({
        data: [mockInboxConversation],
        error: null,
      } as never);

      await expect(getConversations()).resolves.toEqual([
        mockInboxConversation,
      ]);

      expect(mockedRpc).toHaveBeenCalledWith('get_conversations', {
        p_before_updated_at: null,
        p_before_conversation_id: null,
        p_limit: 30,
      });
    });

    it('passes the inbox pagination cursor', async () => {
      mockedRpc.mockResolvedValue({
        data: [],
        error: null,
      } as never);

      await getConversations({
        cursor: {
          updatedAt: '2026-12-01T10:00:00.000Z',
          conversationId: 'conversation-123',
        },
      });

      expect(mockedRpc).toHaveBeenCalledWith(
        'get_conversations',
        expect.objectContaining({
          p_before_updated_at: '2026-12-01T10:00:00.000Z',
          p_before_conversation_id: 'conversation-123',
        }),
      );
    });

    it('reports inbox errors', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: { message: 'Database unavailable' },
      } as never);

      await expect(getConversations()).rejects.toThrow(
        'Unable to load your conversations. Please try again.',
      );
    });
  });

  describe('markConversationRead', () => {
    it('marks a conversation as read through the RPC', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await expect(
        markConversationRead('conversation-123', 'message-123'),
      ).resolves.toBeUndefined();

      expect(mockedRpc).toHaveBeenCalledWith(
        'mark_conversation_read',
        {
          p_conversation_id: 'conversation-123',
          p_message_id: 'message-123',
        },
      );
    });

    it('rejects missing identifiers', async () => {
      await expect(
        markConversationRead('', 'message-123'),
      ).rejects.toThrow(
        'A valid conversation and message are required.',
      );

      expect(mockedRpc).not.toHaveBeenCalled();
    });
  });

  describe('getTrainerRelationships', () => {
    it('loads relationships for either participant, newest first', async () => {
      const query = mockRelationshipQuery({
        data: [mockTrainerRelationship],
        error: null,
      });

      await expect(
        getTrainerRelationships('gym-goer-123'),
      ).resolves.toEqual([mockTrainerRelationship]);

      expect(mockedFrom).toHaveBeenCalledWith('trainer_relationships');
      expect(query.select).toHaveBeenCalledWith(
        'id, gym_goer_id, trainer_id, status, requested_at, created_at, updated_at, responded_at',
      );
      expect(query.or).toHaveBeenCalledWith(
        'gym_goer_id.eq.gym-goer-123,trainer_id.eq.gym-goer-123',
      );
      expect(query.order).toHaveBeenCalledWith(
        'requested_at',
        { ascending: false },
      );
    });

    it('returns an empty array when no relationships exist', async () => {
      mockRelationshipQuery({ data: null, error: null });

      await expect(
        getTrainerRelationships('gym-goer-123'),
      ).resolves.toEqual([]);
    });

    it('reports relationship retrieval errors', async () => {
      mockRelationshipQuery({
        data: null,
        error: { message: 'Database unavailable' },
      });

      await expect(
        getTrainerRelationships('gym-goer-123'),
      ).rejects.toThrow(
        'Unable to load trainer relationships. Please try again.',
      );
    });

    it('rejects an empty user ID without querying Supabase', async () => {
      await expect(getTrainerRelationships('  ')).rejects.toThrow(
        'A valid user is required to load trainer relationships.',
      );

      expect(mockedFrom).not.toHaveBeenCalled();
    });
  });

  describe('trainer relationships', () => {
    it('requests a trainer relationship', async () => {
      mockedRpc.mockResolvedValue({
        data: 'relationship-123',
        error: null,
      } as never);

      await expect(
        requestTrainerRelationship('trainer-123'),
      ).resolves.toBe('relationship-123');

      expect(mockedRpc).toHaveBeenCalledWith(
        'request_trainer_relationship',
        { p_trainer_id: 'trainer-123' },
      );
    });

    it('accepts a trainer relationship', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await expect(
        respondToTrainerRelationship('relationship-123', 'accepted'),
      ).resolves.toBeUndefined();

      expect(mockedRpc).toHaveBeenCalledWith(
        'respond_to_trainer_relationship',
        {
          p_relationship_id: 'relationship-123',
          p_response: 'accepted',
        },
      );
    });

    it('declines a trainer relationship', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await respondToTrainerRelationship(
        'relationship-123',
        'declined',
      );

      expect(mockedRpc).toHaveBeenCalledWith(
        'respond_to_trainer_relationship',
        {
          p_relationship_id: 'relationship-123',
          p_response: 'declined',
        },
      );
    });

    it('ends a trainer relationship', async () => {
      mockedRpc.mockResolvedValue({
        data: null,
        error: null,
      } as never);

      await expect(
        endTrainerRelationship('relationship-123'),
      ).resolves.toBeUndefined();

      expect(mockedRpc).toHaveBeenCalledWith(
        'end_trainer_relationship',
        { p_relationship_id: 'relationship-123' },
      );
    });

    it('rejects an empty trainer ID', async () => {
      await expect(requestTrainerRelationship(' ')).rejects.toThrow(
        'A valid trainer is required.',
      );

      expect(mockedRpc).not.toHaveBeenCalled();
    });
  });
});
