import { isAppleHealthAvailable } from './apple-health';
import { getAppleHealthDailySteps } from './apple-health-steps';
import { getAppleHealthWorkouts } from './apple-health-workouts';

import type { AppleHealthSyncResult } from '../types';

export interface AppleHealthSyncOptions {
  startDate: Date;
  endDate: Date;
  workoutStartDate: Date;
  workoutAnchor?: string;
}

/**
 * Coordinates read-only Apple Health synchronisation.
 *
 * Permission requests are intentionally handled separately by the
 * connection/onboarding flow.
 *
 * This service does not persist data, anchors or deletion records.
 */
export async function syncAppleHealth(
  options: AppleHealthSyncOptions,
): Promise<AppleHealthSyncResult> {
  const {
    startDate,
    endDate,
    workoutStartDate,
    workoutAnchor,
  } = options;

  if (
    !(startDate instanceof Date) ||
    Number.isNaN(startDate.getTime())
  ) {
    throw new Error('A valid Apple Health sync start date is required.');
  }

  if (
    !(endDate instanceof Date) ||
    Number.isNaN(endDate.getTime())
  ) {
    throw new Error('A valid Apple Health sync end date is required.');
  }

  if (startDate.getTime() >= endDate.getTime()) {
    throw new Error(
      'The Apple Health sync start date must be earlier than its end date.',
    );
  }

  if (
    !(workoutStartDate instanceof Date) ||
    Number.isNaN(workoutStartDate.getTime())
  ) {
    throw new Error('A valid Apple Health workout start date is required.');
  }

  if (!isAppleHealthAvailable()) {
    throw new Error('Apple Health is unavailable on this device.');
  }

  try {
    const [steps, workoutResult] = await Promise.all([
      getAppleHealthDailySteps(startDate, endDate),
      getAppleHealthWorkouts({
        startDate: workoutStartDate,
        ...(workoutAnchor ? { anchor: workoutAnchor } : {}),
      }),
    ]);

    return {
      provider: 'apple_health',
      steps,
      workouts: workoutResult.workouts,
      deletedWorkoutRecordIds: workoutResult.deletedProviderRecordIds,
      nextWorkoutAnchor: workoutResult.nextAnchor,
      syncedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('[Apple Health] Synchronisation failed:', error);

    throw new Error(
      'Unable to synchronise Apple Health data. Please try again.',
      { cause: error },
    );
  }
}
