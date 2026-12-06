import { useRouter } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { useAuth } from '@/providers/AuthProvider';
import { useTrainrTheme } from '@/theme';

export default function GymGoerProfileScreen() {
  const router = useRouter();
  const { colors, spacing } = useTrainrTheme();
  const { user, profile, signOut } = useAuth();

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Prefer saved profile information over auth metadata.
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

  // Personal details
  const profileSections = [
    {
      title: 'Personal Information',
      description: 'Manage your name, profile photo, date of birth and phone number.',
      route: '/(tabs)/gym-goer/profile/personal-information',
    },
    {
      title: 'Fitness Goals',
      description: 'Manage your fitness goals, training preferences and experience.',
      route: '/(tabs)/gym-goer/profile/fitness-goals',
    },
  ] as const;

  // Personal fitness management
  const fitnessSections = [
    {
      title: 'Exercise Library',
      description:
        'Explore global exercises and movements shared by your personal trainer.',
      route: '/(tabs)/shared/exercise-library',
    },
    {
      title: 'Personal Workouts',
      description:
        'Create your own workouts, record exercises and track your training progress.',
      route: '/(tabs)/personal-workout',
    },
    {
      title: 'Workout History',
      description:
        'Review your completed and ongoing workouts and monitor your training activity.',
      route: '/(tabs)/gym-goer-workout/history',
    },
    {
      title: 'Weight History',
      description: 'Track your weight changes and review previous measurements.',
      route: '/(tabs)/gym-goer-weight/history',
    },
    {
      title: 'Fitness Integrations',
      description:
        'Connect Apple Health and manage the fitness data synchronised with TRAINR.',
      route: '/(tabs)/shared/fitness-integrations',
    },
  ] as const;

  // TRAINR workspace
  const workspaceSections = [
    {
      title: 'Messages',
      description: 'Chat with your trainers and manage your conversations.',
      route: '/(tabs)/chat',
    },
    {
      title: 'Saved Trainers',
      description: 'View and manage your favourite personal trainers.',
      route: '/(tabs)/favourites',
    },
  ] as const;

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

        {/* Gym-Goer Profile Card */}
        <View
          style={{
            alignItems: 'center',
            padding: spacing.xl,
            borderRadius: 20,
            borderWidth: 1,
            borderColor: colors.border.default,
            backgroundColor: colors.background.secondary,
            gap: spacing.md,
          }}
        >
          <View
            style={{
              width: 80,
              height: 80,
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

        {/* Personal Details */}
        <View style={{ gap: spacing.md }}>
          <AppText variant="h2" color={colors.text.primary}>
            PERSONAL DETAILS.
          </AppText>

          {profileSections.map((section) => (
            <Pressable
              key={section.route}
              accessibilityRole="button"
              accessibilityLabel={`Open ${section.title}`}
              onPress={() => router.push(section.route)}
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
                  {section.title}
                </AppText>

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  {section.description}
                </AppText>
              </View>

              <ArrowRight size={20} color={colors.text.secondary} />
            </Pressable>
          ))}
        </View>

        {/* Your Fitness */}
        <View style={{ gap: spacing.md }}>
          <View style={{ gap: spacing.sm }}>
            <AppText variant="h2" color={colors.text.primary}>
              YOUR FITNESS.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              Your workouts. Your progress. Your goals.
            </AppText>
          </View>

          {fitnessSections.map((section) => (
            <Pressable
              key={section.route}
              accessibilityRole="button"
              accessibilityLabel={`Open ${section.title}`}
              onPress={() => router.push(section.route)}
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
                  {section.title}
                </AppText>

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  {section.description}
                </AppText>
              </View>

              <ArrowRight size={20} color={colors.text.secondary} />
            </Pressable>
          ))}
        </View>

        {/* TRAINR Workspace */}
        <View style={{ gap: spacing.md }}>
          <View style={{ gap: spacing.sm }}>
            <AppText variant="h2" color={colors.text.primary}>
              YOUR TRAINR WORKSPACE.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              Stay connected with your trainers and manage your fitness experience.
            </AppText>
          </View>

          {workspaceSections.map((section) => (
            <Pressable
              key={section.route}
              accessibilityRole="button"
              accessibilityLabel={`Open ${section.title}`}
              onPress={() => router.push(section.route)}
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
                  {section.title}
                </AppText>

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  {section.description}
                </AppText>
              </View>

              <ArrowRight size={20} color={colors.text.secondary} />
            </Pressable>
          ))}
        </View>

        {/* App Preferences */}
        <View style={{ gap: spacing.md }}>
          <View style={{ gap: spacing.sm }}>
            <AppText variant="h2" color={colors.text.primary}>
              APP PREFERENCES.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              Manage your app and notification preferences.
            </AppText>
          </View>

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
        </View>

        {/* Sign Out Error */}
        {errorMessage && (
          <View
            accessibilityRole="alert"
            style={{
              padding: spacing.md,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: colors.brand.red,
            }}
          >
            <AppText variant="bodySmall" color={colors.text.error}>
              {errorMessage}
            </AppText>
          </View>
        )}

        {/* Sign Out */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sign out of TRAINR"
          accessibilityState={{
            disabled: isSigningOut,
            busy: isSigningOut,
          }}
          disabled={isSigningOut}
          onPress={handleSignOut}
          style={({ pressed }) => ({
            minHeight: 54,
            alignItems: 'center',
            justifyContent: 'center',
            padding: spacing.md,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border.default,
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <AppText variant="buttonLarge" color={colors.text.primary}>
            {isSigningOut ? 'Signing Out…' : 'Sign Out'}
          </AppText>
        </Pressable>

        {/* Footer */}
        <View
          style={{
            alignItems: 'center',
            paddingTop: spacing.md,
          }}
        >
          <AppText variant="caption" color={colors.text.tertiary}>
            TRAINR · TRAIN SMARTER. PERFORM BETTER.
          </AppText>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
