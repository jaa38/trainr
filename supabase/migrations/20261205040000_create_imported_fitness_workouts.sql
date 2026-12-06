-- ============================================================
-- TRAINR: Imported Fitness Workouts
-- Sprint 15 — Fitness Integrations
--
-- Stores workouts imported from Apple Health and Health Connect.
-- Provider sync anchors remain device-local in secure storage.
-- ============================================================

CREATE TABLE public.imported_fitness_workouts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id uuid NOT NULL
        REFERENCES public.profiles(id)
        ON DELETE CASCADE,

    provider text NOT NULL,
    provider_record_id text NOT NULL,
    activity_type text NOT NULL,

    started_at timestamptz NOT NULL,
    ended_at timestamptz NOT NULL,
    duration_seconds numeric(12, 3) NOT NULL,

    energy_kcal numeric(10, 3),
    distance_meters numeric(12, 3),

    source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT imported_fitness_workouts_provider_valid
        CHECK (provider IN ('apple_health', 'health_connect')),

    CONSTRAINT imported_fitness_workouts_provider_record_not_empty
        CHECK (length(trim(provider_record_id)) > 0),

    CONSTRAINT imported_fitness_workouts_activity_type_not_empty
        CHECK (length(trim(activity_type)) > 0),

    CONSTRAINT imported_fitness_workouts_time_order
        CHECK (ended_at >= started_at),

    CONSTRAINT imported_fitness_workouts_duration_nonnegative
        CHECK (duration_seconds >= 0),

    CONSTRAINT imported_fitness_workouts_energy_nonnegative
        CHECK (energy_kcal IS NULL OR energy_kcal >= 0),

    CONSTRAINT imported_fitness_workouts_distance_nonnegative
        CHECK (distance_meters IS NULL OR distance_meters >= 0),

    CONSTRAINT imported_fitness_workouts_metadata_object
        CHECK (jsonb_typeof(source_metadata) = 'object'),

    CONSTRAINT imported_fitness_workouts_provider_identity_unique
        UNIQUE (user_id, provider, provider_record_id)
);


-- ============================================================
-- Indexes
-- ============================================================

CREATE INDEX imported_fitness_workouts_user_started_idx
    ON public.imported_fitness_workouts (user_id, started_at DESC);

CREATE INDEX imported_fitness_workouts_user_provider_idx
    ON public.imported_fitness_workouts (user_id, provider);


-- ============================================================
-- Row Level Security
-- ============================================================

ALTER TABLE public.imported_fitness_workouts
    ENABLE ROW LEVEL SECURITY;


-- Users can read their own imported workouts.

CREATE POLICY "Users read their own imported fitness workouts"
ON public.imported_fitness_workouts
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    AND EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = (SELECT auth.uid())
          AND p.role IN ('gym_goer', 'trainer')
    )
);


-- Users can import workouts only for themselves.

CREATE POLICY "Users insert their own imported fitness workouts"
ON public.imported_fitness_workouts
FOR INSERT
TO authenticated
WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = (SELECT auth.uid())
          AND p.role IN ('gym_goer', 'trainer')
    )
);


-- Users can update only their own imported workouts.

CREATE POLICY "Users update their own imported fitness workouts"
ON public.imported_fitness_workouts
FOR UPDATE
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    AND EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = (SELECT auth.uid())
          AND p.role IN ('gym_goer', 'trainer')
    )
)
WITH CHECK (
    user_id = (SELECT auth.uid())
    AND EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = (SELECT auth.uid())
          AND p.role IN ('gym_goer', 'trainer')
    )
);


-- Users can delete only their own imported workouts.

CREATE POLICY "Users delete their own imported fitness workouts"
ON public.imported_fitness_workouts
FOR DELETE
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    AND EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id = (SELECT auth.uid())
          AND p.role IN ('gym_goer', 'trainer')
    )
);


-- ============================================================
-- Table privileges
-- ============================================================

REVOKE ALL ON TABLE public.imported_fitness_workouts
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.imported_fitness_workouts
    TO authenticated;

GRANT ALL
    ON TABLE public.imported_fitness_workouts
    TO service_role;

COMMENT ON COLUMN public.imported_fitness_workouts.energy_kcal IS
    'Total energy burned during the imported workout, expressed in kilocalories. Not active energy only.';
