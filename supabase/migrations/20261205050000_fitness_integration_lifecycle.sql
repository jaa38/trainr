
-- ============================================================
-- TRAINR: Fitness Integration Lifecycle
-- Sprint 15 — Connection State, Audit and Data Deletion
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. Current integration connection state
-- ------------------------------------------------------------

CREATE TABLE public.fitness_integrations (
    user_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    provider text NOT NULL,
    status text NOT NULL DEFAULT 'disconnected',
    connected_at timestamptz,
    disconnected_at timestamptz,
    last_synced_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT fitness_integrations_pkey
        PRIMARY KEY (user_id, provider),
    CONSTRAINT fitness_integrations_provider_valid
        CHECK (provider IN ('apple_health', 'health_connect')),
    CONSTRAINT fitness_integrations_status_valid
        CHECK (status IN ('connected', 'disconnected')),
    CONSTRAINT fitness_integrations_status_timestamps_valid
        CHECK (
            (status = 'connected'
                AND connected_at IS NOT NULL
                AND disconnected_at IS NULL)
            OR
            (status = 'disconnected'
                AND disconnected_at IS NOT NULL)
        )
);

CREATE INDEX fitness_integrations_provider_status_idx
    ON public.fitness_integrations (provider, status);

COMMENT ON TABLE public.fitness_integrations IS
    'TRAINR connection state only. This does not assert that the operating system has granted health-data read permission.';


-- ------------------------------------------------------------
-- 2. Append-only lifecycle audit history
-- ------------------------------------------------------------

CREATE TABLE public.fitness_integration_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    provider text NOT NULL,
    event_type text NOT NULL,
    imported_count integer,
    deleted_count integer,
    created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT fitness_integration_audit_provider_valid
        CHECK (provider IN ('apple_health', 'health_connect')),
    CONSTRAINT fitness_integration_audit_event_valid
        CHECK (event_type IN (
            'permission_request_started',
            'permission_request_completed',
            'permission_request_failed',
            'connected',
            'disconnected',
            'sync_completed',
            'sync_failed',
            'anchor_recovered',
            'imported_workouts_deleted'
        )),
    CONSTRAINT fitness_integration_audit_imported_count_valid
        CHECK (imported_count IS NULL OR imported_count >= 0),
    CONSTRAINT fitness_integration_audit_deleted_count_valid
        CHECK (deleted_count IS NULL OR deleted_count >= 0)
);

CREATE INDEX fitness_integration_audit_user_provider_idx
    ON public.fitness_integration_audit_logs
        (user_id, provider, created_at DESC);

COMMENT ON TABLE public.fitness_integration_audit_logs IS
    'Append-only lifecycle audit history. Contains no health measurements, workout details, access tokens or provider anchors. Audit records are deleted when the owning profile is deleted.';


-- ------------------------------------------------------------
-- 3. Append-only protection with account-deletion cascade
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.protect_fitness_integration_audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    -- Permit deletion only when the owning profile no longer exists.
    -- This supports the profiles.user_id ON DELETE CASCADE relationship.
    IF TG_OP = 'DELETE'
       AND NOT EXISTS (
           SELECT 1
           FROM public.profiles AS profile
           WHERE profile.id = OLD.user_id
       ) THEN
        RETURN OLD;
    END IF;

    RAISE EXCEPTION 'Fitness integration audit records cannot be modified.'
        USING ERRCODE = '42501';
END;
$function$;

ALTER FUNCTION public.protect_fitness_integration_audit_log()
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.protect_fitness_integration_audit_log()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER fitness_integration_audit_logs_append_only
BEFORE UPDATE OR DELETE
ON public.fitness_integration_audit_logs
FOR EACH ROW
EXECUTE FUNCTION public.protect_fitness_integration_audit_log();


-- ------------------------------------------------------------
-- 4. Row-level security and privileges
-- ------------------------------------------------------------

ALTER TABLE public.fitness_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fitness_integration_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.fitness_integrations,
    public.fitness_integration_audit_logs
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.fitness_integrations TO authenticated;

CREATE POLICY fitness_integrations_read_own
ON public.fitness_integrations
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));

GRANT ALL ON TABLE
    public.fitness_integrations,
    public.fitness_integration_audit_logs
TO service_role;


-- ------------------------------------------------------------
-- 5. Remove direct client writes to imported workouts
-- ------------------------------------------------------------

DROP POLICY IF EXISTS
    "Users insert their own imported fitness workouts"
ON public.imported_fitness_workouts;

DROP POLICY IF EXISTS
    "Users update their own imported fitness workouts"
ON public.imported_fitness_workouts;

DROP POLICY IF EXISTS
    "Users delete their own imported fitness workouts"
ON public.imported_fitness_workouts;

REVOKE INSERT, UPDATE, DELETE
ON TABLE public.imported_fitness_workouts
FROM PUBLIC, anon, authenticated;

GRANT SELECT
ON TABLE public.imported_fitness_workouts
TO authenticated;


-- ------------------------------------------------------------
-- 6. Connect an integration (idempotent)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.connect_fitness_integration(
    p_provider text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid;
    v_changed integer;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_provider IS NULL
       OR p_provider NOT IN ('apple_health', 'health_connect') THEN
        RAISE EXCEPTION 'Unsupported fitness integration provider.'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = v_user_id
          AND p.role IN ('gym_goer', 'trainer')
    ) THEN
        RAISE EXCEPTION 'Eligible TRAINR profile required.'
            USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.fitness_integrations (
        user_id, provider, status,
        connected_at, disconnected_at, updated_at
    )
    VALUES (
        v_user_id, p_provider, 'connected',
        transaction_timestamp(), NULL, transaction_timestamp()
    )
    ON CONFLICT (user_id, provider)
    DO UPDATE SET
        status = 'connected',
        connected_at = transaction_timestamp(),
        disconnected_at = NULL,
        updated_at = transaction_timestamp()
    WHERE public.fitness_integrations.status <> 'connected';

    GET DIAGNOSTICS v_changed = ROW_COUNT;

    IF v_changed > 0 THEN
        INSERT INTO public.fitness_integration_audit_logs (
            user_id, provider, event_type
        )
        VALUES (v_user_id, p_provider, 'connected');
    END IF;
END;
$function$;

ALTER FUNCTION public.connect_fitness_integration(text) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.connect_fitness_integration(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.connect_fitness_integration(text)
TO authenticated;


-- ------------------------------------------------------------
-- 7. Disconnect an integration (idempotent)
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.disconnect_fitness_integration(
    p_provider text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid;
    v_changed integer;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_provider IS NULL
       OR p_provider NOT IN ('apple_health', 'health_connect') THEN
        RAISE EXCEPTION 'Unsupported fitness integration provider.'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = v_user_id
          AND p.role IN ('gym_goer', 'trainer')
    ) THEN
        RAISE EXCEPTION 'Eligible TRAINR profile required.'
            USING ERRCODE = '42501';
    END IF;

    -- A missing row already means disconnected.
    -- Updating the existing row obtains the same lock used by sync.
    UPDATE public.fitness_integrations
    SET status = 'disconnected',
        disconnected_at = transaction_timestamp(),
        updated_at = transaction_timestamp()
    WHERE user_id = v_user_id
      AND provider = p_provider
      AND status = 'connected';

    GET DIAGNOSTICS v_changed = ROW_COUNT;

    IF v_changed > 0 THEN
        INSERT INTO public.fitness_integration_audit_logs (
            user_id, provider, event_type
        )
        VALUES (v_user_id, p_provider, 'disconnected');
    END IF;
END;
$function$;

ALTER FUNCTION public.disconnect_fitness_integration(text) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.disconnect_fitness_integration(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.disconnect_fitness_integration(text)
TO authenticated;


-- ------------------------------------------------------------
-- 8. Record non-sensitive lifecycle events
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_fitness_integration_event(
    p_provider text,
    p_event_type text,
    p_imported_count integer DEFAULT NULL,
    p_deleted_count integer DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_provider IS NULL
       OR p_provider NOT IN ('apple_health', 'health_connect') THEN
        RAISE EXCEPTION 'Unsupported fitness integration provider.'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = v_user_id
          AND p.role IN ('gym_goer', 'trainer')
    ) THEN
        RAISE EXCEPTION 'Eligible TRAINR profile required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_event_type IS NULL
       OR p_event_type NOT IN (
           'permission_request_started',
           'permission_request_completed',
           'permission_request_failed',
           'sync_failed'
       ) THEN
        RAISE EXCEPTION 'Unsupported fitness integration event.'
            USING ERRCODE = '22023';
    END IF;

    IF p_imported_count IS NOT NULL AND p_imported_count < 0 THEN
        RAISE EXCEPTION 'Imported count cannot be negative.'
            USING ERRCODE = '22023';
    END IF;

    IF p_deleted_count IS NOT NULL AND p_deleted_count < 0 THEN
        RAISE EXCEPTION 'Deleted count cannot be negative.'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.fitness_integration_audit_logs (
        user_id, provider, event_type,
        imported_count, deleted_count
    )
    VALUES (
        v_user_id, p_provider, p_event_type,
        p_imported_count, p_deleted_count
    );
END;
$function$;

ALTER FUNCTION public.record_fitness_integration_event(
    text, text, integer, integer
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.record_fitness_integration_event(
    text, text, integer, integer
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.record_fitness_integration_event(
    text, text, integer, integer
)
TO authenticated;


-- ------------------------------------------------------------
-- 9. Transactional Apple Health workout persistence
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.persist_apple_health_workout_changes(
    p_workouts jsonb,
    p_deleted_provider_record_ids text[],
    p_anchor_recovered boolean DEFAULT false
)
RETURNS TABLE (
    imported_count integer,
    deleted_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid;
    v_status text;
    v_imported_count integer := 0;
    v_deleted_count integer := 0;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = v_user_id
          AND p.role IN ('gym_goer', 'trainer')
    ) THEN
        RAISE EXCEPTION 'Eligible TRAINR profile required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_workouts IS NULL OR jsonb_typeof(p_workouts) <> 'array' THEN
        RAISE EXCEPTION 'Workout changes must be a JSON array.'
            USING ERRCODE = '22023';
    END IF;

    IF p_deleted_provider_record_ids IS NULL THEN
        RAISE EXCEPTION 'Deleted provider record IDs must be supplied.'
            USING ERRCODE = '22023';
    END IF;

    IF p_anchor_recovered IS NULL THEN
        RAISE EXCEPTION 'Anchor recovery flag must be supplied.'
            USING ERRCODE = '22023';
    END IF;

    -- Lock the integration row. Disconnect updates this same row,
    -- serialising disconnect against this complete persistence transaction.
    SELECT integration.status
    INTO v_status
    FROM public.fitness_integrations AS integration
    WHERE integration.user_id = v_user_id
      AND integration.provider = 'apple_health'
    FOR UPDATE;

    IF NOT FOUND OR v_status <> 'connected' THEN
        RAISE EXCEPTION 'Apple Health is disconnected.'
            USING ERRCODE = '55000';
    END IF;

    -- Reject duplicate IDs in a single batch because PostgreSQL cannot
    -- update the same conflict target more than once in one INSERT.
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_workouts) AS w(
            provider_record_id text
        )
        GROUP BY w.provider_record_id
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Workout batch contains duplicate provider record IDs.'
            USING ERRCODE = '22023';
    END IF;

    DELETE FROM public.imported_fitness_workouts AS existing
    WHERE existing.user_id = v_user_id
      AND existing.provider = 'apple_health'
      AND existing.provider_record_id = ANY(
          p_deleted_provider_record_ids
      );

    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    INSERT INTO public.imported_fitness_workouts (
        user_id,
        provider,
        provider_record_id,
        activity_type,
        started_at,
        ended_at,
        duration_seconds,
        energy_kcal,
        distance_meters,
        source_metadata,
        updated_at
    )
    SELECT
        v_user_id,
        'apple_health',
        w.provider_record_id,
        w.activity_type,
        w.started_at,
        w.ended_at,
        w.duration_seconds,
        w.energy_kcal,
        w.distance_meters,
        COALESCE(w.source_metadata, '{}'::jsonb),
        COALESCE(w.updated_at, transaction_timestamp())
    FROM jsonb_to_recordset(p_workouts) AS w(
        provider_record_id text,
        activity_type text,
        started_at timestamptz,
        ended_at timestamptz,
        duration_seconds numeric,
        energy_kcal numeric,
        distance_meters numeric,
        source_metadata jsonb,
        updated_at timestamptz
    )
    ON CONFLICT (user_id, provider, provider_record_id)
    DO UPDATE SET
        activity_type = EXCLUDED.activity_type,
        started_at = EXCLUDED.started_at,
        ended_at = EXCLUDED.ended_at,
        duration_seconds = EXCLUDED.duration_seconds,
        energy_kcal = EXCLUDED.energy_kcal,
        distance_meters = EXCLUDED.distance_meters,
        source_metadata = EXCLUDED.source_metadata,
        updated_at = EXCLUDED.updated_at;

    GET DIAGNOSTICS v_imported_count = ROW_COUNT;

    UPDATE public.fitness_integrations
    SET last_synced_at = transaction_timestamp(),
        updated_at = transaction_timestamp()
    WHERE user_id = v_user_id
      AND provider = 'apple_health';

    INSERT INTO public.fitness_integration_audit_logs (
        user_id, provider, event_type,
        imported_count, deleted_count
    )
    VALUES (
        v_user_id, 'apple_health', 'sync_completed',
        v_imported_count, v_deleted_count
    );

    IF p_anchor_recovered THEN
        INSERT INTO public.fitness_integration_audit_logs (
            user_id, provider, event_type
        )
        VALUES (
            v_user_id, 'apple_health', 'anchor_recovered'
        );
    END IF;

    RETURN QUERY SELECT v_imported_count, v_deleted_count;
END;
$function$;

ALTER FUNCTION public.persist_apple_health_workout_changes(
    jsonb, text[], boolean
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.persist_apple_health_workout_changes(
    jsonb, text[], boolean
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.persist_apple_health_workout_changes(
    jsonb, text[], boolean
)
TO authenticated;


-- ------------------------------------------------------------
-- 10. Explicit deletion of imported provider workouts
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.delete_imported_fitness_workouts(
    p_provider text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid;
    v_status text;
    v_deleted_count integer := 0;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_provider IS NULL
       OR p_provider NOT IN ('apple_health', 'health_connect') THEN
        RAISE EXCEPTION 'Unsupported fitness integration provider.'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = v_user_id
          AND p.role IN ('gym_goer', 'trainer')
    ) THEN
        RAISE EXCEPTION 'Eligible TRAINR profile required.'
            USING ERRCODE = '42501';
    END IF;

    -- Use the same lock as sync and disconnect when a state row exists.
    SELECT integration.status
    INTO v_status
    FROM public.fitness_integrations AS integration
    WHERE integration.user_id = v_user_id
      AND integration.provider = p_provider
    FOR UPDATE;

    DELETE FROM public.imported_fitness_workouts
    WHERE user_id = v_user_id
      AND provider = p_provider;

    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    INSERT INTO public.fitness_integration_audit_logs (
        user_id, provider, event_type, deleted_count
    )
    VALUES (
        v_user_id, p_provider,
        'imported_workouts_deleted', v_deleted_count
    );

    RETURN v_deleted_count;
END;
$function$;

ALTER FUNCTION public.delete_imported_fitness_workouts(text)
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.delete_imported_fitness_workouts(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.delete_imported_fitness_workouts(text)
TO authenticated;


COMMIT;
