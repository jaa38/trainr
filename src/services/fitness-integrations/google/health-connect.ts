import {
  getSdkStatus,
  initialize,
  SdkAvailabilityStatus,
} from 'react-native-health-connect';

export type HealthConnectAvailabilityStatus =
  | 'available'
  | 'unavailable'
  | 'provider_update_required'
  | 'error';

export interface HealthConnectAvailability {
  available: boolean;
  status: HealthConnectAvailabilityStatus;
  sdkStatus?: number;
}

const { SDK_AVAILABLE, SDK_UNAVAILABLE, SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED } =
  SdkAvailabilityStatus;

/**
 * Checks whether Health Connect is available on this Android device.
 */
export async function getHealthConnectAvailability(): Promise<HealthConnectAvailability> {
  try {
    const sdkStatus = await getSdkStatus();

    switch (sdkStatus) {
      case SDK_AVAILABLE:
        return {
          available: true,
          status: 'available',
          sdkStatus,
        };

      case SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED:
        return {
          available: false,
          status: 'provider_update_required',
          sdkStatus,
        };

      case SDK_UNAVAILABLE:
      default:
        return {
          available: false,
          status: 'unavailable',
          sdkStatus,
        };
    }
  } catch (error) {
    console.error('[Health Connect] Availability check failed:', error);

    return {
      available: false,
      status: 'error',
    };
  }
}

/**
 * Returns whether Health Connect is available.
 */
export async function isHealthConnectAvailable(): Promise<boolean> {
  const result = await getHealthConnectAvailability();

  return result.available;
}

/**
 * Initialises Health Connect when its SDK is available.
 */
export async function initializeHealthConnect(): Promise<boolean> {
  const availability = await getHealthConnectAvailability();

  if (!availability.available) {
    console.warn(
      '[Health Connect] Cannot initialise:',
      availability.status,
    );

    return false;
  }

  try {
    const initialized = await initialize();

    if (!initialized) {
      console.warn('[Health Connect] SDK initialisation returned false.');
    }

    return initialized;
  } catch (error) {
    console.error('[Health Connect] Initialisation failed:', error);

    return false;
  }
}
