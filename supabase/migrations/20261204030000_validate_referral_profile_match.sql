BEGIN;

DROP FUNCTION IF EXISTS public.resolve_trainer_referral(text, uuid);

CREATE OR REPLACE FUNCTION public.resolve_trainer_referral(
    p_token text,
    p_visit_session_id uuid,
    p_expected_trainer_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_visitor_id uuid := auth.uid();
    v_role text;
    v_token_hash bytea;
    v_trainer_id uuid;
    v_link_id uuid;
BEGIN
    IF v_visitor_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_token IS NULL
       OR p_token !~ '^[a-f0-9]{64}$'
       OR p_visit_session_id IS NULL
       OR p_expected_trainer_id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT profile.role
    INTO v_role
    FROM public.profiles AS profile
    WHERE profile.id = v_visitor_id
    FOR SHARE;

    IF v_role IS DISTINCT FROM 'gym_goer' THEN
        RAISE EXCEPTION 'Gym-goer account required.'
            USING ERRCODE = '42501';
    END IF;

    v_token_hash := extensions.digest(
        pg_catalog.convert_to(p_token, 'UTF8'),
        'sha256'
    );

    SELECT
        referral_link.id,
        referral_link.trainer_id
    INTO
        v_link_id,
        v_trainer_id
    FROM private.trainer_referral_links AS referral_link
    JOIN public.profiles AS trainer_profile
        ON trainer_profile.id = referral_link.trainer_id
    JOIN public.trainer_profiles AS trainer_details
        ON trainer_details.user_id = referral_link.trainer_id
    WHERE referral_link.token_hash = v_token_hash
      AND referral_link.trainer_id = p_expected_trainer_id
      AND referral_link.is_active = true
      AND (
          referral_link.expires_at IS NULL
          OR referral_link.expires_at > pg_catalog.now()
      )
      AND trainer_profile.role = 'trainer'
      AND trainer_profile.onboarding_completed = true
      AND trainer_details.is_published = true
      AND referral_link.trainer_id <> v_visitor_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    INSERT INTO private.trainer_referral_visits (
        referral_link_id,
        visitor_id,
        visit_session_id
    )
    VALUES (
        v_link_id,
        v_visitor_id,
        p_visit_session_id
    )
    ON CONFLICT (
        referral_link_id,
        visitor_id,
        visit_session_id
    )
    DO NOTHING;

    RETURN v_trainer_id;
END;
$function$;

ALTER FUNCTION public.resolve_trainer_referral(text, uuid, uuid)
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.resolve_trainer_referral(text, uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.resolve_trainer_referral(text, uuid, uuid)
TO authenticated;

COMMIT;
