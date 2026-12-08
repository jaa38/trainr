import { aggregateGroupByPeriod } from 'react-native-health-connect';

import type {
  AggregationGroupResult,
} from 'react-native-health-connect/lib/typescript/types/aggregate.types';

import { getGrantedHealthConnectPermissions } from '../health-connect-permissions';
import { getHealthConnectDailySteps } from '../health-connect-steps';

jest.mock('react-native-health-connect', () => ({
  aggregateGroupByPeriod: jest.fn(),
}));

jest.mock('../health-connect-permissions', () => ({
  getGrantedHealthConnectPermissions: jest.fn(),
}));

const mockedAggregateGroupByPeriod = jest.mocked(aggregateGroupByPeriod);
const mockedGetGrantedPermissions = jest.mocked(
  getGrantedHealthConnectPermissions,
);

describe('Health Connect daily steps', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedGetGrantedPermissions.mockResolvedValue(['Steps']);
    mockedAggregateGroupByPeriod.mockResolvedValue([]);
  });

  it('retrieves daily aggregated step totals', async () => {
    const stepsAggregation: AggregationGroupResult<'Steps'>[] = [
    {
      startTime: '2026-12-01T00:00:00.000Z',
      endTime: '2026-12-02T00:00:00.000Z',
      result: {
        COUNT_TOTAL: 8500,
        dataOrigins: ['com.google.android.apps.fitness'],
      },
    },
  ];

  mockedAggregateGroupByPeriod.mockResolvedValue(stepsAggregation);

    await expect(
      getHealthConnectDailySteps({
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-02T00:00:00.000Z',
      }),
    ).resolves.toEqual([
      {
        metricType: 'steps',
        value: 8500,
        unit: 'count',
        date: '2026-12-01',
        source: [
          {
            name: 'com.google.android.apps.fitness',
            packageName: 'com.google.android.apps.fitness',
          },
        ],
      },
    ]);
  });

  it('excludes zero-step daily buckets', async () => {
    const aggregation: AggregationGroupResult<'Steps'>[] = [
      {
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-02T00:00:00.000Z',
        result: {
          COUNT_TOTAL: 0,
          dataOrigins: [],
        },
      },
      {
        startTime: '2026-12-02T00:00:00.000Z',
        endTime: '2026-12-03T00:00:00.000Z',
        result: {
          COUNT_TOTAL: 4200,
          dataOrigins: ['com.example.steps'],
        },
      },
    ];

    mockedAggregateGroupByPeriod.mockResolvedValue(aggregation);

    await expect(
      getHealthConnectDailySteps({
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-03T00:00:00.000Z',
      }),
    ).resolves.toEqual([
      {
        metricType: 'steps',
        value: 4200,
        unit: 'count',
        date: '2026-12-02',
        source: [
          {
            name: 'com.example.steps',
            packageName: 'com.example.steps',
          },
        ],
      },
    ]);
  });

  it('returns an empty collection when no step records exist', async () => {
    const aggregation: AggregationGroupResult<'Steps'>[] = [
      {
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-02T00:00:00.000Z',
        result: {
          COUNT_TOTAL: 0,
          dataOrigins: [],
        },
      },
    ];

    mockedAggregateGroupByPeriod.mockResolvedValue(aggregation);

    await expect(
      getHealthConnectDailySteps({
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-02T00:00:00.000Z',
      }),
    ).resolves.toEqual([]);
  });

  it('uses daily aggregation rather than raw step records', async () => {
    await getHealthConnectDailySteps({
      startTime: '2026-12-01T00:00:00.000Z',
      endTime: '2026-12-03T00:00:00.000Z',
    });

    expect(mockedAggregateGroupByPeriod).toHaveBeenCalledWith({
      recordType: 'Steps',
      timeRangeFilter: {
        operator: 'between',
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-03T00:00:00.000Z',
      },
      timeRangeSlicer: {
        period: 'DAYS',
        length: 1,
      },
    });
  });

  it('rejects retrieval when steps permission is missing', async () => {
    mockedGetGrantedPermissions.mockResolvedValue([]);

    await expect(
      getHealthConnectDailySteps({
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-02T00:00:00.000Z',
      }),
    ).rejects.toThrow(
      'Steps permission has not been granted in Health Connect.',
    );

    expect(mockedAggregateGroupByPeriod).not.toHaveBeenCalled();
  });

  it('rejects invalid start dates', async () => {
    await expect(
      getHealthConnectDailySteps({
        startTime: 'invalid-date',
        endTime: '2026-12-02T00:00:00.000Z',
      }),
    ).rejects.toThrow('Invalid Health Connect steps date range.');
  });

  it('rejects invalid end dates', async () => {
    await expect(
      getHealthConnectDailySteps({
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: 'invalid-date',
      }),
    ).rejects.toThrow('Invalid Health Connect steps date range.');
  });

  it('rejects date ranges where the start is after the end', async () => {
    await expect(
      getHealthConnectDailySteps({
        startTime: '2026-12-03T00:00:00.000Z',
        endTime: '2026-12-01T00:00:00.000Z',
      }),
    ).rejects.toThrow('Invalid Health Connect steps date range.');
  });

  it('wraps aggregation errors with a useful message', async () => {
    mockedAggregateGroupByPeriod.mockRejectedValue(
      new Error('Native aggregation failed'),
    );

    await expect(
      getHealthConnectDailySteps({
        startTime: '2026-12-01T00:00:00.000Z',
        endTime: '2026-12-02T00:00:00.000Z',
      }),
    ).rejects.toThrow(
      'Unable to retrieve daily steps from Health Connect. Please try again.',
    );
  });
});
