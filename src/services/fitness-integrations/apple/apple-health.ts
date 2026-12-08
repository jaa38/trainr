import {
  isHealthDataAvailable,
  requestAuthorization,
} from "@kingstinct/react-native-healthkit";

import type { FitnessIntegrationPermissionResult } from '../types';

const APPLE_HEALTH_READ_TYPES = [
  "HKQuantityTypeIdentifierStepCount",
  "HKWorkoutTypeIdentifier",
] as const;

/**
 * Checks whether HealthKit is available on this device.
 */
export function isAppleHealthAvailable(): boolean {
  try {
    const available = isHealthDataAvailable();

    console.info("[Apple Health] HealthKit availability:", available);

    return available;
  } catch (error) {
    console.error("[Apple Health] Availability check failed:", error);
    return false;
  }
}

/**
 * Requests read-only access to steps and workouts.
 *
 * HealthKit does not reliably expose whether read permission was denied.
 * A completed request must not be interpreted as proof of granted access.
 */
export async function requestAppleHealthReadAccess(): Promise<
  FitnessIntegrationPermissionResult
> {
  console.info("[Apple Health] Starting read access request.");

  const available = isAppleHealthAvailable();

  if (!available) {
    console.warn("[Apple Health] HealthKit is unavailable.");

    return {
      provider: "apple_health",
      available: false,
      requestCompleted: false,
    };
  }

  try {
    console.info("[Apple Health] Requesting read access for:", [
      ...APPLE_HEALTH_READ_TYPES,
    ]);

    await requestAuthorization({
      toRead: [...APPLE_HEALTH_READ_TYPES],
    });

    console.info(
      "[Apple Health] Authorization request completed. This does not confirm that read access was granted.",
    );

    return {
      provider: "apple_health",
      available: true,
      requestCompleted: true,
    };
  } catch (error) {
    console.error("[Apple Health] Read permission request failed:", error);

    throw new Error(
      "Unable to request Apple Health access. Please try again.",
      { cause: error },
    );
  }
}
