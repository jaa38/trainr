BEGIN;

-- =========================================================
-- ACHIEVEMENT SHARES
-- =========================================================

CREATE TABLE public.achievement_shares (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    owner_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    trainer_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,

    achievement_type text NOT NULL
        CHECK (achievement_type IN ('personal_record', 'completed_goal')),

    source_id uuid NOT NULL,

    achievement_snapshot jsonb NOT NULL
        CHECK (jsonb_typeof(achievement_snapshot) = 'object'),

    created_at timestamptz NOT NULL DEFAULT now(),
    shared_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,

    CONSTRAINT achievement_shares_distinct_users
        CHECK (owner_id <> trainer_id),

    CONSTRAINT achievement_shares_source_unique
        UNIQUE (owner_id, trainer_id, achievement_type, source_id)
);

CREATE INDEX achievement_shares_owner_idx
    ON public.achievement_shares (owner_id, shared_at DESC);

CREATE INDEX achievement_shares_active_trainer_idx
    ON public.achievement_shares (trainer_id, shared_at DESC)
    WHERE revoked_at IS NULL;

ALTER TABLE public.achievement_shares ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Gym-goers view their own achievement shares"
ON public.achievement_shares
FOR SELECT
TO authenticated
USING (
    owner_id = (SELECT auth.uid())
    AND private.is_current_user_gym_goer()
);

REVOKE ALL ON TABLE public.achievement_shares
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.achievement_shares
TO authenticated;

-- =========================================================
-- CREATE ACHIEVEMENT SHARE
-- =========================================================

CREATE OR REPLACE FUNCTION public.create_achievement_share(
    p_achievement_type text,
    p_source_id uuid,
    p_trainer_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
    v_snapshot jsonb;
    v_share_id uuid;
    v_now timestamptz := now();
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can share achievements.';
    END IF;

    IF p_achievement_type IS NULL
       OR p_achievement_type NOT IN ('personal_record', 'completed_goal') THEN
        RAISE EXCEPTION 'Unsupported achievement type.';
    END IF;

    IF p_source_id IS NULL OR p_trainer_id IS NULL THEN
        RAISE EXCEPTION 'Achievement and trainer IDs are required.';
    END IF;

    IF p_trainer_id = v_user_id THEN
        RAISE EXCEPTION 'You cannot share an achievement with yourself.';
    END IF;

    IF NOT public.is_published_trainer(p_trainer_id) THEN
        RAISE EXCEPTION 'This trainer is not eligible to receive achievements.';
    END IF;

    -- Personal records are validated against the existing
    -- database view and resolved to their original exercise name.
    IF p_achievement_type = 'personal_record' THEN

        SELECT jsonb_build_object(
            'achievement_type', 'personal_record',
            'title',
                COALESCE(
                    personal_exercise.name,
                    shared_exercise.name,
                    'Exercise'
                ),
            'record_type', record.record_type,
            'record_value', record.record_value,
            'measurement_unit', record.measurement_unit,
            'exercise_category', record.exercise_category,
            'source_category', record.source_category,
            'achieved_at', record.achieved_at,
            'comparison_distance_meters',
                record.comparison_distance_meters
        )
        INTO v_snapshot
        FROM public.personal_records AS record
        LEFT JOIN public.exercises AS shared_exercise
            ON shared_exercise.id = record.exercise_id
        LEFT JOIN public.personal_exercises AS personal_exercise
            ON personal_exercise.id = record.personal_exercise_id
           AND personal_exercise.user_id = v_user_id
        WHERE record.workout_set_id = p_source_id
          AND record.user_id = v_user_id;

        IF v_snapshot IS NULL THEN
            RAISE EXCEPTION 'Personal record not found or not owned by you.';
        END IF;

    -- Completed goals are validated against the authenticated
    -- user's own fitness_goals row.
    ELSIF p_achievement_type = 'completed_goal' THEN

        SELECT jsonb_build_object(
            'achievement_type', 'completed_goal',
            'title', goal.goal_name,
            'goal_type', goal.goal_type,
            'target_value', goal.target_value,
            'current_value', goal.current_value,
            'measurement_unit', goal.measurement_unit,
            'start_date', goal.start_date,
            'target_date', goal.target_date,
            'achieved_at', goal.updated_at
        )
        INTO v_snapshot
        FROM public.fitness_goals AS goal
        WHERE goal.id = p_source_id
          AND goal.user_id = v_user_id
          AND goal.goal_status = 'completed';

        IF v_snapshot IS NULL THEN
            RAISE EXCEPTION 'Completed fitness goal not found or not owned by you.';
        END IF;

    END IF;

    INSERT INTO public.achievement_shares (
        owner_id,
        trainer_id,
        achievement_type,
        source_id,
        achievement_snapshot,
        created_at,
        shared_at,
        revoked_at
    )
    VALUES (
        v_user_id,
        p_trainer_id,
        p_achievement_type,
        p_source_id,
        v_snapshot,
        v_now,
        v_now,
        NULL
    )
    ON CONFLICT (
        owner_id,
        trainer_id,
        achievement_type,
        source_id
    )
    DO UPDATE SET
        revoked_at = NULL,
        shared_at = EXCLUDED.shared_at
    RETURNING id INTO v_share_id;

    RETURN v_share_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_achievement_share(text, uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_achievement_share(text, uuid, uuid)
TO authenticated;

-- =========================================================
-- REVOKE ACHIEVEMENT SHARE
-- =========================================================

CREATE OR REPLACE FUNCTION public.revoke_achievement_share(
    p_share_id uuid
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

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can revoke achievement shares.';
    END IF;

    UPDATE public.achievement_shares
    SET revoked_at = COALESCE(revoked_at, now())
    WHERE id = p_share_id
      AND owner_id = v_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Achievement share not found.';
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.revoke_achievement_share(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.revoke_achievement_share(uuid)
TO authenticated;

-- =========================================================
-- TRAINER RETRIEVAL
-- =========================================================

CREATE OR REPLACE FUNCTION public.get_shared_achievements()
RETURNS TABLE (
    share_id uuid,
    owner_id uuid,
    achievement_type text,
    achievement_snapshot jsonb,
    shared_at timestamptz,
    client_first_name text,
    client_last_name text,
    client_avatar_url text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid := (SELECT auth.uid());
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.';
    END IF;

    IF NOT public.is_published_trainer(v_user_id) THEN
        RAISE EXCEPTION 'Only eligible published trainers can view shared achievements.';
    END IF;

    RETURN QUERY
    SELECT
        share.id,
        share.owner_id,
        share.achievement_type,
        share.achievement_snapshot,
        share.shared_at,
        owner_profile.first_name,
        owner_profile.last_name,
        owner_profile.avatar_url
    FROM public.achievement_shares AS share
    JOIN public.profiles AS owner_profile
        ON owner_profile.id = share.owner_id
    WHERE share.trainer_id = v_user_id
      AND share.revoked_at IS NULL
      AND public.is_published_trainer(v_user_id)
    ORDER BY share.shared_at DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_shared_achievements()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_shared_achievements()
TO authenticated;

-- =========================================================
-- SOURCE DELETION REVOCATION
-- =========================================================

CREATE OR REPLACE FUNCTION private.revoke_achievement_shares_for_deleted_source()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_achievement_type text;
BEGIN
    IF TG_TABLE_SCHEMA <> 'public' THEN
        RAISE EXCEPTION 'Unexpected trigger schema.';
    END IF;

    IF TG_TABLE_NAME = 'workout_sets' THEN
        v_achievement_type := 'personal_record';
    ELSIF TG_TABLE_NAME = 'fitness_goals' THEN
        v_achievement_type := 'completed_goal';
    ELSE
        RAISE EXCEPTION 'Unsupported achievement source table.';
    END IF;

    UPDATE public.achievement_shares
    SET revoked_at = COALESCE(revoked_at, now())
    WHERE achievement_type = v_achievement_type
      AND source_id = OLD.id
      AND revoked_at IS NULL;

    RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION private.revoke_achievement_shares_for_deleted_source()
FROM PUBLIC, anon, authenticated;

CREATE TRIGGER workout_sets_revoke_achievement_shares
BEFORE DELETE ON public.workout_sets
FOR EACH ROW
EXECUTE FUNCTION private.revoke_achievement_shares_for_deleted_source();

CREATE TRIGGER fitness_goals_revoke_achievement_shares
BEFORE DELETE ON public.fitness_goals
FOR EACH ROW
EXECUTE FUNCTION private.revoke_achievement_shares_for_deleted_source();


-- =========================================================
-- IMMUTABLE ACHIEVEMENT SNAPSHOTS
-- Only sharing lifecycle timestamps may be updated.
-- =========================================================

CREATE OR REPLACE FUNCTION private.prevent_achievement_share_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    IF ROW(
        NEW.id,
        NEW.owner_id,
        NEW.trainer_id,
        NEW.achievement_type,
        NEW.source_id,
        NEW.achievement_snapshot,
        NEW.created_at
    ) IS DISTINCT FROM ROW(
        OLD.id,
        OLD.owner_id,
        OLD.trainer_id,
        OLD.achievement_type,
        OLD.source_id,
        OLD.achievement_snapshot,
        OLD.created_at
    ) THEN
        RAISE EXCEPTION 'Achievement share identity and snapshot fields are immutable.'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.prevent_achievement_share_snapshot_mutation()
FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS achievement_shares_prevent_snapshot_mutation
ON public.achievement_shares;

CREATE TRIGGER achievement_shares_prevent_snapshot_mutation
BEFORE UPDATE ON public.achievement_shares
FOR EACH ROW
EXECUTE FUNCTION private.prevent_achievement_share_snapshot_mutation();

COMMIT;
