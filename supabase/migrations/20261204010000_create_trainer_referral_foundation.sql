
BEGIN;

-- ============================================================================
-- TRAINR — TRAINER REFERRAL FOUNDATION
--
-- 1. Store SHA-256 hashes, never raw referral tokens.
-- 2. Allow trainers to register or explicitly rotate their own link.
-- 3. Resolve links only for authenticated gym-goers.
-- 4. Reject self-referrals and ineligible trainers.
-- 5. Deduplicate visits within a visitor session.
-- 6. Keep referral records inaccessible through direct client queries.
-- ============================================================================


-- ============================================================================
-- 1. PRIVATE REFERRAL TABLES
-- ============================================================================

CREATE TABLE private.trainer_referral_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    trainer_id uuid NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE CASCADE,

    token_hash bytea NOT NULL,

    is_active boolean NOT NULL DEFAULT true,

    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),

    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),

    expires_at timestamptz,

    CONSTRAINT trainer_referral_links_unique_trainer
        UNIQUE (trainer_id),

    CONSTRAINT trainer_referral_links_unique_token_hash
        UNIQUE (token_hash),

    CONSTRAINT trainer_referral_links_hash_length
        CHECK (pg_catalog.octet_length(token_hash) = 32),

    CONSTRAINT trainer_referral_links_expiry
        CHECK (expires_at IS NULL OR expires_at > created_at)
);

ALTER TABLE private.trainer_referral_links OWNER TO postgres;

CREATE TABLE private.trainer_referral_visits (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    referral_link_id uuid NOT NULL
        REFERENCES private.trainer_referral_links(id)
        ON DELETE CASCADE,

    visitor_id uuid NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    visit_session_id uuid NOT NULL,

    visited_at timestamptz NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT trainer_referral_visits_unique_session
        UNIQUE (referral_link_id, visitor_id, visit_session_id)
);

ALTER TABLE private.trainer_referral_visits OWNER TO postgres;

CREATE INDEX trainer_referral_visits_trainer_session_idx
    ON private.trainer_referral_visits (
        referral_link_id,
        visited_at DESC
    );

ALTER TABLE private.trainer_referral_links
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.trainer_referral_visits
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private.trainer_referral_links
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON TABLE private.trainer_referral_visits
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================================
-- 2. REGISTER OR ROTATE A TRAINER REFERRAL TOKEN
-- ============================================================================
--
-- The client supplies a cryptographically generated 64-character token.
-- Only its SHA-256 hash is persisted.
--
-- Calling this RPC again replaces the previous token. The application must
-- only call it for initial registration or an explicitly confirmed rotation.
-- ============================================================================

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
    DO UPDATE SET
        token_hash = EXCLUDED.token_hash,
        is_active = true,
        created_at = pg_catalog.now(),
        updated_at = pg_catalog.now(),
        expires_at = NULL
    RETURNING id INTO v_link_id;

    RETURN v_link_id;
END;
$function$;

ALTER FUNCTION public.register_trainer_referral_link(text)
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.register_trainer_referral_link(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.register_trainer_referral_link(text)
TO authenticated;


-- ============================================================================
-- 3. RESOLVE A REFERRAL AND RECORD AN ELIGIBLE VISIT
-- ============================================================================
--
-- Only authenticated gym-goers can record visits.
-- A repeated request using the same visit_session_id is deduplicated.
-- Self-referrals and unavailable trainer links return NULL.
--
-- The RPC returns only the trainer UUID needed for navigation.
-- It does not return private referral records or token hashes.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resolve_trainer_referral(
    p_token text,
    p_visit_session_id uuid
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
       OR p_visit_session_id IS NULL THEN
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

ALTER FUNCTION public.resolve_trainer_referral(text, uuid)
    OWNER TO postgres;

REVOKE ALL ON FUNCTION public.resolve_trainer_referral(text, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.resolve_trainer_referral(text, uuid)
TO authenticated;


COMMIT;
