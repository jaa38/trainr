-- ============================================================
-- TRAINR: Shared Exercise Library
-- Both trainers and gym-goers manage their own exercises.
-- Trainers can share exercises with gym-goers with an active
-- trainer relationship.
-- ============================================================

-- 1. Exercise sharing table

CREATE TABLE IF NOT EXISTS public.exercise_shares (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    exercise_id uuid NOT NULL
        REFERENCES public.exercises(id) ON DELETE CASCADE,
    trainer_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    gym_goer_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz NULL,
    CONSTRAINT exercise_shares_unique_exercise_gym_goer
        UNIQUE (exercise_id, gym_goer_id)
);

CREATE INDEX IF NOT EXISTS idx_exercise_shares_gym_goer
    ON public.exercise_shares(gym_goer_id, revoked_at);

CREATE INDEX IF NOT EXISTS idx_exercise_shares_trainer
    ON public.exercise_shares(trainer_id, revoked_at);

ALTER TABLE public.exercise_shares ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.exercise_shares
    FROM PUBLIC, anon, authenticated;


-- 2. Helper for shared exercise visibility

CREATE OR REPLACE FUNCTION public.can_read_shared_exercise(
    p_exercise_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.exercise_shares s
        INNER JOIN public.trainer_relationships tr
            ON tr.trainer_id = s.trainer_id
            AND tr.gym_goer_id = s.gym_goer_id
        INNER JOIN public.exercises e
            ON e.id = s.exercise_id
            AND e.created_by = s.trainer_id
        WHERE s.exercise_id = p_exercise_id
            AND s.gym_goer_id = auth.uid()
            AND s.revoked_at IS NULL
            AND tr.status = 'active'
    );
$$;

REVOKE ALL ON FUNCTION public.can_read_shared_exercise(uuid)
    FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.can_read_shared_exercise(uuid)
    TO authenticated;


-- 3. Exercise read policy: global, own, and actively shared

DROP POLICY IF EXISTS "Read shared and own exercises"
    ON public.exercises;

CREATE POLICY "Read global own and actively shared exercises"
ON public.exercises
FOR SELECT
TO authenticated
USING (
    created_by IS NULL
    OR created_by = (SELECT auth.uid())
    OR public.can_read_shared_exercise(id)
);


-- 4. Create exercise: trainers and gym-goers

CREATE OR REPLACE FUNCTION public.create_trainer_exercise(
    p_name text,
    p_description text DEFAULT NULL::text,
    p_muscle_group text DEFAULT NULL::text,
    p_category text DEFAULT NULL::text,
    p_equipment text[] DEFAULT '{}'::text[],
    p_instructions text DEFAULT NULL::text,
    p_image_url text DEFAULT NULL::text,
    p_video_url text DEFAULT NULL::text
)
RETURNS public.exercises
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_role text;
    v_exercise public.exercises;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT p.role INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS NULL OR v_role NOT IN ('trainer', 'gym_goer') THEN
        RAISE EXCEPTION 'You are not authorised to create exercises';
    END IF;

    IF p_name IS NULL OR btrim(p_name) = '' THEN
        RAISE EXCEPTION 'Exercise name is required';
    END IF;

    INSERT INTO public.exercises (
        name, description, muscle_group, category,
        equipment, instructions, image_url, video_url, created_by
    )
    VALUES (
        btrim(p_name), p_description, p_muscle_group, p_category,
        COALESCE(p_equipment, ARRAY[]::text[]),
        p_instructions, p_image_url, p_video_url, v_user_id
    )
    RETURNING * INTO v_exercise;

    RETURN v_exercise;
END;
$$;


-- 5. Update exercise: owner only

CREATE OR REPLACE FUNCTION public.update_trainer_exercise(
    p_exercise_id uuid,
    p_name text,
    p_description text DEFAULT NULL::text,
    p_muscle_group text DEFAULT NULL::text,
    p_category text DEFAULT NULL::text,
    p_equipment text[] DEFAULT '{}'::text[],
    p_instructions text DEFAULT NULL::text,
    p_image_url text DEFAULT NULL::text,
    p_video_url text DEFAULT NULL::text
)
RETURNS public.exercises
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_role text;
    v_exercise public.exercises;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT p.role INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS NULL OR v_role NOT IN ('trainer', 'gym_goer') THEN
        RAISE EXCEPTION 'You are not authorised to update exercises';
    END IF;

    IF p_name IS NULL OR btrim(p_name) = '' THEN
        RAISE EXCEPTION 'Exercise name is required';
    END IF;

    UPDATE public.exercises
    SET
        name = btrim(p_name),
        description = p_description,
        muscle_group = p_muscle_group,
        category = p_category,
        equipment = COALESCE(p_equipment, ARRAY[]::text[]),
        instructions = p_instructions,
        image_url = p_image_url,
        video_url = p_video_url,
        updated_at = now()
    WHERE id = p_exercise_id
        AND created_by = v_user_id
    RETURNING * INTO v_exercise;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exercise not found or you do not own this exercise';
    END IF;

    RETURN v_exercise;
END;
$$;


-- 6. Delete exercise: owner only

CREATE OR REPLACE FUNCTION public.delete_trainer_exercise(
    p_exercise_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_role text;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT p.role INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS NULL OR v_role NOT IN ('trainer', 'gym_goer') THEN
        RAISE EXCEPTION 'You are not authorised to delete exercises';
    END IF;

    DELETE FROM public.exercises
    WHERE id = p_exercise_id
        AND created_by = v_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exercise not found or you do not own this exercise';
    END IF;
END;
$$;


-- 7. Share an exercise with an active Gym-Goer

CREATE OR REPLACE FUNCTION public.share_exercise_with_gym_goer(
    p_exercise_id uuid,
    p_gym_goer_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_role text;
    v_gym_goer_role text;
    v_owner uuid;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT p.role INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS DISTINCT FROM 'trainer' THEN
        RAISE EXCEPTION 'Only trainers can share exercises';
    END IF;

    SELECT e.created_by INTO v_owner
    FROM public.exercises e
    WHERE e.id = p_exercise_id;

    IF NOT FOUND OR v_owner IS DISTINCT FROM v_user_id THEN
        RAISE EXCEPTION 'You can only share exercises you own';
    END IF;

    SELECT p.role INTO v_gym_goer_role
    FROM public.profiles p
    WHERE p.id = p_gym_goer_id;

    IF v_gym_goer_role IS DISTINCT FROM 'gym_goer' THEN
        RAISE EXCEPTION 'The selected user is not a Gym-Goer';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.trainer_relationships tr
        WHERE tr.trainer_id = v_user_id
            AND tr.gym_goer_id = p_gym_goer_id
            AND tr.status = 'active'
    ) THEN
        RAISE EXCEPTION 'An active trainer relationship is required';
    END IF;

    INSERT INTO public.exercise_shares (
        exercise_id, trainer_id, gym_goer_id, revoked_at
    )
    VALUES (
        p_exercise_id, v_user_id, p_gym_goer_id, NULL
    )
    ON CONFLICT (exercise_id, gym_goer_id)
    DO UPDATE SET
        trainer_id = EXCLUDED.trainer_id,
        revoked_at = NULL;
END;
$$;


-- 8. Revoke a share without deleting the exercise

CREATE OR REPLACE FUNCTION public.revoke_exercise_share(
    p_exercise_id uuid,
    p_gym_goer_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_role text;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    SELECT p.role INTO v_role
    FROM public.profiles p
    WHERE p.id = v_user_id;

    IF v_role IS DISTINCT FROM 'trainer' THEN
        RAISE EXCEPTION 'Only trainers can revoke exercise sharing';
    END IF;

    UPDATE public.exercise_shares
    SET revoked_at = now()
    WHERE exercise_id = p_exercise_id
        AND trainer_id = v_user_id
        AND gym_goer_id = p_gym_goer_id
        AND revoked_at IS NULL;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Active exercise share not found';
    END IF;
END;
$$;


-- 9. Function permissions

REVOKE ALL ON FUNCTION public.create_trainer_exercise(
    text, text, text, text, text[], text, text, text
) FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION public.update_trainer_exercise(
    uuid, text, text, text, text, text[], text, text, text
) FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION public.delete_trainer_exercise(uuid)
    FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION public.share_exercise_with_gym_goer(uuid, uuid)
    FROM PUBLIC, anon;

REVOKE ALL ON FUNCTION public.revoke_exercise_share(uuid, uuid)
    FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_trainer_exercise(
    text, text, text, text, text[], text, text, text
) TO authenticated;

GRANT EXECUTE ON FUNCTION public.update_trainer_exercise(
    uuid, text, text, text, text, text[], text, text, text
) TO authenticated;

GRANT EXECUTE ON FUNCTION public.delete_trainer_exercise(uuid)
    TO authenticated;

GRANT EXECUTE ON FUNCTION public.share_exercise_with_gym_goer(uuid, uuid)
    TO authenticated;

GRANT EXECUTE ON FUNCTION public.revoke_exercise_share(uuid, uuid)
    TO authenticated;

GRANT SELECT ON public.exercises TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.exercises FROM authenticated;

-- End migration
