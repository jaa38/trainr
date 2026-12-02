import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { useAuth } from '@/providers/AuthProvider';
import { useTrainrTheme } from '@/theme';

export default function GymGoerProfileScreen() {
  const { colors, spacing } = useTrainrTheme();
  const { user, profile, signOut } = useAuth();

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Prefer the saved profile name, then fall back to auth metadata.
  const profileFullName = [profile?.first_name, profile?.last_name]
    .filter(Boolean)
    .join(' ');

  const metadataFullName =
    typeof user?.user_metadata?.full_name === 'string'
      ? user.user_metadata.full_name
      : '';

  const fullName = profileFullName || metadataFullName || 'TRAINR Member';

  const email = user?.email ?? 'No email available';

  const initials =
    fullName
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join('') || 'TM';

  async function handleSignOut() {
    if (isSigningOut) return;

    setIsSigningOut(true);
    setErrorMessage(null);

    try {
      await signOut();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unable to sign out. Please try again.',
      );
    } finally {
      setIsSigningOut(false);
    }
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
        contentContainerStyle={{
          padding: spacing.lg,
          paddingBottom: spacing.xxl,
          gap: spacing.lg,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Profile Header */}
        <View style={{ gap: spacing.sm }}>
          <AppText variant="caption" color={colors.brand.red}>
            YOUR ACCOUNT
          </AppText>

          <AppText variant="displayLarge" color={colors.text.primary}>
            PROFILE.
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            Make your fitness journey your own.
          </AppText>
        </View>

        {/* User Profile Card */}
        <View
          style={{
            alignItems: 'center',
            padding: spacing.xl,
            gap: spacing.md,
            borderRadius: 20,
            borderWidth: 1,
            borderColor: colors.border.default,
            backgroundColor: colors.background.secondary,
          }}
        >
          <View
            style={{
              width: 76,
              height: 76,
              borderRadius: 24,
              backgroundColor: colors.brand.red,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <AppText variant="h1" color="#FFFFFF">
              {initials}
            </AppText>
          </View>

          <AppText variant="h2" color={colors.text.primary}>
            {fullName}
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            {email}
          </AppText>

          <View
            style={{
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              borderRadius: 999,
              backgroundColor: colors.brand.redLight,
            }}
          >
            <AppText variant="caption" color={colors.brand.red}>
              GYM-GOER
            </AppText>
          </View>
        </View>

        {/* Current Weight Card */}
        {/* <Pressable
          accessibilityRole="button"
          accessibilityLabel="View current weight and weight history"
          onPress={() =>
            router.push('/(tabs)/gym-goer-weight/history')
          }
          style={{
            padding: spacing.lg,
            gap: spacing.md,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: colors.border.default,
            backgroundColor: colors.background.secondary,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <AppText
              variant="caption"
              color={colors.brand.red}
            >
              YOUR FITNESS PROGRESS
            </AppText>

            <Scale size={21} color={colors.brand.red} />
          </View>

          {isLoadingWeight ? (
            <AppText
              variant="bodySmall"
              color={colors.text.secondary}
            >
              Loading your current weight...
            </AppText>
          ) : currentWeight ? (
            <>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'baseline',
                  gap: spacing.sm,
                }}
              >
                <AppText
                  variant="displayLarge"
                  color={colors.text.primary}
                >
                  {currentWeight.value}
                </AppText>

                <AppText
                  variant="h3"
                  color={colors.text.secondary}
                >
                  {currentWeight.unit}
                </AppText>
              </View>

              <AppText
                variant="bodySmall"
                color={colors.text.secondary}
              >
                Last recorded {formatWeightDate(currentWeight.recorded_at)}
              </AppText>
            </>
          ) : (
            <View style={{ gap: spacing.xs }}>
              <AppText
                variant="h3"
                color={colors.text.primary}
              >
                No weight recorded yet
              </AppText>

              <AppText
                variant="bodySmall"
                color={colors.text.secondary}
              >
                Record your first measurement to start tracking your progress.
              </AppText>
            </View>
          )}

          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: colors.border.default,
              paddingTop: spacing.md,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <AppText
              variant="button"
              color={colors.brand.red}
            >
              {currentWeight ? 'View Weight History' : 'Record Your Weight'}
            </AppText>

            <ArrowRight size={20} color={colors.brand.red} />
          </View>
        </Pressable> */}

        {/* Profile Sections */}
        <View style={{ gap: spacing.md }}>
          {/* Chat */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open messages"
            onPress={() => router.push('/(tabs)/chat')}
            style={({ pressed }) => ({
              minHeight: 76,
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
                MESSAGES
              </AppText>

              <AppText variant="bodySmall" color={colors.text.secondary}>
                Chat with your trainers and manage your conversations.
              </AppText>
            </View>

            <ArrowRight size={20} color={colors.text.secondary} />
          </Pressable>

          {/* Personal Information */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Manage personal information"
            onPress={() => router.push('/(tabs)/gym-goer/profile/personal-information')}
            style={({ pressed }) => ({
              padding: spacing.lg,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border.default,
              backgroundColor: colors.background.secondary,
              gap: spacing.sm,
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <AppText variant="h3" color={colors.text.primary}>
                PERSONAL INFORMATION
              </AppText>

              <ArrowRight size={20} color={colors.text.secondary} />
            </View>

            <AppText variant="body" color={colors.text.secondary}>
              Manage your name, profile photo, date of birth and phone number.
            </AppText>
          </Pressable>

          {/* Fitness Goals and Preferences */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Manage fitness goals and preferences"
            onPress={() => router.push('/(tabs)/gym-goer/profile/fitness-goals')}
            style={({ pressed }) => ({
              padding: spacing.lg,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border.default,
              backgroundColor: colors.background.secondary,
              gap: spacing.sm,
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <AppText variant="h3" color={colors.text.primary}>
                FITNESS GOALS
              </AppText>

              <ArrowRight size={20} color={colors.text.secondary} />
            </View>

            <AppText variant="body" color={colors.text.secondary}>
              Manage your fitness goals, training preferences and experience.
            </AppText>
          </Pressable>

          {/* Personal Workouts */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="View personal workouts"
            onPress={() => router.push('/(tabs)/personal-workout')}
            style={({ pressed }) => ({
              padding: spacing.lg,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border.default,
              backgroundColor: colors.background.secondary,
              gap: spacing.sm,
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <AppText variant="h3" color={colors.text.primary}>
                PERSONAL WORKOUTS
              </AppText>

              <ArrowRight size={20} color={colors.text.secondary} />
            </View>

            <AppText variant="body" color={colors.text.secondary}>
              Create your own workouts, record exercises and track your training progress.
            </AppText>
          </Pressable>
        </View>

        {/* App Preferences */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Manage notification settings"
          onPress={() => router.push('/(tabs)/notification-settings')}
          style={({ pressed }) => ({
            minHeight: 76,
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
              Notification Settings
            </AppText>

            <AppText variant="bodySmall" color={colors.text.secondary}>
              Manage push notifications and device preferences.
            </AppText>
          </View>

          <ArrowRight size={20} color={colors.text.secondary} />
        </Pressable>

        {/* Workout History */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View workout history"
          onPress={() => router.push('/(tabs)/gym-goer-workout/history')}
          style={{
            minHeight: 68,
            flexDirection: 'row',
            alignItems: 'center',
            padding: spacing.lg,
            gap: spacing.md,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: colors.border.default,
            backgroundColor: colors.background.secondary,
          }}
        >
          <View style={{ flex: 1, gap: spacing.xs }}>
            <AppText variant="h3" color={colors.text.primary}>
              Workout History
            </AppText>

            <AppText variant="bodySmall" color={colors.text.secondary}>
              Review your completed and ongoing workouts.
            </AppText>
          </View>

          <ArrowRight size={20} color={colors.text.secondary} />
        </Pressable>

        {/* Weight History */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View weight history"
          onPress={() => router.push('/(tabs)/gym-goer-weight/history')}
          style={{
            minHeight: 68,
            flexDirection: 'row',
            alignItems: 'center',
            padding: spacing.lg,
            gap: spacing.md,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: colors.border.default,
            backgroundColor: colors.background.secondary,
          }}
        >
          <View style={{ flex: 1, gap: spacing.xs }}>
            <AppText variant="h3" color={colors.text.primary}>
              Weight History
            </AppText>

            <AppText variant="bodySmall" color={colors.text.secondary}>
              Track your weight changes and review previous measurements.
            </AppText>
          </View>

          <ArrowRight size={20} color={colors.text.secondary} />
        </Pressable>

        {/* Saved Trainers */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View saved trainers"
          onPress={() => router.push('/(tabs)/favourites')}
          style={{
            minHeight: 68,
            flexDirection: 'row',
            alignItems: 'center',
            padding: spacing.lg,
            gap: spacing.md,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: colors.border.default,
            backgroundColor: colors.background.secondary,
          }}
        >
          <View style={{ flex: 1, gap: spacing.xs }}>
            <AppText variant="h3" color={colors.text.primary}>
              Saved Trainers
            </AppText>

            <AppText variant="bodySmall" color={colors.text.secondary}>
              View and manage your favourite coaches.
            </AppText>
          </View>

          <ArrowRight size={20} color={colors.text.secondary} />
        </Pressable>

        {/* Sign Out Error */}
        {errorMessage && (
          <AppText variant="bodySmall" color={colors.text.error}>
            {errorMessage}
          </AppText>
        )}

        {/* Sign Out */}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{
            disabled: isSigningOut,
            busy: isSigningOut,
          }}
          disabled={isSigningOut}
          onPress={handleSignOut}
          style={{
            minHeight: 54,
            alignItems: 'center',
            justifyContent: 'center',
            padding: spacing.md,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border.default,
          }}
        >
          <AppText variant="buttonLarge" color={colors.text.primary}>
            {isSigningOut ? 'Signing Out…' : 'Sign Out'}
          </AppText>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}
