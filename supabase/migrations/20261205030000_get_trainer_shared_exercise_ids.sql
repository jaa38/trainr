-- ============================================================
-- TRAINR: Retrieve trainer-owned exercises actively shared
-- with at least one Gym-Goer.
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_trainer_shared_exercise_ids()
RETURNS TABLE (
    exercise_id uuid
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
        RAISE EXCEPTION 'Only trainers can retrieve shared exercise IDs.';
    END IF;

    RETURN QUERY
    SELECT DISTINCT es.exercise_id
    FROM public.exercise_shares AS es
    INNER JOIN public.exercises AS e
        ON e.id = es.exercise_id
       AND e.created_by = current_user_id
    INNER JOIN public.trainer_relationships AS tr
        ON tr.trainer_id = es.trainer_id
       AND tr.gym_goer_id = es.gym_goer_id
    WHERE es.trainer_id = current_user_id
      AND es.revoked_at IS NULL
      AND tr.status = 'active'
    ORDER BY es.exercise_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.get_trainer_shared_exercise_ids()
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
    public.get_trainer_shared_exercise_ids()
TO authenticated;
