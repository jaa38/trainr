export type FitnessIntegrationProvider = 'apple_health' | 'health_connect';

export type FitnessIntegrationStatus =
  | 'available'
  | 'unavailable'
  | 'permission_required'
  | 'connected'
  | 'disconnected'
  | 'error';

export type FitnessIntegrationErrorCode =
  | 'PROVIDER_UNAVAILABLE'
  | 'PERMISSION_REQUEST_FAILED'
  | 'QUERY_FAILED'
  | 'INVALID_PROVIDER_DATA';

export interface FitnessIntegrationError {
  code: FitnessIntegrationErrorCode;
  message: string;
  cause?: unknown;
}

export interface FitnessProviderSource {
  name: string;
  bundleIdentifier?: string;
  packageName?: string;
  version?: string;
  operatingSystemVersion?: string;
  productType?: string;
}

export interface ImportedFitnessStepTotal {
  metricType: 'steps';
  value: number;
  unit: 'count';
  date: string;
  source: FitnessProviderSource[];
}

export interface ImportedFitnessWorkout {
  provider: FitnessIntegrationProvider;
  providerRecordId: string;
  activityType: string;
  startDate: string;
  endDate: string;
  durationSeconds: number;
  totalEnergyBurnedKilocalories?: number;
  totalDistanceMeters?: number;
  source: FitnessProviderSource;
  providerMetadata?: Record<string, unknown>;
}

export interface FitnessIntegrationPermissionResult {
  provider: FitnessIntegrationProvider;
  available: boolean;
  requestCompleted: boolean;
}

export interface FitnessIntegrationSyncResult {
  provider: FitnessIntegrationProvider;
  importedCount: number;
  deletedProviderRecordIds: string[];
  syncedAt: string;
}

export interface AppleHealthWorkoutSyncResult {
  provider: 'apple_health';
  importedCount: number;
  deletedProviderRecordIds: string[];
  syncedAt: string;
}

export interface AppleHealthSyncResult {
  provider: 'apple_health';
  steps: ImportedFitnessStepTotal[];
  workouts: ImportedFitnessWorkout[];
  deletedWorkoutRecordIds: string[];
  nextWorkoutAnchor: string;
  syncedAt: string;
}
