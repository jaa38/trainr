import * as SecureStore from 'expo-secure-store';

import { supabase } from '@/lib/supabase';

import type {
  FitnessIntegrationSyncResult,
  ImportedFitnessWorkout,
} from '../types';

import { getHealthConnectWorkouts } from './health-connect-workouts';
import { getHealthConnectWorkoutChanges } from './health-connect-sync';

const STORAGE_KEY_PREFIX = 'trainr.fitness-sync-anchor.v1';
const INTEGRATIONS_TABLE = 'fitness_integrations';

const CONNECT_RPC = 'connect_fitness_integration';
const DISCONNECT_RPC = 'disconnect_fitness_integration';
const EVENT_RPC = 'record_fitness_integration_event';
const PERSIST_RPC = 'persist_health_connect_workout_changes';
const DELETE_RPC = 'delete_imported_fitness_workouts';

const HISTORY_WINDOW_DAYS = 30;
const INITIAL_IMPORT_RETRIES = 1;

interface StoredHealthConnectSyncState {
  version: 1;
  historyStartDate: string;
  changesToken: string | null;
  initialImportCompleted: boolean;
}

interface WorkoutDatabaseRow {
  provider_record_id: string;
  activity_type: string;
  started_at: string;
  ended_at: string;
  duration_seconds: number;
  energy_kcal: number | null;
  distance_meters: number | null;
  source_metadata: {
    source: ImportedFitnessWorkout['source'];
    providerMetadata: Record<string, unknown>;
  };
  updated_at: string;
}

interface WorkoutBatch {
  workouts: ImportedFitnessWorkout[];
  deletedProviderRecordIds: string[];
  nextChangesToken: string;
}

interface PersistResult {
  importedCount: number;
  deletedCount: number;
}

const userLocks = new Map<string, Promise<void>>();

function getStorageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}.${userId}.health_connect`;
}

function getInitialHistoryStartDate(): string {
  return new Date(
    Date.now() - HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
}

function parseSyncState(
  raw: string | null,
): StoredHealthConnectSyncState | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('version' in parsed) ||
      parsed.version !== 1 ||
      !('historyStartDate' in parsed) ||
      typeof parsed.historyStartDate !== 'string' ||
      !('changesToken' in parsed) ||
      !(
        parsed.changesToken === null ||
        typeof parsed.changesToken === 'string'
      ) ||
      !('initialImportCompleted' in parsed) ||
      typeof parsed.initialImportCompleted !== 'boolean'
    ) {
      return null;
    }

    const historyStartDate = new Date(parsed.historyStartDate);

    if (
      Number.isNaN(historyStartDate.getTime()) ||
      historyStartDate.toISOString() !== parsed.historyStartDate
    ) {
      return null;
    }

    return {
      version: 1,
      historyStartDate: parsed.historyStartDate,
      changesToken: parsed.changesToken,
      initialImportCompleted: parsed.initialImportCompleted,
    };
  } catch {
    return null;
  }
}

async function getSyncState(
  userId: string,
): Promise<StoredHealthConnectSyncState | null> {
  try {
    const raw = await SecureStore.getItemAsync(getStorageKey(userId));
    return parseSyncState(raw);
  } catch (error) {
    console.error(
      '[Health Connect] Unable to read local sync state:',
      error,
    );

    throw new Error(
      'Unable to read your Health Connect sync position. Please try again.',
      { cause: error },
    );
  }
}

async function saveSyncState(
  userId: string,
  state: StoredHealthConnectSyncState,
): Promise<void> {
  try {
    await SecureStore.setItemAsync(
      getStorageKey(userId),
      JSON.stringify(state),
    );
  } catch (error) {
    console.error(
      '[Health Connect] Unable to save local sync state:',
      error,
    );

    throw new Error(
      'Your workouts were saved, but the Health Connect sync position could not be updated. The next sync may replay this batch.',
      { cause: error },
    );
  }
}

async function clearSyncState(userId: string): Promise<void> {
  await SecureStore.deleteItemAsync(getStorageKey(userId));
}

/**
 * Serialises sync, disconnect and deletion operations for the same user.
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

async function getAuthenticatedUserId(): Promise<string> {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error) {
    console.error(
      '[Health Connect] Unable to verify authenticated user:',
      error,
    );

    throw new Error('Unable to verify your account. Please try again.');
  }

  if (!user) {
    throw new Error(
      'Please sign in to synchronise Health Connect workouts.',
    );
  }

  return user.id;
}

async function getConnectionStatusForUser(
  userId: string,
): Promise<'connected' | 'disconnected'> {
  const { data, error } = await supabase
    .from(INTEGRATIONS_TABLE)
    .select('status')
    .eq('user_id', userId)
    .eq('provider', 'health_connect')
    .maybeSingle();

  if (error) {
    console.error(
      '[Health Connect] Unable to read connection status:',
      error,
    );

    throw new Error(
      'Unable to check your Health Connect connection.',
    );
  }

  return data?.status === 'connected'
    ? 'connected'
    : 'disconnected';
}

async function recordLifecycleEvent(
  eventType:
    | 'permission_request_started'
    | 'permission_request_completed'
    | 'permission_request_failed'
    | 'sync_failed',
): Promise<void> {
  const { error } = await supabase.rpc(EVENT_RPC, {
    p_provider: 'health_connect',
    p_event_type: eventType,
    p_imported_count: null,
    p_deleted_count: null,
  });

  if (error) {
    console.error(
      `[Health Connect] Unable to record ${eventType}:`,
      error,
    );
  }
}

/**
 * Maps a provider workout into the existing imported workout schema.
 */
function mapWorkoutToDatabaseRow(
  workout: ImportedFitnessWorkout,
  updatedAt: string,
): WorkoutDatabaseRow {
  if (
    workout.provider !== 'health_connect' ||
    !workout.providerRecordId.trim()
  ) {
    throw new Error(
      'Invalid Health Connect workout: provider or original record ID is invalid.',
    );
  }

  const startTimestamp = Date.parse(workout.startDate);
  const endTimestamp = Date.parse(workout.endDate);

  if (
    !Number.isFinite(startTimestamp) ||
    !Number.isFinite(endTimestamp) ||
    endTimestamp < startTimestamp ||
    !Number.isFinite(workout.durationSeconds) ||
    workout.durationSeconds < 0
  ) {
    throw new Error(
      'Invalid Health Connect workout: timestamps or duration are invalid.',
    );
  }

  const energy = workout.totalEnergyBurnedKilocalories;
  const distance = workout.totalDistanceMeters;

  if (
    (energy !== undefined &&
      (!Number.isFinite(energy) || energy < 0)) ||
    (distance !== undefined &&
      (!Number.isFinite(distance) || distance < 0))
  ) {
    throw new Error(
      'Invalid Health Connect workout: energy or distance is invalid.',
    );
  }

  return {
    provider_record_id: workout.providerRecordId,
    activity_type: workout.activityType,
    started_at: workout.startDate,
    ended_at: workout.endDate,
    duration_seconds: workout.durationSeconds,
    energy_kcal: energy ?? null,
    distance_meters: distance ?? null,
    source_metadata: {
      source: workout.source,
      providerMetadata: workout.providerMetadata ?? {},
    },
    updated_at: updatedAt,
  };
}

/**
 * Removes duplicate upserts and ensures a record reported as deleted
 * is not reinserted from an overlapping historical read.
 */
function mergeWorkoutChanges(
  workouts: ImportedFitnessWorkout[],
  deletedProviderRecordIds: string[],
): ImportedFitnessWorkout[] {
  const deletedIds = new Set(deletedProviderRecordIds);
  const uniqueWorkouts = new Map<string, ImportedFitnessWorkout>();

  for (const workout of workouts) {
    if (!deletedIds.has(workout.providerRecordId)) {
      uniqueWorkouts.set(workout.providerRecordId, workout);
    }
  }

  return [...uniqueWorkouts.values()];
}

function mergeDeletedIds(...groups: string[][]): string[] {
  return [
    ...new Set(
      groups
        .flat()
        .filter((recordId) => recordId.trim().length > 0),
    ),
  ];
}

async function establishInitialImport(
  historyStartDate: string,
): Promise<WorkoutBatch> {
  for (
    let attempt = 0;
    attempt <= INITIAL_IMPORT_RETRIES;
    attempt += 1
  ) {
    const historyEndDate = new Date().toISOString();

    // Establish the change-tracking position before the historical read.
    const baseline = await getHealthConnectWorkoutChanges(null);

    if (
      baseline.changesTokenExpired ||
      !baseline.nextChangesToken
    ) {
      throw new Error(
        'Unable to establish a Health Connect change-tracking position.',
      );
    }

    // Read the initial history window after establishing the token.
    const historicalWorkouts = await getHealthConnectWorkouts({
      startTime: historyStartDate,
      endTime: historyEndDate,
    });

    // Capture changes that happened during the historical read.
    const subsequentChanges = await getHealthConnectWorkoutChanges(
      baseline.nextChangesToken,
    );

    if (subsequentChanges.changesTokenExpired) {
      if (attempt < INITIAL_IMPORT_RETRIES) {
        console.warn(
          '[Health Connect] Initial import token expired. Retrying the historical import.',
        );
        continue;
      }

      throw new Error(
        'Health Connect change tracking expired during the initial import. Please try again.',
      );
    }

    const deletedProviderRecordIds = mergeDeletedIds(
      baseline.deletedProviderRecordIds,
      subsequentChanges.deletedProviderRecordIds,
    );

    return {
      workouts: mergeWorkoutChanges(
        [
          ...historicalWorkouts,
          ...baseline.workouts,
          ...subsequentChanges.workouts,
        ],
        deletedProviderRecordIds,
      ),
      deletedProviderRecordIds,
      nextChangesToken: subsequentChanges.nextChangesToken!,
    };
  }

  throw new Error(
    'Unable to complete the initial Health Connect import.',
  );
}

async function persistWorkoutChanges(
  batch: WorkoutBatch,
  tokenRecovered: boolean,
): Promise<PersistResult> {
  const updatedAt = new Date().toISOString();

  const workouts = batch.workouts.map((workout) =>
    mapWorkoutToDatabaseRow(workout, updatedAt),
  );

  const deletedProviderRecordIds = [
    ...new Set(batch.deletedProviderRecordIds),
  ];

  const { data, error } = await supabase.rpc(PERSIST_RPC, {
    p_workouts: workouts,
    p_deleted_provider_record_ids: deletedProviderRecordIds,
    p_token_recovered: tokenRecovered,
  });

  if (error) {
    console.error(
      '[Health Connect] Unable to persist workout changes:',
      error,
    );

    throw new Error(
      'Unable to save Health Connect workout changes. Your sync position was not advanced.',
      { cause: error },
    );
  }

  const result = Array.isArray(data)
    ? (data[0] as {
        imported_count?: number;
        deleted_count?: number;
      } | undefined)
    : undefined;

  return {
    importedCount:
      typeof result?.imported_count === 'number'
        ? result.imported_count
        : workouts.length,
    deletedCount:
      typeof result?.deleted_count === 'number'
        ? result.deleted_count
        : deletedProviderRecordIds.length,
  };
}

/**
 * Records Health Connect permission lifecycle events.
 * Completion does not imply that every requested permission was granted.
 */
export async function recordHealthConnectPermissionEvent(
  eventType:
    | 'permission_request_started'
    | 'permission_request_completed'
    | 'permission_request_failed',
): Promise<void> {
  await recordLifecycleEvent(eventType);
}

/**
 * Returns TRAINR's server-side Health Connect connection state.
 */
export async function getHealthConnectConnectionStatus(): Promise<
  'connected' | 'disconnected'
> {
  const userId = await getAuthenticatedUserId();

  return getConnectionStatusForUser(userId);
}

/**
 * Registers TRAINR's opt-in connection after the calling permission flow
 * has completed its own checks. This does not grant Android permissions.
 */
export async function connectHealthConnect(): Promise<void> {
  const userId = await getAuthenticatedUserId();

  await withUserLock(userId, async () => {
    const { error } = await supabase.rpc(CONNECT_RPC, {
      p_provider: 'health_connect',
    });

    if (error) {
      console.error(
        '[Health Connect] Unable to connect integration:',
        error,
      );

      throw new Error(
        'Unable to connect Health Connect. Please try again.',
      );
    }

    try {
      await clearSyncState(userId);
    } catch (error) {
      console.error(
        '[Health Connect] Connected, but unable to clear previous sync state:',
        error,
      );

      throw new Error(
        'Health Connect is connected, but its previous sync position could not be reset. Please try connecting again.',
        { cause: error },
      );
    }
  });
}

/**
 * Disconnects TRAINR first, then clears its local change token.
 * Previously imported workouts are retained.
 *
 * Android Health Connect permissions remain user-managed.
 */
export async function disconnectHealthConnect(): Promise<void> {
  const userId = await getAuthenticatedUserId();

  await withUserLock(userId, async () => {
    const { error } = await supabase.rpc(DISCONNECT_RPC, {
      p_provider: 'health_connect',
    });

    if (error) {
      console.error(
        '[Health Connect] Unable to disconnect integration:',
        error,
      );

      throw new Error(
        'Unable to disconnect Health Connect. Please try again.',
      );
    }

    try {
      await clearSyncState(userId);
    } catch (error) {
      console.error(
        '[Health Connect] Disconnected, but unable to clear local sync state:',
        error,
      );

      throw new Error(
        'Health Connect has been disconnected, but its local sync position could not be cleared. Please try disconnecting again.',
        { cause: error },
      );
    }
  });
}

/**
 * Permanently deletes imported Health Connect workouts and disconnects
 * the integration through the existing atomic deletion RPC.
 *
 * Manually logged workouts and progress photos are unaffected.
 */
export async function deleteImportedHealthConnectWorkouts(): Promise<number> {
  const userId = await getAuthenticatedUserId();

  return withUserLock(userId, async () => {
    const { data, error } = await supabase.rpc(DELETE_RPC, {
      p_provider: 'health_connect',
    });

    if (error) {
      console.error(
        '[Health Connect] Unable to delete imported workouts:',
        error,
      );

      throw new Error(
        'Unable to delete imported Health Connect workouts. Please try again.',
      );
    }

    try {
      await clearSyncState(userId);
    } catch (error) {
      console.error(
        '[Health Connect] Workouts were deleted, but local sync state could not be cleared:',
        error,
      );

      throw new Error(
        'Imported workouts were deleted and Health Connect was disconnected, but its local sync position could not be cleared.',
        { cause: error },
      );
    }

    return typeof data === 'number' ? data : 0;
  });
}

/**
 * Synchronises Health Connect workouts and persists them transactionally.
 *
 * Initial sync:
 * 1. Establish a change token.
 * 2. Read the permitted historical window.
 * 3. Collect changes made during that read.
 * 4. Persist the combined result.
 * 5. Save the final change token only after persistence succeeds.
 *
 * Incremental sync:
 * 1. Read all changes since the stored token.
 * 2. Persist upserts and deletions.
 * 3. Save the new token only after persistence succeeds.
 *
 * An expired token triggers a bounded historical resynchronisation.
 * Missing records from a limited history read are never treated as
 * deletions, so previously imported older workouts remain intact.
 */
export async function syncAndPersistHealthConnect(): Promise<
  FitnessIntegrationSyncResult
> {
  const userId = await getAuthenticatedUserId();

  return withUserLock(userId, async () => {
    const connectionStatus =
      await getConnectionStatusForUser(userId);

    if (connectionStatus !== 'connected') {
      throw new Error(
        'Health Connect is disconnected. Reconnect it before synchronising.',
      );
    }

    try {
      const storedState = await getSyncState(userId);

      let historyStartDate =
        storedState?.historyStartDate ??
        getInitialHistoryStartDate();

      let batch: WorkoutBatch;
      let tokenRecovered = false;
      let initialImportCompleted =
        storedState?.initialImportCompleted ?? false;

      if (
        !storedState?.changesToken ||
        !storedState.initialImportCompleted
      ) {
        batch = await establishInitialImport(historyStartDate);
        initialImportCompleted = true;
      } else {
        const changes = await getHealthConnectWorkoutChanges(
          storedState.changesToken,
        );

        if (changes.changesTokenExpired) {
          console.warn(
            '[Health Connect] Stored change token expired. Starting a historical resynchronisation.',
          );

          // An expired token can no longer reliably track changes.
          // Recover within a fresh, bounded history window.
          historyStartDate = getInitialHistoryStartDate();
          batch = await establishInitialImport(historyStartDate);
          tokenRecovered = true;
          initialImportCompleted = true;
        } else if (!changes.nextChangesToken) {
          throw new Error(
            'Health Connect did not return a valid next change token.',
          );
        } else {
          batch = {
            workouts: mergeWorkoutChanges(
              changes.workouts,
              changes.deletedProviderRecordIds,
            ),
            deletedProviderRecordIds:
              changes.deletedProviderRecordIds,
            nextChangesToken: changes.nextChangesToken,
          };
        }
      }

      const persisted = await persistWorkoutChanges(
        batch,
        tokenRecovered,
      );

      const nextState: StoredHealthConnectSyncState = {
        version: 1,
        historyStartDate,
        changesToken: batch.nextChangesToken,
        initialImportCompleted,
      };

      // The local token advances only after the database transaction succeeds.
      await saveSyncState(userId, nextState);

      return {
        provider: 'health_connect',
        importedCount: persisted.importedCount,
        deletedProviderRecordIds:
          batch.deletedProviderRecordIds,
        syncedAt: new Date().toISOString(),
      };
    } catch (error) {
      await recordLifecycleEvent('sync_failed');

      console.error(
        '[Health Connect] Synchronisation failed:',
        error,
      );

      throw error;
    }
  });
}
