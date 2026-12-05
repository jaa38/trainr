-- ============================================================
-- TRAINR: Exercise Library Sharing Read Functions
-- ============================================================

-- Return Gym-Goers who have an active relationship
-- with the authenticated trainer.
CREATE OR REPLACE FUNCTION public.get_exercise_share_recipients()
RETURNS TABLE (
    relationship_id uuid,
    gym_goer_id uuid,
    first_name text,
    last_name text,
    avatar_url text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    current_user_id uuid := auth.uid();
BEGIN
    IF current_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = current_user_id
          AND p.role = 'trainer'
    ) THEN
        RAISE EXCEPTION 'Only trainers can retrieve exercise-sharing recipients.';
    END IF;

    RETURN QUERY
    SELECT
        tr.id,
        p.id,
        p.first_name,
        p.last_name,
        p.avatar_url
    FROM public.trainer_relationships AS tr
    INNER JOIN public.profiles AS p
        ON p.id = tr.gym_goer_id
    WHERE tr.trainer_id = current_user_id
      AND tr.status = 'active'
      AND p.role = 'gym_goer'
    ORDER BY
        p.first_name ASC NULLS LAST,
        p.last_name ASC NULLS LAST;
END;
$$;


-- Return active and revoked shares for an exercise
-- owned by the authenticated trainer.
CREATE OR REPLACE FUNCTION public.get_exercise_shares(
    p_exercise_id uuid
)
RETURNS TABLE (
    share_id uuid,
    exercise_id uuid,
    gym_goer_id uuid,
    first_name text,
    last_name text,
    avatar_url text,
    shared_at timestamptz,
    revoked_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
    current_user_id uuid := auth.uid();
BEGIN
    IF current_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF p_exercise_id IS NULL THEN
        RAISE EXCEPTION 'An exercise ID is required.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = current_user_id
          AND p.role = 'trainer'
    ) THEN
        RAISE EXCEPTION 'Only trainers can retrieve exercise shares.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.exercises AS e
        WHERE e.id = p_exercise_id
          AND e.created_by = current_user_id
    ) THEN
        RAISE EXCEPTION 'You do not have permission to view these exercise shares.';
    END IF;

    RETURN QUERY
    SELECT
        es.id,
        es.exercise_id,
        es.gym_goer_id,
        p.first_name,
        p.last_name,
        p.avatar_url,
        es.created_at,
        es.revoked_at
    FROM public.exercise_shares AS es
    INNER JOIN public.profiles AS p
        ON p.id = es.gym_goer_id
    WHERE es.exercise_id = p_exercise_id
      AND es.trainer_id = current_user_id
    ORDER BY
        (es.revoked_at IS NOT NULL) ASC,
        es.created_at DESC;
END;
$$;


-- Restrict execution to authenticated users.
REVOKE ALL ON FUNCTION
    public.get_exercise_share_recipients()
FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION
    public.get_exercise_shares(uuid)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
    public.get_exercise_share_recipients()
TO authenticated;

GRANT EXECUTE ON FUNCTION
    public.get_exercise_shares(uuid)
TO authenticated;
