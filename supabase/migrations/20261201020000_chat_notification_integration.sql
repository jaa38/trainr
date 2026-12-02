BEGIN;

-- =========================================================
-- 1. CHAT NOTIFICATION PREFERENCE
-- =========================================================

ALTER TABLE public.notification_preferences
  ADD COLUMN IF NOT EXISTS chat_messages BOOLEAN NOT NULL DEFAULT true;

-- Preserve existing column-level access while adding chat_messages.
REVOKE ALL ON TABLE public.notification_preferences
  FROM PUBLIC, anon, authenticated;

GRANT SELECT
  ON TABLE public.notification_preferences
  TO authenticated;

GRANT INSERT (
  user_id,
  booking_updates,
  session_reminders,
  workout_updates,
  feedback_updates,
  post_session_followups,
  chat_messages
)
ON TABLE public.notification_preferences
TO authenticated;

GRANT UPDATE (
  booking_updates,
  session_reminders,
  workout_updates,
  feedback_updates,
  post_session_followups,
  chat_messages
)
ON TABLE public.notification_preferences
TO authenticated;


-- =========================================================
-- 2. EXTEND NOTIFICATION OUTBOX EVENT TYPES
-- =========================================================

ALTER TABLE public.notification_outbox
  DROP CONSTRAINT notification_outbox_event_type_check;

ALTER TABLE public.notification_outbox
  ADD CONSTRAINT notification_outbox_event_type_check
  CHECK (
    event_type = ANY (
      ARRAY[
        'booking_requested',
        'booking_confirmed',
        'booking_declined',
        'booking_cancelled',
        'booking_reschedule_requested',
        'session_reminder',
        'session_completed',
        'workout_assigned',
        'trainer_feedback_created',
        'post_session_followup',
        'payment_succeeded',
        'payment_failed',
        'refund_initiated',
        'refund_approved',
        'refund_awaiting_integration',
        'refund_processing',
        'refund_completed',
        'refund_failed',
        'refund_rejected',
        'refund_reversed',
        'new_chat_message'
      ]::text[]
    )
  );

COMMENT ON CONSTRAINT notification_outbox_event_type_check
ON public.notification_outbox IS
  'Allowed booking, workout, payment, refund and chat notification event types.';


-- =========================================================
-- 3. EXTEND IN-APP NOTIFICATION HISTORY EVENT TYPES
-- =========================================================

ALTER TABLE public.notifications
  DROP CONSTRAINT notifications_event_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_event_type_check
  CHECK (
    event_type = ANY (
      ARRAY[
        'booking_requested',
        'booking_confirmed',
        'booking_declined',
        'booking_cancelled',
        'booking_reschedule_requested',
        'payment_succeeded',
        'payment_failed',
        'session_reminder',
        'session_completed',
        'workout_assigned',
        'trainer_feedback_created',
        'post_session_followup',
        'refund_initiated',
        'refund_approved',
        'refund_awaiting_integration',
        'refund_processing',
        'refund_completed',
        'refund_failed',
        'refund_rejected',
        'refund_reversed',
        'new_chat_message'
      ]::text[]
    )
  );

COMMENT ON CONSTRAINT notifications_event_type_check
ON public.notifications IS
  'Allowed in-app notification event types, including booking, payment, workout, refund and chat events.';


-- =========================================================
-- 4. EXTEND NOTIFICATION OUTBOX ENTITY TYPES
-- =========================================================

ALTER TABLE public.notification_outbox
  DROP CONSTRAINT notification_outbox_entity_type_check;

ALTER TABLE public.notification_outbox
  ADD CONSTRAINT notification_outbox_entity_type_check
  CHECK (
    entity_type IN (
      'booking',
      'workout_assignment',
      'trainer_feedback',
      'workout_log',
      'conversation'
    )
  );


-- =========================================================
-- 5. ATOMIC MESSAGE DELIVERY AND NOTIFICATION ENQUEUEING
-- =========================================================

CREATE OR REPLACE FUNCTION public.send_conversation_message(
    p_conversation_id uuid,
    p_client_message_id uuid,
    p_body text
)
RETURNS TABLE (
    message_id uuid,
    conversation_id uuid,
    sender_id uuid,
    client_message_id uuid,
    body text,
    created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_recipient_id uuid;
    v_body text;
    v_message_id uuid;
    v_inserted integer;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_conversation_id IS NULL OR p_client_message_id IS NULL THEN
        RAISE EXCEPTION 'Conversation and client message IDs are required.';
    END IF;

    v_body := pg_catalog.btrim(COALESCE(p_body, ''));

    IF pg_catalog.char_length(v_body) < 1
       OR pg_catalog.char_length(v_body) > 2000 THEN
        RAISE EXCEPTION 'Messages must contain between 1 and 2000 characters.';
    END IF;

    -- Resolve the recipient from the authoritative conversation pair.
    -- An additional participant row must never become a message recipient.
    SELECT
        CASE
            WHEN conversation.gym_goer_id = v_user_id
                THEN conversation.trainer_id
            WHEN conversation.trainer_id = v_user_id
                THEN conversation.gym_goer_id
            ELSE NULL
        END
    INTO v_recipient_id
    FROM public.conversations AS conversation
    WHERE conversation.id = p_conversation_id
      AND (
          conversation.gym_goer_id = v_user_id
          OR conversation.trainer_id = v_user_id
      );

    IF NOT FOUND OR v_recipient_id IS NULL THEN
        RAISE EXCEPTION 'You are not a participant in this conversation.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.conversation_participants AS participant
        WHERE participant.conversation_id = p_conversation_id
          AND participant.user_id = v_recipient_id
    ) THEN
        RAISE EXCEPTION 'The other conversation participant is unavailable.';
    END IF;

    INSERT INTO public.messages (
        conversation_id,
        sender_id,
        client_message_id,
        body
    )
    VALUES (
        p_conversation_id,
        v_user_id,
        p_client_message_id,
        v_body
    )
    ON CONFLICT ON CONSTRAINT messages_sender_idempotency_unique DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    SELECT message.id
    INTO v_message_id
    FROM public.messages AS message
    WHERE message.sender_id = v_user_id
      AND message.client_message_id = p_client_message_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to confirm message persistence.';
    END IF;

    -- A retry must represent the same message and conversation.
    IF NOT EXISTS (
        SELECT 1
        FROM public.messages AS message
        WHERE message.id = v_message_id
          AND message.conversation_id = p_conversation_id
          AND message.body = v_body
    ) THEN
        RAISE EXCEPTION 'This client message ID has already been used for a different message.';
    END IF;

    IF v_inserted > 0 THEN
        UPDATE public.conversations
        SET updated_at = pg_catalog.now()
        WHERE id = p_conversation_id;

        INSERT INTO public.notification_outbox (
            event_type,
            recipient_id,
            entity_type,
            entity_id,
            payload,
            idempotency_key
        )
        VALUES (
            'new_chat_message',
            v_recipient_id,
            'conversation',
            p_conversation_id,
            pg_catalog.jsonb_build_object(
                'conversation_id', p_conversation_id,
                'message_id', v_message_id
            ),
            'chat-message:' || v_message_id::text || ':new_chat_message'
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    RETURN QUERY
    SELECT
        message.id,
        message.conversation_id,
        message.sender_id,
        message.client_message_id,
        message.body,
        message.created_at
    FROM public.messages AS message
    WHERE message.id = v_message_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.send_conversation_message(uuid, uuid, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.send_conversation_message(uuid, uuid, text)
TO authenticated;


COMMIT;
