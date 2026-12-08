-- ============================================================
-- TRAINR: Imported daily fitness steps persistence
-- Apple Health + Google Health Connect
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. Imported daily step summaries
-- ------------------------------------------------------------

CREATE TABLE public.imported_fitness_steps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    provider text NOT NULL,
    recorded_date date NOT NULL,
    value numeric NOT NULL,
    unit text NOT NULL DEFAULT 'count',
    source_metadata jsonb NOT NULL DEFAULT '{"sources":[]}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT imported_fitness_steps_provider_valid
        CHECK (provider IN ('apple_health', 'health_connect')),
    CONSTRAINT imported_fitness_steps_value_valid
        CHECK (value >= 0),
    CONSTRAINT imported_fitness_steps_unit_valid
        CHECK (unit = 'count'),
    CONSTRAINT imported_fitness_steps_source_metadata_valid
        CHECK (
            jsonb_typeof(source_metadata) = 'object'
            AND jsonb_typeof(source_metadata -> 'sources')
                IS NOT DISTINCT FROM 'array'
        ),
    CONSTRAINT imported_fitness_steps_user_provider_date_key
        UNIQUE (user_id, provider, recorded_date)
);

CREATE INDEX imported_fitness_steps_user_date_idx
    ON public.imported_fitness_steps (user_id, recorded_date DESC);

CREATE INDEX imported_fitness_steps_user_provider_idx
    ON public.imported_fitness_steps (user_id, provider);

COMMENT ON TABLE public.imported_fitness_steps IS
    'Provider-imported daily step totals. Kept separate from manually entered fitness progress measurements.';

COMMENT ON COLUMN public.imported_fitness_steps.recorded_date IS
    'Provider local calendar date. Stored as a date without timezone conversion.';

COMMENT ON COLUMN public.imported_fitness_steps.source_metadata IS
    'Provider source metadata for the daily aggregate, including all contributing sources.';


-- ------------------------------------------------------------
-- 2. RLS and client privileges
-- ------------------------------------------------------------

ALTER TABLE public.imported_fitness_steps ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.imported_fitness_steps
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.imported_fitness_steps TO authenticated;
GRANT ALL ON TABLE public.imported_fitness_steps TO service_role;

CREATE POLICY imported_fitness_steps_read_own
ON public.imported_fitness_steps
FOR SELECT
TO authenticated
USING (user_id = (SELECT auth.uid()));


-- ------------------------------------------------------------
-- 3. Extend lifecycle audit event types
-- ------------------------------------------------------------

ALTER TABLE public.fitness_integration_audit_logs
DROP CONSTRAINT fitness_integration_audit_event_valid;

ALTER TABLE public.fitness_integration_audit_logs
ADD CONSTRAINT fitness_integration_audit_event_valid
CHECK (event_type IN (
    'permission_request_started',
    'permission_request_completed',
    'permission_request_failed',
    'connected',
    'disconnected',
    'sync_completed',
    'sync_failed',
    'anchor_recovered',
    'imported_workouts_deleted',
    'steps_sync_completed',
    'imported_steps_deleted'
));


-- ------------------------------------------------------------
-- 4. Persist imported daily step summaries
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.persist_imported_fitness_steps(
    p_provider text,
    p_steps jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_user_id uuid;
    v_status text;
    v_imported_count integer := 0;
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

    IF p_steps IS NULL OR jsonb_typeof(p_steps) <> 'array' THEN
        RAISE EXCEPTION 'Step summaries must be supplied as a JSON array.'
            USING ERRCODE = '22023';
    END IF;

    -- Validate the input structure before casting individual fields.
    IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_steps) AS entry(value)
        WHERE jsonb_typeof(entry.value) IS DISTINCT FROM 'object'
           OR jsonb_typeof(entry.value -> 'date') IS DISTINCT FROM 'string'
           OR jsonb_typeof(entry.value -> 'value') IS DISTINCT FROM 'number'
           OR jsonb_typeof(entry.value -> 'unit') IS DISTINCT FROM 'string'
           OR entry.value ->> 'unit' IS DISTINCT FROM 'count'
           OR jsonb_typeof(entry.value -> 'source') IS DISTINCT FROM 'array'
           OR EXISTS (
                SELECT 1
                FROM jsonb_array_elements(entry.value -> 'source') AS source(value)
                WHERE jsonb_typeof(source.value) IS DISTINCT FROM 'object'
           )
    ) THEN
        RAISE EXCEPTION 'One or more step summaries have an invalid structure.'
            USING ERRCODE = '22023';
    END IF;

    -- Validate date format and numeric values.
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_steps) AS s(
            "date" text,
            value numeric
        )
        WHERE s."date" IS NULL
           OR s."date" !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           OR s.value IS NULL
           OR s.value < 0
    ) THEN
        RAISE EXCEPTION 'Step summary dates or values are invalid.'
            USING ERRCODE = '22023';
    END IF;

    -- Reject dates that cannot be represented by PostgreSQL DATE.
    BEGIN
        PERFORM s."date"::date
        FROM jsonb_to_recordset(p_steps) AS s("date" text);
    EXCEPTION
        WHEN OTHERS THEN
            RAISE EXCEPTION 'One or more step summary dates are invalid.'
                USING ERRCODE = '22023';
    END;

    -- One daily aggregate per provider/date in a submitted batch.
    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_steps) AS s("date" text)
        GROUP BY s."date"
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Step summary batch contains duplicate dates.'
            USING ERRCODE = '22023';
    END IF;

    -- Serialise persistence against connect/disconnect/deletion.
    SELECT integration.status
    INTO v_status
    FROM public.fitness_integrations AS integration
    WHERE integration.user_id = v_user_id
      AND integration.provider = p_provider
    FOR UPDATE;

    IF NOT FOUND OR v_status <> 'connected' THEN
        RAISE EXCEPTION 'Fitness integration is disconnected.'
            USING ERRCODE = '55000';
    END IF;

    -- Upsert by user, provider and local calendar date.
    -- Preserve every contributing source supplied by the provider.
    INSERT INTO public.imported_fitness_steps (
        user_id,
        provider,
        recorded_date,
        value,
        unit,
        source_metadata,
        updated_at
    )
    SELECT
        v_user_id,
        p_provider,
        s."date"::date,
        s.value,
        s.unit,
        jsonb_build_object('sources', s.source),
        transaction_timestamp()
    FROM jsonb_to_recordset(p_steps) AS s(
        "date" text,
        value numeric,
        unit text,
        source jsonb
    )
    ON CONFLICT (user_id, provider, recorded_date)
    DO UPDATE SET
        value = EXCLUDED.value,
        unit = EXCLUDED.unit,
        source_metadata = EXCLUDED.source_metadata,
        updated_at = transaction_timestamp();

    GET DIAGNOSTICS v_imported_count = ROW_COUNT;

    UPDATE public.fitness_integrations
    SET last_synced_at = transaction_timestamp(),
        updated_at = transaction_timestamp()
    WHERE user_id = v_user_id
      AND provider = p_provider;

    INSERT INTO public.fitness_integration_audit_logs (
        user_id,
        provider,
        event_type,
        imported_count
    )
    VALUES (
        v_user_id,
        p_provider,
        'steps_sync_completed',
        v_imported_count
    );

    RETURN v_imported_count;
END;
$function$;

ALTER FUNCTION public.persist_imported_fitness_steps(text, jsonb)
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.persist_imported_fitness_steps(text, jsonb)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.persist_imported_fitness_steps(text, jsonb)
TO authenticated;

COMMENT ON FUNCTION public.persist_imported_fitness_steps(text, jsonb) IS
    'Validates and transactionally upserts authenticated users provider-imported daily step summaries. Records an audit event without storing raw health samples.';


-- ------------------------------------------------------------
-- 5. Extend explicit deletion to imported steps
-- ------------------------------------------------------------
-- Preserve the existing integer return value: workout count.
-- Step deletion count is recorded independently in the audit log.
-- Both deletions and the disconnect occur in one transaction.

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
    v_deleted_workout_count integer := 0;
    v_deleted_steps_count integer := 0;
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
        user_id,
        provider,
        status,
        connected_at,
        disconnected_at,
        updated_at
    )
    VALUES (
        v_user_id,
        p_provider,
        'disconnected',
        NULL,
        transaction_timestamp(),
        transaction_timestamp()
    )
    ON CONFLICT (user_id, provider) DO NOTHING;

    SELECT integration.status
    INTO v_status
    FROM public.fitness_integrations AS integration
    WHERE integration.user_id = v_user_id
      AND integration.provider = p_provider
    FOR UPDATE;

    IF v_status = 'connected' THEN
        UPDATE public.fitness_integrations
        SET status = 'disconnected',
            disconnected_at = transaction_timestamp(),
            updated_at = transaction_timestamp()
        WHERE user_id = v_user_id
          AND provider = p_provider;

        INSERT INTO public.fitness_integration_audit_logs (
            user_id,
            provider,
            event_type
        )
        VALUES (
            v_user_id,
            p_provider,
            'disconnected'
        );
    END IF;

    DELETE FROM public.imported_fitness_workouts
    WHERE user_id = v_user_id
      AND provider = p_provider;

    GET DIAGNOSTICS v_deleted_workout_count = ROW_COUNT;

    DELETE FROM public.imported_fitness_steps
    WHERE user_id = v_user_id
      AND provider = p_provider;

    GET DIAGNOSTICS v_deleted_steps_count = ROW_COUNT;

    INSERT INTO public.fitness_integration_audit_logs (
        user_id,
        provider,
        event_type,
        deleted_count
    )
    VALUES (
        v_user_id,
        p_provider,
        'imported_workouts_deleted',
        v_deleted_workout_count
    );

    INSERT INTO public.fitness_integration_audit_logs (
        user_id,
        provider,
        event_type,
        deleted_count
    )
    VALUES (
        v_user_id,
        p_provider,
        'imported_steps_deleted',
        v_deleted_steps_count
    );

    RETURN v_deleted_workout_count;
END;
$function$;

ALTER FUNCTION public.delete_imported_fitness_workouts(text)
OWNER TO postgres;

REVOKE ALL ON FUNCTION public.delete_imported_fitness_workouts(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.delete_imported_fitness_workouts(text)
TO authenticated;

COMMIT;
