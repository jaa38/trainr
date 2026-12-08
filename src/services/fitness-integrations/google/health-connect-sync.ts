import {
  getChanges,
} from 'react-native-health-connect';

import type { RecordResult, RecordType } from 'react-native-health-connect';

import type { ImportedFitnessWorkout } from '../types';

import { getGrantedHealthConnectPermissions } from './health-connect-permissions';
import { mapHealthConnectWorkout } from './health-connect-workouts';

export interface HealthConnectWorkoutChanges {
  workouts: ImportedFitnessWorkout[];
  deletedProviderRecordIds: string[];
  nextChangesToken: string | null;
  changesTokenExpired: boolean;
}

const WORKOUT_RECORD_TYPES: RecordType[] = ['ExerciseSession'];

/**
 * Retrieves incremental Health Connect workout changes.
 *
 * When no token is supplied, the native SDK establishes an initial
 * change-tracking position. This does not import historical workouts;
 * the initial historical import must be performed separately.
 *
 * All pages are collected before returning. If the token expires at
 * any point, partial changes are discarded so callers cannot persist
 * an incomplete batch.
 */
export async function getHealthConnectWorkoutChanges(
  changesToken?: string | null,
): Promise<HealthConnectWorkoutChanges> {
  const grantedPermissions =
    await getGrantedHealthConnectPermissions();

  if (!grantedPermissions.includes('ExerciseSession')) {
    throw new Error(
      'Exercise sessions permission has not been granted in Health Connect.',
    );
  }

  const workouts: ImportedFitnessWorkout[] = [];
  const deletedProviderRecordIds = new Set<string>();
  const seenTokens = new Set<string>();

  let currentToken = changesToken ?? undefined;
  let hasMore = true;

  if (currentToken) {
    seenTokens.add(currentToken);
  }

  try {
    while (hasMore) {
      const response = await getChanges({
        ...(currentToken ? { changesToken: currentToken } : {}),
        recordTypes: WORKOUT_RECORD_TYPES,
      });

      if (response.changesTokenExpired) {
        return {
          workouts: [],
          deletedProviderRecordIds: [],
          nextChangesToken: null,
          changesTokenExpired: true,
        };
      }

      const nextToken = response.nextChangesToken;

      if (!nextToken || !nextToken.trim()) {
        throw new Error(
          'Health Connect returned an invalid changes token.',
        );
      }

      for (const change of response.upsertionChanges) {
        if (change.record.recordType !== 'ExerciseSession') {
          continue;
        }

        workouts.push(
          mapHealthConnectWorkout(
            change.record as RecordResult<'ExerciseSession'>,
          ),
        );
      }

      for (const change of response.deletionChanges) {
        if (change.recordId.trim()) {
          deletedProviderRecordIds.add(change.recordId);
        }
      }

      hasMore = response.hasMore;

      if (hasMore && seenTokens.has(nextToken)) {
        throw new Error(
          'Health Connect returned a repeated changes token.',
        );
      }

      seenTokens.add(nextToken);
      currentToken = nextToken;
    }

    return {
      workouts,
      deletedProviderRecordIds: [...deletedProviderRecordIds],
      nextChangesToken: currentToken ?? null,
      changesTokenExpired: false,
    };
  } catch (error) {
    console.error(
      '[Health Connect] Incremental workout sync failed:',
      error,
    );

    if (
      error instanceof Error &&
      (
        error.message.startsWith('Invalid Health Connect workout record') ||
        error.message.includes('repeated changes token') ||
        error.message.includes('invalid changes token')
      )
    ) {
      throw error;
    }

    throw new Error(
      'Unable to synchronise workout changes from Health Connect. Please try again.',
      { cause: error },
    );
  }
}
