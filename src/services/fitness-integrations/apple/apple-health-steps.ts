import {
  queryStatisticsCollectionForQuantity,
} from '@kingstinct/react-native-healthkit';

import type {
  FitnessProviderSource,
  ImportedFitnessStepTotal,
} from '../types';

const STEP_COUNT_IDENTIFIER = 'HKQuantityTypeIdentifierStepCount' as const;

function startOfLocalDay(date: Date): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0,
  );
}

function toLocalDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function mapSource(source: {
  name: string;
  bundleIdentifier: string;
}): FitnessProviderSource {
  return {
    name: source.name,
    bundleIdentifier: source.bundleIdentifier,
  };
}

/**
 * Reads daily step totals from Apple Health.
 *
 * HealthKit performs aggregation across its data sources.
 * This avoids manually summing raw samples and potentially
 * double-counting data from multiple sources.
 *
 * This function does not write to HealthKit or Supabase.
 */
export async function getAppleHealthDailySteps(
  startDate: Date,
  endDate: Date,
): Promise<ImportedFitnessStepTotal[]> {
  if (
    !(startDate instanceof Date) ||
    Number.isNaN(startDate.getTime()) ||
    !(endDate instanceof Date) ||
    Number.isNaN(endDate.getTime())
  ) {
    throw new Error('A valid start date and end date are required.');
  }

  if (startDate.getTime() >= endDate.getTime()) {
    throw new Error('The start date must be earlier than the end date.');
  }

  try {
    const anchorDate = startOfLocalDay(startDate);

    const results = await queryStatisticsCollectionForQuantity(
      STEP_COUNT_IDENTIFIER,
      ['cumulativeSum'],
      anchorDate,
      { day: 1 },
      {
        filter: {
          date: {
            startDate,
            endDate,
            strictStartDate: true,
            strictEndDate: true,
          },
        },
        unit: 'count',
      },
    );

    return results.flatMap((result) => {
      if (!result.startDate || !result.sumQuantity) {
        return [];
      }

      const value = result.sumQuantity.quantity;

      if (!Number.isFinite(value) || value < 0) {
        return [];
      }

      return [
        {
          metricType: 'steps' as const,
          value,
          unit: 'count' as const,
          date: toLocalDateString(result.startDate),
          source: result.sources.map(mapSource),
        },
      ];
    });
  } catch (error) {
    console.error('[Apple Health] Daily steps query failed:', error);

    throw new Error(
      'Unable to read daily steps from Apple Health.',
      { cause: error },
    );
  }
}
