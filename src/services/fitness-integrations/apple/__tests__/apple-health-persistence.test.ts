import * as SecureStore from 'expo-secure-store';

import { supabase } from '@/lib/supabase';

import {
  connectAppleHealth,
  deleteImportedFitnessWorkouts,
  disconnectAppleHealth,
  getAppleHealthConnectionStatus,
  getAppleHealthWorkoutAnchor,
  syncAndPersistAppleHealth,
} from '../apple-health-persistence';
import { syncAppleHealth } from '../apple-health-sync';

import type { AppleHealthSyncResult } from '../../types';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getUser: jest.fn() },
    from: jest.fn(),
    rpc: jest.fn(),
  },
}));

jest.mock('../apple-health-sync', () => ({
  syncAppleHealth: jest.fn(),
}));

const getItem = jest.mocked(SecureStore.getItemAsync);
const setItem = jest.mocked(SecureStore.setItemAsync);
const deleteItem = jest.mocked(SecureStore.deleteItemAsync);
const getUser = jest.mocked(supabase.auth.getUser);
const from = jest.mocked(supabase.from);
const rpc = jest.mocked(supabase.rpc);
const sync = jest.mocked(syncAppleHealth);

const USER_ID = 'gym-goer-123';
const LEGACY_KEY = `trainr.fitness-sync-anchor.v1.${USER_ID}.apple_health`;
const KEY = `trainr.fitness-sync-anchor.v2.${USER_ID}.apple_health`;
const OLD_ANCHOR = 'opaque-anchor-existing';
const NEXT_ANCHOR = 'opaque-anchor-next';
const WORKOUT_WINDOW_START = '2024-12-06T12:00:00.000Z';

function storedState(
  anchor: string | null = null,
  windowStartDate = WORKOUT_WINDOW_START,
): string {
  return JSON.stringify({
    version: 2,
    windowStartDate,
    anchor,
  });
}

const workout = {
  provider: 'apple_health' as const,
  providerRecordId: 'healthkit-workout-001',
  activityType: 'running',
  startDate: '2026-12-04T08:00:00.000Z',
  endDate: '2026-12-04T08:45:00.000Z',
  durationSeconds: 2700,
  totalEnergyBurnedKilocalories: 350,
  totalDistanceMeters: 5000,
  source: {
    name: 'Apple Watch',
    bundleIdentifier: 'com.apple.health',
    version: '1.0',
  },
};

const result: AppleHealthSyncResult = {
  provider: 'apple_health',
  steps: [],
  workouts: [workout],
  deletedWorkoutRecordIds: [],
  nextWorkoutAnchor: NEXT_ANCHOR,
  syncedAt: '2026-12-04T09:00:00.000Z',
};

const options = {
  startDate: new Date('2026-12-01T00:00:00.000Z'),
  endDate: new Date('2026-12-05T00:00:00.000Z'),
};

function authenticate() {
  getUser.mockResolvedValue({
    data: {
      user: {
        id: USER_ID,
        app_metadata: {},
        user_metadata: {},
        aud: 'authenticated',
        created_at: '2026-01-01T00:00:00.000Z',
      },
    },
    error: null,
  } as never);
}

function makeStatusQuery(
  status: string | null = 'connected',
  error: unknown = null,
) {
  const query: Record<string, jest.Mock> = {};

  query.select = jest.fn(() => query);
  query.eq = jest.fn(() => query);
  query.maybeSingle = jest.fn().mockResolvedValue({
    data: status ? { status } : null,
    error,
  });

  return query;
}

function makeRpcSuccess(data: unknown = null) {
  rpc.mockResolvedValue({
    data,
    error: null,
  } as never);
}

describe('Apple Health persistence', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    authenticate();

    jest.useFakeTimers().setSystemTime(
      new Date('2026-12-06T12:00:00.000Z'),
    );

    getItem.mockResolvedValue(storedState(OLD_ANCHOR));
    setItem.mockResolvedValue(undefined);
    deleteItem.mockResolvedValue(undefined);

    sync.mockResolvedValue(result);

    from.mockReturnValue(makeStatusQuery() as never);
    makeRpcSuccess();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('reads the anchor using the authenticated user-specific key', async () => {
    getItem.mockResolvedValue(storedState(OLD_ANCHOR));

    await expect(getAppleHealthWorkoutAnchor()).resolves.toBe(OLD_ANCHOR);
    expect(getItem).toHaveBeenCalledWith(KEY);
  });

  it('rejects anchor retrieval when the user is signed out', async () => {
    getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    } as never);

    await expect(getAppleHealthWorkoutAnchor()).rejects.toThrow('Please sign in');
    expect(getItem).not.toHaveBeenCalled();
  });

  it('returns connected when the integration status is connected', async () => {
    await expect(getAppleHealthConnectionStatus()).resolves.toBe('connected');

    expect(from).toHaveBeenCalledWith('fitness_integrations');
  });

  it('treats a missing integration row as disconnected', async () => {
    from.mockReturnValue(makeStatusQuery(null) as never);

    await expect(getAppleHealthConnectionStatus()).resolves.toBe('disconnected');
  });

  it('returns disconnected when the integration row is not connected', async () => {
    from.mockReturnValue(makeStatusQuery('disconnected') as never);

    await expect(getAppleHealthConnectionStatus()).resolves.toBe('disconnected');
  });

  it('reports a connection-status lookup failure', async () => {
    from.mockReturnValue(
      makeStatusQuery(null, new Error('Database unavailable')) as never,
    );

    await expect(getAppleHealthConnectionStatus()).rejects.toThrow(
      'Unable to check your Apple Health connection.',
    );
  });

  it('clears the previous anchor before recording a connection', async () => {
    await connectAppleHealth();

    expect(deleteItem).toHaveBeenCalledWith(LEGACY_KEY);
    expect(deleteItem).toHaveBeenCalledWith(KEY);
    expect(rpc).toHaveBeenCalledWith('connect_fitness_integration', {
      p_provider: 'apple_health',
    });
    expect(deleteItem.mock.invocationCallOrder[0]).toBeLessThan(
      rpc.mock.invocationCallOrder[0],
    );
  });

  it('does not connect when the previous anchor cannot be cleared', async () => {
    deleteItem.mockRejectedValueOnce(new Error('SecureStore unavailable'));

    await expect(connectAppleHealth()).rejects.toThrow(
      'Unable to prepare Apple Health for connection. Please try again.',
    );

    expect(rpc).not.toHaveBeenCalled();
  });

  it('reports a connection RPC failure', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: new Error('Connection failed'),
    } as never);

    await expect(connectAppleHealth()).rejects.toThrow(
      'Unable to connect Apple Health. Please try again.',
    );
  });

  it('disconnects before clearing the local anchor', async () => {
    const events: string[] = [];

    rpc.mockResolvedValue({
      data: null,
      error: null,
    } as never);

    await disconnectAppleHealth();

    expect(rpc).toHaveBeenCalledWith('disconnect_fitness_integration', {
      p_provider: 'apple_health',
    });
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(
      deleteItem.mock.invocationCallOrder[0],
    );
    expect(rpc).toHaveBeenCalledWith('disconnect_fitness_integration', {
      p_provider: 'apple_health',
    });
    expect(deleteItem).toHaveBeenCalledWith(LEGACY_KEY);
    expect(deleteItem).toHaveBeenCalledWith(KEY);
  });

  it('does not clear the local anchor if the disconnect RPC fails', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: new Error('Database unavailable'),
    } as never);

    await expect(disconnectAppleHealth()).rejects.toThrow(
      'Unable to disconnect Apple Health. Please try again.',
    );

    expect(deleteItem).not.toHaveBeenCalled();
  });

  it('reports when disconnect succeeds but local anchor cleanup fails', async () => {
    deleteItem.mockRejectedValueOnce(new Error('SecureStore unavailable'));

    await expect(disconnectAppleHealth()).rejects.toThrow(
      'Apple Health has been disconnected, but its local sync position could not be cleared.',
    );

    expect(rpc).toHaveBeenCalledWith('disconnect_fitness_integration', {
      p_provider: 'apple_health',
    });
  });

  it('deletes imported workouts and clears the Apple Health anchor', async () => {
    makeRpcSuccess(4);

    await expect(
      deleteImportedFitnessWorkouts('apple_health'),
    ).resolves.toBe(4);

    expect(rpc).toHaveBeenCalledWith('delete_imported_fitness_workouts', {
      p_provider: 'apple_health',
    });
    expect(deleteItem).toHaveBeenCalledWith(LEGACY_KEY);
    expect(deleteItem).toHaveBeenCalledWith(KEY);
  });

  it('returns zero and clears the Apple Health anchor when no count is returned', async () => {
    makeRpcSuccess(null);

    await expect(
      deleteImportedFitnessWorkouts('apple_health'),
    ).resolves.toBe(0);

    expect(deleteItem).toHaveBeenCalledWith(LEGACY_KEY);
    expect(deleteItem).toHaveBeenCalledWith(KEY);
  });

  it('does not clear the Apple Health anchor when deletion fails', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: new Error('Deletion failed'),
    } as never);

    await expect(
      deleteImportedFitnessWorkouts('apple_health'),
    ).rejects.toThrow('Unable to delete imported workouts. Please try again.');

    expect(deleteItem).not.toHaveBeenCalled();
  });

  it('does not clear the Apple Health anchor when deleting Health Connect workouts', async () => {
    makeRpcSuccess(3);

    await expect(
      deleteImportedFitnessWorkouts('health_connect'),
    ).resolves.toBe(3);

    expect(rpc).toHaveBeenCalledWith('delete_imported_fitness_workouts', {
      p_provider: 'health_connect',
    });
    expect(deleteItem).not.toHaveBeenCalled();
  });

  it('reports when deletion succeeds but Apple Health anchor cleanup fails', async () => {
    makeRpcSuccess(4);
    deleteItem.mockRejectedValueOnce(new Error('SecureStore unavailable'));

    await expect(
      deleteImportedFitnessWorkouts('apple_health'),
    ).rejects.toThrow(
      'Imported workouts were deleted and Apple Health was disconnected, but its local sync position could not be cleared.',
    );

    expect(rpc).toHaveBeenCalledWith('delete_imported_fitness_workouts', {
      p_provider: 'apple_health',
    });
    expect(deleteItem).toHaveBeenCalledWith(KEY);
  });

  it('passes the existing anchor unchanged to HealthKit sync', async () => {
    getItem.mockResolvedValue(storedState(OLD_ANCHOR));

    await syncAndPersistAppleHealth(options);

    expect(sync).toHaveBeenCalledWith({
      ...options,
      workoutStartDate: new Date(WORKOUT_WINDOW_START),
      workoutAnchor: OLD_ANCHOR,
    });
  });

  it('does not sync when the integration is disconnected', async () => {
    from.mockReturnValue(makeStatusQuery('disconnected') as never);

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Apple Health is disconnected. Reconnect it before synchronising.',
    );

    expect(sync).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(getItem).not.toHaveBeenCalled();
  });

  it('persists mapped workout changes through one transactional RPC', async () => {
    await syncAndPersistAppleHealth(options);

    expect(rpc).toHaveBeenCalledWith(
      'persist_apple_health_workout_changes',
      {
        p_workouts: [
          expect.objectContaining({
            provider_record_id: workout.providerRecordId,
            activity_type: workout.activityType,
            started_at: workout.startDate,
            ended_at: workout.endDate,
            duration_seconds: 2700,
            energy_kcal: 350,
            distance_meters: 5000,
            source_metadata: { source: workout.source },
            updated_at: expect.any(String),
          }),
        ],
        p_deleted_provider_record_ids: [],
        p_anchor_recovered: false,
      },
    );

    expect(setItem).toHaveBeenCalledWith(
      KEY,
      storedState(NEXT_ANCHOR),
    );
  });

  it('does not send user ID or provider identity in workout payload rows', async () => {
    await syncAndPersistAppleHealth(options);

    const call = rpc.mock.calls.find(
      ([name]) => name === 'persist_apple_health_workout_changes',
    );

    expect(call).toBeDefined();

    const payload = call?.[1] as {
      p_workouts: Record<string, unknown>[];
    };

    expect(payload.p_workouts[0]).not.toHaveProperty('user_id');
    expect(payload.p_workouts[0]).not.toHaveProperty('provider');
  });

  it('sends deleted IDs and workout upserts in the same RPC', async () => {
    sync.mockResolvedValue({
      ...result,
      deletedWorkoutRecordIds: ['record-to-delete'],
    });

    await syncAndPersistAppleHealth(options);

    expect(rpc).toHaveBeenCalledWith(
      'persist_apple_health_workout_changes',
      expect.objectContaining({
        p_deleted_provider_record_ids: ['record-to-delete'],
        p_workouts: expect.any(Array),
      }),
    );
  });

  it('deduplicates deleted provider record IDs', async () => {
    sync.mockResolvedValue({
      ...result,
      workouts: [],
      deletedWorkoutRecordIds: ['record-1', 'record-1', 'record-2'],
    });

    await syncAndPersistAppleHealth(options);

    expect(rpc).toHaveBeenCalledWith(
      'persist_apple_health_workout_changes',
      expect.objectContaining({
        p_deleted_provider_record_ids: ['record-1', 'record-2'],
      }),
    );
  });

  it('does not advance the anchor when the persistence RPC fails', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: new Error('Persistence failed'),
    } as never);

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Your sync position was not advanced.',
    );

    expect(setItem).not.toHaveBeenCalled();
  });

  it('clears an unreadable anchor and retries once without an anchor', async () => {
    getItem.mockResolvedValue(storedState(OLD_ANCHOR));

    const nativeError = new Error(
      'Invalid base64 string: corrupted-anchor',
    );
    const workoutError = new Error(
      'Unable to retrieve workouts from Apple Health.',
      { cause: nativeError },
    );
    const syncError = new Error(
      'Unable to synchronise Apple Health data. Please try again.',
      { cause: workoutError },
    );

    sync
      .mockRejectedValueOnce(syncError)
      .mockResolvedValueOnce(result);

    await syncAndPersistAppleHealth(options);

    expect(sync).toHaveBeenNthCalledWith(1, {
      ...options,
      workoutStartDate: new Date(WORKOUT_WINDOW_START),
      workoutAnchor: OLD_ANCHOR,
    });
    expect(sync).toHaveBeenNthCalledWith(2, {
      ...options,
      workoutStartDate: new Date(WORKOUT_WINDOW_START),
    });

    expect(deleteItem).not.toHaveBeenCalledWith(KEY);
    expect(setItem).toHaveBeenNthCalledWith(
      1,
      KEY,
      storedState(null),
    );
    expect(setItem).toHaveBeenNthCalledWith(
      2,
      KEY,
      storedState(NEXT_ANCHOR),
    );

    expect(rpc).toHaveBeenCalledWith(
      'persist_apple_health_workout_changes',
      expect.objectContaining({
        p_anchor_recovered: true,
      }),
    );
  });

  it('does not retry unrelated HealthKit failures', async () => {
    getItem.mockResolvedValue(storedState(OLD_ANCHOR));

    const syncError = new Error(
      'Unable to synchronise Apple Health data. Please try again.',
      { cause: new Error('HealthKit permission denied') },
    );

    sync.mockRejectedValue(syncError);

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Unable to synchronise Apple Health data. Please try again.',
    );

    expect(sync).toHaveBeenCalledTimes(1);
    expect(deleteItem).toHaveBeenCalledWith(LEGACY_KEY);
    expect(deleteItem).not.toHaveBeenCalledWith(KEY);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('does not persist an anchor when the full recovery query fails', async () => {
    getItem.mockResolvedValue(storedState(OLD_ANCHOR));

    const nativeError = new Error(
      'Invalid base64 string: corrupted-anchor',
    );
    const workoutError = new Error(
      'Unable to retrieve workouts from Apple Health.',
      { cause: nativeError },
    );
    const syncError = new Error(
      'Unable to synchronise Apple Health data. Please try again.',
      { cause: workoutError },
    );

    sync
      .mockRejectedValueOnce(syncError)
      .mockRejectedValueOnce(
        new Error('Unable to synchronise Apple Health data. Please try again.'),
      );

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Unable to synchronise Apple Health data. Please try again.',
    );

    expect(deleteItem).not.toHaveBeenCalledWith(KEY);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(
      rpc.mock.calls.some(
        ([name]) => name === 'persist_apple_health_workout_changes',
      ),
    ).toBe(false);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledWith(KEY, storedState(null));
  });

  it('does not persist an anchor when clearing the invalid anchor fails', async () => {
    getItem.mockResolvedValue(storedState(OLD_ANCHOR));

    const nativeError = new Error(
      'Invalid base64 string: corrupted-anchor',
    );
    const workoutError = new Error(
      'Unable to retrieve workouts from Apple Health.',
      { cause: nativeError },
    );
    const syncError = new Error(
      'Unable to synchronise Apple Health data. Please try again.',
      { cause: workoutError },
    );

    sync.mockRejectedValueOnce(syncError);
    setItem.mockRejectedValueOnce(new Error('SecureStore reset failed'));

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Unable to reset your Apple Health sync position. Please try again.',
    );

    expect(sync).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledWith(KEY, storedState(null));
  });

  it('does not persist an anchor when HealthKit sync fails', async () => {
    sync.mockRejectedValue(new Error('HealthKit failed'));

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'HealthKit failed',
    );

    expect(setItem).not.toHaveBeenCalled();
  });

  it('does not sync when the stored anchor cannot be read', async () => {
    getItem.mockRejectedValue(new Error('SecureStore unavailable'));

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Unable to read your Apple Health sync position.',
    );

    expect(sync).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('reports failure if saving the next anchor fails', async () => {
    setItem.mockRejectedValue(new Error('SecureStore write failed'));

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Your workouts were saved, but the Apple Health sync position could not be updated.',
    );
  });

  it('persists an empty workout batch and advances the anchor', async () => {
    sync.mockResolvedValue({
      ...result,
      workouts: [],
      deletedWorkoutRecordIds: [],
    });

    await syncAndPersistAppleHealth(options);

    expect(rpc).toHaveBeenCalledWith(
      'persist_apple_health_workout_changes',
      {
        p_workouts: [],
        p_deleted_provider_record_ids: [],
        p_anchor_recovered: false,
      },
    );

    expect(setItem).toHaveBeenCalledWith(
      KEY,
      storedState(NEXT_ANCHOR),
    );
  });

  it('rejects sync requests when the user is signed out', async () => {
    getUser.mockResolvedValue({
      data: { user: null },
      error: null,
    } as never);

    await expect(syncAndPersistAppleHealth(options)).rejects.toThrow(
      'Please sign in',
    );

    expect(getItem).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });
});
