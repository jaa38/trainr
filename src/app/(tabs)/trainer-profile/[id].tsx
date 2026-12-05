import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';

import {
  ArrowLeft,
  ArrowRight,
  Award,
  BadgeCheck,
  Clock,
  Copy,
  MapPin,
  Share2,
  ShieldCheck,
  ShieldX,
  Star,
} from 'lucide-react-native';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  ScrollView,
  Share,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { useAuth } from '@/providers/AuthProvider';
import { useTrainerRelationshipMutations } from '@/hooks/chat/useTrainerRelationshipMutations';
import { useTrainerRelationships } from '@/hooks/chat/useTrainerRelationships';
import { createOrGetConversation } from '@/services/chat';
import * as Clipboard from 'expo-clipboard';
import {
  createTrainerProfileUrl,
  createTrainerReferralUrl,
  getSafeTrainerReferralToken,
} from '@/services/trainer-profile-sharing';
import { ensureTrainerReferralLink } from '@/services/trainer-referral-links';
import {
  getOrCreateReferralVisitSessionId,
  resolveTrainerReferralVisit,
} from '@/services/trainer-referral-visits';
import { Button } from '@/components/Button';
import {
  discoverPublishedTrainers,
  type PublishedTrainer,
} from '@/services/trainer-discovery';
import {
  getTrainerProfileExtras,
  getTrainerReviews,
  type TrainerProfileExtras,
  type TrainerReview,
} from '@/services/trainer-reviews';
import { useTrainrTheme } from '@/theme';

import { formatCurrency } from '../../../utils/formatCurrency';

export default function TrainerProfileScreen() {
  const { id, ref } = useLocalSearchParams<{
    id: string;
    ref?: string | string[];
  }>();
  const theme = useTrainrTheme();
  const { colors, spacing } = theme;
  const { user, profile } = useAuth();
  const { relationshipsQuery } = useTrainerRelationships();
  const { requestMutation } = useTrainerRelationshipMutations();
  const [isOpeningChat, setIsOpeningChat] = useState(false);
  const attemptedReferralVisits = useRef(new Set<string>());

  const [trainer, setTrainer] = useState<PublishedTrainer | null>(null);

  const [extras, setExtras] = useState<TrainerProfileExtras | null>(null);
  const [reviews, setReviews] = useState<TrainerReview[]>([]);
  const [extrasError, setExtrasError] = useState<string | null>(null);
  const [reviewsError, setReviewsError] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      let isActive = true;

      async function loadProfile() {
        setIsLoading(true);
        setErrorMessage(null);
        setTrainer(null);
        setExtras(null);
        setReviews([]);
        setExtrasError(null);
        setReviewsError(null);

        if (!id) {
          setErrorMessage(
            'No trainer was selected. Return to Discover and choose a trainer.',
          );
          setIsLoading(false);
          return;
        }

        try {
          const trainers = await discoverPublishedTrainers();
          const selectedTrainer = trainers.find(
            (item) => item.trainer_id === id,
          );

          if (!isActive) return;

          if (!selectedTrainer) {
            setErrorMessage('This trainer profile is unavailable.');
            setIsLoading(false);
            return;
          }

          setTrainer(selectedTrainer);
          setIsLoading(false);

          const [extrasResult, reviewsResult] = await Promise.allSettled([
            getTrainerProfileExtras(selectedTrainer.trainer_id),
            getTrainerReviews(selectedTrainer.trainer_id),
          ]);

          if (!isActive) return;

          if (extrasResult.status === 'fulfilled') {
            setExtras(extrasResult.value);
          } else {
            console.error(
              '[Trainer Profile] Unable to load profile extras:',
              extrasResult.reason,
            );
            setExtrasError(
              'Unable to load this trainer’s rating summary. Please try again.',
            );
          }

          if (reviewsResult.status === 'fulfilled') {
            setReviews(reviewsResult.value);
          } else {
            console.error(
              '[Trainer Profile] Unable to load reviews:',
              reviewsResult.reason,
            );
            setReviewsError(
              'Unable to load reviews for this trainer. Please try again.',
            );
          }
        } catch (error) {
          console.error('[Trainer Profile] Unable to load trainer:', error);

          if (isActive) {
            setErrorMessage(
              'We couldn’t load this trainer’s profile. Please try again.',
            );
            setIsLoading(false);
          }
        }
      }

      void loadProfile();

      return () => {
        isActive = false;
      };
    }, [id]),
  );

const formatRate = (item: PublishedTrainer) => {
  if (item.session_rate == null) {
    return 'Rate not set';
  }

  const amount = formatCurrency(item.session_rate, {
    currency: item.currency ?? 'NGN',
  });

  return `${amount}${
    item.session_duration_minutes
      ? ` / ${item.session_duration_minutes} min`
      : ''
  }`;
};

  const fullName = trainer
    ? [trainer.first_name, trainer.last_name].filter(Boolean).join(' ').trim()
    : '';

  const initials =
    fullName
      .split(' ')
      .filter(Boolean)
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'T';

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/gym-goer/discover');
    }
  };

  const renderSection = (
    title: string,
    content: string | null | undefined,
  ) => {
    if (!content?.trim()) return null;

    return (
      <View
        style={{
          padding: spacing.lg,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: colors.border.default,
          backgroundColor: colors.background.secondary,
          gap: spacing.sm,
        }}
      >
        <AppText variant="h3" color={colors.text.primary}>
          {title}
        </AppText>

        <AppText variant="body" color={colors.text.secondary}>
          {content}
        </AppText>
      </View>
    );
  };

  const renderPageMessage = (
    title: string,
    message: string,
    actionLabel: string,
    onAction: () => void,
  ) => (
    <View
      style={{
        flex: 1,
        justifyContent: 'center',
        padding: spacing.xl,
        gap: spacing.md,
      }}
    >
      <View
        style={{
          width: 56,
          height: 56,
          borderRadius: 28,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.brand.redLight,
        }}
      >
        <ArrowRight size={24} color={colors.brand.red} />
      </View>

      <AppText variant="h2" color={colors.text.primary}>
        {title}
      </AppText>

      <AppText variant="body" color={colors.text.secondary}>
        {message}
      </AppText>

      <Button onPress={onAction} variant="primary" fullWidth>
        {actionLabel}
      </Button>
    </View>
  );

  const renderReviews = () => (
    <View
      style={{
        padding: spacing.lg,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: colors.border.default,
        backgroundColor: colors.background.secondary,
        gap: spacing.md,
      }}
    >
      <AppText variant="h3" color={colors.text.primary}>
        Reviews
      </AppText>

      {extrasError ? (
        <View
          accessibilityRole="alert"
          style={{
            padding: spacing.md,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border.default,
            gap: spacing.xs,
          }}
        >
          <AppText variant="body" color={colors.text.secondary}>
            {extrasError}
          </AppText>
        </View>
      ) : extras ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
          }}
        >
          <Star
            size={22}
            color={colors.brand.red}
            fill={extras.review_count > 0 ? colors.brand.red : 'transparent'}
          />

          <AppText variant="h2" color={colors.text.primary}>
            {extras.average_rating.toFixed(1)}
          </AppText>

          <AppText variant="bodySmall" color={colors.text.secondary}>
            ({extras.review_count}{' '}
            {extras.review_count === 1 ? 'review' : 'reviews'})
          </AppText>
        </View>
      ) : (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
          }}
        >
          <ActivityIndicator size="small" color={colors.brand.red} />
          <AppText variant="bodySmall" color={colors.text.secondary}>
            Loading rating summary…
          </AppText>
        </View>
      )}

      {reviewsError ? (
        <View
          accessibilityRole="alert"
          style={{
            padding: spacing.md,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border.default,
            gap: spacing.xs,
          }}
        >
          <AppText variant="body" color={colors.text.secondary}>
            {reviewsError}
          </AppText>
        </View>
      ) : reviews.length === 0 ? (
        <AppText variant="body" color={colors.text.secondary}>
          {extrasError
            ? 'The review list could not be confirmed because the rating summary failed to load.'
            : 'No reviews yet. Reviews will appear here when gym-goers leave feedback for this trainer.'}
        </AppText>
      ) : (
        <View style={{ gap: spacing.md }}>
          {reviews.map((review) => (
            <View
              key={review.id}
              style={{
                paddingTop: spacing.md,
                borderTopWidth: 1,
                borderTopColor: colors.border.default,
                gap: spacing.sm,
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: spacing.sm,
                }}
              >
                <AppText variant="bodySmall" color={colors.text.secondary}>
                  TRAINR member
                </AppText>

                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <Star
                    size={14}
                    color={colors.brand.red}
                    fill={colors.brand.red}
                  />

                  <AppText variant="bodySmall" color={colors.text.primary}>
                    {review.rating}/5
                  </AppText>
                </View>
              </View>

              {review.review_text?.trim() ? (
                <AppText variant="body" color={colors.text.primary}>
                  {review.review_text}
                </AppText>
              ) : (
                <AppText variant="bodySmall" color={colors.text.secondary}>
                  Rating submitted without a written comment.
                </AppText>
              )}

              <AppText variant="caption" color={colors.text.tertiary}>
                {new Date(review.created_at).toLocaleDateString()}
              </AppText>
            </View>
          ))}
        </View>
      )}
    </View>
  );

  const bookSession = () => {
    if (!trainer) return;

    router.push({
      pathname: '/(tabs)/booking/[trainerId]',
      params: { trainerId: trainer.trainer_id },
    });
  };

  const isOwnTrainerProfile = Boolean(
    user?.id &&
      profile?.role === 'trainer' &&
      trainer?.trainer_id === user.id,
  );

  const getTrainerProfileShareUrl = async (): Promise<string> => {
    if (!trainer) {
      throw new Error('Trainer profile is not available.');
    }

    // Only the authenticated trainer sharing their own profile receives a
    // referral URL. Visitors continue to share the ordinary profile URL.
    if (isOwnTrainerProfile) {
      const referralLink = await ensureTrainerReferralLink(trainer.trainer_id);
      return createTrainerReferralUrl(
        trainer.trainer_id,
        referralLink.token,
      );
    }

    return createTrainerProfileUrl(trainer.trainer_id);
  };

  const shareTrainerProfile = async () => {
    if (!trainer) return;

    try {
      const profileUrl = await getTrainerProfileShareUrl();

      await Share.share({
        title: `${fullName} on TRAINR`,
        message: `Check out ${fullName}'s trainer profile on TRAINR: ${profileUrl}`,
        url: profileUrl,
      });
    } catch (error) {
      if (__DEV__) {
        console.error('[TRAINR] Share profile failed:', error);
      }

      Alert.alert(
        'Unable to prepare profile link',
        isOwnTrainerProfile
          ? 'TRAINR could not confirm your referral link. Please check your connection and try sharing again.'
          : 'Something went wrong while sharing this trainer profile. Please try again.',
      );
    }
  };

  const copyTrainerProfileLink = async () => {
    if (!trainer) return;

    try {
      const profileUrl = await getTrainerProfileShareUrl();
      const copied = await Clipboard.setStringAsync(profileUrl);

      if (!copied) {
        throw new Error('Clipboard operation failed.');
      }

      Alert.alert(
        'Link copied',
        'The trainer profile link has been copied to your clipboard.',
      );
    } catch (error) {
      if (__DEV__) {
        console.error('[TRAINR] Copy profile link failed:', error);
      }

      Alert.alert(
        isOwnTrainerProfile
          ? 'Unable to prepare referral link'
          : 'Unable to copy link',
        isOwnTrainerProfile
          ? 'TRAINR could not confirm your referral link. Please check your connection and try again.'
          : 'We could not copy this trainer profile link. Please try again.',
      );
    }
  };

  const isGymGoer = Boolean(user?.id && profile?.role === 'gym_goer');

  useEffect(() => {
    const gymGoerId = user?.id;
    const trainerId = trainer?.trainer_id;
    const referralToken = getSafeTrainerReferralToken(ref);

    if (
      !referralToken ||
      !gymGoerId ||
      !isGymGoer ||
      !trainerId ||
      trainerId === gymGoerId
    ) {
      return;
    }

    // Capture validated values before entering the async callback.
    const attemptKey = `${gymGoerId}:${trainerId}:${referralToken}`;

    if (attemptedReferralVisits.current.has(attemptKey)) {
      return;
    }

    attemptedReferralVisits.current.add(attemptKey);

    async function captureReferralVisit() {
      try {
        const visitSessionId =
          await getOrCreateReferralVisitSessionId(gymGoerId as string);

        const resolvedTrainerId = await resolveTrainerReferralVisit(
          referralToken as string,
          visitSessionId,
          trainerId as string,
        );

        if (resolvedTrainerId === trainerId) {
          console.info('[Trainer Referral] Visit recorded successfully.');
        }
      } catch (error) {
        attemptedReferralVisits.current.delete(attemptKey);

        console.error(
          '[Trainer Referral] Unable to record referral visit:',
          error,
        );
      }
    }

    void captureReferralVisit();
  }, [ref, user?.id, isGymGoer, trainer?.trainer_id]);

  const trainerRelationship = relationshipsQuery.data?.find(
    (relationship) =>
      relationship.gym_goer_id === user?.id &&
      relationship.trainer_id === trainer?.trainer_id,
  );

  const requestCoachingRelationship = () => {
    if (!trainer || !isGymGoer) {
      Alert.alert(
        'Gym-goer account required',
        'Sign in with a gym-goer account to request a coaching relationship.',
      );
      return;
    }

    Alert.alert(
      'Request coaching relationship',
      'You must have completed a session with this trainer before requesting an ongoing coaching relationship.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Send request',
          onPress: () => {
            requestMutation.mutate(trainer.trainer_id, {
              onSuccess: () => {
                Alert.alert(
                  'Request sent',
                  'Your coaching relationship request has been sent to the trainer.',
                );
              },
              onError: (error) => {
                Alert.alert(
                  'Request unsuccessful',
                  error instanceof Error
                    ? error.message
                    : 'Unable to send your request. Please try again.',
                );
              },
            });
          },
        },
      ],
    );
  };

  const openTrainerChat = async () => {
    if (!trainer || !user?.id || isOpeningChat) return;

    setIsOpeningChat(true);

    try {
      const conversationId = await createOrGetConversation(trainer.trainer_id);
      router.push(`/(tabs)/chat/${conversationId}` as never);
    } catch (error) {
      Alert.alert(
        'Unable to open chat',
        error instanceof Error
          ? error.message
          : 'Please try again in a moment.',
      );
    } finally {
      setIsOpeningChat(false);
    }
  };

  return (
    <SafeAreaView
      edges={['top']}
      style={{
        flex: 1,
        backgroundColor: colors.background.primary,
      }}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
          gap: spacing.md,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={goBack}
          hitSlop={8}
          style={{
            width: 42,
            height: 42,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border.default,
          }}
        >
          <ArrowLeft size={20} color={colors.text.primary} />
        </Pressable>

        <AppText variant="h2" color={colors.text.primary}>
          Trainer Profile
        </AppText>
      </View>

      {/* Content */}
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.lg,
          paddingBottom: spacing.xxxl,
          gap: spacing.lg,
        }}
        showsVerticalScrollIndicator={false}
      >

        {isLoading ? (
          <View
            style={{
              minHeight: 320,
              alignItems: 'center',
              justifyContent: 'center',
              gap: spacing.md,
            }}
          >
            <ActivityIndicator size="large" color={colors.brand.red} />

            <AppText variant="body" color={colors.text.secondary}>
              Loading trainer profile…
            </AppText>
          </View>
        ) : errorMessage || !trainer ? (
          renderPageMessage(
            'Profile unavailable',
            errorMessage ?? 'This trainer profile could not be found.',
            'Return to Discover',
            goBack,
          )
        ) : (
          <>
            {/* Profile hero */}
            <View
              style={{
                padding: spacing.xl,
                borderRadius: 24,
                borderWidth: 1,
                borderColor: colors.border.default,
                backgroundColor: colors.background.secondary,
                alignItems: 'center',
                gap: spacing.md,
              }}
            >
              <AppText
                variant="caption"
                color={colors.brand.red}
                style={{ letterSpacing: 1.5 }}
              >
                TRAINR COACH
              </AppText>

              {trainer.avatar_url ? (
                <Image
                  source={{ uri: trainer.avatar_url }}
                  accessibilityLabel={`Profile photo of ${fullName || 'TRAINR Coach'}`}
                  resizeMode="cover"
                  style={{
                    width: 124,
                    height: 124,
                    borderRadius: 62,
                    backgroundColor: colors.background.primary,
                    borderWidth: 2,
                    borderColor: colors.border.default,
                  }}
                />
              ) : (
                <View
                  accessibilityLabel="Trainer profile initials"
                  style={{
                    width: 124,
                    height: 124,
                    borderRadius: 62,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: colors.background.primary,
                    borderWidth: 2,
                    borderColor: colors.border.default,
                  }}
                >
                  <AppText variant="displayLarge" color={colors.brand.red}>
                    {initials}
                  </AppText>
                </View>
              )}

              <View
                style={{
                  width: '100%',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: spacing.xs,
                  paddingHorizontal: spacing.sm,
                }}
              >
                <AppText
                  variant="displayLarge"
                  color={colors.text.primary}
                  align="center"
                  style={{
                    width: '100%',
                    textAlign: 'center',
                  }}
                >
                  {fullName || 'TRAINR Coach'}
                </AppText>

                {extras?.verification_status ? (
                  <View
                    accessibilityRole="text"
                    accessibilityLabel={`Trainer verification status: ${extras.verification_status}`}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.xs,
                    }}
                  >
                    {extras.verification_status === 'verified' ? (
                      <>
                        <BadgeCheck size={17} color={colors.brand.red} />
                        <AppText variant="bodySmall" color={colors.brand.red}>
                          Verified trainer
                        </AppText>
                      </>
                    ) : extras.verification_status === 'pending' ? (
                      <>
                        <Clock size={17} color={colors.text.secondary} />
                        <AppText variant="bodySmall" color={colors.text.secondary}>
                          Verification pending
                        </AppText>
                      </>
                    ) : extras.verification_status === 'rejected' ? (
                      <>
                        <ShieldX size={17} color={colors.text.secondary} />
                        <AppText variant="bodySmall" color={colors.text.secondary}>
                          Verification unsuccessful
                        </AppText>
                      </>
                    ) : (
                      <>
                        <ShieldCheck size={17} color={colors.text.secondary} />
                        <AppText variant="bodySmall" color={colors.text.secondary}>
                          Not verified
                        </AppText>
                      </>
                    )}
                  </View>
                ) : null}

                <AppText variant="bodySmall" color={colors.text.secondary} align="center">
                  Personal trainer
                </AppText>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexWrap: 'wrap',
                  gap: spacing.md,
                }}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.xs,
                  }}
                >
                  <Star
                    size={16}
                    color={colors.brand.red}
                    fill={
                      (extras?.review_count ?? 0) > 0
                        ? colors.brand.red
                        : 'transparent'
                    }
                  />

                  <AppText variant="bodySmall" color={colors.text.secondary}>
                    {extrasError
                      ? 'Rating unavailable'
                      : extras
                        ? `${extras.average_rating.toFixed(1)} (${extras.review_count} ${
                            extras.review_count === 1 ? 'review' : 'reviews'
                          })`
                        : 'Loading rating…'}
                  </AppText>
                </View>

                {trainer.location ? (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.xs,
                    }}
                  >
                    <MapPin size={16} color={colors.text.secondary} />

                    <AppText variant="bodySmall" color={colors.text.secondary}>
                      {trainer.location}
                    </AppText>
                  </View>
                ) : null}
              </View>

              {trainer.years_experience != null ? (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.xs,
                  }}
                >
                  <Clock size={16} color={colors.text.secondary} />

                  <AppText variant="bodySmall" color={colors.text.secondary}>
                    {trainer.years_experience}{' '}
                    {trainer.years_experience === 1 ? 'year' : 'years'} of experience
                  </AppText>
                </View>
              ) : null}

              {/* Session rate */}
              <View
                style={{
                  width: '100%',
                  marginTop: spacing.sm,
                  padding: spacing.lg,
                  borderRadius: 16,
                  backgroundColor: colors.background.primary,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                  gap: spacing.xs,
                  alignItems: 'center',
                }}
              >
                <AppText variant="caption" color={colors.text.secondary}>
                  SESSION RATE
                </AppText>

                <AppText variant="h2" color={colors.brand.red} align="center">
                  {formatRate(trainer)}
                </AppText>
              </View>

              {isGymGoer && (
                <Button
                  fullWidth
                  size="large"
                  variant="primary"
                  rightIcon={<ArrowRight size={18} color="#FFFFFF" />}
                  onPress={bookSession}
                >
                  Book a session
                </Button>
              )}

              <View
                style={{
                  width: '100%',
                  gap: spacing.sm,
                }}
              >
                <Button
                  fullWidth
                  size="large"
                  variant="outline"
                  leftIcon={<Share2 size={18} color={colors.text.primary} />}
                  onPress={shareTrainerProfile}
                >
                  Share profile
                </Button>

                <Button
                  fullWidth
                  size="large"
                  variant="outline"
                  leftIcon={<Copy size={18} color={colors.text.primary} />}
                  onPress={copyTrainerProfileLink}
                >
                  Copy profile link
                </Button>
              </View>

              {isGymGoer ? (
                <View
                  style={{
                    width: '100%',
                    padding: spacing.lg,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    backgroundColor: colors.background.primary,
                    gap: spacing.md,
                  }}
                >
                  <View style={{ gap: spacing.xs }}>
                    <AppText variant="h3" color={colors.text.primary}>
                      Coaching relationship
                    </AppText>
                    <AppText variant="bodySmall" color={colors.text.secondary}>
                      Build an ongoing coaching relationship with this trainer.
                    </AppText>
                  </View>

                  {relationshipsQuery.isPending ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: spacing.sm,
                      }}
                    >
                      <ActivityIndicator color={colors.brand.red} />
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        Checking relationship status…
                      </AppText>
                    </View>
                  ) : relationshipsQuery.isError ? (
                    <View style={{ gap: spacing.sm }}>
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        Unable to check your relationship status.
                      </AppText>
                      <Button
                        fullWidth
                        variant="outline"
                        onPress={() => void relationshipsQuery.refetch()}
                      >
                        Try again
                      </Button>
                    </View>
                  ) : trainerRelationship?.status === 'pending' ? (
                    <View
                      style={{
                        padding: spacing.md,
                        borderRadius: 12,
                        backgroundColor: colors.background.secondary,
                      }}
                    >
                      <AppText variant="button" color={colors.text.primary}>
                        Request pending
                      </AppText>
                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        Your request is waiting for the trainer’s response.
                      </AppText>
                    </View>
                  ) : trainerRelationship?.status === 'active' ? (
                    <Button
                      fullWidth
                      size="large"
                      variant="primary"
                      loading={isOpeningChat}
                      disabled={isOpeningChat}
                      onPress={() => void openTrainerChat()}
                    >
                      Message trainer
                    </Button>
                  ) : (
                    <View style={{ gap: spacing.sm }}>
                      <Button
                        fullWidth
                        size="large"
                        variant="outline"
                        loading={requestMutation.isPending}
                        disabled={requestMutation.isPending}
                        onPress={requestCoachingRelationship}
                      >
                        Request coaching relationship
                      </Button>
                      <AppText variant="caption" color={colors.text.tertiary}>
                        A completed session with this trainer is required before you can send a request.
                      </AppText>
                    </View>
                  )}
                </View>
              ) : null}
            </View>

            {/* Training formats */}
            {extras?.training_formats && extras.training_formats.length > 0 ? (
              <View
                style={{
                  padding: spacing.lg,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                  backgroundColor: colors.background.secondary,
                  gap: spacing.md,
                }}
              >
                <AppText variant="h3" color={colors.text.primary}>
                  Training formats
                </AppText>

                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    gap: spacing.sm,
                  }}
                >
                  {extras.training_formats.map((format) => (
                    <View
                      key={format}
                      style={{
                        paddingHorizontal: spacing.md,
                        paddingVertical: spacing.sm,
                        borderRadius: 999,
                        backgroundColor: colors.brand.redLight,
                      }}
                    >
                      <AppText variant="bodySmall" color={colors.brand.red}>
                        {format}
                      </AppText>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* About */}
            {renderSection('About the trainer', trainer.professional_bio)}

            {/* Specialties */}
            {trainer.specialities?.length ? (
              <View
                style={{
                  padding: spacing.lg,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                  backgroundColor: colors.background.secondary,
                  gap: spacing.md,
                }}
              >
                <AppText variant="h3" color={colors.text.primary}>
                  Specialties
                </AppText>

                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    gap: spacing.sm,
                  }}
                >
                  {trainer.specialities.map((specialty) => (
                    <View
                      key={specialty}
                      style={{
                        paddingHorizontal: spacing.md,
                        paddingVertical: spacing.sm,
                        borderRadius: 999,
                        backgroundColor: colors.brand.redLight,
                      }}
                    >
                      <AppText variant="bodySmall" color={colors.brand.red}>
                        {specialty}
                      </AppText>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {trainer.qualifications?.length
              ? renderSection('Qualifications', trainer.qualifications.join(' · '))
              : null}

            {/* Certifications */}
            {trainer.certifications?.length ? (
              <View
                style={{
                  padding: spacing.lg,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                  backgroundColor: colors.background.secondary,
                  gap: spacing.md,
                }}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.sm,
                  }}
                >
                  <Award size={20} color={colors.brand.red} />

                  <AppText variant="h3" color={colors.text.primary}>
                    Certifications
                  </AppText>
                </View>

                <View style={{ gap: spacing.sm }}>
                  {trainer.certifications.map((certification, index) => (
                    <View
                      key={`${certification}-${index}`}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: spacing.sm,
                      }}
                    >
                      <View
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: colors.brand.red,
                          marginTop: 7,
                        }}
                      />

                      <View style={{ flex: 1 }}>
                        <AppText variant="body" color={colors.text.primary}>
                          {certification}
                        </AppText>
                      </View>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {renderSection('Coaching approach', trainer.coaching_approach)}

            {/* Reviews */}
            {renderReviews()}

            {/* Final booking action — gym-goers only */}
            {isGymGoer && (
              <Button
                fullWidth
                size="large"
                variant="primary"
                rightIcon={<ArrowRight size={18} color="#FFFFFF" />}
                onPress={bookSession}
              >
                Book a session
              </Button>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
