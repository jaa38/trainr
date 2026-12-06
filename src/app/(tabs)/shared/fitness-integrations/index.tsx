import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';

import { Card } from '../../../../components/Card';
import { Button } from '../../../../components/Button';
import { AppText } from '../../../../components/AppText';
import { Row, Stack } from '../../../../components/Layout';

import { useTrainrTheme } from '../../../../theme/ThemeProvider';

import {
  isAppleHealthAvailable,
  requestAppleHealthReadAccess,
} from '../../../../services/fitness-integrations/apple-health';

import {
  connectAppleHealth,
  disconnectAppleHealth,
  getAppleHealthConnectionStatus,
  syncAndPersistAppleHealth,
} from '../../../../services/fitness-integrations/apple-health-persistence';

type ConnectionStatus =
  | 'connected'
  | 'disconnected'
  | 'unavailable'
  | 'error';

export default function FitnessIntegrationsScreen() {
  const theme = useTrainrTheme();

  const [status, setStatus] = useState<ConnectionStatus>('disconnected');

  const [checking, setChecking] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const [lastSynced, setLastSynced] = useState<string | null>(null);
  const [workoutCount, setWorkoutCount] = useState<number | null>(null);
  const [stepSummaryCount, setStepSummaryCount] = useState<number | null>(null);

  const refreshConnectionStatus = useCallback(async () => {
    setChecking(true);

    try {
      if (Platform.OS !== 'ios') {
        setStatus('unavailable');
        return;
      }

      const available = isAppleHealthAvailable();

      if (!available) {
        setStatus('unavailable');
        return;
      }

      const connectionStatus = await getAppleHealthConnectionStatus();

      setStatus(connectionStatus);
    } catch (error) {
      console.error('[Fitness Integrations] Status check failed:', error);
      setStatus('error');
    } finally {
      setChecking(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshConnectionStatus();
    }, [refreshConnectionStatus]),
  );

  const handleConnect = async () => {
    if (Platform.OS !== 'ios') {
      Alert.alert(
        'Apple Health unavailable',
        'Apple Health is only available on supported iOS devices.',
      );
      return;
    }

    try {
      setConnecting(true);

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

      // HealthKit does not reliably reveal whether read permission
      // was granted. This records the user's connection choice,
      // not proof that HealthKit read access was granted.
      await connectAppleHealth();

      setStatus('connected');
      setLastSynced(null);
      setWorkoutCount(null);
      setStepSummaryCount(null);

      Alert.alert(
        'Apple Health connected',
        'Your connection has been saved. You control Apple Health permissions in iOS Settings. Available data will appear when access is authorised.',
      );
    } catch (error) {
      console.error('[Fitness Integrations] Connection failed:', error);

      Alert.alert(
        'Connection failed',
        error instanceof Error
          ? error.message
          : 'TRAINR could not connect Apple Health. Please try again.',
      );
    } finally {
      setConnecting(false);
      await refreshConnectionStatus();
    }
  };

  const handleSync = async () => {
    try {
      setSyncing(true);

      const endDate = new Date();
      const startDate = new Date();

      // Initial foreground synchronisation window: previous 90 days.
      startDate.setDate(startDate.getDate() - 90);

      const result = await syncAndPersistAppleHealth({
        startDate,
        endDate,
      });

      setWorkoutCount(result.workouts.length);
      setStepSummaryCount(result.steps.length);
      setLastSynced(result.syncedAt);

      Alert.alert(
        'Synchronisation completed',
        `${result.workouts.length} workout records retrieved and ${result.steps.length} daily step summaries retrieved.`,
      );
    } catch (error) {
      console.error('[Fitness Integrations] Synchronisation failed:', error);

      Alert.alert(
        'Synchronisation failed',
        error instanceof Error
          ? error.message
          : 'TRAINR could not synchronise your Apple Health data. Check your permissions and try again.',
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleDisconnect = () => {
    Alert.alert(
      'Disconnect Apple Health?',
      'This stops future TRAINR synchronisation. Previously imported workouts will not automatically be deleted.',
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

              await disconnectAppleHealth();

              setStatus('disconnected');
              setLastSynced(null);
              setWorkoutCount(null);
              setStepSummaryCount(null);

              Alert.alert(
                'Disconnected',
                'Apple Health has been disconnected from TRAINR. Previously imported workouts have been retained.',
              );
            } catch (error) {
              console.error(
                '[Fitness Integrations] Disconnection failed:',
                error,
              );

              Alert.alert(
                'Unable to disconnect',
                error instanceof Error
                  ? error.message
                  : 'TRAINR could not disconnect Apple Health. Please try again.',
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
    switch (status) {
      case 'connected':
        return theme.colors.primary;
      case 'unavailable':
      case 'error':
        return theme.colors.text.secondary;
      default:
        return theme.colors.text.secondary;
    }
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

  return (
    <ScrollView
      style={[
        styles.container,
        { backgroundColor: theme.colors.background.primary },
      ]}
      contentContainerStyle={[
        styles.content,
        {
          padding: theme.spacing.lg,
          gap: theme.spacing.lg,
        },
      ]}
      showsVerticalScrollIndicator={false}
    >
      <Stack gap={theme.spacing.xs}>
        <AppText variant="h2">
          Fitness integrations
        </AppText>

        <AppText
          variant="body"
          color={theme.colors.text.secondary}
        >
          Connect supported fitness platforms to bring your activity data
          into TRAINR.
        </AppText>
      </Stack>

      <Card variant="outlined">
        <Stack gap={theme.spacing.md}>
          <Row style={styles.statusRow}>
            <AppText variant="h3">
              Apple Health
            </AppText>

            <AppText
              variant="caption"
              color={getStatusColor()}
            >
              {getStatusLabel()}
            </AppText>
          </Row>

          <AppText
            variant="bodySmall"
            color={theme.colors.text.secondary}
          >
            Connect Apple Health to retrieve supported fitness activity,
            including daily step totals and workout records.
          </AppText>

          <View style={styles.platformContainer}>
            <AppText variant="label">
              PLATFORM
            </AppText>

            <AppText
              variant="bodySmall"
              color={theme.colors.text.secondary}
            >
              Apple iOS
            </AppText>
          </View>

          {checking ? (
            <ActivityIndicator
              color={theme.colors.primary}
              size="small"
            />
          ) : status === 'unavailable' ? (
            <AppText
              variant="bodySmall"
              color={theme.colors.text.secondary}
            >
              Apple Health is available on supported iOS devices only.
            </AppText>
          ) : status === 'connected' ? (
            <Stack gap={theme.spacing.sm}>
              <Button
                fullWidth
                onPress={handleSync}
                loading={syncing}
                disabled={disconnecting}
              >
                Sync Apple Health
              </Button>

              <Button
                fullWidth
                variant="outline"
                onPress={handleDisconnect}
                loading={disconnecting}
                disabled={syncing}
              >
                Disconnect
              </Button>
            </Stack>
          ) : (
            <Stack gap={theme.spacing.sm}>
              {status === 'error' && (
                <AppText
                  variant="bodySmall"
                  color={theme.colors.text.secondary}
                >
                  TRAINR could not verify your connection. Try checking again.
                </AppText>
              )}

              <Button
                fullWidth
                onPress={handleConnect}
                loading={connecting}
                disabled={disconnecting}
              >
                Connect Apple Health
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

      {status === 'connected' && (
        <Card variant="default">
          <Stack gap={theme.spacing.md}>
            <AppText variant="h3">
              Synchronisation
            </AppText>

            <View style={styles.statRow}>
              <AppText
                variant="bodySmall"
                color={theme.colors.text.secondary}
              >
                Workout records retrieved
              </AppText>

              <AppText variant="bodyMedium">
                {workoutCount === null ? '—' : workoutCount}
              </AppText>
            </View>

            <View style={styles.statRow}>
              <AppText
                variant="bodySmall"
                color={theme.colors.text.secondary}
              >
                Daily step summaries retrieved
              </AppText>

              <AppText variant="bodyMedium">
                {stepSummaryCount === null ? '—' : stepSummaryCount}
              </AppText>
            </View>

            <View style={styles.statRow}>
              <AppText
                variant="bodySmall"
                color={theme.colors.text.secondary}
              >
                Last synchronised
              </AppText>

              <AppText
                variant="caption"
                align="right"
              >
                {formatLastSynced()}
              </AppText>
            </View>
          </Stack>
        </Card>
      )}

      <Card variant="outlined">
        <Stack gap={theme.spacing.sm}>
          <AppText variant="h3">
            Your data and privacy
          </AppText>

          <AppText
            variant="bodySmall"
            color={theme.colors.text.secondary}
          >
            You control which Apple Health permissions you grant. TRAINR
            requests read access to supported fitness information.
          </AppText>

          <AppText
            variant="bodySmall"
            color={theme.colors.text.secondary}
          >
            Disconnecting Apple Health stops future synchronisation.
            Previously imported workout records are retained.
          </AppText>

          <AppText
            variant="bodySmall"
            color={theme.colors.text.secondary}
          >
            Apple Health permissions can be reviewed or changed through
            your device settings.
          </AppText>
        </Stack>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
  },
  statusRow: {
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  platformContainer: {
    gap: 6,
  },
  statRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
});
