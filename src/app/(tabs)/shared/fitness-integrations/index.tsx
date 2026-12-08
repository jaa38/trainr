import { router, useFocusEffect } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '../../../../components/AppText';
import { Button } from '../../../../components/Button';
import { Card } from '../../../../components/Card';
import { Row, Stack } from '../../../../components/Layout';

import { useTrainrTheme } from '../../../../theme/ThemeProvider';

import {
  isAppleHealthAvailable,
  requestAppleHealthReadAccess,
} from '../../../../services/fitness-integrations/apple/apple-health';

import {
  connectAppleHealth,
  disconnectAppleHealth,
  getAppleHealthConnectionStatus,
  syncAndPersistAppleHealth,
} from '../../../../services/fitness-integrations/apple/apple-health-persistence';
import { getAppleHealthDailySteps } from '../../../../services/fitness-integrations/apple/apple-health-steps';
import { persistImportedFitnessSteps } from '../../../../services/fitness-integrations/fitness-steps-persistence';
import { orchestrateFitnessSync } from '../../../../services/fitness-integrations/fitness-sync-orchestrator';

type ConnectionStatus = 'connected' | 'disconnected' | 'unavailable' | 'error';

type FitnessPlatform = 'apple_health' | 'health_connect' | 'unsupported';

function getFitnessPlatform(): FitnessPlatform {
  if (Platform.OS === 'ios') {
    return 'apple_health';
  }

  if (Platform.OS === 'android') {
    return 'health_connect';
  }

  return 'unsupported';
}

// Load Android-only Health Connect modules only when their handlers run.
// This prevents the native HealthConnect TurboModule from being evaluated on iOS.
async function getHealthConnectAvailability() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect');
  return service.getHealthConnectAvailability();
}

async function getGrantedHealthConnectPermissions() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-permissions');
  return service.getGrantedHealthConnectPermissions();
}

async function requestHealthConnectReadAccess() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-permissions');
  return service.requestHealthConnectReadAccess();
}

async function getHealthConnectDailySteps(query: { startTime: string; endTime: string }) {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-steps');
  return service.getHealthConnectDailySteps(query);
}

async function connectHealthConnect() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-persistence');
  return service.connectHealthConnect();
}

async function deleteImportedHealthConnectWorkouts() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-persistence');
  return service.deleteImportedHealthConnectWorkouts();
}

async function disconnectHealthConnect() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-persistence');
  return service.disconnectHealthConnect();
}

async function getHealthConnectConnectionStatus() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-persistence');
  return service.getHealthConnectConnectionStatus();
}

async function syncAndPersistHealthConnect() {
  const service =
    await import('../../../../services/fitness-integrations/google/health-connect-persistence');
  return service.syncAndPersistHealthConnect();
}

/**
 * Produces an ISO timestamp with the device's local timezone offset.
 * This allows Health Connect daily aggregation to follow local calendar days.
 */
function toLocalISOString(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absoluteOffset = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absoluteOffset / 60)).padStart(2, '0');
  const minutes = String(absoluteOffset % 60).padStart(2, '0');

  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, -1);

  return `${localDate}${sign}${hours}:${minutes}`;
}

export default function FitnessIntegrationsScreen() {
  const theme = useTrainrTheme();
  const insets = useSafeAreaInsets();
  const platform = getFitnessPlatform();
  const isAppleHealth = platform === 'apple_health';
  const isHealthConnect = platform === 'health_connect';

  // Keep the page content clear of the floating NativeTabs bar and safe area.
  const bottomContentPadding = theme.spacing.xxxl + insets.bottom + 100;

  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [checking, setChecking] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [lastSynced, setLastSynced] = useState<string | null>(null);
  const [workoutCount, setWorkoutCount] = useState<number | null>(null);
  const [stepSummaryCount, setStepSummaryCount] = useState<number | null>(null);
  const [availabilityMessage, setAvailabilityMessage] = useState<string | null>(null);

  const refreshConnectionStatus = useCallback(async () => {
    setChecking(true);
    setAvailabilityMessage(null);

    try {
      if (isAppleHealth) {
        const available = isAppleHealthAvailable();

        if (!available) {
          setStatus('unavailable');
          setAvailabilityMessage('Apple Health is not available on this device.');
          return;
        }

        const connectionStatus = await getAppleHealthConnectionStatus();
        setStatus(connectionStatus);
        return;
      }

      if (isHealthConnect) {
        const availability = await getHealthConnectAvailability();

        if (!availability.available) {
          setStatus('unavailable');

          if (availability.status === 'provider_update_required') {
            setAvailabilityMessage(
              'Health Connect needs to be updated before TRAINR can access it.',
            );
          } else if (availability.status === 'error') {
            setAvailabilityMessage('TRAINR could not check Health Connect availability.');
          } else {
            setAvailabilityMessage('Health Connect is not available on this device.');
          }

          return;
        }

        const connectionStatus = await getHealthConnectConnectionStatus();
        setStatus(connectionStatus);
        return;
      }

      setStatus('unavailable');
      setAvailabilityMessage('Fitness integrations are not supported on this platform.');
    } catch (error) {
      console.error('[Fitness Integrations] Status check failed:', error);
      setStatus('error');
    } finally {
      setChecking(false);
    }
  }, [isAppleHealth, isHealthConnect]);

  useFocusEffect(
    useCallback(() => {
      void refreshConnectionStatus();
    }, [refreshConnectionStatus]),
  );

  const handleConnect = async () => {
    try {
      setConnecting(true);

      if (isAppleHealth) {
        const available = isAppleHealthAvailable();

        if (!available) {
          setStatus('unavailable');
          Alert.alert(
            'Apple Health unavailable',
            'Apple Health is not available on this device.',
          );
          return;
        }

        const permissionResult = await requestAppleHealthReadAccess();

        if (!permissionResult.available || !permissionResult.requestCompleted) {
          Alert.alert(
            'Unable to request access',
            'TRAINR could not complete the Apple Health permission request.',
          );
          return;
        }

        // A completed request does not prove that read access was granted.
        await connectAppleHealth();

        setStatus('connected');
        setLastSynced(null);
        setWorkoutCount(null);
        setStepSummaryCount(null);

        Alert.alert(
          'Apple Health connected',
          'Your connection has been saved. You control Apple Health permissions in iOS Settings. Available data will appear when access is authorised.',
        );

        return;
      }

      if (isHealthConnect) {
        const availability = await getHealthConnectAvailability();

        if (!availability.available) {
          setStatus('unavailable');
          Alert.alert(
            'Health Connect unavailable',
            availability.status === 'provider_update_required'
              ? 'Please update Health Connect before connecting TRAINR.'
              : 'Health Connect is not available on this device.',
          );
          return;
        }

        const permissionResult = await requestHealthConnectReadAccess();

        if (!permissionResult.available || !permissionResult.requestCompleted) {
          Alert.alert(
            'Unable to request access',
            'TRAINR could not complete the Health Connect permission request.',
          );
          return;
        }

        // The connection records the user's choice in TRAINR.
        // It does not grant Android permissions.
        await connectHealthConnect();

        setStatus('connected');
        setLastSynced(null);
        setWorkoutCount(null);
        setStepSummaryCount(null);

        const grantedCount = permissionResult.grantedPermissions.length;
        const missingCount = permissionResult.missingPermissions.length;

        let permissionMessage: string;

        if (missingCount === 0) {
          permissionMessage = 'All requested read permissions were granted.';
        } else if (grantedCount > 0) {
          permissionMessage = `${grantedCount} of 6 requested permissions were granted. You can manage the remaining permissions in Health Connect settings.`;
        } else {
          permissionMessage =
            'Your TRAINR connection is saved, but no requested read permissions were granted. You can manage permissions in Health Connect settings.';
        }

        Alert.alert(
          'Health Connect connected',
          `Your connection has been saved. ${permissionMessage}`,
        );
      }
    } catch (error) {
      console.error('[Fitness Integrations] Connection failed:', error);
      Alert.alert(
        'Connection failed',
        error instanceof Error
          ? error.message
          : 'TRAINR could not complete the connection. Please try again.',
      );
    } finally {
      setConnecting(false);
      await refreshConnectionStatus();
    }
  };

  const handleAppleHealthSync = async () => {
    try {
      setSyncing(true);

      const endDate = new Date();
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - 90);

      const result = await orchestrateFitnessSync({
        workouts: {
          enabled: true,
          skippedReason: 'Apple Health workout synchronisation was not requested.',
          run: () => syncAndPersistAppleHealth(),
        },
        steps: {
          enabled: true,
          skippedReason: 'Apple Health daily steps synchronisation was not requested.',
          run: async () => {
            const steps = await getAppleHealthDailySteps(startDate, endDate);
            const savedCount =
              steps.length > 0
                ? await persistImportedFitnessSteps('apple_health', steps)
                : 0;

            return {
              savedCount,
              syncedAt: new Date().toISOString(),
            };
          },
        },
      });

      if (result.workouts.status === 'success') {
        setWorkoutCount(result.workouts.data.importedCount);
      } else {
        setWorkoutCount(null);
      }

      if (result.steps.status === 'success') {
        setStepSummaryCount(result.steps.data.savedCount);
      } else {
        setStepSummaryCount(null);
      }

      const successfulTimestamps = [
        result.workouts.status === 'success'
          ? result.workouts.data.syncedAt
          : null,
        result.steps.status === 'success'
          ? result.steps.data.syncedAt
          : null,
      ].filter((value): value is string => Boolean(value));

      if (successfulTimestamps.length > 0) {
        setLastSynced(
          successfulTimestamps.sort().at(-1) ?? new Date().toISOString(),
        );
      }

      const workoutMessage =
        result.workouts.status === 'success'
          ? `${result.workouts.data.importedCount} workout records imported.`
          : result.workouts.status === 'failed'
            ? `Workout synchronisation failed: ${
                result.workouts.error instanceof Error
                  ? result.workouts.error.message
                  : 'Please try again.'
              }`
            : `Workouts skipped: ${result.workouts.reason}`;

      const stepsMessage =
        result.steps.status === 'success'
          ? `${result.steps.data.savedCount} daily step summaries saved.`
          : result.steps.status === 'failed'
            ? `Daily steps synchronisation failed: ${
                result.steps.error instanceof Error
                  ? result.steps.error.message
                  : 'Please try again.'
              }`
            : `Daily steps skipped: ${result.steps.reason}`;

      const summary = `${workoutMessage}\n\n${stepsMessage}`;

      if (result.status === 'completed') {
        Alert.alert('Synchronisation completed', summary);
      } else if (result.status === 'partial') {
        Alert.alert('Synchronisation partially completed', summary);
      } else {
        Alert.alert('Synchronisation unsuccessful', summary);
      }
    } catch (error) {
      console.error(
        '[Fitness Integrations] Apple Health synchronisation failed:',
        error,
      );
      Alert.alert(
        'Synchronisation failed',
        error instanceof Error
          ? error.message
          : 'TRAINR could not synchronise your Apple Health data. Please try again.',
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleHealthConnectSync = async () => {
    try {
      setSyncing(true);

      const grantedPermissions =
        await getGrantedHealthConnectPermissions();

      const endDate = new Date();
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - 90);

      const result = await orchestrateFitnessSync({
        workouts: {
          enabled: grantedPermissions.includes('ExerciseSession'),
          skippedReason: 'Exercise sessions permission not granted.',
          run: () => syncAndPersistHealthConnect(),
        },
        steps: {
          enabled: grantedPermissions.includes('Steps'),
          skippedReason: 'Steps permission not granted.',
          run: async () => {
            const steps = await getHealthConnectDailySteps({
              startTime: toLocalISOString(startDate),
              endTime: toLocalISOString(endDate),
            });

            const savedCount =
              steps.length > 0
                ? await persistImportedFitnessSteps('health_connect', steps)
                : 0;

            return {
              savedCount,
              syncedAt: new Date().toISOString(),
            };
          },
        },
      });

      if (result.workouts.status === 'success') {
        setWorkoutCount(result.workouts.data.importedCount);
      } else {
        setWorkoutCount(null);
      }

      if (result.steps.status === 'success') {
        setStepSummaryCount(result.steps.data.savedCount);
      } else {
        setStepSummaryCount(null);
      }

      const successfulTimestamps = [
        result.workouts.status === 'success'
          ? result.workouts.data.syncedAt
          : null,
        result.steps.status === 'success'
          ? result.steps.data.syncedAt
          : null,
      ].filter((value): value is string => Boolean(value));

      if (successfulTimestamps.length > 0) {
        setLastSynced(
          successfulTimestamps.sort().at(-1) ?? new Date().toISOString(),
        );
      }

      const workoutMessage =
        result.workouts.status === 'success'
          ? `${result.workouts.data.importedCount} workout records imported.`
          : result.workouts.status === 'failed'
            ? `Workout synchronisation failed: ${
                result.workouts.error instanceof Error
                  ? result.workouts.error.message
                  : 'Please try again.'
              }`
            : `Workouts skipped: ${result.workouts.reason}`;

      const stepsMessage =
        result.steps.status === 'success'
          ? result.steps.data.savedCount === 0
            ? 'No step records found in Health Connect. Nothing to import.'
            : `${result.steps.data.savedCount} daily step summaries saved.`
          : result.steps.status === 'failed'
            ? `Daily steps synchronisation failed: ${
                result.steps.error instanceof Error
                  ? result.steps.error.message
                  : 'Please check your Steps permission and try again.'
              }`
            : `Daily steps skipped: ${result.steps.reason}`;

      const summary = `${workoutMessage}\n\n${stepsMessage}`;

      if (result.status === 'completed') {
        Alert.alert('Synchronisation completed', summary);
      } else if (result.status === 'partial') {
        Alert.alert('Synchronisation partially completed', summary);
      } else {
        Alert.alert('Synchronisation unsuccessful', summary);
      }
    } catch (error) {
      console.error(
        '[Fitness Integrations] Health Connect synchronisation failed:',
        error,
      );

      Alert.alert(
        'Synchronisation failed',
        error instanceof Error
          ? error.message
          : 'TRAINR could not synchronise your Health Connect data. Check your permissions and try again.',
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleSync = async () => {
    if (isAppleHealth) {
      await handleAppleHealthSync();
      return;
    }

    if (isHealthConnect) {
      await handleHealthConnectSync();
    }
  };

  const handleDisconnect = () => {
    const providerName = isAppleHealth ? 'Apple Health' : 'Health Connect';

    Alert.alert(
      `Disconnect ${providerName}?`,
      `This stops future TRAINR synchronisation. Previously imported workouts will be retained. Device permissions remain under your control.`,
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: async () => {
            try {
              setDisconnecting(true);

              if (isAppleHealth) {
                await disconnectAppleHealth();
              } else if (isHealthConnect) {
                await disconnectHealthConnect();
              }

              setStatus('disconnected');
              setLastSynced(null);
              setWorkoutCount(null);
              setStepSummaryCount(null);

              Alert.alert(
                'Disconnected',
                `${providerName} has been disconnected from TRAINR. Previously imported workouts have been retained.`,
              );
            } catch (error) {
              console.error('[Fitness Integrations] Disconnection failed:', error);
              Alert.alert(
                'Unable to disconnect',
                error instanceof Error
                  ? error.message
                  : `TRAINR could not disconnect ${providerName}. Please try again.`,
              );
            } finally {
              setDisconnecting(false);
              await refreshConnectionStatus();
            }
          },
        },
      ],
    );
  };

  const handleDeleteImportedWorkouts = () => {
    Alert.alert(
      'Delete imported fitness data?',
      'This permanently deletes workouts and daily step summaries imported from Google Health Connect and disconnects it from TRAINR. Manually logged workouts and progress photos will not be affected. This action cannot be undone.',
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Delete imported data',
          style: 'destructive',
          onPress: async () => {
            try {
              setDeleting(true);

              const deletedCount = await deleteImportedHealthConnectWorkouts();

              setStatus('disconnected');
              setLastSynced(null);
              setWorkoutCount(null);
              setStepSummaryCount(null);

              Alert.alert(
                'Imported fitness data deleted',
                `${deletedCount} imported workout records were deleted. Imported step summaries were also deleted. Health Connect has been disconnected from TRAINR.`,
              );
            } catch (error) {
              console.error('[Fitness Integrations] Workout deletion failed:', error);
              Alert.alert(
                'Unable to delete imported fitness data',
                error instanceof Error
                  ? error.message
                  : 'TRAINR could not delete imported Health Connect fitness data. Please try again.',
              );
            } finally {
              setDeleting(false);
              await refreshConnectionStatus();
            }
          },
        },
      ],
    );
  };

  const getStatusLabel = () => {
    switch (status) {
      case 'connected':
        return 'Connected';
      case 'unavailable':
        return 'Unavailable';
      case 'error':
        return 'Unable to check';
      default:
        return 'Not connected';
    }
  };

  const getStatusColor = () => {
    if (status === 'connected') {
      return theme.colors.primary;
    }

    return theme.colors.text.secondary;
  };

  const formatLastSynced = () => {
    if (!lastSynced) {
      return 'Not synchronised yet';
    }

    const date = new Date(lastSynced);

    if (Number.isNaN(date.getTime())) {
      return 'Unavailable';
    }

    return date.toLocaleString();
  };

  const providerName = isAppleHealth ? 'Apple Health' : 'Google Health Connect';

  const platformName = isAppleHealth ? 'Apple iOS' : 'Android';

  return (
    <SafeAreaView
      edges={['top']}
      style={{
        flex: 1,
        backgroundColor: theme.colors.background.primary,
      }}
    >
      {/* Header — matches the Training Specialities screen. */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: theme.spacing.lg,
          paddingVertical: theme.spacing.md,
          gap: theme.spacing.md,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={() => router.back()}
          style={({ pressed }) => ({
            width: 42,
            height: 42,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.colors.border.default,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <ArrowLeft size={20} color={theme.colors.text.primary} />
        </Pressable>

        <AppText variant="h2" color={theme.colors.text.primary}>
          Fitness integrations
        </AppText>
      </View>

      <ScrollView
        style={{
          flex: 1,
        }}
        contentContainerStyle={{
          flexGrow: 1,
          padding: theme.spacing.lg,
          paddingBottom: bottomContentPadding,
          gap: theme.spacing.lg,
        }}
        showsVerticalScrollIndicator={false}
      >
        {platform === 'unsupported' ? (
          <View
            style={{
              flex: 1,
              justifyContent: 'center',
            }}
          >
            <Stack gap={theme.spacing.sm}>
              <AppText variant="h2" color={theme.colors.text.primary}>
                Fitness integrations
              </AppText>
              <AppText variant="body" color={theme.colors.text.secondary}>
                Fitness integrations are currently supported on iOS and Android devices
                only.
              </AppText>
            </Stack>
          </View>
        ) : (
          <>
            {/* Introduction */}
            <Stack gap={theme.spacing.sm}>
              <AppText
                variant="caption"
                color={theme.colors.primary}
                style={{
                  letterSpacing: 1.5,
                  textTransform: 'uppercase',
                }}
              >
                CONNECT YOUR ACTIVITY
              </AppText>

              <AppText variant="h1" color={theme.colors.text.primary}>
                Your fitness data, in one place.
              </AppText>

              <AppText variant="body" color={theme.colors.text.secondary}>
                Connect supported fitness platforms to bring your activity data into
                TRAINR.
              </AppText>
            </Stack>

            {/* Provider connection */}
            <Card variant="outlined">
              <Stack gap={theme.spacing.md}>
                <Row
                  style={{
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <AppText variant="h3" color={theme.colors.text.primary}>
                    {providerName}
                  </AppText>

                  <AppText variant="caption" color={getStatusColor()}>
                    {getStatusLabel()}
                  </AppText>
                </Row>

                <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                  {isAppleHealth
                    ? 'Connect Apple Health to retrieve supported fitness activity, including daily step totals and workout records.'
                    : 'Connect Google Health Connect to retrieve supported fitness activity, including daily step totals and workout records.'}
                </AppText>

                {/* <View style={{ gap: 6 }}>
                  <AppText variant="label" color={theme.colors.text.primary}>
                    PLATFORM
                  </AppText>
                  <AppText
                    variant="bodySmall"
                    color={theme.colors.text.secondary}
                  >
                    {platformName}
                  </AppText>
                </View> */}

                {checking ? (
                  <ActivityIndicator color={theme.colors.primary} size="small" />
                ) : status === 'unavailable' ? (
                  <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                    {availabilityMessage ??
                      `${providerName} is not available on this device.`}
                  </AppText>
                ) : status === 'connected' ? (
                  <Stack gap={theme.spacing.sm}>
                    <Button
                      fullWidth
                      onPress={handleSync}
                      loading={syncing}
                      disabled={disconnecting || deleting}
                    >
                      {isAppleHealth ? 'Sync Apple Health' : 'Sync Health Connect'}
                    </Button>

                    <Button
                      fullWidth
                      variant="outline"
                      onPress={handleDisconnect}
                      loading={disconnecting}
                      disabled={syncing || deleting}
                    >
                      Disconnect
                    </Button>

                    {isHealthConnect && (
                      <Button
                        fullWidth
                        variant="outline"
                        onPress={handleDeleteImportedWorkouts}
                        loading={deleting}
                        disabled={syncing || disconnecting}
                      >
                        Delete imported fitness data
                      </Button>
                    )}
                  </Stack>
                ) : (
                  <Stack gap={theme.spacing.sm}>
                    {status === 'error' && (
                      <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                        TRAINR could not verify your connection. Try checking again.
                      </AppText>
                    )}

                    <Button
                      fullWidth
                      onPress={handleConnect}
                      loading={connecting}
                      disabled={disconnecting || deleting}
                    >
                      {isAppleHealth
                        ? 'Connect Apple Health'
                        : 'Connect Google Health Connect'}
                    </Button>

                    {status === 'error' && (
                      <Button
                        fullWidth
                        variant="outline"
                        onPress={refreshConnectionStatus}
                        disabled={connecting}
                      >
                        Check connection again
                      </Button>
                    )}
                  </Stack>
                )}
              </Stack>
            </Card>

            {/* Synchronisation summary */}
            {status === 'connected' && (
              <Card variant="default">
                <Stack gap={theme.spacing.md}>
                  <AppText variant="h3" color={theme.colors.text.primary}>
                    Synchronisation
                  </AppText>

                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                      Workout records imported
                    </AppText>
                    <AppText variant="bodyMedium" color={theme.colors.text.primary}>
                      {workoutCount === null ? '—' : workoutCount}
                    </AppText>
                  </View>

                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                      Daily step summaries saved
                    </AppText>
                    <AppText variant="bodyMedium" color={theme.colors.text.primary}>
                      {stepSummaryCount === null ? '—' : stepSummaryCount}
                    </AppText>
                  </View>

                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                      Last successful sync activity
                    </AppText>
                    <AppText
                      variant="caption"
                      color={theme.colors.text.primary}
                      style={{
                        flex: 1,
                        textAlign: 'right',
                      }}
                    >
                      {formatLastSynced()}
                    </AppText>
                  </View>
                </Stack>
              </Card>
            )}

            {/* Privacy information */}
            <Card variant="outlined">
              <Stack gap={theme.spacing.sm}>
                <AppText variant="h3" color={theme.colors.text.primary}>
                  Your data and privacy
                </AppText>

                <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                  {isAppleHealth
                    ? 'You control which Apple Health permissions you grant. TRAINR requests read access to supported fitness information.'
                    : 'You control which Health Connect permissions you grant. TRAINR requests read-only access to supported fitness information.'}
                </AppText>

                <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                  Disconnecting {providerName} stops future synchronisation. Previously
                  imported workout records are retained.
                </AppText>

                {isHealthConnect && (
                  <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                    You can separately delete imported Health Connect workouts. This also
                    disconnects Health Connect from TRAINR. Manually logged workouts and
                    progress photos are unaffected.
                  </AppText>
                )}

                <AppText variant="bodySmall" color={theme.colors.text.secondary}>
                  {isAppleHealth
                    ? 'Apple Health permissions can be reviewed or changed through your device settings.'
                    : 'Health Connect permissions can be reviewed or changed through Health Connect settings on your device.'}
                </AppText>
              </Stack>
            </Card>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
