export type FitnessSyncOperation<T> =
  | {
      status: 'success';
      data: T;
    }
  | {
      status: 'failed';
      error: unknown;
    }
  | {
      status: 'skipped';
      reason: string;
    };

export type FitnessSyncStatus = 'completed' | 'partial' | 'failed';

export interface FitnessSyncOrchestrationResult<WorkoutResult, StepsResult> {
  status: FitnessSyncStatus;
  workouts: FitnessSyncOperation<WorkoutResult>;
  steps: FitnessSyncOperation<StepsResult>;
}

export interface FitnessSyncOperationConfig<T> {
  enabled: boolean;
  run: () => Promise<T>;
  skippedReason: string;
}

interface FitnessSyncOrchestrationOptions<WorkoutResult, StepsResult> {
  workouts: FitnessSyncOperationConfig<WorkoutResult>;
  steps: FitnessSyncOperationConfig<StepsResult>;
}

async function runOperation<T>(
  operation: FitnessSyncOperationConfig<T>,
): Promise<FitnessSyncOperation<T>> {
  if (!operation.enabled) {
    return {
      status: 'skipped',
      reason: operation.skippedReason,
    };
  }

  try {
    return {
      status: 'success',
      data: await operation.run(),
    };
  } catch (error) {
    return {
      status: 'failed',
      error,
    };
  }
}

export async function orchestrateFitnessSync<WorkoutResult, StepsResult>(
  options: FitnessSyncOrchestrationOptions<WorkoutResult, StepsResult>,
): Promise<FitnessSyncOrchestrationResult<WorkoutResult, StepsResult>> {
  const [workouts, steps] = await Promise.all([
    runOperation(options.workouts),
    runOperation(options.steps),
  ]);

  const successCount = [workouts, steps].filter(
    (operation) => operation.status === 'success',
  ).length;

  const status: FitnessSyncStatus =
    successCount === 2
      ? 'completed'
      : successCount === 1
        ? 'partial'
        : 'failed';

  return {
    status,
    workouts,
    steps,
  };
}
