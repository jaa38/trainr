
import * as SecureStore from 'expo-secure-store';

import { supabase } from '@/lib/supabase';

import { getAppleHealthWorkouts } from './apple-health-workouts';

import type {
  AppleHealthWorkoutSyncResult,
  FitnessIntegrationProvider,
  ImportedFitnessWorkout,
} from '../types';

import type { AppleHealthWorkoutQueryResult } from './apple-health-workouts';

const LEGACY_ANCHOR_STORAGE_KEY_PREFIX = 'trainr.fitness-sync-anchor.v1';
const WORKOUT_SYNC_STATE_STORAGE_KEY_PREFIX = 'trainr.fitness-sync-anchor.v2';

interface StoredAppleHealthWorkoutSyncState {
  version: 2;
  windowStartDate: string;
  anchor: string | null;
}

const INTEGRATIONS_TABLE = 'fitness_integrations';

const CONNECT_RPC = 'connect_fitness_integration';
const DISCONNECT_RPC = 'disconnect_fitness_integration';
const EVENT_RPC = 'record_fitness_integration_event';
const PERSIST_RPC = 'persist_apple_health_workout_changes';
const DELETE_RPC = 'delete_imported_fitness_workouts';

const userLocks = new Map<string, Promise<void>>();

function getLegacyAnchorStorageKey(userId: string): string {
  return `${LEGACY_ANCHOR_STORAGE_KEY_PREFIX}.${userId}.apple_health`;
}

function getWorkoutSyncStateStorageKey(userId: string): string {
  return `${WORKOUT_SYNC_STATE_STORAGE_KEY_PREFIX}.${userId}.apple_health`;
}

function subtractCalendarMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const originalDay = result.getUTCDate();

  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() - months);

  const lastDay = new Date(
    Date.UTC(
      result.getUTCFullYear(),
      result.getUTCMonth() + 1,
      0,
    ),
  ).getUTCDate();

  result.setUTCDate(Math.min(originalDay, lastDay));

  return result;
}

function parseWorkoutSyncState(
  raw: string | null,
): StoredAppleHealthWorkoutSyncState | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('version' in parsed) ||
      parsed.version !== 2 ||
      !('windowStartDate' in parsed) ||
      typeof parsed.windowStartDate !== 'string' ||
      !('anchor' in parsed) ||
      !(parsed.anchor === null || typeof parsed.anchor === 'string')
    ) {
      return null;
    }

    const parsedDate = new Date(parsed.windowStartDate);

    if (
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.toISOString() !== parsed.windowStartDate
    ) {
      return null;
    }

    return {
      version: 2,
      windowStartDate: parsed.windowStartDate,
      anchor: parsed.anchor,
    };
  } catch {
    return null;
  }
}

async function removeLegacyWorkoutAnchor(userId: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(getLegacyAnchorStorageKey(userId));
  } catch (error) {
    console.warn(
      '[Apple Health] Unable to remove the legacy workout anchor:',
      error,
    );
  }
}

async function getOrCreateWorkoutSyncState(
  userId: string,
): Promise<StoredAppleHealthWorkoutSyncState> {
  const stateKey = getWorkoutSyncStateStorageKey(userId);

  let storedValue: string | null;

  try {
    storedValue = await SecureStore.getItemAsync(stateKey);
  } catch (error) {
    console.error('[Apple Health] Unable to read workout sync state:', error);
    throw new Error('Unable to read your Apple Health sync position.', {
      cause: error,
    });
  }

  const existingState = parseWorkoutSyncState(storedValue);

  if (existingState) {
    await removeLegacyWorkoutAnchor(userId);
    return existingState;
  }

  const initialState: StoredAppleHealthWorkoutSyncState = {
    version: 2,
    windowStartDate: subtractCalendarMonths(new Date(), 24).toISOString(),
    anchor: null,
  };

  try {
    await SecureStore.setItemAsync(
      stateKey,
      JSON.stringify(initialState),
    );
  } catch (error) {
    console.error('[Apple Health] Unable to initialise workout sync state:', error);
    throw new Error(
      'Unable to prepare your Apple Health sync position. Please try again.',
      { cause: error },
    );
  }

  // The v1 anchor came from an unfiltered query and must not be reused.
  await removeLegacyWorkoutAnchor(userId);

  return initialState;
}

async function saveWorkoutSyncState(
  userId: string,
  state: StoredAppleHealthWorkoutSyncState,
): Promise<void> {
  await SecureStore.setItemAsync(
    getWorkoutSyncStateStorageKey(userId),
    JSON.stringify(state),
  );
}

async function clearWorkoutSyncState(userId: string): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(getLegacyAnchorStorageKey(userId)),
    SecureStore.deleteItemAsync(getWorkoutSyncStateStorageKey(userId)),
  ]);
}

/**
 * Serialises sync, disconnect and explicit deletion operations
 * for the same user within this application process.
 */
async function withUserLock<T>(
  userId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = userLocks.get(userId) ?? Promise.resolve();

  let release!: () => void;

  const current = new Promise<void>((resolve) => {
    release = resolve;
  });

  const queued = previous.then(() => current);

  userLocks.set(userId, queued);

  await previous;

  try {
    return await operation();
  } finally {
    release();

    if (userLocks.get(userId) === queued) {
      userLocks.delete(userId);
    }
  }
}

/**
 * HealthKit v16.2.0 throws these native errors when a stored
 * HKQueryAnchor cannot be decoded from its Base64 archive.
 *
 * Do not classify permission, availability, or general query failures
 * as invalid anchors.
 */
function hasInvalidStoredWorkoutAnchorError(
  error: unknown,
  visited = new Set<object>(),
): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  if (visited.has(error)) {
    return false;
  }

  visited.add(error);

  const candidate = error as {
    message?: unknown;
    cause?: unknown;
  };

  if (
    typeof candidate.message === 'string' &&
    (
      candidate.message.startsWith('Invalid base64 string:') ||
      candidate.message.startsWith(
        'Error recreating HKQueryAnchor object:',
      )
    )
  ) {
    return true;
  }

  return hasInvalidStoredWorkoutAnchorError(
    candidate.cause,
    visited,
  );
}

async function getAuthenticatedUserId(): Promise<string> {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error) {
    console.error('[Apple Health] Unable to verify user:', error);
    throw new Error('Unable to verify your account. Please try again.');
  }

  if (!user) {
    throw new Error('Please sign in to synchronise Apple Health.');
  }

  return user.id;
}

function mapWorkoutToDatabaseRow(
  workout: ImportedFitnessWorkout,
  updatedAt: string,
) {
  if (workout.provider !== 'apple_health') {
    throw new Error('Unsupported fitness provider in Apple Health sync.');
  }

  return {
    provider_record_id: workout.providerRecordId,
    activity_type: workout.activityType,
    started_at: workout.startDate,
    ended_at: workout.endDate,
    duration_seconds: workout.durationSeconds,
    energy_kcal: workout.totalEnergyBurnedKilocalories ?? null,
    distance_meters: workout.totalDistanceMeters ?? null,
    source_metadata: {
      source: workout.source,
    },
    updated_at: updatedAt,
  };
}

async function getConnectionStatusForUser(
  userId: string,
): Promise<'connected' | 'disconnected'> {
  const { data, error } = await supabase
    .from(INTEGRATIONS_TABLE)
    .select('status')
    .eq('user_id', userId)
    .eq('provider', 'apple_health')
    .maybeSingle();

  if (error) {
    console.error('[Apple Health] Unable to read connection status:', error);
    throw new Error('Unable to check your Apple Health connection.');
  }

  if (data?.status === 'connected') {
    return 'connected';
  }

  return 'disconnected';
}

async function persistWorkoutChanges(
  result: AppleHealthWorkoutQueryResult,
  anchorRecovered: boolean,
): Promise<void> {
  const updatedAt = new Date().toISOString();

  const workouts = result.workouts.map((workout) =>
    mapWorkoutToDatabaseRow(workout, updatedAt),
  );

  const deletedProviderRecordIds = [
    ...new Set(result.deletedProviderRecordIds),
  ];

  const { error } = await supabase.rpc(PERSIST_RPC, {
    p_workouts: workouts,
    p_deleted_provider_record_ids: deletedProviderRecordIds,
    p_anchor_recovered: anchorRecovered,
  });

  if (error) {
    console.error('[Apple Health] Unable to persist workout changes:', error);

    throw new Error(
      'Unable to save Apple Health workout changes. Your sync position was not advanced.',
      { cause: error },
    );
  }
}

async function recordLifecycleEvent(
  provider: FitnessIntegrationProvider,
  eventType:
    | 'permission_request_started'
    | 'permission_request_completed'
    | 'permission_request_failed'
    | 'sync_failed',
): Promise<void> {
  const { error } = await supabase.rpc(EVENT_RPC, {
    p_provider: provider,
    p_event_type: eventType,
    p_imported_count: null,
    p_deleted_count: null,
  });

  if (error) {
    console.error(
      `[Fitness Integration] Unable to record ${eventType}:`,
      error,
    );
  }
}


/**
 * Records Apple Health permission request lifecycle events.
 * Permission request completion does not imply permission was granted.
 */
export async function recordAppleHealthPermissionEvent(
  eventType:
    | 'permission_request_started'
    | 'permission_request_completed'
    | 'permission_request_failed',
): Promise<void> {
  await recordLifecycleEvent('apple_health', eventType);
}

/**
 * Reads the authenticated user's device-local Apple Health workout anchor.
 * The opaque HealthKit anchor is stored unchanged in SecureStore.
 */
export async function getAppleHealthWorkoutAnchor(): Promise<string | null> {
  const userId = await getAuthenticatedUserId();

  try {
    const rawState = await SecureStore.getItemAsync(
      getWorkoutSyncStateStorageKey(userId),
    );

    return parseWorkoutSyncState(rawState)?.anchor ?? null;
  } catch (error) {
    console.error('[Apple Health] Unable to read workout anchor:', error);
    throw new Error('Unable to read your Apple Health sync position.');
  }
}

/**
 * Returns TRAINR's connection state.
 * A missing integration row means disconnected.
 */
export async function getAppleHealthConnectionStatus(): Promise<
  'connected' | 'disconnected'
> {
  const userId = await getAuthenticatedUserId();

  return getConnectionStatusForUser(userId);
}

/**
 * Records TRAINR's opt-in connection state after the calling
 * permission/onboarding flow has completed its own checks.
 *
 * This does not independently verify or assert HealthKit read permission.
 */
export async function connectAppleHealth(): Promise<void> {
  const userId = await getAuthenticatedUserId();

  await withUserLock(userId, async () => {
    // Always start a new connection with a fresh sync position.
    // This prevents a stale anchor being reused after failed cleanup.
    try {
      await clearWorkoutSyncState(userId);
    } catch (error) {
      console.error('[Apple Health] Unable to clear the previous sync anchor:', error);
      throw new Error(
        'Unable to prepare Apple Health for connection. Please try again.',
        { cause: error },
      );
    }

    const { error } = await supabase.rpc(CONNECT_RPC, {
      p_provider: 'apple_health',
    });

    if (error) {
      console.error('[Apple Health] Unable to connect integration:', error);
      throw new Error('Unable to connect Apple Health. Please try again.');
    }
  });
}

/**
 * Stops future TRAINR syncs before clearing the device-local anchor.
 * Previously imported workouts are retained.
 *
 * HealthKit operating-system permissions remain user-managed in iOS Settings.
 */
export async function disconnectAppleHealth(): Promise<void> {
  const userId = await getAuthenticatedUserId();

  await withUserLock(userId, async () => {
    const { error } = await supabase.rpc(DISCONNECT_RPC, {
      p_provider: 'apple_health',
    });

    if (error) {
      console.error('[Apple Health] Unable to disconnect integration:', error);
      throw new Error('Unable to disconnect Apple Health. Please try again.');
    }

    try {
      await clearWorkoutSyncState(userId);
    } catch (error) {
      console.error(
        '[Apple Health] Disconnected, but unable to clear local anchor:',
        error,
      );

      throw new Error(
        'Apple Health has been disconnected, but its local sync position could not be cleared. Please try disconnecting again.',
        { cause: error },
      );
    }
  });
}

/**
 * Permanently deletes imported workouts and disconnects the selected provider.
 *
 * The database RPC performs disconnection and deletion atomically.
 * Apple Health's device-local anchor is cleared after the RPC succeeds.
 * Manually logged workouts and progress photos are not affected.
 */
export async function deleteImportedFitnessWorkouts(
  provider: FitnessIntegrationProvider,
): Promise<number> {
  const userId = await getAuthenticatedUserId();

  return withUserLock(userId, async () => {
    const { data, error } = await supabase.rpc(DELETE_RPC, {
      p_provider: provider,
    });

    if (error) {
      console.error('[Fitness Integration] Unable to delete imported workouts:', error);
      throw new Error('Unable to delete imported workouts. Please try again.');
    }

    if (provider === 'apple_health') {
      try {
        await clearWorkoutSyncState(userId);
      } catch (anchorError) {
        console.error(
          '[Apple Health] Workouts were deleted and the integration disconnected, but the local anchor could not be cleared:',
          anchorError,
        );

        throw new Error(
          'Imported workouts were deleted and Apple Health was disconnected, but its local sync position could not be cleared. Please try again before reconnecting.',
          { cause: anchorError },
        );
      }
    }

    return typeof data === 'number' ? data : 0;
  });
}

/**
 * Retrieves Apple Health changes, persists workout changes atomically,
 * then commits the new device-local anchor.
 *
 * The anchor is never advanced when retrieval or database persistence fails.
 */
export async function syncAndPersistAppleHealth(): Promise<AppleHealthWorkoutSyncResult> {
  const userId = await getAuthenticatedUserId();

  return withUserLock(userId, async () => {
    const connectionStatus = await getConnectionStatusForUser(userId);

    if (connectionStatus !== 'connected') {
      throw new Error(
        'Apple Health is disconnected. Reconnect it before synchronising.',
      );
    }

    const syncState = await getOrCreateWorkoutSyncState(userId);
    const workoutStartDate = new Date(syncState.windowStartDate);

    const runSync = (anchor: string | null) =>
      getAppleHealthWorkouts({
        startDate: workoutStartDate,
        ...(anchor ? { anchor } : {}),
      });

    let result: AppleHealthWorkoutQueryResult;
    let anchorRecovered = false;

    try {
      result = await runSync(syncState.anchor);
    } catch (error) {
      if (
        !syncState.anchor ||
        !hasInvalidStoredWorkoutAnchorError(error)
      ) {
        await recordLifecycleEvent('apple_health', 'sync_failed');
        throw error;
      }

      console.warn(
        '[Apple Health] Stored workout anchor is unreadable. Starting a full workout resynchronisation.',
      );

      const resetState: StoredAppleHealthWorkoutSyncState = {
        version: 2,
        windowStartDate: syncState.windowStartDate,
        anchor: null,
      };

      try {
        // Keep the original 24-month window while resetting only the anchor.
        await saveWorkoutSyncState(userId, resetState);
      } catch (resetError) {
        console.error(
          '[Apple Health] Unable to reset invalid workout anchor:',
          resetError,
        );

        throw new Error(
          'Unable to reset your Apple Health sync position. Please try again.',
          { cause: resetError },
        );
      }

      // Retry exactly once without the invalid anchor.
      // Existing imported workouts remain until the successful batch commits.
      try {
        result = await runSync(null);
        anchorRecovered = true;
      } catch (retryError) {
        await recordLifecycleEvent('apple_health', 'sync_failed');
        throw retryError;
      }
    }

    try {
      await persistWorkoutChanges(result, anchorRecovered);
    } catch (error) {
      await recordLifecycleEvent('apple_health', 'sync_failed');
      throw error;
    }

    const nextState: StoredAppleHealthWorkoutSyncState = {
      version: 2,
      windowStartDate: syncState.windowStartDate,
      anchor: result.nextAnchor,
    };

    try {
      await saveWorkoutSyncState(userId, nextState);
    } catch (error) {
      console.error('[Apple Health] Unable to save workout sync state:', error);

      throw new Error(
        'Your workouts were saved, but the Apple Health sync position could not be updated. The next sync may replay this batch.',
        { cause: error },
      );
    }

    return {
      provider: 'apple_health',
      importedCount: result.workouts.length,
      deletedProviderRecordIds: result.deletedProviderRecordIds,
      syncedAt: new Date().toISOString(),
    };
  });
}
