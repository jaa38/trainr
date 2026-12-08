import { aggregateGroupByPeriod } from 'react-native-health-connect';

import type { ImportedFitnessStepTotal } from '../types';

import { getGrantedHealthConnectPermissions } from './health-connect-permissions';

export interface HealthConnectStepsQuery {
  startTime: string;
  endTime: string;
}

/**
 * Retrieves daily aggregated step totals from Health Connect.
 *
 * The caller supplies ISO 8601 boundaries, including timezone offsets,
 * so daily buckets follow the intended local calendar boundaries.
 */
export async function getHealthConnectDailySteps({
  startTime,
  endTime,
}: HealthConnectStepsQuery): Promise<ImportedFitnessStepTotal[]> {
  const startTimestamp = Date.parse(startTime);
  const endTimestamp = Date.parse(endTime);

  if (
    !Number.isFinite(startTimestamp) ||
    !Number.isFinite(endTimestamp) ||
    startTimestamp >= endTimestamp
  ) {
    throw new Error('Invalid Health Connect steps date range.');
  }

  try {
    const grantedPermissions =
      await getGrantedHealthConnectPermissions();

    if (!grantedPermissions.includes('Steps')) {
      throw new Error(
        'Steps permission has not been granted in Health Connect.',
      );
    }

    const groups = await aggregateGroupByPeriod({
      recordType: 'Steps',
      timeRangeFilter: {
        operator: 'between',
        startTime,
        endTime,
      },
      timeRangeSlicer: {
        period: 'DAYS',
        length: 1,
      },
    });

    return groups.flatMap((group) => {
      const value = group.result.COUNT_TOTAL;
      const date = group.startTime.slice(0, 10);

      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(group.startTime)) ||
        !Number.isFinite(value) ||
        value < 0
      ) {
        throw new Error(
          'Health Connect returned an invalid daily step summary.',
        );
      }

      // Empty daily buckets are not imported activity.
      if (value === 0) {
        return [];
      }

      return [{
        metricType: 'steps' as const,
        value,
        unit: 'count' as const,
        date,
        source: group.result.dataOrigins.map((packageName) => ({
          name: packageName,
          packageName,
        })),
      }];
    });
  } catch (error) {
    console.error(
      '[Health Connect] Daily steps retrieval failed:',
      error,
    );

    if (
      error instanceof Error &&
      (error.message.includes('permission') ||
        error.message.includes('Invalid Health Connect'))
    ) {
      throw error;
    }

    throw new Error(
      'Unable to retrieve daily steps from Health Connect. Please try again.',
      { cause: error },
    );
  }
}
