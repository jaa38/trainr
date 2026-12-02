BEGIN;

-- =========================================================
-- TRAINR CHAT INFRASTRUCTURE
-- =========================================================

-- Conversations are unique to a Gym-Goer / Trainer pair.
CREATE TABLE public.conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    gym_goer_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    trainer_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT conversations_distinct_users
        CHECK (gym_goer_id <> trainer_id),

    CONSTRAINT conversations_unique_pair
        UNIQUE (gym_goer_id, trainer_id)
);

-- Persisted messages. Clients cannot write directly to this table.
CREATE TABLE public.messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    conversation_id uuid NOT NULL
        REFERENCES public.conversations(id) ON DELETE CASCADE,

    sender_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE RESTRICT,

    client_message_id uuid NOT NULL,

    body text NOT NULL
        CHECK (
            char_length(body) BETWEEN 1 AND 2000
            AND body = btrim(body)
        ),

    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT messages_sender_idempotency_unique
        UNIQUE (sender_id, client_message_id)
);

-- One row per participant, with an individual read cursor.
CREATE TABLE public.conversation_participants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    conversation_id uuid NOT NULL
        REFERENCES public.conversations(id) ON DELETE CASCADE,

    user_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    participant_role text NOT NULL
        CHECK (participant_role IN ('gym_goer', 'trainer')),

    last_read_message_id uuid,

    last_read_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT conversation_participants_unique_user
        UNIQUE (conversation_id, user_id),

    CONSTRAINT conversation_participants_read_cursor_consistent
        CHECK (
            (last_read_message_id IS NULL)
            = (last_read_at IS NULL)
        )
);

-- Ongoing trainer relationship, separate from conversation access.
CREATE TABLE public.trainer_relationships (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    gym_goer_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    trainer_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'active', 'declined', 'ended')),

    requested_at timestamptz NOT NULL DEFAULT now(),
    responded_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT trainer_relationships_distinct_users
        CHECK (gym_goer_id <> trainer_id),

    CONSTRAINT trainer_relationships_unique_pair
        UNIQUE (gym_goer_id, trainer_id)
);

-- =========================================================
-- INDEXES
-- =========================================================

CREATE INDEX conversations_gym_goer_updated_idx
    ON public.conversations (gym_goer_id, updated_at DESC);

CREATE INDEX conversations_trainer_updated_idx
    ON public.conversations (trainer_id, updated_at DESC);

CREATE INDEX conversation_participants_user_idx
    ON public.conversation_participants (user_id, conversation_id);

CREATE INDEX messages_conversation_created_idx
    ON public.messages (conversation_id, created_at DESC, id DESC);

CREATE INDEX messages_sender_created_idx
    ON public.messages (sender_id, created_at DESC);

CREATE INDEX trainer_relationships_gym_goer_status_idx
    ON public.trainer_relationships (gym_goer_id, status);

CREATE INDEX trainer_relationships_trainer_status_idx
    ON public.trainer_relationships (trainer_id, status);

-- =========================================================
-- ROW LEVEL SECURITY
-- =========================================================

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trainer_relationships ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Conversation participants can view conversations"
ON public.conversations
FOR SELECT
TO authenticated
USING (
    (
        conversations.gym_goer_id = (SELECT auth.uid())
        OR conversations.trainer_id = (SELECT auth.uid())
    )
    AND EXISTS (
        SELECT 1
        FROM public.conversation_participants AS participant
        WHERE participant.conversation_id = conversations.id
          AND participant.user_id = (SELECT auth.uid())
    )
);

CREATE POLICY "Users can view their own conversation participation"
ON public.conversation_participants
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
);

CREATE POLICY "Conversation participants can view messages"
ON public.messages
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.conversation_participants AS participant
        JOIN public.conversations AS conversation
          ON conversation.id = participant.conversation_id
        WHERE participant.conversation_id = messages.conversation_id
          AND participant.user_id = (SELECT auth.uid())
          AND (
              conversation.gym_goer_id = (SELECT auth.uid())
              OR conversation.trainer_id = (SELECT auth.uid())
          )
    )
);

CREATE POLICY "Relationship participants can view relationships"
ON public.trainer_relationships
FOR SELECT
TO authenticated
USING (
    gym_goer_id = (SELECT auth.uid())
    OR trainer_id = (SELECT auth.uid())
);

-- Clients may read permitted rows, but all writes go through RPCs.
REVOKE ALL ON TABLE public.conversations
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.conversation_participants
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.messages
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.trainer_relationships
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.conversations TO authenticated;
GRANT SELECT ON TABLE public.conversation_participants TO authenticated;
GRANT SELECT ON TABLE public.messages TO authenticated;
GRANT SELECT ON TABLE public.trainer_relationships TO authenticated;

-- =========================================================
-- CREATE PARTICIPANTS FOR NEW CONVERSATIONS
-- =========================================================

CREATE OR REPLACE FUNCTION private.create_conversation_participants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    INSERT INTO public.conversation_participants (
        conversation_id,
        user_id,
        participant_role
    )
    VALUES
        (NEW.id, NEW.gym_goer_id, 'gym_goer'),
        (NEW.id, NEW.trainer_id, 'trainer')
    ON CONFLICT (conversation_id, user_id) DO NOTHING;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.create_conversation_participants()
FROM PUBLIC, anon, authenticated;

CREATE TRIGGER conversations_create_participants
AFTER INSERT ON public.conversations
FOR EACH ROW
EXECUTE FUNCTION private.create_conversation_participants();

-- =========================================================
-- CREATE OR RETRIEVE CONVERSATION
-- Either participant may initiate.
-- Eligibility: confirmed/completed booking OR active relationship.
-- Existing conversations remain accessible independently of eligibility.
-- =========================================================

CREATE OR REPLACE FUNCTION public.create_or_get_conversation(
    p_other_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_user_role text;
    v_other_role text;
    v_gym_goer_id uuid;
    v_trainer_id uuid;
    v_conversation_id uuid;
    v_eligible boolean;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_other_user_id IS NULL OR p_other_user_id = v_user_id THEN
        RAISE EXCEPTION 'A valid conversation participant is required.';
    END IF;

    SELECT profile.role
    INTO v_user_role
    FROM public.profiles AS profile
    WHERE profile.id = v_user_id;

    SELECT profile.role
    INTO v_other_role
    FROM public.profiles AS profile
    WHERE profile.id = p_other_user_id;

    IF v_user_role = 'gym_goer' AND v_other_role = 'trainer' THEN
        v_gym_goer_id := v_user_id;
        v_trainer_id := p_other_user_id;

    ELSIF v_user_role = 'trainer' AND v_other_role = 'gym_goer' THEN
        v_gym_goer_id := p_other_user_id;
        v_trainer_id := v_user_id;

    ELSE
        RAISE EXCEPTION 'Conversations must be between a gym-goer and a trainer.';
    END IF;

    -- Return an existing conversation even if the original
    -- booking or relationship is no longer active.
    SELECT conversation.id
    INTO v_conversation_id
    FROM public.conversations AS conversation
    WHERE conversation.gym_goer_id = v_gym_goer_id
      AND conversation.trainer_id = v_trainer_id;

    IF v_conversation_id IS NOT NULL THEN
        RETURN v_conversation_id;
    END IF;

    SELECT
        EXISTS (
            SELECT 1
            FROM public.trainer_bookings AS booking
            WHERE booking.gym_goer_id = v_gym_goer_id
              AND booking.trainer_id = v_trainer_id
              AND booking.status IN ('confirmed', 'completed')
        )
        OR EXISTS (
            SELECT 1
            FROM public.trainer_relationships AS relationship
            WHERE relationship.gym_goer_id = v_gym_goer_id
              AND relationship.trainer_id = v_trainer_id
              AND relationship.status = 'active'
        )
    INTO v_eligible;

    IF NOT v_eligible THEN
        RAISE EXCEPTION 'A confirmed or completed booking, or an active trainer relationship, is required to start a conversation.';
    END IF;

    INSERT INTO public.conversations (
        gym_goer_id,
        trainer_id
    )
    VALUES (
        v_gym_goer_id,
        v_trainer_id
    )
    ON CONFLICT (gym_goer_id, trainer_id) DO NOTHING;

    SELECT conversation.id
    INTO v_conversation_id
    FROM public.conversations AS conversation
    WHERE conversation.gym_goer_id = v_gym_goer_id
      AND conversation.trainer_id = v_trainer_id;

    RETURN v_conversation_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_or_get_conversation(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_or_get_conversation(uuid)
TO authenticated;

-- =========================================================
-- SEND MESSAGE
-- Client-generated ID protects against duplicate retries.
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

    v_body := btrim(COALESCE(p_body, ''));

    IF char_length(v_body) < 1 OR char_length(v_body) > 2000 THEN
        RAISE EXCEPTION 'Messages must contain between 1 and 2000 characters.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.conversation_participants AS participant
        WHERE participant.conversation_id = p_conversation_id
          AND participant.user_id = v_user_id
    ) THEN
        RAISE EXCEPTION 'You are not a participant in this conversation.';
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
    ON CONFLICT (sender_id, client_message_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;

    SELECT message.id
    INTO v_message_id
    FROM public.messages AS message
    WHERE message.sender_id = v_user_id
      AND message.client_message_id = p_client_message_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to confirm message persistence.';
    END IF;

    -- A retry with the same client ID must represent the same message.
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
        SET updated_at = now()
        WHERE id = p_conversation_id;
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

-- =========================================================
-- PAGINATED MESSAGE RETRIEVAL
-- Returns newest messages first.
-- Supply both cursor fields for the next page.
-- =========================================================

CREATE OR REPLACE FUNCTION public.get_conversation_messages(
    p_conversation_id uuid,
    p_before_created_at timestamptz DEFAULT NULL,
    p_before_message_id uuid DEFAULT NULL,
    p_limit integer DEFAULT 30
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
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_limit integer := greatest(1, least(COALESCE(p_limit, 30), 50));
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF (p_before_created_at IS NULL) <> (p_before_message_id IS NULL) THEN
        RAISE EXCEPTION 'Both pagination cursor fields must be supplied together.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.conversation_participants AS participant
        WHERE participant.conversation_id = p_conversation_id
          AND participant.user_id = v_user_id
    ) THEN
        RAISE EXCEPTION 'You are not a participant in this conversation.';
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
    WHERE message.conversation_id = p_conversation_id
      AND (
          p_before_created_at IS NULL
          OR (message.created_at, message.id)
             < (p_before_created_at, p_before_message_id)
      )
    ORDER BY message.created_at DESC, message.id DESC
    LIMIT v_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_conversation_messages(uuid, timestamptz, uuid, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_conversation_messages(uuid, timestamptz, uuid, integer)
TO authenticated;

-- =========================================================
-- MARK CONVERSATION READ
-- A participant can only advance their own read cursor.
-- =========================================================

CREATE OR REPLACE FUNCTION public.mark_conversation_read(
    p_conversation_id uuid,
    p_message_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_last_read_message_id uuid;
    v_last_read_at timestamptz;
    v_message_created_at timestamptz;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    -- Verify membership and lock this participant's cursor first.
    SELECT
        participant.last_read_message_id,
        participant.last_read_at
    INTO
        v_last_read_message_id,
        v_last_read_at
    FROM public.conversation_participants AS participant
    WHERE participant.conversation_id = p_conversation_id
      AND participant.user_id = v_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'You are not a participant in this conversation.';
    END IF;

    -- Only look up the message after membership has been verified.
    SELECT message.created_at
    INTO v_message_created_at
    FROM public.messages AS message
    WHERE message.id = p_message_id
      AND message.conversation_id = p_conversation_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Message not found in this conversation.';
    END IF;

    -- Compare the stored timestamp and UUID directly. The cursor
    -- remains valid even if its original message is later deleted.
    IF v_last_read_at IS NULL
       OR (v_last_read_at, v_last_read_message_id)
          < (v_message_created_at, p_message_id) THEN

        UPDATE public.conversation_participants AS participant
        SET
            last_read_message_id = p_message_id,
            last_read_at = v_message_created_at
        WHERE participant.conversation_id = p_conversation_id
          AND participant.user_id = v_user_id;
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_conversation_read(uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mark_conversation_read(uuid, uuid)
TO authenticated;

-- =========================================================
-- REQUEST ONGOING TRAINER RELATIONSHIP
-- Gym-goers may request after a completed session.
-- =========================================================

CREATE OR REPLACE FUNCTION public.request_trainer_relationship(
    p_trainer_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_relationship_id uuid;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can request an ongoing trainer relationship.';
    END IF;

    IF p_trainer_id IS NULL OR p_trainer_id = v_user_id THEN
        RAISE EXCEPTION 'A valid trainer is required.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS profile
        WHERE profile.id = p_trainer_id
          AND profile.role = 'trainer'
    ) THEN
        RAISE EXCEPTION 'Trainer not found.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.trainer_bookings AS booking
        WHERE booking.gym_goer_id = v_user_id
          AND booking.trainer_id = p_trainer_id
          AND booking.status = 'completed'
    ) THEN
        RAISE EXCEPTION 'A completed session with this trainer is required.';
    END IF;

    INSERT INTO public.trainer_relationships AS existing (
        gym_goer_id,
        trainer_id,
        status,
        requested_at,
        responded_at,
        updated_at
    )
    VALUES (
        v_user_id,
        p_trainer_id,
        'pending',
        now(),
        NULL,
        now()
    )
    ON CONFLICT (gym_goer_id, trainer_id)
    DO UPDATE SET
        status = CASE
            WHEN existing.status IN ('declined', 'ended')
                THEN 'pending'
            ELSE existing.status
        END,
        requested_at = CASE
            WHEN existing.status IN ('declined', 'ended')
                THEN now()
            ELSE existing.requested_at
        END,
        responded_at = CASE
            WHEN existing.status IN ('declined', 'ended')
                THEN NULL
            ELSE existing.responded_at
        END,
        updated_at = CASE
            WHEN existing.status IN ('declined', 'ended')
                THEN now()
            ELSE existing.updated_at
        END
    RETURNING id INTO v_relationship_id;

    RETURN v_relationship_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.request_trainer_relationship(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.request_trainer_relationship(uuid)
TO authenticated;

-- =========================================================
-- TRAINER ACCEPTS OR DECLINES RELATIONSHIP
-- =========================================================

CREATE OR REPLACE FUNCTION public.respond_to_trainer_relationship(
    p_relationship_id uuid,
    p_response text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_response IS NULL
       OR p_response NOT IN ('accepted', 'declined') THEN
        RAISE EXCEPTION 'Response must be accepted or declined.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS profile
        WHERE profile.id = v_user_id
          AND profile.role = 'trainer'
    ) THEN
        RAISE EXCEPTION 'Only trainers can respond to relationship requests.';
    END IF;

    UPDATE public.trainer_relationships
    SET
        status = CASE
            WHEN p_response = 'accepted' THEN 'active'
            ELSE 'declined'
        END,
        responded_at = now(),
        updated_at = now()
    WHERE id = p_relationship_id
      AND trainer_id = v_user_id
      AND status = 'pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pending trainer relationship request not found.';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.respond_to_trainer_relationship(uuid, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.respond_to_trainer_relationship(uuid, text)
TO authenticated;

-- =========================================================
-- END TRAINER RELATIONSHIP
-- Either participant may end an active relationship.
-- Conversation history remains untouched.
-- =========================================================

CREATE OR REPLACE FUNCTION public.end_trainer_relationship(
    p_relationship_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    UPDATE public.trainer_relationships
    SET
        status = 'ended',
        updated_at = now(),
        responded_at = COALESCE(responded_at, now())
    WHERE id = p_relationship_id
      AND (gym_goer_id = v_user_id OR trainer_id = v_user_id)
      AND status IN ('pending', 'active');

    IF NOT FOUND THEN
        RAISE EXCEPTION 'An active or pending relationship involving your account was not found.';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.end_trainer_relationship(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.end_trainer_relationship(uuid)
TO authenticated;

-- =========================================================
-- GET CONVERSATION INBOX
-- Returns the other participant, latest message and unread count.
-- Cursor pagination uses conversation updated_at and ID.
-- =========================================================

CREATE OR REPLACE FUNCTION public.get_conversations(
    p_before_updated_at timestamptz DEFAULT NULL,
    p_before_conversation_id uuid DEFAULT NULL,
    p_limit integer DEFAULT 30
)
RETURNS TABLE (
    conversation_id uuid,
    other_user_id uuid,
    other_first_name text,
    other_last_name text,
    other_avatar_url text,
    last_message_id uuid,
    last_message_body text,
    last_message_sender_id uuid,
    last_message_at timestamptz,
    unread_count bigint,
    conversation_updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_limit integer := greatest(1, least(COALESCE(p_limit, 30), 50));
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF (p_before_updated_at IS NULL)
       <> (p_before_conversation_id IS NULL) THEN
        RAISE EXCEPTION 'Both conversation pagination cursor fields must be supplied together.';
    END IF;

    RETURN QUERY
    SELECT
        conversation.id,
        other_profile.id,
        other_profile.first_name,
        other_profile.last_name,
        other_profile.avatar_url,
        latest_message.id,
        latest_message.body,
        latest_message.sender_id,
        latest_message.created_at,
        unread.unread_count,
        conversation.updated_at
    FROM public.conversations AS conversation
    JOIN public.conversation_participants AS participant
        ON participant.conversation_id = conversation.id
       AND participant.user_id = v_user_id
       AND (
           conversation.gym_goer_id = v_user_id
           OR conversation.trainer_id = v_user_id
       )
    JOIN public.profiles AS other_profile
        ON other_profile.id = CASE
            WHEN conversation.gym_goer_id = v_user_id
                THEN conversation.trainer_id
            ELSE conversation.gym_goer_id
        END
    LEFT JOIN LATERAL (
        SELECT
            message.id,
            message.body,
            message.sender_id,
            message.created_at
        FROM public.messages AS message
        WHERE message.conversation_id = conversation.id
        ORDER BY message.created_at DESC, message.id DESC
        LIMIT 1
    ) AS latest_message ON true
    LEFT JOIN LATERAL (
        SELECT count(*)::bigint AS unread_count
        FROM public.messages AS message
        WHERE message.conversation_id = conversation.id
          AND message.sender_id <> v_user_id
          AND (
              participant.last_read_at IS NULL
              OR (
                  message.created_at,
                  message.id
              ) > (
                  participant.last_read_at,
                  participant.last_read_message_id
              )
          )
    ) AS unread ON true
    WHERE (
        p_before_updated_at IS NULL
        OR (
            conversation.updated_at,
            conversation.id
        ) < (
            p_before_updated_at,
            p_before_conversation_id
        )
    )
    ORDER BY conversation.updated_at DESC, conversation.id DESC
    LIMIT v_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_conversations(timestamptz, uuid, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_conversations(timestamptz, uuid, integer)
TO authenticated;

-- =========================================================
-- SUPABASE REALTIME
-- Publish messages only. Membership is still protected by RLS.
-- =========================================================

DO $publication$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'messages'
    ) THEN
        ALTER PUBLICATION supabase_realtime
        ADD TABLE public.messages;
    END IF;
END;
$publication$;

COMMIT;
