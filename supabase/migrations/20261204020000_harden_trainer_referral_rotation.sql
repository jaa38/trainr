
BEGIN;

-- =========================================================
-- 1. SAFE, IDEMPOTENT REFERRAL REGISTRATION
-- =========================================================

CREATE OR REPLACE FUNCTION public.register_trainer_referral_link(
    p_token text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_trainer_id uuid := auth.uid();
    v_role text;
    v_is_published boolean;
    v_token_hash bytea;
    v_existing_hash bytea;
    v_link_id uuid;
BEGIN
    IF v_trainer_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_token IS NULL
       OR p_token !~ '^[a-f0-9]{64}$' THEN
        RAISE EXCEPTION 'Invalid referral token.'
            USING ERRCODE = '22023';
    END IF;

    SELECT
        profile.role,
        trainer_details.is_published
    INTO
        v_role,
        v_is_published
    FROM public.profiles AS profile
    JOIN public.trainer_profiles AS trainer_details
        ON trainer_details.user_id = profile.id
    WHERE profile.id = v_trainer_id
      AND profile.onboarding_completed = true
    FOR SHARE OF profile, trainer_details;

    IF NOT FOUND
       OR v_role IS DISTINCT FROM 'trainer'
       OR v_is_published IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'An eligible published trainer account is required.'
            USING ERRCODE = '42501';
    END IF;

    v_token_hash := extensions.digest(
        pg_catalog.convert_to(p_token, 'UTF8'),
        'sha256'
    );

    -- Create the link only if the trainer has no existing link.
    INSERT INTO private.trainer_referral_links (
        trainer_id,
        token_hash,
        is_active,
        created_at,
        updated_at,
        expires_at
    )
    VALUES (
        v_trainer_id,
        v_token_hash,
        true,
        pg_catalog.now(),
        pg_catalog.now(),
        NULL
    )
    ON CONFLICT (trainer_id)
    DO NOTHING
    RETURNING id INTO v_link_id;

    IF FOUND THEN
        RETURN v_link_id;
    END IF;

    -- An existing link must use the same token.
    SELECT
        referral_link.id,
        referral_link.token_hash
    INTO
        v_link_id,
        v_existing_hash
    FROM private.trainer_referral_links AS referral_link
    WHERE referral_link.trainer_id = v_trainer_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to retrieve the existing referral link.'
            USING ERRCODE = '55000';
    END IF;

    IF v_existing_hash IS DISTINCT FROM v_token_hash THEN
        RAISE EXCEPTION
            'A referral link already exists. Explicit regeneration is required to replace it.'
            USING ERRCODE = '55000';
    END IF;

    RETURN v_link_id;
END;
$function$;

ALTER FUNCTION public.register_trainer_referral_link(text)
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.register_trainer_referral_link(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.register_trainer_referral_link(text)
TO authenticated;


-- =========================================================
-- 2. EXPLICIT REFERRAL TOKEN REGENERATION
-- =========================================================

CREATE OR REPLACE FUNCTION public.rotate_trainer_referral_link(
    p_token text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_trainer_id uuid := auth.uid();
    v_role text;
    v_is_published boolean;
    v_token_hash bytea;
    v_link_id uuid;
BEGIN
    IF v_trainer_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_token IS NULL
       OR p_token !~ '^[a-f0-9]{64}$' THEN
        RAISE EXCEPTION 'Invalid referral token.'
            USING ERRCODE = '22023';
    END IF;

    SELECT
        profile.role,
        trainer_details.is_published
    INTO
        v_role,
        v_is_published
    FROM public.profiles AS profile
    JOIN public.trainer_profiles AS trainer_details
        ON trainer_details.user_id = profile.id
    WHERE profile.id = v_trainer_id
      AND profile.onboarding_completed = true
    FOR SHARE OF profile, trainer_details;

    IF NOT FOUND
       OR v_role IS DISTINCT FROM 'trainer'
       OR v_is_published IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'An eligible published trainer account is required.'
            USING ERRCODE = '42501';
    END IF;

    v_token_hash := extensions.digest(
        pg_catalog.convert_to(p_token, 'UTF8'),
        'sha256'
    );

    -- Regeneration is only allowed when an existing link exists.
    SELECT referral_link.id
    INTO v_link_id
    FROM private.trainer_referral_links AS referral_link
    WHERE referral_link.trainer_id = v_trainer_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No existing referral link is available to regenerate.'
            USING ERRCODE = 'P0002';
    END IF;

    -- Replace the hash. The previous token immediately stops resolving.
    UPDATE private.trainer_referral_links
    SET
        token_hash = v_token_hash,
        is_active = true,
        updated_at = pg_catalog.now(),
        expires_at = NULL
    WHERE id = v_link_id;

    RETURN v_link_id;
END;
$function$;

ALTER FUNCTION public.rotate_trainer_referral_link(text)
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.rotate_trainer_referral_link(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.rotate_trainer_referral_link(text)
TO authenticated;

COMMIT;
