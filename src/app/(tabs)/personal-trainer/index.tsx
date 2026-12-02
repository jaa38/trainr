import { Image as ExpoImage } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { NotificationBell } from '@/components/notifications/NotificationBell';
import { getFitnessGoals } from '@/services/fitness-goals';
import { getPersonalRecords } from '@/services/personal-records';
import {
  getExercisePerformanceHistory,
  type ExercisePerformanceHistoryItem,
} from '@/services/exercise-performance-history';
import { getPersonalWorkoutHistory } from '@/services/personal-workouts';
import {
  getPersonalWorkoutStatistics,
  type PersonalWorkoutStatistics,
} from '@/services/workout-statistics';
import {
  getTrainerDashboard,
  type TrainerDashboardData,
} from '@/services/trainer-dashboard';
import type {
  FitnessGoal,
  PersonalRecord,
  PersonalWorkout,
} from '@/types/personal-workouts';
import { useAuth } from '@/providers/AuthProvider';
import { useSharedProgressPhotos } from '@/hooks/trainer/useSharedProgressPhotos';
import { useTrainrTheme } from '@/theme';

const EMPTY_DASHBOARD: TrainerDashboardData = {
  metrics: {
    activeClients: 0,
    pendingRequests: 0,
    upcomingSessions: 0,
    completedSessions: 0,
  },
  timezone: 'Africa/Lagos',
  upcomingSessions: [],
};

// -----------------------------------------------------------------------------
// Formatting helpers
// -----------------------------------------------------------------------------

function formatSessionDate(value: string, timezone: string) {
  return new Date(value).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: timezone,
  });
}

function formatSessionTime(value: string, timezone: string) {
  return new Date(value).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  });
}

function formatWorkoutDate(value: string) {
  return new Date(value).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatWorkoutDuration(seconds: number | null) {
  if (seconds === null) return 'Not recorded';
  if (seconds < 60) return '<1 min';

  const totalMinutes = Math.floor(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) return `${totalMinutes} min`;
  if (minutes === 0) return `${hours} hr`;
  return `${hours} hr ${minutes} min`;
}

function formatLabel(value: string) {
  return value
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// -----------------------------------------------------------------------------
// Reusable dashboard components
// These must remain outside PersonalTrainerHomeScreen.
// -----------------------------------------------------------------------------

function MetricCard({
  label,
  value,
  description,
}: {
  label: string;
  value: number;
  description: string;
}) {
  const { colors, spacing } = useTrainrTheme();

  return (
    <View
      style={{
        flex: 1,
        minWidth: '46%',
        padding: spacing.lg,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: colors.border.default,
        backgroundColor: colors.background.secondary,
        gap: spacing.sm,
      }}
    >
      <AppText variant="caption" color={colors.text.secondary}>
        {label}
      </AppText>

      <AppText variant="h1" color={colors.text.primary}>
        {value}
      </AppText>

      <AppText variant="caption" color={colors.text.tertiary}>
        {description}
      </AppText>
    </View>
  );
}

function SectionHeading({
  title,
  action,
  onPress,
}: {
  title: string;
  action?: string;
  onPress?: () => void;
}) {
  const { colors, spacing } = useTrainrTheme();

  return (
    <View
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: spacing.md,
      }}
    >
      <AppText variant="h3" color={colors.text.primary}>
        {title}
      </AppText>

      {action && onPress ? (
        <Pressable accessibilityRole="button" onPress={onPress} hitSlop={8}>
          <AppText variant="caption" color={colors.brand.red}>
            {action}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

// -----------------------------------------------------------------------------
// Personal Trainer Dashboard
// -----------------------------------------------------------------------------

export default function PersonalTrainerHomeScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const { colors, spacing, mode } = useTrainrTheme();
  const {
    data: sharedPhotos = [],
    isLoading: sharedPhotosLoading,
    isError: sharedPhotosError,
    refetch: refetchSharedPhotos,
  } = useSharedProgressPhotos(user?.id);

  const [dashboard, setDashboard] = useState<TrainerDashboardData>(EMPTY_DASHBOARD);
  const [activeTab, setActiveTab] = useState<'clients' | 'progress' | 'my-progress'>(
    'clients',
  );

  const [personalWorkouts, setPersonalWorkouts] = useState<PersonalWorkout[]>([]);
  const [personalWorkoutStatistics, setPersonalWorkoutStatistics] =
    useState<PersonalWorkoutStatistics | null>(null);
  const [exercisePerformanceHistory, setExercisePerformanceHistory] =
    useState<ExercisePerformanceHistoryItem[]>([]);
  const [fitnessGoals, setFitnessGoals] = useState<FitnessGoal[]>([]);
  const [personalRecords, setPersonalRecords] = useState<PersonalRecord[]>([]);
  const [isPersonalProgressLoading, setIsPersonalProgressLoading] = useState(false);
  const [personalProgressError, setPersonalProgressError] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const appIcon =
    mode === 'dark'
      ? require('../../../../assets/images/icons/darkModeAppIcon.png')
      : require('../../../../assets/images/icons/lightModeAppIcon.png');

  const loadDashboard = useCallback(async (refresh = false) => {
    if (refresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }

    setErrorMessage(null);

    try {
      const result = await getTrainerDashboard();
      setDashboard(result);
    } catch (error) {
      console.error('[Trainer Dashboard] Unable to load dashboard:', error);

      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Unable to load your dashboard. Please try again.',
      );
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  const loadMyProgress = useCallback(async () => {
    setIsPersonalProgressLoading(true);
    setPersonalProgressError(null);

    const [
      workoutsResult,
      statisticsResult,
      exerciseHistoryResult,
      goalsResult,
      recordsResult,
    ] = await Promise.allSettled([
      getPersonalWorkoutHistory({ limit: 3 }),
      getPersonalWorkoutStatistics(),
      getExercisePerformanceHistory(),
      getFitnessGoals({ status: 'active' }),
      getPersonalRecords({ limit: 3 }),
    ]);

    const failedSections: string[] = [];

    if (workoutsResult.status === 'fulfilled') {
      setPersonalWorkouts(workoutsResult.value);
    } else {
      failedSections.push('workout history');
    }

    if (statisticsResult.status === 'fulfilled') {
      setPersonalWorkoutStatistics(statisticsResult.value);
    } else {
      failedSections.push('workout statistics');
    }

    if (exerciseHistoryResult.status === 'fulfilled') {
      setExercisePerformanceHistory(exerciseHistoryResult.value);
    } else {
      failedSections.push('exercise performance history');
    }

    if (goalsResult.status === 'fulfilled') {
      setFitnessGoals(goalsResult.value);
    } else {
      failedSections.push('fitness goals');
    }

    if (recordsResult.status === 'fulfilled') {
      setPersonalRecords(recordsResult.value);
    } else {
      failedSections.push('personal records');
    }

    if (failedSections.length > 0) {
      setPersonalProgressError(
        `Unable to load ${failedSections.join(', ')}. Pull down to try again.`,
      );
    }

    setIsPersonalProgressLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadDashboard();
    }, [loadDashboard]),
  );

  useFocusEffect(
    useCallback(() => {
      if (activeTab === 'my-progress') {
        void loadMyProgress();
      }
    }, [activeTab, loadMyProgress]),
  );

  function selectTab(tab: 'clients' | 'progress' | 'my-progress') {
    setActiveTab(tab);
  }

  function navigateTo(route: string) {
    router.push(route as never);
  }

  return (
    <SafeAreaView
      edges={['top']}
      style={{
        flex: 1,
        backgroundColor: colors.background.primary,
      }}
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.lg,
          paddingBottom: spacing.xxxl,
          gap: spacing.xl,
        }}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              void loadDashboard(true);

              if (activeTab === 'my-progress') {
                void loadMyProgress();
              }

              if (activeTab === 'progress') {
                void refetchSharedPhotos();
              }
            }}
            tintColor={colors.brand.red}
            colors={[colors.brand.red]}
          />
        }
      >
        {/* Header */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <View style={{ gap: spacing.xs }}>
            <AppText variant="h1" color={colors.text.primary}>
              TRAINR
            </AppText>

            <AppText
              variant="caption"
              color={colors.text.tertiary}
              style={{ letterSpacing: 1.2 }}
            >
              TRAINER WORKSPACE
            </AppText>
          </View>

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
            }}
          >
            <NotificationBell />

            <Image
              source={appIcon}
              accessibilityLabel="TRAINR app icon"
              resizeMode="contain"
              style={{
                width: 52,
                height: 52,
                borderRadius: 12,
              }}
            />
          </View>
        </View>

        {/* Welcome */}
        <View style={{ gap: spacing.xs }}>
          <AppText
            variant="caption"
            color={colors.brand.red}
            style={{ letterSpacing: 1.4 }}
          >
            YOUR BUSINESS. YOUR IMPACT.
          </AppText>

          <AppText variant="displayMedium" color={colors.text.primary}>
            YOUR DASHBOARD.
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            Manage your clients, organise your sessions and track training progress from
            one place.
          </AppText>
        </View>

        {/* Dashboard tabs */}
        <View
          accessibilityRole="tablist"
          style={{
            flexDirection: 'row',
            padding: spacing.xs,
            gap: spacing.xs,
            borderRadius: 999,
            backgroundColor: colors.background.secondary,
            zIndex: 20,
            elevation: 20,
          }}
        >
          {[
            { key: 'clients', label: 'Schedule' },
            { key: 'progress', label: 'Client Progress' },
            { key: 'my-progress', label: 'My Progress' },
          ].map((tab) => {
            const selected = activeTab === tab.key;

            return (
              <Pressable
                key={tab.key}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${tab.label} tab`}
                onPress={() =>
                  selectTab(tab.key as 'clients' | 'progress' | 'my-progress')
                }
                style={{
                  flex: 1,
                  minHeight: 48,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingVertical: spacing.md,
                  borderRadius: 999,
                  backgroundColor: selected ? colors.surface.default : 'transparent',
                }}
              >
                <AppText
                  variant="label"
                  weight="600"
                  color={selected ? colors.brand.red : colors.text.secondary}
                >
                  {tab.label}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        {/* Error state */}
        {errorMessage && activeTab !== 'my-progress' ? (
          <View
            accessibilityRole="alert"
            style={{
              padding: spacing.lg,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: colors.brand.red,
              backgroundColor: colors.background.secondary,
              gap: spacing.md,
            }}
          >
            <AppText variant="body" color={colors.text.error}>
              {errorMessage}
            </AppText>

            <Pressable
              accessibilityRole="button"
              onPress={() => void loadDashboard()}
              style={{
                alignSelf: 'flex-start',
                paddingVertical: spacing.sm,
              }}
            >
              <AppText variant="button" color={colors.brand.red}>
                Try again
              </AppText>
            </Pressable>
          </View>
        ) : null}

        {/* Clients tab */}
        {activeTab === 'clients' ? (
          <>
            <View style={{ gap: spacing.md }}>
              <SectionHeading title="CLIENT OVERVIEW" />

              {isLoading && !isRefreshing ? (
                <View
                  style={{
                    paddingVertical: spacing.xxl,
                    alignItems: 'center',
                    gap: spacing.md,
                  }}
                >
                  <ActivityIndicator size="large" color={colors.brand.red} />

                  <AppText variant="bodySmall" color={colors.text.secondary}>
                    Loading your clients...
                  </AppText>
                </View>
              ) : (
                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    gap: spacing.md,
                  }}
                >
                  <MetricCard
                    label="ACTIVE CLIENTS"
                    value={dashboard.metrics.activeClients}
                    description="Clients with confirmed bookings"
                  />

                  <MetricCard
                    label="PENDING REQUESTS"
                    value={dashboard.metrics.pendingRequests}
                    description="Awaiting your response"
                  />
                </View>
              )}
            </View>

            {/* Upcoming sessions */}
            <View>
              <SectionHeading
                title="UPCOMING SESSIONS"
                action="View schedule"
                onPress={() => navigateTo('/(tabs)/personal-trainer/schedule')}
              />

              {dashboard.upcomingSessions.length === 0 ? (
                <View
                  style={{
                    padding: spacing.lg,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    backgroundColor: colors.background.secondary,
                    gap: spacing.xs,
                  }}
                >
                  <AppText variant="bodyMedium" color={colors.text.primary}>
                    No upcoming sessions
                  </AppText>

                  <AppText variant="bodySmall" color={colors.text.secondary}>
                    Confirmed future bookings will appear here.
                  </AppText>
                </View>
              ) : (
                <View style={{ gap: spacing.sm }}>
                  {dashboard.upcomingSessions.map((session) => (
                    <Pressable
                      key={session.id}
                      accessibilityRole="button"
                      accessibilityLabel={`View schedule for ${session.client_name}`}
                      onPress={() => navigateTo('/(tabs)/personal-trainer/schedule')}
                      style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: spacing.lg,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.background.secondary,
                        opacity: pressed ? 0.75 : 1,
                      })}
                    >
                      <View style={{ flex: 1, gap: spacing.xs }}>
                        <AppText variant="bodyMedium" color={colors.text.primary}>
                          {session.client_name}
                        </AppText>

                        <AppText variant="caption" color={colors.text.secondary}>
                          {formatSessionDate(session.scheduled_start, dashboard.timezone)}
                        </AppText>
                      </View>

                      <View
                        style={{
                          alignItems: 'flex-end',
                          gap: spacing.xs,
                        }}
                      >
                        <AppText variant="bodyMedium" color={colors.brand.red}>
                          {formatSessionTime(session.scheduled_start, dashboard.timezone)}
                        </AppText>

                        <AppText variant="caption" color={colors.text.tertiary}>
                          {formatSessionTime(session.scheduled_end, dashboard.timezone)}
                        </AppText>
                      </View>
                    </Pressable>
                  ))}
                </View>
              )}
            </View>

            {/* Quick actions */}
            <View>
              <SectionHeading title="QUICK ACTIONS" />

              <View style={{ gap: spacing.sm }}>
                {[
                  {
                    label: 'MANAGE CLIENTS',
                    description: 'View your client directory and profiles.',
                    route: '/(tabs)/personal-trainer/clients',
                  },
                  {
                    label: 'MANAGE SCHEDULE',
                    description: 'Review bookings and training availability.',
                    route: '/(tabs)/personal-trainer/schedule',
                  },
                  {
                    label: 'WORKOUT PLANS',
                    description: 'Create and manage training programmes.',
                    route: '/(tabs)/personal-trainer/more/workout-plans',
                  },
                ].map((action) => (
                  <Pressable
                    key={action.route}
                    accessibilityRole="button"
                    accessibilityLabel={`Navigate to ${action.label.toLowerCase()}`}
                    onPress={() => navigateTo(action.route)}
                    style={({ pressed }) => ({
                      minHeight: 68,
                      flexDirection: 'row',
                      alignItems: 'center',
                      padding: spacing.lg,
                      gap: spacing.md,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: colors.border.default,
                      backgroundColor: colors.background.secondary,
                      opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    <View style={{ flex: 1, gap: spacing.xs }}>
                      <AppText variant="h3" color={colors.text.primary}>
                        {action.label}
                      </AppText>

                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        {action.description}
                      </AppText>
                    </View>

                    <ArrowRight size={20} color={colors.text.secondary} />
                  </Pressable>
                ))}
              </View>
            </View>
          </>
        ) : null}

        {/* Professional progress tab */}
        {activeTab === 'progress' ? (
          <>
            <View style={{ gap: spacing.xs }}>
              <AppText variant="h2" color={colors.text.primary}>
                Your professional performance
              </AppText>

              <AppText variant="body" color={colors.text.secondary}>
                An overview of your coaching activity, client relationships and training
                sessions.
              </AppText>
            </View>

            {isLoading && !isRefreshing ? (
              <View
                style={{
                  paddingVertical: spacing.xxl,
                  alignItems: 'center',
                  gap: spacing.md,
                }}
              >
                <ActivityIndicator size="large" color={colors.brand.red} />

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  Loading your performance...
                </AppText>
              </View>
            ) : (
              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  gap: spacing.md,
                }}
              >
                <MetricCard
                  label="ACTIVE CLIENTS"
                  value={dashboard.metrics.activeClients}
                  description="Clients with confirmed bookings"
                />

                <MetricCard
                  label="PENDING REQUESTS"
                  value={dashboard.metrics.pendingRequests}
                  description="Awaiting your response"
                />

                <MetricCard
                  label="UPCOMING SESSIONS"
                  value={dashboard.metrics.upcomingSessions}
                  description="Confirmed future sessions"
                />

                <MetricCard
                  label="COMPLETED SESSIONS"
                  value={dashboard.metrics.completedSessions}
                  description="Successfully completed"
                />
              </View>
            )}

            <View
              style={{
                padding: spacing.lg,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: colors.border.default,
                backgroundColor: colors.background.secondary,
                gap: spacing.xs,
              }}
            >
              <AppText variant="bodyMedium" color={colors.text.primary}>
                Keep building your coaching business
              </AppText>

              <AppText variant="bodySmall" color={colors.text.secondary}>
                Review client requests, stay on top of your schedule and keep your
                training programmes up to date.
              </AppText>

              <Pressable
                accessibilityRole="button"
                onPress={() => navigateTo('/(tabs)/personal-trainer/schedule')}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  alignSelf: 'flex-start',
                  gap: spacing.sm,
                  paddingVertical: spacing.sm,
                }}
              >
                <AppText variant="button" color={colors.brand.red}>
                  View your schedule
                </AppText>

                <ArrowRight size={16} color={colors.brand.red} />
              </Pressable>
            </View>
            <View style={{ gap: spacing.md }}>
              <View style={{ gap: spacing.xs }}>
                <AppText variant="h2" color={colors.text.primary}>
                  Shared with me
                </AppText>
                <AppText variant="body" color={colors.text.secondary}>
                  Progress photos your clients have chosen to share with you.
                </AppText>
              </View>

              {sharedPhotosLoading ? (
                <View
                  style={{
                    paddingVertical: spacing.xl,
                    alignItems: 'center',
                    gap: spacing.sm,
                  }}
                >
                  <ActivityIndicator size="small" color={colors.brand.red} />
                  <AppText variant="bodySmall" color={colors.text.secondary}>
                    Loading shared progress photos...
                  </AppText>
                </View>
              ) : sharedPhotosError ? (
                <View
                  accessibilityRole="alert"
                  style={{
                    padding: spacing.lg,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    backgroundColor: colors.background.secondary,
                    gap: spacing.sm,
                  }}
                >
                  <AppText variant="bodySmall" color={colors.text.secondary}>
                    We couldn't load the photos shared with you.
                  </AppText>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void refetchSharedPhotos()}
                    style={{ alignSelf: 'flex-start', paddingVertical: spacing.xs }}
                  >
                    <AppText variant="button" color={colors.brand.red}>
                      Try again
                    </AppText>
                  </Pressable>
                </View>
              ) : sharedPhotos.length === 0 ? (
                <View
                  style={{
                    padding: spacing.lg,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    backgroundColor: colors.background.secondary,
                    gap: spacing.xs,
                  }}
                >
                  <AppText variant="bodyMedium" color={colors.text.primary}>
                    No shared photos yet
                  </AppText>
                  <AppText variant="bodySmall" color={colors.text.secondary}>
                    When a gym-goer shares a progress photo with you, it will appear here.
                  </AppText>
                </View>
              ) : (
                <>
                  <AppText variant="caption" color={colors.text.tertiary}>
                    {sharedPhotos.length} {sharedPhotos.length === 1 ? 'PHOTO' : 'PHOTOS'} SHARED
                  </AppText>

                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      gap: spacing.md,
                    }}
                  >
                    {sharedPhotos.map((photo) => {
                      const clientName =
                        [photo.client_first_name, photo.client_last_name]
                          .filter(Boolean)
                          .join(' ') || 'TRAINR client';

                      const [year, month, day] = photo.progress_date
                        .split('-')
                        .map(Number);
                      const progressDate = new Date(year, month - 1, day)
                        .toLocaleDateString('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        });

                      return (
                        <View
                          key={photo.photo_id}
                          style={{
                            width: '48%',
                            flexGrow: 1,
                            flexBasis: '45%',
                            gap: spacing.xs,
                          }}
                        >
                          <View
                            style={{
                              aspectRatio: 0.82,
                              overflow: 'hidden',
                              borderRadius: 14,
                              borderWidth: 1,
                              borderColor: colors.border.default,
                              backgroundColor: colors.surface.muted,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {photo.signedUrl ? (
                              <ExpoImage
                                source={{ uri: photo.signedUrl }}
                                contentFit="cover"
                                transition={180}
                                style={{ width: '100%', height: '100%' }}
                                accessibilityLabel={`Progress photo shared by ${clientName}`}
                              />
                            ) : (
                              <AppText
                                variant="caption"
                                color={colors.text.secondary}
                                align="center"
                              >
                                {photo.imageError
                                  ? 'Image unavailable'
                                  : 'Loading image'}
                              </AppText>
                            )}
                          </View>

                          <AppText
                            variant="bodyMedium"
                            color={colors.text.primary}
                            numberOfLines={1}
                          >
                            {clientName}
                          </AppText>

                          <AppText variant="caption" color={colors.text.secondary}>
                            {progressDate}
                          </AppText>

                          {photo.caption ? (
                            <AppText
                              variant="caption"
                              color={colors.text.secondary}
                              numberOfLines={2}
                            >
                              {photo.caption}
                            </AppText>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                </>
              )}
            </View>

          </>
        ) : null}

        {/* My Progress tab: signed-in trainer's personal fitness data only */}
        {activeTab === 'my-progress' ? (
          <>
            <View style={{ gap: spacing.xs }}>
              <AppText variant="h2" color={colors.text.primary}>
                Your personal fitness
              </AppText>

              <AppText variant="body" color={colors.text.secondary}>
                Your workouts, goals and personal records — separate from your clients’
                training data.
              </AppText>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open your personal workouts"
              onPress={() => navigateTo('/(tabs)/personal-workout')}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: spacing.lg,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: colors.brand.red,
                backgroundColor: colors.background.secondary,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <View style={{ flex: 1, gap: spacing.xs }}>
                <AppText variant="bodyMedium" color={colors.text.primary}>
                  Log a workout or view your training
                </AppText>

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  Manage your personal workout history and fitness tracking.
                </AppText>
              </View>

              <ArrowRight size={20} color={colors.brand.red} />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Track your personal body measurements"
              onPress={() => navigateTo('/(tabs)/personal-workout/progress')}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: spacing.lg,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: colors.border.default,
                backgroundColor: colors.background.secondary,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <View style={{ flex: 1, gap: spacing.xs }}>
                <AppText variant="bodyMedium" color={colors.text.primary}>
                  Track body measurements
                </AppText>
                <AppText variant="bodySmall" color={colors.text.secondary}>
                  Record your weight and monitor personal measurement trends.
                </AppText>
              </View>
              <ArrowRight size={20} color={colors.brand.red} />
            </Pressable>

            {isPersonalProgressLoading ? (
              <View
                style={{
                  paddingVertical: spacing.xxl,
                  alignItems: 'center',
                  gap: spacing.md,
                }}
              >
                <ActivityIndicator size="large" color={colors.brand.red} />

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  Loading your personal progress...
                </AppText>
              </View>
            ) : (
              <>
                {personalProgressError ? (
                  <View
                    accessibilityRole="alert"
                    style={{
                      padding: spacing.lg,
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: colors.brand.red,
                      backgroundColor: colors.background.secondary,
                      gap: spacing.sm,
                    }}
                  >
                    <AppText variant="bodySmall" color={colors.text.error}>
                      {personalProgressError}
                    </AppText>

                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void loadMyProgress()}
                    >
                      <AppText variant="button" color={colors.brand.red}>
                        Retry loading
                      </AppText>
                    </Pressable>
                  </View>
                ) : null}

                {/* Personal workout statistics */}
                <View style={{ gap: spacing.md }}>
                  <SectionHeading title="PERSONAL WORKOUT STATISTICS" />

                  {personalWorkoutStatistics ? (
                    <>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                        <MetricCard
                          label="COMPLETED WORKOUTS"
                          value={personalWorkoutStatistics.completedWorkoutCount}
                          description="All-time completed workouts"
                        />
                        <MetricCard
                          label="THIS WEEK"
                          value={personalWorkoutStatistics.workoutsThisWeek}
                          description="Completed workouts"
                        />
                        <MetricCard
                          label="THIS MONTH"
                          value={personalWorkoutStatistics.workoutsThisMonth}
                          description="Completed workouts"
                        />
                        <MetricCard
                          label="ACTIVE DAYS"
                          value={personalWorkoutStatistics.activeDaysThisWeek}
                          description="Distinct days this week"
                        />
                      </View>

                      <View
                        style={{
                          flexDirection: 'row',
                          flexWrap: 'wrap',
                          gap: spacing.sm,
                          padding: spacing.lg,
                          borderRadius: 14,
                          borderWidth: 1,
                          borderColor: colors.border.default,
                          backgroundColor: colors.background.secondary,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: '45%', gap: spacing.xs }}>
                          <AppText variant="caption" color={colors.text.secondary}>
                            TOTAL RECORDED DURATION
                          </AppText>
                          <AppText variant="h3" color={colors.text.primary}>
                            {formatWorkoutDuration(
                              personalWorkoutStatistics.recordedDurationSeconds,
                            )}
                          </AppText>
                          <AppText variant="caption" color={colors.text.tertiary}>
                            Across {personalWorkoutStatistics.workoutsWithRecordedDuration} workouts
                          </AppText>
                        </View>

                        <View style={{ flex: 1, minWidth: '45%', gap: spacing.xs }}>
                          <AppText variant="caption" color={colors.text.secondary}>
                            AVERAGE WORKOUT DURATION
                          </AppText>
                          <AppText variant="h3" color={colors.text.primary}>
                            {formatWorkoutDuration(
                              personalWorkoutStatistics.averageDurationSeconds,
                            )}
                          </AppText>
                          <AppText variant="caption" color={colors.text.tertiary}>
                            Based on recorded durations
                          </AppText>
                        </View>
                      </View>
                    </>
                  ) : (
                    <View
                      style={{
                        padding: spacing.lg,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.background.secondary,
                      }}
                    >
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        Workout statistics are currently unavailable.
                      </AppText>
                    </View>
                  )}
                </View>

                {/* Recent personal workouts */}
                <View>
                  <SectionHeading
                    title="RECENT WORKOUTS"
                    action="View all"
                    onPress={() => navigateTo('/(tabs)/personal-workout')}
                  />

                  {personalWorkouts.length === 0 ? (
                    <View
                      style={{
                        padding: spacing.lg,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.background.secondary,
                      }}
                    >
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        No personal workouts recorded yet.
                      </AppText>
                    </View>
                  ) : (
                    <View style={{ gap: spacing.sm }}>
                      {personalWorkouts.map((workout) => (
                        <Pressable
                          key={workout.id}
                          accessibilityRole="button"
                          accessibilityLabel={`Open ${workout.workout_name}`}
                          onPress={() =>
                            navigateTo(`/(tabs)/personal-workout/${workout.id}`)
                          }
                          style={({ pressed }) => ({
                            padding: spacing.lg,
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: colors.border.default,
                            backgroundColor: colors.background.secondary,
                            gap: spacing.xs,
                            opacity: pressed ? 0.75 : 1,
                          })}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: spacing.sm,
                            }}
                          >
                            <AppText variant="bodyMedium" color={colors.text.primary}>
                              {workout.workout_name}
                            </AppText>

                            <AppText
                              variant="caption"
                              color={
                                workout.status === 'completed'
                                  ? colors.brand.red
                                  : colors.text.tertiary
                              }
                            >
                              {formatLabel(workout.status)}
                            </AppText>
                          </View>

                          <AppText variant="caption" color={colors.text.secondary}>
                            {formatWorkoutDate(workout.workout_date)} ·{' '}
                            {formatLabel(workout.workout_type)}
                          </AppText>
                        </Pressable>
                      ))}
                    </View>
                  )}
                </View>

                {/* Active personal goals */}
                <View>
                  <SectionHeading
                    title="ACTIVE FITNESS GOALS"
                    action="Manage goals"
                    onPress={() => navigateTo('/(tabs)/personal-workout/goals')}
                  />

                  {fitnessGoals.length === 0 ? (
                    <View
                      style={{
                        padding: spacing.lg,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.background.secondary,
                      }}
                    >
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        You have no active fitness goals yet.
                      </AppText>
                    </View>
                  ) : (
                    <View style={{ gap: spacing.sm }}>
                      {fitnessGoals.map((goal) => (
                        <View
                          key={goal.id}
                          style={{
                            padding: spacing.lg,
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: colors.border.default,
                            backgroundColor: colors.background.secondary,
                            gap: spacing.xs,
                          }}
                        >
                          <AppText variant="bodyMedium" color={colors.text.primary}>
                            {goal.goal_name}
                          </AppText>

                          <AppText variant="bodySmall" color={colors.text.secondary}>
                            Target: {goal.target_value}
                            {goal.measurement_unit ? ` ${goal.measurement_unit}` : ''}
                          </AppText>

                          {goal.target_date ? (
                            <AppText variant="caption" color={colors.text.tertiary}>
                              Target date: {formatWorkoutDate(goal.target_date)}
                            </AppText>
                          ) : null}
                        </View>
                      ))}
                    </View>
                  )}
                </View>

                {/* Exercise performance history */}
                <View style={{ gap: spacing.md }}>
                  <SectionHeading title="EXERCISE PERFORMANCE" />

                  {exercisePerformanceHistory.length === 0 ? (
                    <View
                      style={{
                        padding: spacing.lg,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.background.secondary,
                      }}
                    >
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        Complete workouts with recorded sets to build your exercise history.
                      </AppText>
                    </View>
                  ) : (
                    <View style={{ gap: spacing.sm }}>
                      {exercisePerformanceHistory.map((exercise) => (
                        <View
                          key={exercise.exerciseKey}
                          style={{
                            padding: spacing.lg,
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: colors.border.default,
                            backgroundColor: colors.background.secondary,
                            gap: spacing.sm,
                          }}
                        >
                          <AppText variant="bodyMedium" color={colors.text.primary}>
                            {exercise.exerciseName}
                          </AppText>

                          <AppText variant="caption" color={colors.text.tertiary}>
                            {exercise.exerciseSource === 'personal'
                              ? 'Personal exercise'
                              : 'TRAINR exercise'}
                            {' · '}
                            {exercise.totalSessions} {exercise.totalSessions === 1 ? 'session' : 'sessions'}
                          </AppText>

                          {exercise.sessions.slice(0, 2).map((session) => (
                            <View
                              key={session.workoutId}
                              style={{
                                borderTopWidth: 1,
                                borderTopColor: colors.border.default,
                                paddingTop: spacing.sm,
                                gap: spacing.xs,
                              }}
                            >
                              <AppText variant="bodySmall" color={colors.text.primary}>
                                {session.workoutName}
                              </AppText>

                              <AppText variant="caption" color={colors.text.secondary}>
                                {formatWorkoutDate(session.workoutDate)}
                              </AppText>

                              {session.sets.map((set) => {
                                const measurements = [
                                  set.repetitions !== null
                                    ? `${set.repetitions} reps`
                                    : null,
                                  set.weight !== null
                                    ? `${set.weight}${set.weight_unit ? ` ${set.weight_unit}` : ''}`
                                    : null,
                                  set.duration_seconds !== null
                                    ? formatWorkoutDuration(set.duration_seconds)
                                    : null,
                                  set.distance !== null
                                    ? `${set.distance}${set.distance_unit ? ` ${set.distance_unit}` : ''}`
                                    : null,
                                ].filter(Boolean);

                                return (
                                  <AppText
                                    key={set.id}
                                    variant="caption"
                                    color={colors.text.secondary}
                                  >
                                    Set {set.set_number}: {measurements.length > 0
                                      ? measurements.join(' · ')
                                      : set.notes ?? 'Not recorded'}
                                  </AppText>
                                );
                              })}
                            </View>
                          ))}
                        </View>
                      ))}
                    </View>
                  )}
                </View>

                {/* Personal records */}
                <View>
                  <SectionHeading title="PERSONAL RECORDS" />

                  {personalRecords.length === 0 ? (
                    <View
                      style={{
                        padding: spacing.lg,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.background.secondary,
                      }}
                    >
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        Complete workouts to build your personal records.
                      </AppText>
                    </View>
                  ) : (
                    <View style={{ gap: spacing.sm }}>
                      {personalRecords.map((record) => (
                        <View
                          key={record.id}
                          style={{
                            padding: spacing.lg,
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: colors.border.default,
                            backgroundColor: colors.background.secondary,
                            gap: spacing.xs,
                          }}
                        >
                          <AppText variant="bodyMedium" color={colors.text.primary}>
                            {formatLabel(record.record_type)}
                          </AppText>

                          <AppText variant="h2" color={colors.brand.red}>
                            {record.record_value} {record.measurement_unit}
                          </AppText>

                          <AppText variant="caption" color={colors.text.secondary}>
                            {formatLabel(record.exercise_category)} ·{' '}
                            {formatWorkoutDate(record.achieved_at)}
                          </AppText>
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </>
            )}
          </>
        ) : null}

        <AppText variant="caption" color={colors.text.tertiary} align="center">
          TRAINR · TRAIN SMARTER. PERFORM BETTER.
        </AppText>
      </ScrollView>
    </SafeAreaView>
  );
}
