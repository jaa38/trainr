BEGIN;

-- =========================================================
-- TRAINR SPRINT 13
-- MIGRATION 1: PRIVATE PROGRESS PHOTO STORAGE
-- =========================================================

-- 1. Create a private Storage bucket.
-- Fail if the bucket already exists rather than silently
-- changing an existing bucket's configuration.

INSERT INTO storage.buckets (
    id,
    name,
    public,
    file_size_limit,
    allowed_mime_types
)
VALUES (
    'progress-photos',
    'progress-photos',
    FALSE,
    5242880,
    ARRAY[
        'image/jpeg',
        'image/png',
        'image/webp'
    ]::text[]
);

-- 2. Owner-only uploads.
-- Expected object path: {auth.uid()}/{photo_id}.{extension}

CREATE POLICY "Users can upload their own progress photos"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
    bucket_id = 'progress-photos'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND array_length(storage.foldername(name), 1) = 1
);

-- 3. Owner-only reads.

CREATE POLICY "Users can view their own progress photos"
ON storage.objects
FOR SELECT
TO authenticated
USING (
    bucket_id = 'progress-photos'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND array_length(storage.foldername(name), 1) = 1
);

-- 4. Owner-only deletion.

CREATE POLICY "Users can delete their own progress photos"
ON storage.objects
FOR DELETE
TO authenticated
USING (
    bucket_id = 'progress-photos'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND array_length(storage.foldername(name), 1) = 1
);

COMMIT;
