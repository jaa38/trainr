import { useRouter } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { useAuth } from '@/providers/AuthProvider';
import { useTrainrTheme } from '@/theme';
import { discoverPublishedTrainers } from '@/services/trainer-discovery';

export default function TrainerProfileScreen() {
  const router = useRouter();
  const { colors, spacing } = useTrainrTheme();
  const { user, signOut } = useAuth();

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [isOpeningPublicProfile, setIsOpeningPublicProfile] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fullName =
    typeof user?.user_metadata?.full_name === 'string'
      ? user.user_metadata.full_name
      : 'Personal Trainer';

  const email = user?.email ?? 'No email available';

  const initials =
    fullName
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join('') || 'PT';

  const workspaceSections = [
    {
      title: 'Exercise Library',
      description:
        'Build and manage your exercise collection. Organise movements by muscle group, equipment and category.',
      route: '/(tabs)/shared/exercise-library',
    },
    {
      title: 'Workout Plans',
      description:
        'Create personalised training programmes and assign workout plans to your clients.',
      route: '/(tabs)/personal-trainer/more/workout-plans',
    },
    {
      title: 'Personal Workouts',
      description:
        'Log your own workouts, review training history, track fitness goals and monitor personal records.',
      route: '/(tabs)/personal-workout',
    },
  ] as const;

  const financialSections = [
    {
      title: 'Payout Management',
      description:
        'Manage your payout account, review payout history and track payment status.',
      route: '/(tabs)/personal-trainer/more/payout-management',
    },
  ] as const;

  const profileSections = [
    {
      title: 'Professional Bio',
      description: 'Introduce yourself, your coaching approach and your experience.',
      route: '/(tabs)/personal-trainer/more/professional-bio',
    },
    {
      title: 'Qualifications',
      description: 'Showcase relevant certifications and professional qualifications.',
      route: '/(tabs)/personal-trainer/more/qualifications',
    },
    {
      title: 'Training Specialities',
      description:
        'Highlight your expertise, such as strength training, conditioning or mobility.',
      route: '/(tabs)/personal-trainer/more/specialities',
    },
    {
      title: 'Session Rates',
      description:
        'Manage your training prices when booking and payment features are available.',
      route: '/(tabs)/personal-trainer/more/session-rates',
    },
  ] as const;

  async function handleViewPublicProfile() {
    if (!user?.id || isOpeningPublicProfile) return;

    setIsOpeningPublicProfile(true);

    try {
      const trainers = await discoverPublishedTrainers();
      const ownTrainer = trainers.find(
        (trainer) => trainer.trainer_id === user.id,
      );

      if (!ownTrainer) {
        Alert.alert(
          'Profile not published',
          'Your public trainer profile is not currently available. Complete your professional profile and publish it before sharing your link.',
        );
        return;
      }

      router.push({
        pathname: '/(tabs)/trainer-profile/[id]',
        params: { id: ownTrainer.trainer_id },
      } as never);
    } catch (error) {
      console.error('[Trainer Profile] Unable to open public profile:', error);
      Alert.alert(
        'Unable to open profile',
        'We could not load your public trainer profile. Please try again.',
      );
    } finally {
      setIsOpeningPublicProfile(false);
    }
  }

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
            TRAINER WORKSPACE
          </AppText>

          <AppText variant="displayLarge" color={colors.text.primary}>
            PROFILE.
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            Your expertise. Your professional identity.
          </AppText>
        </View>

        {/* Trainer Profile Card */}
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
              PERSONAL TRAINER
            </AppText>
          </View>
        </View>

        {/* View Public Profile */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="View public trainer profile"
          accessibilityState={{
            disabled: isOpeningPublicProfile,
            busy: isOpeningPublicProfile,
          }}
          disabled={isOpeningPublicProfile}
          onPress={handleViewPublicProfile}
          style={({ pressed }) => ({
            minHeight: 58,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: spacing.lg,
            gap: spacing.sm,
            borderRadius: 14,
            backgroundColor: colors.brand.red,
            opacity: pressed || isOpeningPublicProfile ? 0.75 : 1,
          })}
        >
          {isOpeningPublicProfile ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <AppText variant="buttonLarge" color="#FFFFFF">
              View Public Profile
            </AppText>
          )}
        </Pressable>

        {/* Professional Details */}
        <View style={{ gap: spacing.md }}>
          <AppText variant="h2" color={colors.text.primary}>
            PROFESSIONAL DETAILS.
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
              {/* Card Content */}
              <View style={{ flex: 1, gap: spacing.xs }}>
                <AppText variant="h3" color={colors.text.primary}>
                  {section.title}
                </AppText>

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  {section.description}
                </AppText>
              </View>

              {/* Right-aligned Arrow */}
              <ArrowRight size={20} color={colors.text.secondary} />
            </Pressable>
          ))}
        </View>

        {/* Trainer Workspace */}
        <View style={{ gap: spacing.md }}>
          <View style={{ gap: spacing.sm }}>
            <AppText variant="h2" color={colors.text.primary}>
              YOUR WORKSPACE.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              Your tools. Your programmes. Your professional workspace.
            </AppText>
          </View>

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
                Messages
              </AppText>

              <AppText variant="bodySmall" color={colors.text.secondary}>
                Chat with your clients and manage your conversations.
              </AppText>
            </View>

            <ArrowRight size={20} color={colors.text.secondary} />
          </Pressable>

          {workspaceSections.map((section) => (
            <Pressable
              key={section.route}
              accessibilityRole="button"
              accessibilityLabel={`Open ${section.title}`}
              onPress={() => router.push(section.route)}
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

        {/* Financial Management */}
        <View style={{ gap: spacing.md }}>
          <View style={{ gap: spacing.sm }}>
            <AppText variant="h2" color={colors.text.primary}>
              FINANCIAL MANAGEMENT.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              Manage your earnings and payout preferences.
            </AppText>
          </View>

          {financialSections.map((section) => (
            <Pressable
              key={section.route}
              accessibilityRole="button"
              accessibilityLabel={`Open ${section.title}`}
              onPress={() => router.push(section.route)}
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
            accessibilityLabel="Open fitness integrations"
            onPress={() => router.push('/(tabs)/shared/fitness-integrations')}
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
                Fitness Integrations
              </AppText>
              <AppText variant="bodySmall" color={colors.text.secondary}>
                Connect Apple Health and manage your synchronised fitness data.
              </AppText>
            </View>
            <ArrowRight size={20} color={colors.text.secondary} />
          </Pressable>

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
          <AppText variant="caption" color={colors.text.tertiary} align="center">
            TRAINR · TRAIN SMARTER. PERFORM BETTER.
          </AppText>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
