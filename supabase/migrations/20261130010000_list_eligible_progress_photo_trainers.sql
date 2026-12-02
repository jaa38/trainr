BEGIN;

-- =========================================================
-- LIST ELIGIBLE TRAINERS FOR PROGRESS PHOTO SHARING
--
-- Any published, onboarded trainer is eligible.
-- No booking or session-rate requirement.
-- Only gym-goers may retrieve the list.
-- =========================================================

CREATE OR REPLACE FUNCTION public.list_eligible_progress_photo_trainers()
RETURNS TABLE (
    trainer_id uuid,
    first_name text,
    last_name text,
    avatar_url text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can retrieve eligible trainers';
    END IF;

    RETURN QUERY
    SELECT
        tp.user_id,
        p.first_name,
        p.last_name,
        p.avatar_url
    FROM public.trainer_profiles AS tp
    JOIN public.profiles AS p
        ON p.id = tp.user_id
    WHERE tp.is_published = TRUE
      AND p.role = 'trainer'
      AND p.onboarding_completed = TRUE
      AND public.is_published_trainer(tp.user_id)
    ORDER BY
        p.first_name ASC NULLS LAST,
        p.last_name ASC NULLS LAST,
        tp.user_id ASC;
END;
$function$;

ALTER FUNCTION public.list_eligible_progress_photo_trainers()
OWNER TO postgres;

REVOKE ALL ON FUNCTION
    public.list_eligible_progress_photo_trainers()
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.list_eligible_progress_photo_trainers()
TO authenticated;

COMMIT;
