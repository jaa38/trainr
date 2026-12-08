import {
  queryWorkoutSamplesWithAnchor,
  WorkoutActivityType,
} from '@kingstinct/react-native-healthkit';

import type {
  FitnessProviderSource,
  ImportedFitnessWorkout,
} from '../types';

export interface AppleHealthWorkoutQueryOptions {
  startDate: Date;
  anchor?: string;
}

export interface AppleHealthWorkoutQueryResult {
  provider: 'apple_health';
  workouts: ImportedFitnessWorkout[];
  deletedProviderRecordIds: string[];
  nextAnchor: string;
}

function convertDurationToSeconds(
  value: number,
  unit: string,
): number {
  switch (unit.toLowerCase()) {
    case 's':
    case 'sec':
    case 'second':
    case 'seconds':
      return value;

    case 'min':
    case 'minute':
    case 'minutes':
      return value * 60;

    case 'h':
    case 'hr':
    case 'hour':
    case 'hours':
      return value * 3600;

    default:
      throw new Error(`Unsupported workout duration unit: ${unit}`);
  }
}

function convertEnergyToKilocalories(
  value: number,
  unit: string,
): number | undefined {
  switch (unit.toLowerCase()) {
    case 'kcal':
    case 'kilocalorie':
    case 'kilocalories':
      return value;

    case 'cal':
    case 'calorie':
    case 'calories':
      return value / 1000;

    case 'j':
    case 'joule':
    case 'joules':
      return value / 4184;

    case 'kj':
    case 'kilojoule':
    case 'kilojoules':
      return value / 4.184;

    default:
      return undefined;
  }
}

function convertDistanceToMeters(
  value: number,
  unit: string,
): number | undefined {
  switch (unit.toLowerCase()) {
    case 'm':
    case 'meter':
    case 'meters':
    case 'metre':
    case 'metres':
      return value;

    case 'km':
    case 'kilometer':
    case 'kilometers':
    case 'kilometre':
    case 'kilometres':
      return value * 1000;

    case 'mi':
    case 'mile':
    case 'miles':
      return value * 1609.344;

    default:
      return undefined;
  }
}

function mapSource(sourceRevision: {
  source: {
    name: string;
    bundleIdentifier: string;
  };
  version?: string;
  operatingSystemVersion: string;
  productType?: string;
}): FitnessProviderSource {
  return {
    name: sourceRevision.source.name,
    bundleIdentifier: sourceRevision.source.bundleIdentifier,
    ...(sourceRevision.version
      ? { version: sourceRevision.version }
      : {}),
    operatingSystemVersion: sourceRevision.operatingSystemVersion,
    ...(sourceRevision.productType
      ? { productType: sourceRevision.productType }
      : {}),
  };
}

function mapWorkoutActivityType(
  activityType: string | number,
): string {
  if (typeof activityType === 'string') {
    if (!activityType.trim()) {
      throw new Error('Apple Health returned an empty workout activity type.');
    }

    return activityType;
  }

  const activityName =
    WorkoutActivityType[activityType as WorkoutActivityType];

  if (typeof activityName !== 'string') {
    throw new Error(
      `Unsupported Apple Health workout activity type: ${activityType}`,
    );
  }

  return activityName;
}

function mapWorkout(workout: {
  uuid: string;
  workoutActivityType: string | number;
  startDate: Date;
  endDate: Date;
  duration: {
    quantity: number;
    unit: string;
  };
  totalEnergyBurned?: {
    quantity: number;
    unit: string;
  };
  totalDistance?: {
    quantity: number;
    unit: string;
  };
  sourceRevision: {
    source: {
      name: string;
      bundleIdentifier: string;
    };
    version?: string;
    operatingSystemVersion: string;
    productType?: string;
  };
}): ImportedFitnessWorkout {
  if (!workout.uuid) {
    throw new Error('Apple Health returned a workout without a UUID.');
  }

  if (
    !(workout.startDate instanceof Date) ||
    Number.isNaN(workout.startDate.getTime()) ||
    !(workout.endDate instanceof Date) ||
    Number.isNaN(workout.endDate.getTime()) ||
    workout.endDate.getTime() < workout.startDate.getTime()
  ) {
    throw new Error(
      `Apple Health returned invalid dates for workout ${workout.uuid}.`,
    );
  }

  const durationSeconds = convertDurationToSeconds(
    workout.duration.quantity,
    workout.duration.unit,
  );

  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) {
    throw new Error(
      `Apple Health returned an invalid duration for workout ${workout.uuid}.`,
    );
  }

  if (
    !workout.sourceRevision?.source?.name ||
    !workout.sourceRevision?.source?.bundleIdentifier
  ) {
    throw new Error(
      `Apple Health returned missing source information for workout ${workout.uuid}.`,
    );
  }

  const energy = workout.totalEnergyBurned
    ? convertEnergyToKilocalories(
        workout.totalEnergyBurned.quantity,
        workout.totalEnergyBurned.unit,
      )
    : undefined;

  const distance = workout.totalDistance
    ? convertDistanceToMeters(
        workout.totalDistance.quantity,
        workout.totalDistance.unit,
      )
    : undefined;

  return {
    provider: 'apple_health',
    providerRecordId: workout.uuid,
    activityType: mapWorkoutActivityType(workout.workoutActivityType),
    startDate: workout.startDate.toISOString(),
    endDate: workout.endDate.toISOString(),
    durationSeconds,
    ...(energy !== undefined && Number.isFinite(energy) && energy >= 0
      ? { totalEnergyBurnedKilocalories: energy }
      : {}),
    ...(distance !== undefined && Number.isFinite(distance) && distance >= 0
      ? { totalDistanceMeters: distance }
      : {}),
    source: mapSource(workout.sourceRevision),
  };
}

/**
 * Retrieves workouts from Apple Health.
 *
 * An optional anchor supports incremental retrieval.
 * Deleted provider UUIDs and the new anchor are returned to the caller.
 *
 * This service does not persist anchors or write to Supabase.
 */
export async function getAppleHealthWorkouts(
  options: AppleHealthWorkoutQueryOptions,
): Promise<AppleHealthWorkoutQueryResult> {
  const { startDate, anchor } = options;

  try {
    if (
      !(startDate instanceof Date) ||
      Number.isNaN(startDate.getTime())
    ) {
      throw new Error('A valid Apple Health workout start date is required.');
    }

    const response = await queryWorkoutSamplesWithAnchor({
      limit: 0,
      filter: { date: { startDate } },
      ...(anchor ? { anchor } : {}),
    });

    const workouts = response.workouts.map((workout) =>
      mapWorkout(workout),
    );

    return {
      provider: 'apple_health',
      workouts,
      deletedProviderRecordIds: response.deletedSamples.map(
        (sample) => sample.uuid,
      ),
      nextAnchor: response.newAnchor,
    };
  } catch (error) {
    console.error('[Apple Health] Workout query failed:', error);

    throw new Error(
      'Unable to retrieve workouts from Apple Health.',
      { cause: error },
    );
  }
}
