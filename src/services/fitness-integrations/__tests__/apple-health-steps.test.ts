import {
  queryStatisticsCollectionForQuantity,
} from '@kingstinct/react-native-healthkit';

import { getAppleHealthDailySteps } from '../apple-health-steps';

jest.mock('@kingstinct/react-native-healthkit', () => ({
  queryStatisticsCollectionForQuantity: jest.fn(),
}));

const mockQuery = jest.mocked(queryStatisticsCollectionForQuantity);

describe('getAppleHealthDailySteps', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns daily step totals with their HealthKit sources', async () => {
    mockQuery.mockResolvedValue([
      {
        startDate: new Date(2026, 11, 1),
        endDate: new Date(2026, 11, 2),
        sumQuantity: {
          quantity: 8500,
          unit: 'count',
        },
        sources: [
          {
            name: 'iPhone',
            bundleIdentifier: 'com.apple.health',
          },
        ],
      },
    ]);

    const result = await getAppleHealthDailySteps(
      new Date(2026, 11, 1),
      new Date(2026, 11, 3),
    );

    expect(result).toEqual([
      {
        metricType: 'steps',
        value: 8500,
        unit: 'count',
        date: '2026-12-01',
        source: [
          {
            name: 'iPhone',
            bundleIdentifier: 'com.apple.health',
          },
        ],
      },
    ]);
  });

  it('uses daily cumulative aggregation', async () => {
    mockQuery.mockResolvedValue([]);

    const startDate = new Date(2026, 11, 1);
    const endDate = new Date(2026, 11, 3);

    await getAppleHealthDailySteps(startDate, endDate);

    expect(mockQuery).toHaveBeenCalledWith(
      'HKQuantityTypeIdentifierStepCount',
      ['cumulativeSum'],
      new Date(2026, 11, 1),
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
  });

  it('returns an empty array when HealthKit has no results', async () => {
    mockQuery.mockResolvedValue([]);

    const result = await getAppleHealthDailySteps(
      new Date(2026, 11, 1),
      new Date(2026, 11, 2),
    );

    expect(result).toEqual([]);
  });

  it('does not include intervals without a step total', async () => {
    mockQuery.mockResolvedValue([
      {
        startDate: new Date(2026, 11, 1),
        endDate: new Date(2026, 11, 2),
        sources: [],
      },
    ]);

    const result = await getAppleHealthDailySteps(
      new Date(2026, 11, 1),
      new Date(2026, 11, 2),
    );

    expect(result).toEqual([]);
  });

  it('rejects invalid date ranges', async () => {
    await expect(
      getAppleHealthDailySteps(
        new Date('invalid'),
        new Date(2026, 11, 2),
      ),
    ).rejects.toThrow('A valid start date and end date are required.');

    await expect(
      getAppleHealthDailySteps(
        new Date(2026, 11, 3),
        new Date(2026, 11, 1),
      ),
    ).rejects.toThrow('The start date must be earlier than the end date.');

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('rejects non-Date runtime values before querying HealthKit', async () => {
    await expect(
      getAppleHealthDailySteps(
        null as unknown as Date,
        new Date(2026, 11, 2),
      ),
    ).rejects.toThrow(
      'A valid start date and end date are required.',
    );

    await expect(
      getAppleHealthDailySteps(
        '2026-12-01' as unknown as Date,
        new Date(2026, 11, 2),
      ),
    ).rejects.toThrow(
      'A valid start date and end date are required.',
    );

    await expect(
      getAppleHealthDailySteps(
        new Date(2026, 11, 1),
        null as unknown as Date,
      ),
    ).rejects.toThrow(
      'A valid start date and end date are required.',
    );

    await expect(
      getAppleHealthDailySteps(
        new Date(2026, 11, 1),
        '2026-12-02' as unknown as Date,
      ),
    ).rejects.toThrow(
      'A valid start date and end date are required.',
    );

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('wraps HealthKit query errors', async () => {
    mockQuery.mockRejectedValue(new Error('HealthKit query failed'));

    await expect(
      getAppleHealthDailySteps(
        new Date(2026, 11, 1),
        new Date(2026, 11, 2),
      ),
    ).rejects.toThrow(
      'Unable to read daily steps from Apple Health.',
    );
  });
});
