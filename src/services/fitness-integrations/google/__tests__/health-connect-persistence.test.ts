import * as SecureStore from 'expo-secure-store';

import { supabase } from '@/lib/supabase';
import type { ImportedFitnessWorkout } from '../../types';
import { getHealthConnectWorkouts } from '../health-connect-workouts';
import { getHealthConnectWorkoutChanges } from '../health-connect-sync';

import {
  connectHealthConnect,
  deleteImportedHealthConnectWorkouts,
  disconnectHealthConnect,
  getHealthConnectConnectionStatus,
  recordHealthConnectPermissionEvent,
  syncAndPersistHealthConnect,
} from '../health-connect-persistence';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: jest.fn(),
    },
    from: jest.fn(),
    rpc: jest.fn(),
  },
}));

jest.mock('../health-connect-workouts', () => ({
  getHealthConnectWorkouts: jest.fn(),
}));

jest.mock('../health-connect-sync', () => ({
  getHealthConnectWorkoutChanges: jest.fn(),
}));

const mockGetUser = supabase.auth.getUser as jest.Mock;
const mockFrom = supabase.from as jest.Mock;
const mockRpc = supabase.rpc as jest.Mock;

const mockDeleteItem = SecureStore.deleteItemAsync as jest.Mock;
const mockGetItem = SecureStore.getItemAsync as jest.Mock;
const mockSetItem = SecureStore.setItemAsync as jest.Mock;
const mockGetWorkouts = getHealthConnectWorkouts as jest.Mock;
const mockGetChanges = getHealthConnectWorkoutChanges as jest.Mock;

const USER_ID = 'trainr-test-user-001';
const STORAGE_KEY =
  `trainr.fitness-sync-anchor.v1.${USER_ID}.health_connect`;

function authenticate() {
  mockGetUser.mockResolvedValue({
    data: {
      user: {
        id: USER_ID,
      },
    },
    error: null,
  });
}

function makeStatusQuery(status: string | null = 'connected') {
  const query = {
    select: jest.fn(),
    eq: jest.fn(),
    maybeSingle: jest.fn(),
  };

  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.maybeSingle.mockResolvedValue({
    data: status ? { status } : null,
    error: null,
  });

  mockFrom.mockReturnValue(query);

  return query;
}

describe('Health Connect persistence lifecycle', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    authenticate();

    mockRpc.mockResolvedValue({
      data: null,
      error: null,
    });

    mockDeleteItem.mockResolvedValue(undefined);
  });

  describe('authentication', () => {
    it('rejects operations when no user is authenticated', async () => {
      mockGetUser.mockResolvedValue({
        data: { user: null },
        error: null,
      });

      await expect(
        getHealthConnectConnectionStatus(),
      ).rejects.toThrow(
        'Please sign in to synchronise Health Connect workouts.',
      );

      expect(mockFrom).not.toHaveBeenCalled();
    });

    it('rejects operations when authentication lookup fails', async () => {
      mockGetUser.mockResolvedValue({
        data: {
          user: null,
        },
        error: new Error('Authentication unavailable'),
      });

      await expect(
        connectHealthConnect(),
      ).rejects.toThrow(
        'Unable to verify your account. Please try again.',
      );

      expect(mockRpc).not.toHaveBeenCalled();
    });
  });

  describe('connection status', () => {
    it('checks the authenticated user Health Connect integration', async () => {
      const query = makeStatusQuery('connected');

      await expect(
        getHealthConnectConnectionStatus(),
      ).resolves.toBe('connected');

      expect(mockFrom).toHaveBeenCalledWith(
        'fitness_integrations',
      );

      expect(query.select).toHaveBeenCalledWith('status');

      expect(query.eq).toHaveBeenNthCalledWith(
        1,
        'user_id',
        USER_ID,
      );

      expect(query.eq).toHaveBeenNthCalledWith(
        2,
        'provider',
        'health_connect',
      );
    });

    it('returns disconnected when no integration record exists', async () => {
      makeStatusQuery(null);

      await expect(
        getHealthConnectConnectionStatus(),
      ).resolves.toBe('disconnected');
    });

    it('rejects when the integration status query fails', async () => {
      const query = makeStatusQuery();

      query.maybeSingle.mockResolvedValue({
        data: null,
        error: new Error('Database unavailable'),
      });

      await expect(
        getHealthConnectConnectionStatus(),
      ).rejects.toThrow(
        'Unable to check your Health Connect connection.',
      );
    });
  });

  describe('permission lifecycle events', () => {
    it.each([
      'permission_request_started',
      'permission_request_completed',
      'permission_request_failed',
    ] as const)(
      'records the %s event',
      async (eventType) => {
        await recordHealthConnectPermissionEvent(eventType);

        expect(mockRpc).toHaveBeenCalledWith(
          'record_fitness_integration_event',
          {
            p_provider: 'health_connect',
            p_event_type: eventType,
            p_imported_count: null,
            p_deleted_count: null,
          },
        );
      },
    );

    it('does not reject when lifecycle event recording fails', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: new Error('Audit service unavailable'),
      });

      await expect(
        recordHealthConnectPermissionEvent(
          'permission_request_started',
        ),
      ).resolves.toBeUndefined();
    });
  });

  describe('connect', () => {
    it('registers the database connection before clearing the previous sync state', async () => {
      const calls: string[] = [];

      mockRpc.mockImplementation(async () => {
        calls.push('connect');
        return { data: null, error: null };
      });

      mockDeleteItem.mockImplementation(async () => {
        calls.push('clear-storage');
      });

      await connectHealthConnect();

      expect(calls).toEqual([
        'connect',
        'clear-storage',
      ]);

      expect(mockRpc).toHaveBeenCalledWith(
        'connect_fitness_integration',
        {
          p_provider: 'health_connect',
        },
      );

      expect(mockDeleteItem).toHaveBeenCalledWith(
        STORAGE_KEY,
      );
    });

    it('preserves the previous sync state when database connection fails', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: new Error('Connection failed'),
      });

      await expect(
        connectHealthConnect(),
      ).rejects.toThrow(
        'Unable to connect Health Connect. Please try again.',
      );

      expect(mockDeleteItem).not.toHaveBeenCalled();
    });

    it('reports when the database connection succeeds but local state cannot be cleared', async () => {
      mockDeleteItem.mockRejectedValue(
        new Error('SecureStore unavailable'),
      );

      await expect(
        connectHealthConnect(),
      ).rejects.toThrow(
        'Health Connect is connected, but its previous sync position could not be reset. Please try connecting again.',
      );
    });
  });

  describe('disconnect', () => {
    it('disconnects the database integration before clearing local sync state', async () => {
      const calls: string[] = [];

      mockRpc.mockImplementation(async () => {
        calls.push('disconnect');
        return { data: null, error: null };
      });

      mockDeleteItem.mockImplementation(async () => {
        calls.push('clear-storage');
      });

      await disconnectHealthConnect();

      expect(calls).toEqual([
        'disconnect',
        'clear-storage',
      ]);

      expect(mockRpc).toHaveBeenCalledWith(
        'disconnect_fitness_integration',
        {
          p_provider: 'health_connect',
        },
      );

      expect(mockDeleteItem).toHaveBeenCalledWith(
        STORAGE_KEY,
      );
    });

    it('preserves local sync state when database disconnection fails', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: new Error('Disconnect failed'),
      });

      await expect(
        disconnectHealthConnect(),
      ).rejects.toThrow(
        'Unable to disconnect Health Connect. Please try again.',
      );

      expect(mockDeleteItem).not.toHaveBeenCalled();
    });
  });

  describe('delete imported workouts', () => {
    it('deletes imported workouts and clears local sync state', async () => {
      mockRpc.mockResolvedValue({
        data: 4,
        error: null,
      });

      await expect(
        deleteImportedHealthConnectWorkouts(),
      ).resolves.toBe(4);

      expect(mockRpc).toHaveBeenCalledWith(
        'delete_imported_fitness_workouts',
        {
          p_provider: 'health_connect',
        },
      );

      expect(mockDeleteItem).toHaveBeenCalledWith(
        STORAGE_KEY,
      );
    });

    it('does not clear local state when database deletion fails', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: new Error('Deletion failed'),
      });

      await expect(
        deleteImportedHealthConnectWorkouts(),
      ).rejects.toThrow(
        'Unable to delete imported Health Connect workouts. Please try again.',
      );

      expect(mockDeleteItem).not.toHaveBeenCalled();
    });

    it('returns zero when the deletion RPC does not return a numeric count', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: null,
      });

      await expect(
        deleteImportedHealthConnectWorkouts(),
      ).resolves.toBe(0);
    });
  });
});


function createHealthConnectWorkout(
  overrides: Partial<ImportedFitnessWorkout> = {},
): ImportedFitnessWorkout {
  return {
    provider: 'health_connect',
    providerRecordId: 'hc-workout-001',
    activityType: 'Running',
    startDate: '2026-12-01T09:00:00.000Z',
    endDate: '2026-12-01T10:00:00.000Z',
    durationSeconds: 3600,
    source: {
      name: 'Google Fit',
      packageName: 'com.google.android.apps.fitness',
    },
    providerMetadata: {
      dataOrigin: 'com.google.android.apps.fitness',
    },
    ...overrides,
  };
}

describe('Health Connect workout synchronisation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    authenticate();
    makeStatusQuery('connected');

    mockGetItem.mockResolvedValue(null);
    mockSetItem.mockResolvedValue(undefined);
    mockGetWorkouts.mockResolvedValue([]);
    mockGetChanges.mockResolvedValue({
      workouts: [],
      deletedProviderRecordIds: [],
      nextChangesToken: 'baseline-token',
      changesTokenExpired: false,
    });
    mockRpc.mockResolvedValue({
      data: [{ imported_count: 0, deleted_count: 0 }],
      error: null,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('imports the initial 30-day history and persists the merged workout changes', async () => {
    const historicalWorkout = createHealthConnectWorkout({
      providerRecordId: 'historical-001',
      totalEnergyBurnedKilocalories: 450,
      totalDistanceMeters: 5200,
    });

    const updatedWorkout = createHealthConnectWorkout({
      providerRecordId: 'historical-001',
      activityType: 'Trail Running',
      totalEnergyBurnedKilocalories: 500,
      totalDistanceMeters: 6100,
    });

    const workoutWithoutMetrics = createHealthConnectWorkout({
      providerRecordId: 'incremental-001',
      activityType: 'Strength Training',
      totalEnergyBurnedKilocalories: undefined,
      totalDistanceMeters: undefined,
    });

    mockGetWorkouts.mockResolvedValue([historicalWorkout]);

    mockGetChanges
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'baseline-token',
        changesTokenExpired: false,
      })
      .mockResolvedValueOnce({
        workouts: [updatedWorkout, workoutWithoutMetrics],
        deletedProviderRecordIds: [],
        nextChangesToken: 'final-token',
        changesTokenExpired: false,
      });

    mockRpc.mockResolvedValue({
      data: [{ imported_count: 2, deleted_count: 0 }],
      error: null,
    });

    const result = await syncAndPersistHealthConnect();

    expect(mockGetChanges).toHaveBeenNthCalledWith(1, null);
    expect(mockGetWorkouts).toHaveBeenCalledWith({
      startTime: '2026-11-06T12:00:00.000Z',
      endTime: '2026-12-06T12:00:00.000Z',
    });
    expect(mockGetChanges).toHaveBeenNthCalledWith(
      2,
      'baseline-token',
    );

    expect(mockRpc).toHaveBeenCalledWith(
      'persist_health_connect_workout_changes',
      {
        p_workouts: [
          expect.objectContaining({
            provider_record_id: 'historical-001',
            activity_type: 'Trail Running',
            energy_kcal: 500,
            distance_meters: 6100,
            source_metadata: {
              source: updatedWorkout.source,
              providerMetadata: updatedWorkout.providerMetadata,
            },
          }),
          expect.objectContaining({
            provider_record_id: 'incremental-001',
            activity_type: 'Strength Training',
            energy_kcal: null,
            distance_meters: null,
          }),
        ],
        p_deleted_provider_record_ids: [],
        p_token_recovered: false,
      },
    );

    expect(mockSetItem).toHaveBeenCalledWith(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        historyStartDate: '2026-11-06T12:00:00.000Z',
        changesToken: 'final-token',
        initialImportCompleted: true,
      }),
    );

    expect(result).toEqual({
      provider: 'health_connect',
      importedCount: 2,
      deletedProviderRecordIds: [],
      syncedAt: '2026-12-06T12:00:00.000Z',
    });
  });

  it('deduplicates workouts and prevents deleted records from being reinserted', async () => {
    const historicalWorkout = createHealthConnectWorkout({
      providerRecordId: 'duplicate-001',
      activityType: 'Running',
    });

    const duplicateWorkout = createHealthConnectWorkout({
      providerRecordId: 'duplicate-001',
      activityType: 'Cycling',
    });

    const deletedWorkout = createHealthConnectWorkout({
      providerRecordId: 'deleted-001',
    });

    const incrementalWorkout = createHealthConnectWorkout({
      providerRecordId: 'incremental-002',
      activityType: 'Swimming',
    });

    mockGetWorkouts.mockResolvedValue([
      historicalWorkout,
      duplicateWorkout,
      deletedWorkout,
    ]);

    mockGetChanges
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'baseline-token',
        changesTokenExpired: false,
      })
      .mockResolvedValueOnce({
        workouts: [historicalWorkout, incrementalWorkout],
        deletedProviderRecordIds: ['deleted-001'],
        nextChangesToken: 'final-token',
        changesTokenExpired: false,
      });

    await syncAndPersistHealthConnect();

    const persistenceCall = mockRpc.mock.calls.find(
      ([rpcName]) =>
        rpcName === 'persist_health_connect_workout_changes',
    );

    expect(persistenceCall).toBeDefined();

    const payload = persistenceCall![1];

    expect(payload.p_workouts).toHaveLength(2);
    expect(
      payload.p_workouts.map(
        (workout: { provider_record_id: string }) =>
          workout.provider_record_id,
      ),
    ).toEqual(['duplicate-001', 'incremental-002']);

    expect(
      payload.p_workouts.find(
        (workout: { provider_record_id: string }) =>
          workout.provider_record_id === 'duplicate-001',
      ).activity_type,
    ).toBe('Running');

    expect(payload.p_deleted_provider_record_ids).toEqual([
      'deleted-001',
    ]);
  });

  it('advances the local sync token only after database persistence succeeds', async () => {
    mockGetWorkouts.mockResolvedValue([
      createHealthConnectWorkout(),
    ]);

    mockGetChanges
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'baseline-token',
        changesTokenExpired: false,
      })
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'final-token',
        changesTokenExpired: false,
      });

    await syncAndPersistHealthConnect();

    const persistenceCallOrder =
      mockRpc.mock.invocationCallOrder[0];

    const secureStoreCallOrder =
      mockSetItem.mock.invocationCallOrder[0];

    expect(persistenceCallOrder).toBeDefined();
    expect(secureStoreCallOrder).toBeDefined();
    expect(persistenceCallOrder).toBeLessThan(
      secureStoreCallOrder,
    );
  });
});


describe('Health Connect synchronisation failure and recovery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));

    authenticate();
    makeStatusQuery('connected');

    mockGetItem.mockResolvedValue(
      JSON.stringify({
        version: 1,
        historyStartDate: '2026-11-06T12:00:00.000Z',
        changesToken: 'stored-token',
        initialImportCompleted: true,
      }),
    );

    mockSetItem.mockResolvedValue(undefined);
    mockGetWorkouts.mockResolvedValue([]);
    mockGetChanges.mockResolvedValue({
      workouts: [],
      deletedProviderRecordIds: [],
      nextChangesToken: 'next-token',
      changesTokenExpired: false,
    });

    mockRpc.mockResolvedValue({
      data: [{ imported_count: 0, deleted_count: 0 }],
      error: null,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not advance the stored token when database persistence fails', async () => {
    mockGetChanges.mockResolvedValue({
      workouts: [createHealthConnectWorkout()],
      deletedProviderRecordIds: [],
      nextChangesToken: 'uncommitted-token',
      changesTokenExpired: false,
    });

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: new Error('Database unavailable'),
    });

    await expect(
      syncAndPersistHealthConnect(),
    ).rejects.toThrow(
      'Unable to save Health Connect workout changes. Your sync position was not advanced.',
    );

    expect(mockSetItem).not.toHaveBeenCalled();

    expect(mockRpc).toHaveBeenCalledWith(
      'record_fitness_integration_event',
      expect.objectContaining({
        p_event_type: 'sync_failed',
      }),
    );
  });

  it('recovers an expired incremental token using a fresh bounded history window', async () => {
    const recoveredWorkout = createHealthConnectWorkout({
      providerRecordId: 'recovered-workout-001',
    });

    mockGetChanges
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: null,
        changesTokenExpired: true,
      })
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'recovery-baseline',
        changesTokenExpired: false,
      })
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'recovered-final-token',
        changesTokenExpired: false,
      });

    mockGetWorkouts.mockResolvedValue([recoveredWorkout]);

    await syncAndPersistHealthConnect();

    expect(mockGetWorkouts).toHaveBeenCalledWith({
      startTime: '2026-11-06T12:00:00.000Z',
      endTime: '2026-12-06T12:00:00.000Z',
    });

    expect(mockRpc).toHaveBeenCalledWith(
      'persist_health_connect_workout_changes',
      expect.objectContaining({
        p_workouts: [
          expect.objectContaining({
            provider_record_id: 'recovered-workout-001',
          }),
        ],
        p_deleted_provider_record_ids: [],
        p_token_recovered: true,
      }),
    );

    expect(mockSetItem).toHaveBeenCalledWith(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        historyStartDate: '2026-11-06T12:00:00.000Z',
        changesToken: 'recovered-final-token',
        initialImportCompleted: true,
      }),
    );
  });

  it('retries the initial historical import when its change token expires', async () => {
    const historicalWorkout = createHealthConnectWorkout({
      providerRecordId: 'retry-import-001',
    });

    mockGetItem.mockResolvedValue(null);
    mockGetWorkouts.mockResolvedValue([historicalWorkout]);

    mockGetChanges
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'first-baseline',
        changesTokenExpired: false,
      })
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: null,
        changesTokenExpired: true,
      })
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'second-baseline',
        changesTokenExpired: false,
      })
      .mockResolvedValueOnce({
        workouts: [],
        deletedProviderRecordIds: [],
        nextChangesToken: 'retry-final-token',
        changesTokenExpired: false,
      });

    await syncAndPersistHealthConnect();

    expect(mockGetWorkouts).toHaveBeenCalledTimes(2);
    expect(mockGetChanges).toHaveBeenNthCalledWith(1, null);
    expect(mockGetChanges).toHaveBeenNthCalledWith(
      2,
      'first-baseline',
    );
    expect(mockGetChanges).toHaveBeenNthCalledWith(3, null);
    expect(mockGetChanges).toHaveBeenNthCalledWith(
      4,
      'second-baseline',
    );

    expect(mockSetItem).toHaveBeenCalledWith(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        historyStartDate: '2026-11-06T12:00:00.000Z',
        changesToken: 'retry-final-token',
        initialImportCompleted: true,
      }),
    );
  });

  it('does not record sync_failed when the integration is disconnected', async () => {
    makeStatusQuery('disconnected');

    await expect(
      syncAndPersistHealthConnect(),
    ).rejects.toThrow(
      'Health Connect is disconnected. Reconnect it before synchronising.',
    );

    expect(mockGetItem).not.toHaveBeenCalled();
    expect(mockGetChanges).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
    expect(mockSetItem).not.toHaveBeenCalled();
  });
});
