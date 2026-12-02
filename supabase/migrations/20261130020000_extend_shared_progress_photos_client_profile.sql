BEGIN;

-- The return structure is changing, so PostgreSQL requires the
-- existing function to be dropped before it can be recreated.
DROP FUNCTION IF EXISTS public.get_shared_progress_photos();

CREATE FUNCTION public.get_shared_progress_photos()
RETURNS TABLE (
    photo_id uuid,
    owner_id uuid,
    storage_path text,
    progress_date date,
    caption text,
    shared_at timestamptz,
    client_first_name text,
    client_last_name text,
    client_avatar_url text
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
        share.created_at,
        owner_profile.first_name,
        owner_profile.last_name,
        owner_profile.avatar_url
    FROM public.progress_photo_shares AS share
    JOIN public.progress_photos AS photo
      ON photo.id = share.photo_id
     AND photo.user_id = share.owner_id
    JOIN public.profiles AS owner_profile
      ON owner_profile.id = photo.user_id
    WHERE share.trainer_id = (SELECT auth.uid())
      AND share.revoked_at IS NULL
      AND photo.deleted_at IS NULL
      AND public.is_published_trainer((SELECT auth.uid()));
$function$;

REVOKE ALL ON FUNCTION public.get_shared_progress_photos()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_shared_progress_photos()
TO authenticated;

COMMIT;
