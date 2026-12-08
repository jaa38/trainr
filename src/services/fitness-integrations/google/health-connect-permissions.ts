import {
  getGrantedPermissions,
  requestPermission,
} from 'react-native-health-connect';

import type { Permission } from 'react-native-health-connect';

import { initializeHealthConnect } from './health-connect';

export const HEALTH_CONNECT_READ_PERMISSIONS: Permission[] = [
  { accessType: 'read', recordType: 'Steps' },
  { accessType: 'read', recordType: 'ExerciseSession' },
  { accessType: 'read', recordType: 'Distance' },
  { accessType: 'read', recordType: 'ActiveCaloriesBurned' },
  { accessType: 'read', recordType: 'HeartRate' },
  { accessType: 'read', recordType: 'Weight' },
];

export type HealthConnectReadRecordType =
  | 'Steps'
  | 'ExerciseSession'
  | 'Distance'
  | 'ActiveCaloriesBurned'
  | 'HeartRate'
  | 'Weight';

export interface HealthConnectPermissionResult {
  provider: 'health_connect';
  available: boolean;
  requestCompleted: boolean;
  grantedPermissions: HealthConnectReadRecordType[];
  missingPermissions: HealthConnectReadRecordType[];
}

/**
 * Reads granted permissions after the Health Connect client is initialised.
 */
async function readGrantedHealthConnectPermissions(): Promise<
  HealthConnectReadRecordType[]
> {
  try {
    const grantedPermissions = await getGrantedPermissions();

    return HEALTH_CONNECT_READ_PERMISSIONS
      .filter((requiredPermission) =>
        grantedPermissions.some(
          (grantedPermission) =>
            grantedPermission.accessType === 'read' &&
            grantedPermission.recordType === requiredPermission.recordType,
        ),
      )
      .map((permission) => permission.recordType as HealthConnectReadRecordType);
  } catch (error) {
    console.error(
      '[Health Connect] Failed to retrieve granted permissions:',
      error,
    );

    throw new Error(
      'Unable to check Health Connect permissions. Please try again.',
      { cause: error },
    );
  }
}

/**
 * Retrieves the read permissions currently granted to TRAINR.
 * Ensures the native Health Connect client is initialised first.
 */
export async function getGrantedHealthConnectPermissions(): Promise<
  HealthConnectReadRecordType[]
> {
  const initialized = await initializeHealthConnect();

  if (!initialized) {
    throw new Error(
      'Health Connect could not be initialised. Please check its availability and try again.',
    );
  }

  return readGrantedHealthConnectPermissions();
}

/**
 * Requests read-only access to the supported Health Connect data types.
 *
 * The returned permissions are independently verified after the request.
 * A completed request does not imply that every permission was granted.
 */
export async function requestHealthConnectReadAccess(): Promise<
  HealthConnectPermissionResult
> {
  console.info('[Health Connect] Starting read permission request.');

  const initialized = await initializeHealthConnect();

  if (!initialized) {
    console.warn(
      '[Health Connect] Cannot request permissions because initialization failed.',
    );

    return {
      provider: 'health_connect',
      available: false,
      requestCompleted: false,
      grantedPermissions: [],
      missingPermissions: HEALTH_CONNECT_READ_PERMISSIONS.map(
        (permission) => permission.recordType as HealthConnectReadRecordType,
      ),
    };
  }

  try {
    await requestPermission(HEALTH_CONNECT_READ_PERMISSIONS);

    const grantedPermissions =
      await readGrantedHealthConnectPermissions();

    const missingPermissions = HEALTH_CONNECT_READ_PERMISSIONS
      .filter(
        (permission) =>
          !grantedPermissions.includes(
            permission.recordType as HealthConnectReadRecordType,
          ),
      )
      .map(
        (permission) =>
          permission.recordType as HealthConnectReadRecordType,
      );

    console.info('[Health Connect] Permission request completed.', {
      grantedPermissions,
      missingPermissions,
    });

    return {
      provider: 'health_connect',
      available: true,
      requestCompleted: true,
      grantedPermissions,
      missingPermissions,
    };
  } catch (error) {
    console.error(
      '[Health Connect] Read permission request failed:',
      error,
    );

    throw new Error(
      'Unable to request Health Connect access. Please try again.',
      { cause: error },
    );
  }
}
