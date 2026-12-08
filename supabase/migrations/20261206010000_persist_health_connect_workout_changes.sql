-- ============================================================
-- TRAINR: Health Connect transactional workout persistence
-- ============================================================

CREATE OR REPLACE FUNCTION public.persist_health_connect_workout_changes(
    p_workouts jsonb,
    p_deleted_provider_record_ids text[],
    p_token_recovered boolean DEFAULT false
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

    IF p_token_recovered IS NULL THEN
        RAISE EXCEPTION 'Token recovery flag must be supplied.'
            USING ERRCODE = '22023';
    END IF;

    -- Serialise persistence against disconnect operations.
    SELECT integration.status
    INTO v_status
    FROM public.fitness_integrations AS integration
    WHERE integration.user_id = v_user_id
      AND integration.provider = 'health_connect'
    FOR UPDATE;

    IF NOT FOUND OR v_status <> 'connected' THEN
        RAISE EXCEPTION 'Health Connect is disconnected.'
            USING ERRCODE = '55000';
    END IF;

    -- Reject duplicate conflict targets in one batch.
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

    -- Delete only this user's Health Connect records.
    DELETE FROM public.imported_fitness_workouts AS existing
    WHERE existing.user_id = v_user_id
      AND existing.provider = 'health_connect'
      AND existing.provider_record_id = ANY(
          p_deleted_provider_record_ids
      );

    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    -- Upsert Health Connect workouts.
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
        'health_connect',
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
    WHERE NOT EXISTS (
        SELECT 1
        FROM unnest(p_deleted_provider_record_ids) AS deleted(provider_record_id)
        WHERE deleted.provider_record_id = w.provider_record_id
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
      AND provider = 'health_connect';

    INSERT INTO public.fitness_integration_audit_logs (
        user_id,
        provider,
        event_type,
        imported_count,
        deleted_count
    )
    VALUES (
        v_user_id,
        'health_connect',
        'sync_completed',
        v_imported_count,
        v_deleted_count
    );

    IF p_token_recovered THEN
        INSERT INTO public.fitness_integration_audit_logs (
            user_id,
            provider,
            event_type
        )
        VALUES (
            v_user_id,
            'health_connect',
            'anchor_recovered'
        );
    END IF;

    RETURN QUERY SELECT v_imported_count, v_deleted_count;
END;
$function$;

ALTER FUNCTION public.persist_health_connect_workout_changes(
    jsonb, text[], boolean
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.persist_health_connect_workout_changes(
    jsonb, text[], boolean
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.persist_health_connect_workout_changes(
    jsonb, text[], boolean
)
TO authenticated;

COMMENT ON FUNCTION public.persist_health_connect_workout_changes(
    jsonb, text[], boolean
) IS
    'Transactionally persists authenticated users Health Connect workout changes and records sync lifecycle events.';

