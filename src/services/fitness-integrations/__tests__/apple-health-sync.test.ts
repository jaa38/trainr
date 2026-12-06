import { isAppleHealthAvailable } from '../apple-health';
import { getAppleHealthDailySteps } from '../apple-health-steps';
import { getAppleHealthWorkouts } from '../apple-health-workouts';
import { syncAppleHealth } from '../apple-health-sync';

jest.mock('../apple-health', () => ({
  isAppleHealthAvailable: jest.fn(),
}));

jest.mock('../apple-health-steps', () => ({
  getAppleHealthDailySteps: jest.fn(),
}));

jest.mock('../apple-health-workouts', () => ({
  getAppleHealthWorkouts: jest.fn(),
}));

const mockAvailability = jest.mocked(isAppleHealthAvailable);
const mockSteps = jest.mocked(getAppleHealthDailySteps);
const mockWorkouts = jest.mocked(getAppleHealthWorkouts);

describe('syncAppleHealth', () => {
  const startDate = new Date('2026-12-01T00:00:00.000Z');
  const endDate = new Date('2026-12-07T00:00:00.000Z');
  const workoutStartDate = new Date('2024-12-06T00:00:00.000Z');

  beforeEach(() => {
    jest.clearAllMocks();
    mockAvailability.mockReturnValue(true);
    mockSteps.mockResolvedValue([]);
    mockWorkouts.mockResolvedValue({
      provider: 'apple_health',
      workouts: [],
      deletedProviderRecordIds: [],
      nextAnchor: 'anchor-next',
    });
  });

  it('returns a unified sync result', async () => {
    const result = await syncAppleHealth({
      startDate,
      endDate,
      workoutStartDate,
    });

    expect(result).toEqual({
      provider: 'apple_health',
      steps: [],
      workouts: [],
      deletedWorkoutRecordIds: [],
      nextWorkoutAnchor: 'anchor-next',
      syncedAt: expect.any(String),
    });

    expect(Number.isNaN(Date.parse(result.syncedAt))).toBe(false);
  });

  it('forwards the date range and workout anchor', async () => {
    await syncAppleHealth({
      startDate,
      endDate,
      workoutStartDate,
      workoutAnchor: 'anchor-existing',
    });

    expect(mockSteps).toHaveBeenCalledWith(startDate, endDate);
    expect(mockWorkouts).toHaveBeenCalledWith({
      startDate: workoutStartDate,
      anchor: 'anchor-existing',
    });
  });

  it('omits an unspecified workout anchor', async () => {
    await syncAppleHealth({
      startDate,
      endDate,
      workoutStartDate,
    });

    expect(mockWorkouts).toHaveBeenCalledWith({
      startDate: workoutStartDate,
    });
  });

  it('rejects an invalid workout start date', async () => {
    await expect(
      syncAppleHealth({
        startDate,
        endDate,
        workoutStartDate: new Date('invalid'),
      }),
    ).rejects.toThrow(
      'A valid Apple Health workout start date is required.',
    );

    expect(mockSteps).not.toHaveBeenCalled();
    expect(mockWorkouts).not.toHaveBeenCalled();
  });

  it('rejects when Apple Health is unavailable', async () => {
    mockAvailability.mockReturnValue(false);

    await expect(
      syncAppleHealth({ startDate, endDate, workoutStartDate }),
    ).rejects.toThrow(
      'Apple Health is unavailable on this device.',
    );

    expect(mockSteps).not.toHaveBeenCalled();
    expect(mockWorkouts).not.toHaveBeenCalled();
  });

  it('rejects invalid start dates', async () => {
    await expect(
      syncAppleHealth({
        startDate: new Date('invalid'),
        endDate,
        workoutStartDate,
      }),
    ).rejects.toThrow(
      'A valid Apple Health sync start date is required.',
    );

    expect(mockSteps).not.toHaveBeenCalled();
    expect(mockWorkouts).not.toHaveBeenCalled();
  });

  it('rejects invalid end dates', async () => {
    await expect(
      syncAppleHealth({
        startDate,
        endDate: new Date('invalid'),
        workoutStartDate,
      }),
    ).rejects.toThrow(
      'A valid Apple Health sync end date is required.',
    );
  });

  it('rejects an invalid date range', async () => {
    await expect(
      syncAppleHealth({
        startDate: endDate,
        endDate: startDate,
        workoutStartDate,
      }),
    ).rejects.toThrow(
      'The Apple Health sync start date must be earlier than its end date.',
    );
  });

  it('wraps data retrieval failures', async () => {
    mockSteps.mockRejectedValue(new Error('Step query failed'));

    await expect(
      syncAppleHealth({ startDate, endDate, workoutStartDate }),
    ).rejects.toThrow(
      'Unable to synchronise Apple Health data. Please try again.',
    );
  });
});
