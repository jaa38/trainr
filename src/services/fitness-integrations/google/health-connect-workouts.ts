import {
  ExerciseType,
  readRecords,
} from 'react-native-health-connect';

import type { RecordResult } from 'react-native-health-connect';

import type { ImportedFitnessWorkout } from '../types';

import { getGrantedHealthConnectPermissions } from './health-connect-permissions';

export interface HealthConnectWorkoutsQuery {
  startTime: string;
  endTime: string;
}

const EXERCISE_TYPE_LABELS: Record<number, string> = {
  [ExerciseType.OTHER_WORKOUT]: 'Other workout',
  [ExerciseType.BADMINTON]: 'Badminton',
  [ExerciseType.BASEBALL]: 'Baseball',
  [ExerciseType.BASKETBALL]: 'Basketball',
  [ExerciseType.BENCH_PRESS]: 'Bench press',
  [ExerciseType.BIKING]: 'Cycling',
  [ExerciseType.BIKING_STATIONARY]: 'Stationary cycling',
  [ExerciseType.BOXING]: 'Boxing',
  [ExerciseType.CALISTHENICS]: 'Calisthenics',
  [ExerciseType.CRICKET]: 'Cricket',
  [ExerciseType.DANCING]: 'Dancing',
  [ExerciseType.DEADLIFT]: 'Deadlift',
  [ExerciseType.ELLIPTICAL]: 'Elliptical',
  [ExerciseType.EXERCISE_CLASS]: 'Exercise class',
  [ExerciseType.FOOTBALL_AMERICAN]: 'American football',
  [ExerciseType.FOOTBALL_AUSTRALIAN]: 'Australian football',
  [ExerciseType.GOLF]: 'Golf',
  [ExerciseType.GYMNASTICS]: 'Gymnastics',
  [ExerciseType.HIGH_INTENSITY_INTERVAL_TRAINING]: 'HIIT',
  [ExerciseType.HIKING]: 'Hiking',
  [ExerciseType.JUMP_ROPE]: 'Jump rope',
  [ExerciseType.MARTIAL_ARTS]: 'Martial arts',
  [ExerciseType.PILATES]: 'Pilates',
  [ExerciseType.ROWING]: 'Rowing',
  [ExerciseType.ROWING_MACHINE]: 'Indoor rowing',
  [ExerciseType.RUNNING]: 'Running',
  [ExerciseType.RUNNING_TREADMILL]: 'Treadmill running',
  [ExerciseType.SKIING]: 'Skiing',
  [ExerciseType.SOCCER]: 'Football',
  [ExerciseType.SQUASH]: 'Squash',
  [ExerciseType.STAIR_CLIMBING]: 'Stair climbing',
  [ExerciseType.STAIR_CLIMBING_MACHINE]: 'Stair climber',
  [ExerciseType.STRENGTH_TRAINING]: 'Strength training',
  [ExerciseType.STRETCHING]: 'Stretching',
  [ExerciseType.SWIMMING_OPEN_WATER]: 'Open-water swimming',
  [ExerciseType.SWIMMING_POOL]: 'Pool swimming',
  [ExerciseType.TABLE_TENNIS]: 'Table tennis',
  [ExerciseType.TENNIS]: 'Tennis',
  [ExerciseType.VOLLEYBALL]: 'Volleyball',
  [ExerciseType.WALKING]: 'Walking',
  [ExerciseType.WEIGHTLIFTING]: 'Weightlifting',
  [ExerciseType.WHEELCHAIR]: 'Wheelchair',
  [ExerciseType.YOGA]: 'Yoga',
};

export function mapHealthConnectWorkout(
  record: RecordResult<'ExerciseSession'>,
): ImportedFitnessWorkout {
  const metadata = record.metadata;
  const providerRecordId = metadata?.id;

  if (!providerRecordId || !providerRecordId.trim()) {
    throw new Error(
      'Invalid Health Connect workout record: original record ID is missing.',
    );
  }

  const startTimestamp = Date.parse(record.startTime);
  const endTimestamp = Date.parse(record.endTime);

  if (
    !Number.isFinite(startTimestamp) ||
    !Number.isFinite(endTimestamp) ||
    endTimestamp < startTimestamp
  ) {
    throw new Error(
      'Invalid Health Connect workout record: invalid workout timestamps.',
    );
  }

  const dataOrigin = metadata?.dataOrigin;

  return {
    provider: 'health_connect',
    providerRecordId,
    activityType:
      EXERCISE_TYPE_LABELS[record.exerciseType] ?? 'Other workout',
    startDate: record.startTime,
    endDate: record.endTime,
    durationSeconds: (endTimestamp - startTimestamp) / 1000,
    source: {
      name: dataOrigin ?? 'Health Connect',
      ...(dataOrigin ? { packageName: dataOrigin } : {}),
    },
    providerMetadata: {
      exerciseType: record.exerciseType,
      title: record.title ?? null,
      notes: record.notes ?? null,
      lastModifiedTime: metadata?.lastModifiedTime ?? null,
      clientRecordId: metadata?.clientRecordId ?? null,
      clientRecordVersion: metadata?.clientRecordVersion ?? null,
      device: metadata?.device ?? null,
      recordingMethod: metadata?.recordingMethod ?? null,
      startZoneOffset: record.startZoneOffset ?? null,
      endZoneOffset: record.endZoneOffset ?? null,
    },
  };
}

/**
 * Retrieves Health Connect exercise sessions using paginated reads.
 *
 * Original provider IDs and source metadata are preserved for reliable
 * deduplication and attribution during persistence.
 */
export async function getHealthConnectWorkouts({
  startTime,
  endTime,
}: HealthConnectWorkoutsQuery): Promise<ImportedFitnessWorkout[]> {
  const startTimestamp = Date.parse(startTime);
  const endTimestamp = Date.parse(endTime);

  if (
    !Number.isFinite(startTimestamp) ||
    !Number.isFinite(endTimestamp) ||
    startTimestamp >= endTimestamp
  ) {
    throw new Error('Invalid Health Connect workout date range.');
  }

  const grantedPermissions =
    await getGrantedHealthConnectPermissions();

  if (!grantedPermissions.includes('ExerciseSession')) {
    throw new Error(
      'Exercise sessions permission has not been granted in Health Connect.',
    );
  }

  try {
    const workouts: ImportedFitnessWorkout[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;

    do {
      const result = await readRecords('ExerciseSession', {
        timeRangeFilter: {
          operator: 'between',
          startTime,
          endTime,
        },
        ascendingOrder: true,
        pageSize: 1000,
        ...(pageToken ? { pageToken } : {}),
      });

      workouts.push(
        ...result.records.map(mapHealthConnectWorkout),
      );

      pageToken = result.pageToken;

      if (pageToken) {
        if (seenPageTokens.has(pageToken)) {
          throw new Error(
            'Health Connect returned a repeated workout pagination token.',
          );
        }

        seenPageTokens.add(pageToken);
      }
    } while (pageToken);

    return workouts;
  } catch (error) {
    console.error(
      '[Health Connect] Workout retrieval failed:',
      error,
    );

    if (
      error instanceof Error &&
      (error.message.startsWith('Invalid Health Connect workout record') ||
        error.message.includes('repeated workout pagination token'))
    ) {
      throw error;
    }

    throw new Error(
      'Unable to retrieve workouts from Health Connect. Please try again.',
      { cause: error },
    );
  }
}
