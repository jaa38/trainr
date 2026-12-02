BEGIN;

-- =========================================================
-- TRAINR SPRINT 13
-- MIGRATION 2: PROGRESS PHOTO METADATA AND SHARING
-- =========================================================


-- =========================================================
-- 1. TRAINER ELIGIBILITY HELPER
-- Reproduces the verified remote function in migration
-- history so the schema remains reproducible.
-- =========================================================

CREATE OR REPLACE FUNCTION public.is_published_trainer(
    p_trainer_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.trainer_profiles AS tp
        JOIN public.profiles AS p
          ON p.id = tp.user_id
        WHERE tp.user_id = p_trainer_id
          AND tp.is_published = TRUE
          AND p.role = 'trainer'
          AND p.onboarding_completed = TRUE
    );
$function$;

REVOKE ALL ON FUNCTION public.is_published_trainer(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.is_published_trainer(uuid)
TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.is_current_user_gym_goer()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles AS profile
        WHERE profile.id = (SELECT auth.uid())
          AND profile.role = 'gym_goer'
    );
$function$;

REVOKE ALL ON FUNCTION private.is_current_user_gym_goer()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.is_current_user_gym_goer()
TO authenticated;



-- =========================================================
-- 2. PROGRESS PHOTO METADATA
-- Photos are private by default.
-- The application supplies progress_date using the user's
-- local date, rather than relying on the database timezone.
-- =========================================================

CREATE TABLE public.progress_photos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id uuid NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE RESTRICT,

    storage_path text NOT NULL UNIQUE,

    progress_date date NOT NULL,

    caption text,

    deleted_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT progress_photos_id_user_unique
        UNIQUE (id, user_id),

    CONSTRAINT progress_photos_storage_path_format_check
        CHECK (
            storage_path ~ (
                '^' || user_id::text || '/' ||
                id::text || '\.(jpg|jpeg|png|webp)$'
            )
        )
);

CREATE INDEX progress_photos_user_date_idx
ON public.progress_photos (
    user_id,
    progress_date DESC,
    id DESC
);

COMMENT ON TABLE public.progress_photos IS
    'Private gym-goer progress photo metadata. Trainer access requires an active explicit share.';

COMMENT ON COLUMN public.progress_photos.storage_path IS
    'Immutable private Storage object path in the progress-photos bucket.';

COMMENT ON COLUMN public.progress_photos.progress_date IS
    'User-selected local calendar date associated with the progress photo.';

COMMENT ON COLUMN public.progress_photos.deleted_at IS
    'Marks a photo as pending deletion. Storage deletion must succeed before metadata finalisation.';


-- =========================================================
-- 3. PROGRESS PHOTO SHARES
-- owner_id is intentionally included and constrained by
-- a composite FK to prevent ownership mismatches.
-- =========================================================

CREATE TABLE public.progress_photo_shares (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    photo_id uuid NOT NULL,

    owner_id uuid NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE CASCADE,

    trainer_id uuid NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE CASCADE,

    include_caption boolean NOT NULL DEFAULT FALSE,

    created_at timestamptz NOT NULL DEFAULT now(),

    revoked_at timestamptz,

    CONSTRAINT progress_photo_shares_photo_owner_fkey
        FOREIGN KEY (photo_id, owner_id)
        REFERENCES public.progress_photos(id, user_id)
        ON DELETE CASCADE,

    CONSTRAINT progress_photo_shares_photo_trainer_unique
        UNIQUE (photo_id, trainer_id),

    CONSTRAINT progress_photo_shares_owner_trainer_check
        CHECK (owner_id <> trainer_id)
);

CREATE INDEX progress_photo_shares_active_trainer_idx
ON public.progress_photo_shares (
    trainer_id,
    photo_id
)
WHERE revoked_at IS NULL;

CREATE INDEX progress_photo_shares_owner_idx
ON public.progress_photo_shares (
    owner_id,
    photo_id
);

COMMENT ON TABLE public.progress_photo_shares IS
    'Explicit, revocable sharing permissions between photo owners and eligible published trainers.';

COMMENT ON COLUMN public.progress_photo_shares.include_caption IS
    'Whether the photo owner explicitly permits the trainer to view its caption.';


-- =========================================================
-- 4. UPDATED_AT TRIGGER
-- =========================================================

CREATE OR REPLACE FUNCTION private.set_progress_photo_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.set_progress_photo_updated_at()
FROM PUBLIC, anon, authenticated;

CREATE TRIGGER set_progress_photo_updated_at
BEFORE UPDATE ON public.progress_photos
FOR EACH ROW
EXECUTE FUNCTION private.set_progress_photo_updated_at();


-- =========================================================
-- 5. ROW LEVEL SECURITY
-- Trainers do not receive direct SELECT access to
-- progress_photos. Their metadata is returned through a
-- restricted function that honours include_caption.
-- =========================================================

ALTER TABLE public.progress_photos
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.progress_photo_shares
ENABLE ROW LEVEL SECURITY;


-- Photo owners can view their own metadata.

CREATE POLICY "Owners can view their own progress photo metadata"
ON public.progress_photos
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    AND private.is_current_user_gym_goer()
);


-- Photo owners can insert their own metadata.

CREATE POLICY "Owners can create their own progress photo metadata"
ON public.progress_photos
FOR INSERT
TO authenticated
WITH CHECK (
    user_id = (SELECT auth.uid())
    AND private.is_current_user_gym_goer()
    AND deleted_at IS NULL
);


-- Photo owners can update their own metadata.
-- Column-level grants below restrict updates to date/caption.

CREATE POLICY "Owners can update their own progress photo metadata"
ON public.progress_photos
FOR UPDATE
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    AND private.is_current_user_gym_goer()
    AND deleted_at IS NULL
)
WITH CHECK (
    user_id = (SELECT auth.uid())
    AND private.is_current_user_gym_goer()
    AND deleted_at IS NULL
);


-- Owners can view their own sharing records.
-- Trainers receive shared metadata through the RPC function.

CREATE POLICY "Owners can view their own progress photo shares"
ON public.progress_photo_shares
FOR SELECT
TO authenticated
USING (
    owner_id = (SELECT auth.uid())
    AND private.is_current_user_gym_goer()
);


-- =========================================================
-- 6. TABLE PRIVILEGES
-- No direct metadata DELETE.
-- No direct INSERT/UPDATE/DELETE on sharing records.
-- =========================================================

REVOKE ALL ON public.progress_photos
FROM anon, authenticated;

REVOKE ALL ON public.progress_photo_shares
FROM anon, authenticated;

GRANT SELECT ON public.progress_photos
TO authenticated;

GRANT INSERT (
    id,
    user_id,
    storage_path,
    progress_date,
    caption
)
ON public.progress_photos
TO authenticated;

GRANT UPDATE (
    progress_date,
    caption
)
ON public.progress_photos
TO authenticated;

GRANT SELECT ON public.progress_photo_shares
TO authenticated;


-- =========================================================
-- 7. STORAGE ACCESS HELPERS
-- SECURITY DEFINER avoids recursive RLS evaluation when
-- Storage policies check private metadata and share records.
-- =========================================================

CREATE OR REPLACE FUNCTION private.can_upload_progress_photo_storage(
    p_storage_path text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.progress_photos AS photo
        WHERE photo.storage_path = p_storage_path
          AND photo.user_id = (SELECT auth.uid())
          AND private.is_current_user_gym_goer()
          AND photo.deleted_at IS NULL
    );
$function$;


CREATE OR REPLACE FUNCTION private.can_view_progress_photo_storage(
    p_storage_path text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.progress_photos AS photo
        WHERE photo.storage_path = p_storage_path
          AND (
              (
                  photo.user_id = (SELECT auth.uid())
                  AND private.is_current_user_gym_goer()
              )
              OR (
                  photo.deleted_at IS NULL
                  AND EXISTS (
                      SELECT 1
                      FROM public.progress_photo_shares AS share
                      WHERE share.photo_id = photo.id
                        AND share.owner_id = photo.user_id
                        AND share.trainer_id = (SELECT auth.uid())
                        AND share.revoked_at IS NULL
                        AND public.is_published_trainer(
                            (SELECT auth.uid())
                        )
                  )
              )
          )
    );
$function$;


CREATE OR REPLACE FUNCTION private.can_delete_progress_photo_storage(
    p_storage_path text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.progress_photos AS photo
        WHERE photo.storage_path = p_storage_path
          AND photo.user_id = (SELECT auth.uid())
          AND private.is_current_user_gym_goer()
          AND photo.deleted_at IS NOT NULL
    );
$function$;


GRANT USAGE ON SCHEMA private TO authenticated;

REVOKE ALL ON FUNCTION private.can_upload_progress_photo_storage(text)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION private.can_view_progress_photo_storage(text)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION private.can_delete_progress_photo_storage(text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION private.can_upload_progress_photo_storage(text)
TO authenticated;

GRANT EXECUTE ON FUNCTION private.can_view_progress_photo_storage(text)
TO authenticated;

GRANT EXECUTE ON FUNCTION private.can_delete_progress_photo_storage(text)
TO authenticated;


-- =========================================================
-- 8. REPLACE MIGRATION 1 STORAGE POLICIES
-- Upload requires a matching metadata record.
-- Reads permit owner or actively authorised trainer.
-- Delete requires the metadata deletion workflow first.
-- =========================================================

DROP POLICY IF EXISTS "Users can upload their own progress photos"
ON storage.objects;

CREATE POLICY "Users can upload their own progress photos"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
    bucket_id = 'progress-photos'
    AND private.can_upload_progress_photo_storage(name)
);


DROP POLICY IF EXISTS "Users can view their own progress photos"
ON storage.objects;

CREATE POLICY "Users can view their own or shared progress photos"
ON storage.objects
FOR SELECT
TO authenticated
USING (
    bucket_id = 'progress-photos'
    AND private.can_view_progress_photo_storage(name)
);


DROP POLICY IF EXISTS "Users can delete their own progress photos"
ON storage.objects;

CREATE POLICY "Owners can delete photos marked for deletion"
ON storage.objects
FOR DELETE
TO authenticated
USING (
    bucket_id = 'progress-photos'
    AND private.can_delete_progress_photo_storage(name)
);


-- =========================================================
-- 9. CREATE OR REACTIVATE PHOTO SHARE
-- A booking is not required.
-- The caller must own the photo.
-- The selected trainer must be eligible and published.
-- =========================================================

CREATE OR REPLACE FUNCTION public.create_progress_photo_share(
    p_photo_id uuid,
    p_trainer_id uuid,
    p_include_caption boolean DEFAULT FALSE
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_owner_id uuid;
    v_share_id uuid;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can share progress photos';
    END IF;

    IF p_trainer_id IS NULL OR p_trainer_id = auth.uid() THEN
        RAISE EXCEPTION 'Invalid trainer selection';
    END IF;

    SELECT photo.user_id
    INTO v_owner_id
    FROM public.progress_photos AS photo
    WHERE photo.id = p_photo_id
      AND photo.user_id = auth.uid()
      AND photo.deleted_at IS NULL
    FOR UPDATE;

    IF v_owner_id IS NULL THEN
        RAISE EXCEPTION 'Progress photo not found or unavailable';
    END IF;

    IF NOT public.is_published_trainer(p_trainer_id) THEN
        RAISE EXCEPTION 'Selected trainer is not eligible for sharing';
    END IF;

    INSERT INTO public.progress_photo_shares (
        photo_id,
        owner_id,
        trainer_id,
        include_caption
    )
    VALUES (
        p_photo_id,
        v_owner_id,
        p_trainer_id,
        COALESCE(p_include_caption, FALSE)
    )
    ON CONFLICT (photo_id, trainer_id)
    DO UPDATE SET
        include_caption = EXCLUDED.include_caption,
        revoked_at = NULL
    RETURNING id INTO v_share_id;

    RETURN v_share_id;
END;
$function$;


-- =========================================================
-- 10. REVOKE PHOTO SHARE
-- =========================================================

CREATE OR REPLACE FUNCTION public.revoke_progress_photo_share(
    p_photo_id uuid,
    p_trainer_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_rows_updated integer;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can revoke progress-photo shares';
    END IF;

    UPDATE public.progress_photo_shares
    SET revoked_at = COALESCE(revoked_at, now())
    WHERE photo_id = p_photo_id
      AND trainer_id = p_trainer_id
      AND owner_id = auth.uid();

    GET DIAGNOSTICS v_rows_updated = ROW_COUNT;

    RETURN v_rows_updated > 0;
END;
$function$;


-- =========================================================
-- 11. TRAINER-FACING SHARED PHOTO METADATA
-- Caption is returned only with explicit consent.
-- Trainers cannot query the underlying photo table directly.
-- =========================================================

CREATE OR REPLACE FUNCTION public.get_shared_progress_photos()
RETURNS TABLE (
    photo_id uuid,
    owner_id uuid,
    storage_path text,
    progress_date date,
    caption text,
    shared_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
    SELECT
        photo.id,
        photo.user_id,
        photo.storage_path,
        photo.progress_date,
        CASE
            WHEN share.include_caption THEN photo.caption
            ELSE NULL
        END,
        share.created_at
    FROM public.progress_photo_shares AS share
    JOIN public.progress_photos AS photo
      ON photo.id = share.photo_id
     AND photo.user_id = share.owner_id
    WHERE share.trainer_id = (SELECT auth.uid())
      AND share.revoked_at IS NULL
      AND photo.deleted_at IS NULL
      AND public.is_published_trainer((SELECT auth.uid()));
$function$;


-- =========================================================
-- 12. REQUEST PHOTO DELETION
-- Marks the photo unavailable, revokes all shares and
-- returns the Storage path for deletion through the
-- authenticated Supabase Storage API.
-- =========================================================

CREATE OR REPLACE FUNCTION public.request_progress_photo_deletion(
    p_photo_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_storage_path text;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can delete progress photos';
    END IF;

    UPDATE public.progress_photos
    SET deleted_at = COALESCE(deleted_at, now())
    WHERE id = p_photo_id
      AND user_id = auth.uid()
    RETURNING storage_path INTO v_storage_path;

    IF v_storage_path IS NULL THEN
        RAISE EXCEPTION 'Progress photo not found';
    END IF;

    UPDATE public.progress_photo_shares
    SET revoked_at = COALESCE(revoked_at, now())
    WHERE photo_id = p_photo_id
      AND owner_id = auth.uid();

    RETURN v_storage_path;
END;
$function$;


-- =========================================================
-- 13. FINALISE PHOTO DELETION
-- The Storage object must already be absent.
-- If Storage deletion fails, metadata remains for retry.
-- =========================================================

CREATE OR REPLACE FUNCTION public.finalize_progress_photo_deletion(
    p_photo_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_storage_path text;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required';
    END IF;

    IF NOT private.is_current_user_gym_goer() THEN
        RAISE EXCEPTION 'Only gym-goers can finalise progress-photo deletion';
    END IF;

    SELECT photo.storage_path
    INTO v_storage_path
    FROM public.progress_photos AS photo
    WHERE photo.id = p_photo_id
      AND photo.user_id = auth.uid()
      AND photo.deleted_at IS NOT NULL
    FOR UPDATE;

    IF v_storage_path IS NULL THEN
        RAISE EXCEPTION 'Photo is not pending deletion';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM storage.objects AS object
        WHERE object.bucket_id = 'progress-photos'
          AND object.name = v_storage_path
    ) THEN
        RAISE EXCEPTION 'Storage object still exists; deletion cannot be finalised';
    END IF;

    DELETE FROM public.progress_photos
    WHERE id = p_photo_id
      AND user_id = auth.uid()
      AND deleted_at IS NOT NULL;

    RETURN FOUND;
END;
$function$;


-- =========================================================
-- 14. FUNCTION EXECUTION PRIVILEGES
-- Only authenticated callers can invoke user-facing RPCs.
-- =========================================================

REVOKE ALL ON FUNCTION public.create_progress_photo_share(uuid, uuid, boolean)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.revoke_progress_photo_share(uuid, uuid)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.get_shared_progress_photos()
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.request_progress_photo_deletion(uuid)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.finalize_progress_photo_deletion(uuid)
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION public.create_progress_photo_share(uuid, uuid, boolean)
TO authenticated;

GRANT EXECUTE ON FUNCTION public.revoke_progress_photo_share(uuid, uuid)
TO authenticated;

GRANT EXECUTE ON FUNCTION public.get_shared_progress_photos()
TO authenticated;

GRANT EXECUTE ON FUNCTION public.request_progress_photo_deletion(uuid)
TO authenticated;

GRANT EXECUTE ON FUNCTION public.finalize_progress_photo_deletion(uuid)
TO authenticated;


COMMIT;