import { supabase } from '@/lib/supabase';
import type {
  FitnessIntegrationProvider,
  ImportedFitnessStepTotal,
} from './types';

/**
 * Persists provider-imported daily step summaries.
 *
 * The database owns authentication, provider connection checks,
 * validation, idempotent upserts and audit logging.
 *
 * Dates are provider-local calendar dates and must not be
 * converted to UTC timestamps.
 */
export async function persistImportedFitnessSteps(
  provider: FitnessIntegrationProvider,
  steps: ImportedFitnessStepTotal[],
): Promise<number> {
  const payload = steps.map((step) => ({
    date: step.date,
    value: step.value,
    unit: step.unit,
    source: step.source,
  }));

  const { data, error } = await supabase.rpc(
    'persist_imported_fitness_steps',
    {
      p_provider: provider,
      p_steps: payload,
    },
  );

  if (error) {
    throw new Error(
      error.message || 'Unable to save imported daily step summaries.',
    );
  }

  if (typeof data !== 'number' || !Number.isInteger(data) || data < 0) {
    throw new Error(
      'The server returned an invalid daily step persistence result.',
    );
  }

  return data;
}
