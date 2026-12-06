import {
  queryWorkoutSamplesWithAnchor,
} from '@kingstinct/react-native-healthkit';

import { getAppleHealthWorkouts } from '../apple-health-workouts';

jest.mock('@kingstinct/react-native-healthkit', () => ({
  queryWorkoutSamplesWithAnchor: jest.fn(),
  WorkoutActivityType: {
    13: 'cycling',
    20: 'functionalStrengthTraining',
    37: 'running',
    50: 'traditionalStrengthTraining',
    52: 'walking',
    cycling: 13,
    functionalStrengthTraining: 20,
    running: 37,
    traditionalStrengthTraining: 50,
    walking: 52,
  },
}));

const mockQuery = jest.mocked(queryWorkoutSamplesWithAnchor);

const WORKOUT_START_DATE = new Date('2024-12-06T00:00:00.000Z');

const makeWorkout = (overrides: Record<string, unknown> = {}) => ({
  uuid: 'workout-uuid-001',
  workoutActivityType: 'running',
  startDate: new Date('2026-12-01T08:00:00.000Z'),
  endDate: new Date('2026-12-01T08:45:00.000Z'),
  duration: {
    quantity: 2700,
    unit: 's',
  },
  totalEnergyBurned: {
    quantity: 450,
    unit: 'kcal',
  },
  totalDistance: {
    quantity: 5000,
    unit: 'm',
  },
  sourceRevision: {
    source: {
      name: 'Apple Watch',
      bundleIdentifier: 'com.apple.health',
    },
    version: '1.0',
    operatingSystemVersion: 'iOS 27.2',
    productType: 'Watch',
  },
  ...overrides,
});

const mockResponse = (
  workouts: ReturnType<typeof makeWorkout>[] = [makeWorkout()],
  deletedSamples: { uuid: string }[] = [],
  newAnchor = 'anchor-next-001',
) =>
  ({
    workouts,
    deletedSamples,
    newAnchor,
  }) as unknown as Awaited<
    ReturnType<typeof queryWorkoutSamplesWithAnchor>
  >;

describe('getAppleHealthWorkouts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('maps workout records into the TRAINR contract', async () => {
    mockQuery.mockResolvedValue(mockResponse());

    const result = await getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE });

    expect(result).toEqual({
      provider: 'apple_health',
      workouts: [
        {
          provider: 'apple_health',
          providerRecordId: 'workout-uuid-001',
          activityType: 'running',
          startDate: '2026-12-01T08:00:00.000Z',
          endDate: '2026-12-01T08:45:00.000Z',
          durationSeconds: 2700,
          totalEnergyBurnedKilocalories: 450,
          totalDistanceMeters: 5000,
          source: {
            name: 'Apple Watch',
            bundleIdentifier: 'com.apple.health',
            version: '1.0',
            operatingSystemVersion: 'iOS 27.2',
            productType: 'Watch',
          },
        },
      ],
      deletedProviderRecordIds: [],
      nextAnchor: 'anchor-next-001',
    });
  });

  it.each([
    [37, 'running'],
    [52, 'walking'],
    [13, 'cycling'],
    [50, 'traditionalStrengthTraining'],
    [20, 'functionalStrengthTraining'],
  ])(
    'maps HealthKit activity enum value %i to %s',
    async (healthKitValue, expectedActivity) => {
      mockQuery.mockResolvedValue(
        mockResponse([
          makeWorkout({
            workoutActivityType: healthKitValue,
          }),
        ]),
      );

      const result = await getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE });

      expect(result.workouts[0].activityType).toBe(expectedActivity);
    },
  );

  it('preserves string-based workout activity types', async () => {
    mockQuery.mockResolvedValue(
      mockResponse([
        makeWorkout({
          workoutActivityType: 'running',
        }),
      ]),
    );

    const result = await getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE });

    expect(result.workouts[0].activityType).toBe('running');
  });

  it('uses an unlimited anchored query without a date predicate', async () => {
    mockQuery.mockResolvedValue(mockResponse());

    await getAppleHealthWorkouts({
      startDate: WORKOUT_START_DATE,
      anchor: 'anchor-existing',
    });

    expect(mockQuery).toHaveBeenCalledWith({
      limit: 0,
      filter: {
        date: {
          startDate: WORKOUT_START_DATE,
        },
      },
      anchor: 'anchor-existing',
    });
  });

  it('uses an unlimited query when starting a fresh anchored query', async () => {
    mockQuery.mockResolvedValue(mockResponse());

    await getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE });

    expect(mockQuery).toHaveBeenCalledWith({
      limit: 0,
      filter: {
        date: {
          startDate: WORKOUT_START_DATE,
        },
      },
    });
  });

  it('returns deleted provider UUIDs and the next anchor', async () => {
    mockQuery.mockResolvedValue(
      mockResponse(
        [],
        [
          { uuid: 'deleted-workout-001' },
          { uuid: 'deleted-workout-002' },
        ],
        'anchor-next-002',
      ),
    );

    const result = await getAppleHealthWorkouts({
      startDate: WORKOUT_START_DATE,
      anchor: 'anchor-existing',
    });

    expect(result.workouts).toEqual([]);
    expect(result.deletedProviderRecordIds).toEqual([
      'deleted-workout-001',
      'deleted-workout-002',
    ]);
    expect(result.nextAnchor).toBe('anchor-next-002');
  });

  it('converts duration from minutes to seconds', async () => {
    mockQuery.mockResolvedValue(
      mockResponse([
        makeWorkout({
          duration: {
            quantity: 30,
            unit: 'min',
          },
          totalEnergyBurned: undefined,
          totalDistance: undefined,
        }),
      ]),
    );

    const result = await getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE });

    expect(result.workouts[0].durationSeconds).toBe(1800);
    expect(
      result.workouts[0].totalEnergyBurnedKilocalories,
    ).toBeUndefined();
    expect(result.workouts[0].totalDistanceMeters).toBeUndefined();
  });

  it('normalises distance and energy units', async () => {
    mockQuery.mockResolvedValue(
      mockResponse([
        makeWorkout({
          totalEnergyBurned: {
            quantity: 1000,
            unit: 'cal',
          },
          totalDistance: {
            quantity: 5,
            unit: 'km',
          },
        }),
      ]),
    );

    const result = await getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE });

    expect(
      result.workouts[0].totalEnergyBurnedKilocalories,
    ).toBe(1);
    expect(result.workouts[0].totalDistanceMeters).toBe(5000);
  });

  it('omits optional metrics with unsupported units', async () => {
    mockQuery.mockResolvedValue(
      mockResponse([
        makeWorkout({
          totalEnergyBurned: {
            quantity: 100,
            unit: 'unknown-energy-unit',
          },
          totalDistance: {
            quantity: 100,
            unit: 'unknown-distance-unit',
          },
        }),
      ]),
    );

    const result = await getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE });

    expect(
      result.workouts[0].totalEnergyBurnedKilocalories,
    ).toBeUndefined();
    expect(result.workouts[0].totalDistanceMeters).toBeUndefined();
  });

  it('rejects workouts with invalid dates', async () => {
    mockQuery.mockResolvedValue(
      mockResponse([
        makeWorkout({
          endDate: new Date('2026-11-30T08:00:00.000Z'),
        }),
      ]),
    );

    await expect(getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE })).rejects.toThrow(
      'Unable to retrieve workouts from Apple Health.',
    );
  });

  it('rejects workouts with unsupported duration units', async () => {
    mockQuery.mockResolvedValue(
      mockResponse([
        makeWorkout({
          duration: {
            quantity: 45,
            unit: 'unknown',
          },
        }),
      ]),
    );

    await expect(getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE })).rejects.toThrow(
      'Unable to retrieve workouts from Apple Health.',
    );
  });

  it('wraps HealthKit query failures', async () => {
    mockQuery.mockRejectedValue(new Error('Native query failed'));

    await expect(getAppleHealthWorkouts({ startDate: WORKOUT_START_DATE })).rejects.toThrow(
      'Unable to retrieve workouts from Apple Health.',
    );
  });
});
