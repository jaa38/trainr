import { useFonts } from 'expo-font';
import {
  DarkTheme,
  DefaultTheme,
  ThemeProvider as ExpoThemeProvider,
  Stack,
  useRootNavigationState,
  useRouter,
  useSegments,
  useGlobalSearchParams,
  type Href,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useRef } from 'react';
import { useColorScheme } from 'react-native';

import { GestureHandlerRootView } from 'react-native-gesture-handler';

import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from '@expo-google-fonts/inter';

import {
  BarlowCondensed_700Bold,
  BarlowCondensed_800ExtraBold,
  BarlowCondensed_900Black,
} from '@expo-google-fonts/barlow-condensed';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { AuthProvider, useAuth } from '@/providers/AuthProvider';
import {
  NotificationProvider,
  useNotifications,
} from '@/providers/notifications/NotificationProvider';
import { markNotificationAsReadByOutboxId } from '@/services/notifications/notification-history';
import { resolveNotificationRoute } from '@/services/notifications/notification-navigation';
import { TrainrThemeProvider } from '@/theme';
import {
  getSafeTrainerProfileReturnPath,
  getSafeTrainerReferralToken,
} from '@/services/trainer-profile-sharing';

import { QueryProvider } from '@/providers/QueryProvider';

import { configureNotificationPresentation } from '@/services/notifications/notification-presentation';

configureNotificationPresentation();

SplashScreen.preventAutoHideAsync();

function AuthenticatedNavigation() {
  const { session, isLoading, profile, isProfileLoading, profileError } = useAuth();

  const router = useRouter();
  const segments = useSegments();
  const globalParams = useGlobalSearchParams<{
    id?: string;
    ref?: string | string[];
    returnTo?: string | string[];
  }>();
  const navigationState = useRootNavigationState();
  const { lastNotificationResponse, clearLastNotificationResponse } = useNotifications();
  const handledNotificationRef = useRef<string | null>(null);

  useEffect(() => {
    console.log('[Navigation] Auth state:', {
      sessionPresent: Boolean(session),
      isLoading,
      isProfileLoading,
      profileFound: Boolean(profile),
      accountTypeSelected: profile?.account_type_selected ?? null,
      onboardingCompleted: profile?.onboarding_completed ?? null,
      profileRole: profile?.role ?? null,
      profileError,
    });
  }, [session, isLoading, isProfileLoading, profile, profileError]);

  useEffect(() => {
    if (isLoading || !navigationState?.key) {
      return;
    }

    const firstSegment = segments[0];
    const secondSegment = segments[1];

    const isAuthCallback = firstSegment === 'auth' && secondSegment === 'callback';

    const isPasswordReset =
      firstSegment === '(auth)' && secondSegment === 'reset-password';

    if (isAuthCallback || isPasswordReset) {
      return;
    }

    const isAuthScreen = firstSegment === '(auth)';
    const isWelcomeScreen = firstSegment === undefined;
    const isTabsScreen = firstSegment === '(tabs)';
    const isOnboardingScreen = firstSegment === '(onboarding)';

    const isDevelopmentRoleSelection =
      __DEV__ && isTabsScreen && secondSegment === undefined;

    if (!session) {
      if (isTabsScreen || isOnboardingScreen) {
        const returnTo =
          firstSegment === '(tabs)' &&
          secondSegment === 'trainer-profile' &&
          globalParams.id
            ? getSafeTrainerProfileReturnPath(
                `/(tabs)/trainer-profile/${globalParams.id}`,
              )
            : null;

        if (returnTo) {
          const referralToken = getSafeTrainerReferralToken(globalParams.ref);

          router.replace({
            pathname: '/(auth)/sign-in',
            params: {
              returnTo,
              ...(referralToken ? { ref: referralToken } : {}),
            },
          });
        } else {
          router.replace('/(auth)/sign-in');
        }
      }
      return;
    }

    if (isProfileLoading || (!profile && !profileError)) {
      return;
    }

    if (profileError) {
      console.error('[Navigation] Profile could not be loaded:', profileError);
      return;
    }

    if (!profile) {
      console.error('[Navigation] No profile found after loading completed.');
      return;
    }

    if (!profile.account_type_selected) {
      if (!isTabsScreen || secondSegment !== undefined) {
        router.replace('/(tabs)');
      }
      return;
    }

    const homeRoute =
      profile.role === 'trainer' ? '/(tabs)/personal-trainer' : '/(tabs)/gym-goer';

    const onboardingRoute =
      profile.role === 'trainer'
        ? '/(onboarding)/personal-trainer'
        : '/(onboarding)/gym-goer';

    if (isDevelopmentRoleSelection) {
      return;
    }

    if (!profile.onboarding_completed) {
      const trainerOnboardingRoutes = [
        'personal-trainer',
        'personal-trainer-details',
        'personal-trainer-expertise',
        'personal-trainer-pricing',
        'personal-trainer-availability',
        'personal-trainer-review',
      ];

      const gymGoerOnboardingRoutes = [
        'gym-goer',
        'gym-goer-details',
        'gym-goer-goals',
        'gym-goer-preferences',
      ];

      const isAllowedOnboardingRoute =
        isOnboardingScreen &&
        (profile.role === 'trainer'
          ? trainerOnboardingRoutes.includes(secondSegment ?? '')
          : gymGoerOnboardingRoutes.includes(secondSegment ?? ''));

      if (!isAllowedOnboardingRoute) {
        router.replace(onboardingRoute);
      }

      return;
    }

    if (isWelcomeScreen || isAuthScreen || isOnboardingScreen || !isTabsScreen) {
      const safeReturnTo = isAuthScreen
        ? getSafeTrainerProfileReturnPath(globalParams.returnTo)
        : null;
      const referralToken = isAuthScreen
        ? getSafeTrainerReferralToken(globalParams.ref)
        : null;

      const destination = safeReturnTo
        ? referralToken
          ? `${safeReturnTo}?ref=${encodeURIComponent(referralToken)}`
          : safeReturnTo
        : homeRoute;

      router.replace(destination as Href);
      return;
    }

    if (secondSegment === undefined) {
      router.replace(homeRoute);
    }
  }, [
    isLoading,
    isProfileLoading,
    navigationState?.key,
    profile,
    profileError,
    router,
    segments,
    globalParams.returnTo,
    globalParams.ref,
    session,
  ]);

  /**
   * Handle notification taps after authentication, profile setup,
   * and root navigation are ready.
   */
  useEffect(() => {
    if (!lastNotificationResponse) {
      return;
    }

    if (
      isLoading ||
      !navigationState?.key ||
      !session ||
      isProfileLoading ||
      profileError ||
      !profile ||
      !profile.account_type_selected ||
      !profile.onboarding_completed
    ) {
      return;
    }

    const notification = lastNotificationResponse.notification;
    const data = notification.request.content.data as Record<string, unknown>;
    const notificationId =
      typeof data.notificationId === 'string' ? data.notificationId : null;
    const responseKey = notificationId ?? notification.request.identifier;

    if (handledNotificationRef.current === responseKey) {
      clearLastNotificationResponse();
      return;
    }

    handledNotificationRef.current = responseKey;

    const route = resolveNotificationRoute({
      eventType: typeof data.eventType === 'string' ? data.eventType : '',
      entityType: typeof data.entityType === 'string' ? data.entityType : '',
      entityId: typeof data.entityId === 'string' ? data.entityId : '',
      role: profile.role === 'trainer' ? 'trainer' : 'gym_goer',
    });

    router.push(route as Href);

    if (notificationId) {
      void markNotificationAsReadByOutboxId(notificationId).catch((error) => {
        console.warn(
          '[Navigation] Could not mark the opened push notification as read:',
          error,
        );
      });
    }

    clearLastNotificationResponse();
  }, [
    clearLastNotificationResponse,
    isLoading,
    isProfileLoading,
    lastNotificationResponse,
    navigationState?.key,
    profile,
    profileError,
    router,
    session,
  ]);

  if (isLoading || !navigationState?.key || (Boolean(session) && isProfileLoading)) {
    return null;
  }

  return (
    <>
      <AnimatedSplashOverlay />

      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="(onboarding)" />
        <Stack.Screen name="auth/callback" />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const colorScheme = useColorScheme();

  const [fontsLoaded, fontError] = useFonts({
    'Inter-Regular': Inter_400Regular,
    'Inter-Medium': Inter_500Medium,
    'Inter-SemiBold': Inter_600SemiBold,
    'Inter-Bold': Inter_700Bold,
    'BarlowCondensed-Bold': BarlowCondensed_700Bold,
    'BarlowCondensed-ExtraBold': BarlowCondensed_800ExtraBold,
    'BarlowCondensed-Black': BarlowCondensed_900Black,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      void SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryProvider>
        <TrainrThemeProvider mode="system">
          <ExpoThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
            <AuthProvider>
              <NotificationProvider>
                <AuthenticatedNavigation />
              </NotificationProvider>
            </AuthProvider>
          </ExpoThemeProvider>
        </TrainrThemeProvider>
      </QueryProvider>
    </GestureHandlerRootView>
  );
}
