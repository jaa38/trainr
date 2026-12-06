-- ------------------------------------------------------------
-- Harden explicit imported workout deletion
-- ------------------------------------------------------------
--
-- Explicit deletion now disconnects the selected provider and
-- removes its imported workouts in one transaction.
--
-- The integration row is created when absent so deletion always
-- obtains the same row lock used by connection and sync operations.
--
-- Manually logged workouts are stored separately and are untouched.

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

    -- Ensure a row exists so this operation always obtains the
    -- same per-user/provider lock used by connect, disconnect and sync.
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

    -- Lock the integration state before changing it or deleting data.
    SELECT integration.status
    INTO v_status
    FROM public.fitness_integrations AS integration
    WHERE integration.user_id = v_user_id
      AND integration.provider = p_provider
    FOR UPDATE;

    -- Disconnect only when a real connected-to-disconnected
    -- transition occurs. Preserve the prior connected_at timestamp.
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

    -- Delete only provider-imported workouts owned by this user.
    DELETE FROM public.imported_fitness_workouts
    WHERE user_id = v_user_id
      AND provider = p_provider;

    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    -- Record the explicit deletion request, including when zero
    -- imported workouts were present.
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
        v_deleted_count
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
