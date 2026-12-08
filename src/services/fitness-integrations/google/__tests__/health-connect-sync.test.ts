import { getChanges } from 'react-native-health-connect';

import type { RecordResult } from 'react-native-health-connect';

import { getGrantedHealthConnectPermissions } from '../health-connect-permissions';
import { getHealthConnectWorkoutChanges } from '../health-connect-sync';

jest.mock('react-native-health-connect', () => ({
  ExerciseType: {
    OTHER_WORKOUT: 0,
    RUNNING: 56,
    WALKING: 79,
  },
  getChanges: jest.fn(),
}));

jest.mock('../health-connect-permissions', () => ({
  getGrantedHealthConnectPermissions: jest.fn(),
}));

const mockGetChanges = getChanges as jest.Mock;
const mockGetGrantedPermissions =
  getGrantedHealthConnectPermissions as jest.Mock;

function createWorkoutRecord(
  overrides: Record<string, unknown> = {},
): RecordResult<'ExerciseSession'> {
  return {
    recordType: 'ExerciseSession',
    startTime: '2026-12-01T09:00:00.000Z',
    endTime: '2026-12-01T10:00:00.000Z',
    exerciseType: 56,
    title: 'Morning run',
    metadata: {
      id: 'health-connect-record-001',
      dataOrigin: 'com.google.android.apps.fitness',
    },
    ...overrides,
  } as unknown as RecordResult<'ExerciseSession'>;
}

function createChangesResponse(
  overrides: Record<string, unknown> = {},
) {
  return {
    upsertionChanges: [],
    deletionChanges: [],
    nextChangesToken: 'changes-token-001',
    changesTokenExpired: false,
    hasMore: false,
    ...overrides,
  };
}

describe('Health Connect incremental workout sync', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetGrantedPermissions.mockResolvedValue(['ExerciseSession']);
  });

  it('establishes an initial change-tracking position without an existing token', async () => {
    mockGetChanges.mockResolvedValueOnce(
      createChangesResponse(),
    );

    const result = await getHealthConnectWorkoutChanges();

    expect(mockGetChanges).toHaveBeenCalledTimes(1);
    expect(mockGetChanges).toHaveBeenCalledWith({
      recordTypes: ['ExerciseSession'],
    });

    expect(result).toEqual({
      workouts: [],
      deletedProviderRecordIds: [],
      nextChangesToken: 'changes-token-001',
      changesTokenExpired: false,
    });
  });

  it('uses the existing token when retrieving incremental changes', async () => {
    mockGetChanges.mockResolvedValueOnce(
      createChangesResponse({
        nextChangesToken: 'changes-token-002',
      }),
    );

    const result = await getHealthConnectWorkoutChanges(
      'changes-token-001',
    );

    expect(mockGetChanges).toHaveBeenCalledWith({
      changesToken: 'changes-token-001',
      recordTypes: ['ExerciseSession'],
    });

    expect(result.nextChangesToken).toBe('changes-token-002');
  });

  it('maps workout upsertions into imported fitness workouts', async () => {
    mockGetChanges.mockResolvedValueOnce(
      createChangesResponse({
        upsertionChanges: [
          {
            record: createWorkoutRecord(),
          },
        ],
      }),
    );

    const result = await getHealthConnectWorkoutChanges();

    expect(result.workouts).toHaveLength(1);
    expect(result.workouts[0]).toMatchObject({
      provider: 'health_connect',
      providerRecordId: 'health-connect-record-001',
      activityType: 'Running',
      durationSeconds: 3600,
    });
  });

  it('collects multiple pages and advances the token between requests', async () => {
    mockGetChanges
      .mockResolvedValueOnce(
        createChangesResponse({
          upsertionChanges: [
            {
              record: createWorkoutRecord(),
            },
          ],
          nextChangesToken: 'changes-token-002',
          hasMore: true,
        }),
      )
      .mockResolvedValueOnce(
        createChangesResponse({
          upsertionChanges: [
            {
              record: createWorkoutRecord({
                metadata: {
                  id: 'health-connect-record-002',
                  dataOrigin: 'com.google.android.apps.fitness',
                },
              }),
            },
          ],
          nextChangesToken: 'changes-token-003',
          hasMore: false,
        }),
      );

    const result = await getHealthConnectWorkoutChanges(
      'changes-token-001',
    );

    expect(mockGetChanges).toHaveBeenCalledTimes(2);

    expect(mockGetChanges).toHaveBeenNthCalledWith(
      1,
      {
        changesToken: 'changes-token-001',
        recordTypes: ['ExerciseSession'],
      },
    );

    expect(mockGetChanges).toHaveBeenNthCalledWith(
      2,
      {
        changesToken: 'changes-token-002',
        recordTypes: ['ExerciseSession'],
      },
    );

    expect(result.workouts).toHaveLength(2);
    expect(result.workouts.map(workout => workout.providerRecordId)).toEqual([
      'health-connect-record-001',
      'health-connect-record-002',
    ]);
    expect(result.nextChangesToken).toBe('changes-token-003');
  });

  it('collects deleted workout IDs and removes duplicate deletion IDs', async () => {
    mockGetChanges.mockResolvedValueOnce(
      createChangesResponse({
        deletionChanges: [
          { recordId: 'deleted-record-001' },
          { recordId: 'deleted-record-002' },
          { recordId: 'deleted-record-001' },
          { recordId: '' },
        ],
      }),
    );

    const result = await getHealthConnectWorkoutChanges();

    expect(result.deletedProviderRecordIds).toEqual([
      'deleted-record-001',
      'deleted-record-002',
    ]);
  });

  it('discards all collected changes when a token expires on a later page', async () => {
    mockGetChanges
      .mockResolvedValueOnce(
        createChangesResponse({
          upsertionChanges: [
            {
              record: createWorkoutRecord(),
            },
          ],
          deletionChanges: [
            { recordId: 'deleted-record-001' },
          ],
          nextChangesToken: 'changes-token-002',
          hasMore: true,
        }),
      )
      .mockResolvedValueOnce(
        createChangesResponse({
          nextChangesToken: 'expired-token',
          changesTokenExpired: true,
        }),
      );

    const result = await getHealthConnectWorkoutChanges(
      'changes-token-001',
    );

    expect(result).toEqual({
      workouts: [],
      deletedProviderRecordIds: [],
      nextChangesToken: null,
      changesTokenExpired: true,
    });
  });

  it('rejects repeated changes tokens instead of looping indefinitely', async () => {
    mockGetChanges
      .mockResolvedValueOnce(
        createChangesResponse({
          nextChangesToken: 'changes-token-002',
          hasMore: true,
        }),
      )
      .mockResolvedValueOnce(
        createChangesResponse({
          nextChangesToken: 'changes-token-002',
          hasMore: true,
        }),
      );

    await expect(
      getHealthConnectWorkoutChanges('changes-token-001'),
    ).rejects.toThrow(
      'Health Connect returned a repeated changes token.',
    );

    expect(mockGetChanges).toHaveBeenCalledTimes(2);
  });

  it('rejects sync when exercise session permission is missing', async () => {
    mockGetGrantedPermissions.mockResolvedValue(['Steps']);

    await expect(
      getHealthConnectWorkoutChanges(),
    ).rejects.toThrow(
      'Exercise sessions permission has not been granted in Health Connect.',
    );

    expect(mockGetChanges).not.toHaveBeenCalled();
  });

  it('does not return partial changes when a later page request fails', async () => {
    mockGetChanges
      .mockResolvedValueOnce(
        createChangesResponse({
          upsertionChanges: [
            {
              record: createWorkoutRecord(),
            },
          ],
          nextChangesToken: 'changes-token-002',
          hasMore: true,
        }),
      )
      .mockRejectedValueOnce(
        new Error('Native Health Connect failure'),
      );

    await expect(
      getHealthConnectWorkoutChanges('changes-token-001'),
    ).rejects.toThrow(
      'Unable to synchronise workout changes from Health Connect. Please try again.',
    );

    expect(mockGetChanges).toHaveBeenCalledTimes(2);
  });

  it('rejects an invalid next changes token', async () => {
    mockGetChanges.mockResolvedValueOnce(
      createChangesResponse({
        nextChangesToken: ' ',
      }),
    );

    await expect(
      getHealthConnectWorkoutChanges(),
    ).rejects.toThrow(
      'Health Connect returned an invalid changes token.',
    );
  });

  it('wraps native SDK failures with a useful error', async () => {
    mockGetChanges.mockRejectedValueOnce(
      new Error('Native Health Connect failure'),
    );

    await expect(
      getHealthConnectWorkoutChanges(),
    ).rejects.toThrow(
      'Unable to synchronise workout changes from Health Connect. Please try again.',
    );
  });
});
