import { readRecords } from 'react-native-health-connect';

import type { RecordResult } from 'react-native-health-connect';

import { getGrantedHealthConnectPermissions } from '../health-connect-permissions';
import { getHealthConnectWorkouts } from '../health-connect-workouts';

jest.mock('react-native-health-connect', () => ({
  ExerciseType: {
    OTHER_WORKOUT: 0,
    RUNNING: 56,
    WALKING: 79,
  },
  readRecords: jest.fn(),
}));

jest.mock('../health-connect-permissions', () => ({
  getGrantedHealthConnectPermissions: jest.fn(),
}));

const mockReadRecords = readRecords as jest.Mock;
const mockGetGrantedPermissions =
  getGrantedHealthConnectPermissions as jest.Mock;

const startTime = '2026-12-01T08:00:00.000Z';
const endTime = '2026-12-02T08:00:00.000Z';

function createWorkoutRecord(
  overrides: Record<string, unknown> = {},
): RecordResult<'ExerciseSession'> {
  return {
    recordType: 'ExerciseSession',
    startTime: '2026-12-01T09:00:00.000Z',
    endTime: '2026-12-01T10:00:00.000Z',
    exerciseType: 56,
    title: 'Morning run',
    notes: 'Outdoor training session',
    metadata: {
      id: 'health-connect-record-001',
      dataOrigin: 'com.google.android.apps.fitness',
      lastModifiedTime: '2026-12-01T10:05:00.000Z',
      clientRecordId: 'client-record-001',
      clientRecordVersion: 2,
      device: {
        manufacturer: 'Google',
        model: 'Pixel Watch',
        type: 2,
      },
      recordingMethod: 1,
    },
    ...overrides,
  } as unknown as RecordResult<'ExerciseSession'>;
}

describe('Health Connect workout retrieval', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetGrantedPermissions.mockResolvedValue(['ExerciseSession']);
  });

  it('retrieves and maps workout records', async () => {
    mockReadRecords.mockResolvedValueOnce({
      records: [createWorkoutRecord()],
    });

    const workouts = await getHealthConnectWorkouts({
      startTime,
      endTime,
    });

    expect(workouts).toHaveLength(1);
    expect(workouts[0]).toMatchObject({
      provider: 'health_connect',
      providerRecordId: 'health-connect-record-001',
      activityType: 'Running',
      startDate: '2026-12-01T09:00:00.000Z',
      endDate: '2026-12-01T10:00:00.000Z',
      durationSeconds: 3600,
      source: {
        name: 'com.google.android.apps.fitness',
        packageName: 'com.google.android.apps.fitness',
      },
    });
  });

  it('preserves original provider metadata', async () => {
    mockReadRecords.mockResolvedValueOnce({
      records: [createWorkoutRecord()],
    });

    const workouts = await getHealthConnectWorkouts({
      startTime,
      endTime,
    });

    expect(workouts[0].providerMetadata).toEqual({
      exerciseType: 56,
      title: 'Morning run',
      notes: 'Outdoor training session',
      lastModifiedTime: '2026-12-01T10:05:00.000Z',
      clientRecordId: 'client-record-001',
      clientRecordVersion: 2,
      device: {
        manufacturer: 'Google',
        model: 'Pixel Watch',
        type: 2,
      },
      recordingMethod: 1,
      startZoneOffset: null,
      endZoneOffset: null,
    });
  });

  it('uses a fallback label for unknown exercise types', async () => {
    mockReadRecords.mockResolvedValueOnce({
      records: [
        createWorkoutRecord({
          exerciseType: 9999,
        }),
      ],
    });

    const workouts = await getHealthConnectWorkouts({
      startTime,
      endTime,
    });

    expect(workouts[0].activityType).toBe('Other workout');
    expect(workouts[0].providerMetadata?.exerciseType).toBe(9999);
  });

  it('retrieves all pages of workout records', async () => {
    mockReadRecords
      .mockResolvedValueOnce({
        records: [createWorkoutRecord()],
        pageToken: 'next-page',
      })
      .mockResolvedValueOnce({
        records: [
          createWorkoutRecord({
            metadata: {
              id: 'health-connect-record-002',
              dataOrigin: 'com.google.android.apps.fitness',
            },
          }),
        ],
      });

    const workouts = await getHealthConnectWorkouts({
      startTime,
      endTime,
    });

    expect(workouts).toHaveLength(2);
    expect(mockReadRecords).toHaveBeenCalledTimes(2);

    expect(mockReadRecords).toHaveBeenNthCalledWith(
      1,
      'ExerciseSession',
      expect.objectContaining({
        ascendingOrder: true,
        pageSize: 1000,
        timeRangeFilter: {
          operator: 'between',
          startTime,
          endTime,
        },
      }),
    );

    expect(mockReadRecords).toHaveBeenNthCalledWith(
      2,
      'ExerciseSession',
      expect.objectContaining({
        pageToken: 'next-page',
      }),
    );
  });

  it('rejects retrieval when exercise session permission is missing', async () => {
    mockGetGrantedPermissions.mockResolvedValue(['Steps']);

    await expect(
      getHealthConnectWorkouts({ startTime, endTime }),
    ).rejects.toThrow(
      'Exercise sessions permission has not been granted in Health Connect.',
    );

    expect(mockReadRecords).not.toHaveBeenCalled();
  });

  it('rejects an invalid date range', async () => {
    await expect(
      getHealthConnectWorkouts({
        startTime: 'invalid-date',
        endTime,
      }),
    ).rejects.toThrow('Invalid Health Connect workout date range.');

    expect(mockGetGrantedPermissions).not.toHaveBeenCalled();
    expect(mockReadRecords).not.toHaveBeenCalled();
  });

  it('rejects records without an original provider ID', async () => {
    mockReadRecords.mockResolvedValueOnce({
      records: [
        createWorkoutRecord({
          metadata: {
            dataOrigin: 'com.google.android.apps.fitness',
          },
        }),
      ],
    });

    await expect(
      getHealthConnectWorkouts({ startTime, endTime }),
    ).rejects.toThrow(
      'Invalid Health Connect workout record: original record ID is missing.',
    );
  });

  it('rejects records with invalid timestamps', async () => {
    mockReadRecords.mockResolvedValueOnce({
      records: [
        createWorkoutRecord({
          startTime: 'invalid-date',
        }),
      ],
    });

    await expect(
      getHealthConnectWorkouts({ startTime, endTime }),
    ).rejects.toThrow(
      'Invalid Health Connect workout record: invalid workout timestamps.',
    );
  });

  it('rejects a repeated pagination token instead of looping indefinitely', async () => {
    mockReadRecords
      .mockResolvedValueOnce({
        records: [createWorkoutRecord()],
        pageToken: 'repeated-token',
      })
      .mockResolvedValueOnce({
        records: [],
        pageToken: 'repeated-token',
      });

    await expect(
      getHealthConnectWorkouts({ startTime, endTime }),
    ).rejects.toThrow(
      'Health Connect returned a repeated workout pagination token.',
    );
  });

  it('returns an empty array when no workouts are available', async () => {
    mockReadRecords.mockResolvedValueOnce({
      records: [],
    });

    await expect(
      getHealthConnectWorkouts({ startTime, endTime }),
    ).resolves.toEqual([]);
  });

  it('wraps native SDK read failures with a useful error', async () => {
    mockReadRecords.mockRejectedValueOnce(
      new Error('Native Health Connect failure'),
    );

    await expect(
      getHealthConnectWorkouts({ startTime, endTime }),
    ).rejects.toThrow(
      'Unable to retrieve workouts from Health Connect. Please try again.',
    );
  });
});
