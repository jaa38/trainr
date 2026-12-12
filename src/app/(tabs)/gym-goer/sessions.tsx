import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import { router, useFocusEffect } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  TextInput,
  View,
} from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { Button } from '@/components/Button';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { submitTrainerReview } from '@/services/trainer-reviews';
import { useTrainrTheme } from '@/theme';
import { formatCurrency } from '@/utils/formatCurrency';

type SessionTab = 'Upcoming' | 'History' | 'Payments';

type Booking = {
  id: string;
  trainer_id: string;
  scheduled_start: string;
  scheduled_end: string;
  session_rate: number;
  currency: string;
  status: 'pending' | 'confirmed' | 'declined' | 'cancelled' | 'completed';
  notes: string | null;
  trainer: {
    first_name: string | null;
    last_name: string | null;
  } | null;
};

type BookingPayment = {
  id: string;
  booking_id: string;
  amount: number;
  currency: string;
  provider: string;
  provider_reference: string | null;
  status: 'pending' | 'successful' | 'failed' | 'cancelled';
  initialization_status: string;
  paid_at: string | null;
  created_at: string;
};

type BookingCancellation = {
  id: string;
  booking_id: string;
  refund_eligible: boolean;
  refund_percentage: number | string;
  eligible_refund_amount: number | string;
  currency: string;
  payment_id: string | null;
};

type BookingRefund = {
  id: string;
  booking_id: string;
  payment_id: string;
  original_amount: number | string;
  refund_percentage: number | string;
  refund_amount: number | string;
  currency: string;
  refund_status:
    | 'awaiting_review'
    | 'approved'
    | 'awaiting_integration'
    | 'processing'
    | 'completed'
    | 'failed'
    | 'rejected'
    | 'reversed';
  provider_reference: string | null;
  created_at: string;
  updated_at: string;
};

type BookingRefundRequest = {
  id: string;
  booking_id: string;
  cancellation_id: string;
  payment_id: string;
  requested_amount: number | string;
  currency: string;
  request_status: 'awaiting_review' | 'approved' | 'rejected';
  payment_refund_id: string | null;
  created_at: string;
  updated_at: string;
};

type PaymentFunctionResponse = {
  paymentId?: string;
  bookingId?: string;
  reference?: string;
  authorizationUrl?: string;
  status?: 'pending' | 'successful' | 'failed' | 'cancelled';
  providerStatus?: string;
  initializationStatus?: string;
  recovery?: string;
  wasCreated?: boolean;
  error?: string;
  message?: string;
};

const HISTORY_STATUSES = ['declined', 'cancelled', 'completed'];

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function formatTime(value: string) {
  return new Date(value).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatMoney(amount: number, currency: string) {
  return formatCurrency(amount, {
    currency,
    maximumFractionDigits: 2,
  });
}

function formatStatus(status: Booking['status']) {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function formatRefundStatus(status: BookingRefund['refund_status']) {
  const labels: Record<BookingRefund['refund_status'], string> = {
    awaiting_review: 'Awaiting review',
    approved: 'Approved',
    awaiting_integration: 'Awaiting processing',
    processing: 'Processing',
    completed: 'Refund completed',
    failed: 'Refund failed',
    rejected: 'Refund rejected',
    reversed: 'Refund reversed',
  };

  return labels[status];
}

function formatRefundRequestStatus(
  status: BookingRefundRequest['request_status'],
) {
  const labels: Record<BookingRefundRequest['request_status'], string> = {
    awaiting_review: 'Awaiting review',
    approved: 'Approved',
    rejected: 'Refund rejected',
  };

  return labels[status];
}

function createIdempotencyKey(): string {
  return Crypto.randomUUID();
}

type CancellationReason =
  | 'change_of_plans'
  | 'scheduling_conflict'
  | 'trainer_unavailable'
  | 'found_another_trainer'
  | 'other';

const CANCELLATION_REASONS: {
  value: CancellationReason;
  label: string;
  description: string;
}[] = [
  {
    value: 'change_of_plans',
    label: 'Change of plans',
    description: 'My plans or availability have changed.',
  },
  {
    value: 'scheduling_conflict',
    label: 'Scheduling conflict',
    description: 'The session time no longer works for me.',
  },
  {
    value: 'trainer_unavailable',
    label: 'Trainer unavailable',
    description: 'The trainer is unavailable.',
  },
  {
    value: 'found_another_trainer',
    label: 'Found another trainer',
    description: 'I have decided to work with someone else.',
  },
  {
    value: 'other',
    label: 'Other',
    description: 'Another reason.',
  },
];

export default function SessionsScreen() {
  const { user } = useAuth();
  const { colors, spacing } = useTrainrTheme();

  const [activeTab, setActiveTab] = useState<SessionTab>('Upcoming');
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [paymentStatuses, setPaymentStatuses] = useState<Map<string, BookingPayment>>(
    new Map(),
  );
  const [payments, setPayments] = useState<BookingPayment[]>([]);
  const [refundsByBooking, setRefundsByBooking] = useState<
    Map<string, BookingRefund>
  >(new Map());
  const [refundRequestsByBooking, setRefundRequestsByBooking] = useState<
    Map<string, BookingRefundRequest>
  >(new Map());
  const [cancellationsByBooking, setCancellationsByBooking] = useState<
    Map<string, BookingCancellation>
  >(new Map());
  const [refundHistoryStatus, setRefundHistoryStatus] = useState<
    'loading' | 'available' | 'unavailable'
  >('loading');
  const [refundRequestBooking, setRefundRequestBooking] =
    useState<Booking | null>(null);
  const [refundRequestCancellation, setRefundRequestCancellation] =
    useState<BookingCancellation | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [refundRequestIdempotencyKey, setRefundRequestIdempotencyKey] =
    useState<string | null>(null);
  const [submittingRefundBookingId, setSubmittingRefundBookingId] =
    useState<string | null>(null);
  const [expandedPaymentId, setExpandedPaymentId] = useState<string | null>(null);
  const [processingPaymentBookingId, setProcessingPaymentBookingId] = useState<
    string | null
  >(null);
  const [reviewedBookingIds, setReviewedBookingIds] = useState<Set<string>>(new Set());
  const [reviewBookingId, setReviewBookingId] = useState<string | null>(null);
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewText, setReviewText] = useState('');
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSuccess, setReviewSuccess] = useState<string | null>(null);
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cancellingBookingId, setCancellingBookingId] = useState<string | null>(null);
  const [cancellationBooking, setCancellationBooking] = useState<Booking | null>(null);
  const [cancellationReason, setCancellationReason] = useState<CancellationReason | null>(
    null,
  );
  const [cancellationComments, setCancellationComments] = useState('');
  const [currentTime, setCurrentTime] = useState<number | null>(null);

  const loadBookings = useCallback(
    async (refresh = false) => {
      if (!user) {
        setBookings([]);
        setPaymentStatuses(new Map());
        setPayments([]);
        setRefundsByBooking(new Map());
        setRefundRequestsByBooking(new Map());
        setCancellationsByBooking(new Map());
        setRefundHistoryStatus('available');
        setReviewedBookingIds(new Set());
        setIsLoading(false);
        setIsRefreshing(false);
        setErrorMessage(null);
        return;
      }

      if (refresh) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      setErrorMessage(null);
      setRefundHistoryStatus('loading');

      try {
        const { data, error } = await supabase
          .from('trainer_bookings')
          .select(
            'id, trainer_id, scheduled_start, scheduled_end, session_rate, currency, status, notes',
          )
          .eq('gym_goer_id', user.id)
          .order('scheduled_start', { ascending: true });

        if (error) throw error;

        const bookingRows = data ?? [];

        const { data: trainerProfiles, error: profilesError } = await supabase.rpc(
          'get_booked_trainer_names',
        );

        if (profilesError) throw profilesError;

        type TrainerProfileName = {
          trainer_id: string;
          first_name: string | null;
          last_name: string | null;
        };

        const profilesById = new Map(
          ((trainerProfiles ?? []) as TrainerProfileName[]).map((profile) => [
            profile.trainer_id,
            {
              first_name: profile.first_name,
              last_name: profile.last_name,
            },
          ]),
        );

        const bookingsWithTrainers: Booking[] = bookingRows.map((booking) => ({
          ...booking,
          trainer: profilesById.get(booking.trainer_id) ?? null,
        })) as Booking[];

        setBookings(bookingsWithTrainers);

        const { data: paymentRows, error: paymentsError } = await supabase
          .from('booking_payments')
          .select(
            'id, booking_id, amount, currency, provider, provider_reference, status, initialization_status, paid_at, created_at',
          )
          .eq('gym_goer_id', user.id)
          .order('created_at', { ascending: false });

        if (paymentsError) {
          console.error('[Sessions] Unable to load payment history:', paymentsError);
          // Preserve the last known payment records when a refresh fails.
        } else {
          const allPayments = (paymentRows ?? []) as BookingPayment[];

          setPayments(allPayments);

          const latestPaymentsByBooking = new Map<string, BookingPayment>();

          for (const payment of allPayments) {
            if (!latestPaymentsByBooking.has(payment.booking_id)) {
              latestPaymentsByBooking.set(payment.booking_id, payment);
            }
          }

          setPaymentStatuses(latestPaymentsByBooking);
        }

        const bookingIds = bookingsWithTrainers.map((booking) => booking.id);
        let refundHistoryAvailable = true;

        if (bookingIds.length > 0) {
          const { data: refundRows, error: refundsError } = await supabase
            .from('payment_refunds')
            .select(
              'id, booking_id, payment_id, original_amount, refund_percentage, refund_amount, currency, refund_status, provider_reference, created_at, updated_at',
            )
            .in('booking_id', bookingIds)
            .order('updated_at', { ascending: false });

          if (refundsError) {
            console.error('[Sessions] Unable to load refund history:', refundsError);
            refundHistoryAvailable = false;
            // Preserve the last known refund records when a refresh fails.
          } else {
            const latestRefundsByBooking = new Map<string, BookingRefund>();

            for (const row of (refundRows ?? []) as BookingRefund[]) {
              if (!latestRefundsByBooking.has(row.booking_id)) {
                latestRefundsByBooking.set(row.booking_id, row);
              }
            }

            setRefundsByBooking(latestRefundsByBooking);
          }
        } else {
          setRefundsByBooking(new Map());
        }

        if (bookingIds.length > 0) {
          const { data: requestRows, error: requestsError } = await supabase
            .from('refund_requests')
            .select(
              'id, booking_id, cancellation_id, payment_id, requested_amount, currency, request_status, payment_refund_id, created_at, updated_at',
            )
            .in('booking_id', bookingIds)
            .order('created_at', { ascending: false });

          if (requestsError) {
            console.error(
              '[Sessions] Unable to load refund requests:',
              requestsError,
            );
            refundHistoryAvailable = false;
          } else {
            const latestRequestsByBooking =
              new Map<string, BookingRefundRequest>();

            for (const row of (requestRows ?? []) as BookingRefundRequest[]) {
              if (!latestRequestsByBooking.has(row.booking_id)) {
                latestRequestsByBooking.set(row.booking_id, row);
              }
            }

            setRefundRequestsByBooking(latestRequestsByBooking);
          }
        } else {
          setRefundRequestsByBooking(new Map());
        }

        if (bookingIds.length > 0) {
          const { data: cancellationRows, error: cancellationsError } =
            await supabase
              .from('booking_cancellations')
              .select(
                'id, booking_id, refund_eligible, refund_percentage, eligible_refund_amount, currency, payment_id',
              )
              .in('booking_id', bookingIds);

          if (cancellationsError) {
            console.error(
              '[Sessions] Unable to load cancellation records:',
              cancellationsError,
            );
            refundHistoryAvailable = false;
            // Preserve the last known cancellation records on refresh failure.
          } else {
            const cancellationMap = new Map<string, BookingCancellation>();

            for (const row of (cancellationRows ?? []) as BookingCancellation[]) {
              cancellationMap.set(row.booking_id, row);
            }

            setCancellationsByBooking(cancellationMap);
          }
        } else {
          setCancellationsByBooking(new Map());
        }

        setRefundHistoryStatus(
          refundHistoryAvailable ? 'available' : 'unavailable',
        );

        const completedBookingIds = bookingsWithTrainers
          .filter((booking) => booking.status === 'completed')
          .map((booking) => booking.id);

        if (completedBookingIds.length === 0) {
          setReviewedBookingIds(new Set());
        } else {
          const { data: reviews, error: reviewsError } = await supabase
            .from('trainer_reviews')
            .select('booking_id')
            .eq('gym_goer_id', user.id)
            .in('booking_id', completedBookingIds);

          if (reviewsError) {
            console.error('[Sessions] Unable to load review statuses:', reviewsError);
          } else {
            setReviewedBookingIds(
              new Set((reviews ?? []).map((review) => review.booking_id)),
            );
          }
        }
      } catch (error) {
        console.error('[Sessions] Unable to load bookings:', error);
        setRefundHistoryStatus('unavailable');
        setErrorMessage('We couldn’t load your bookings. Please try again.');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [user],
  );

  const openRefundRequest = (
    booking: Booking,
    cancellation: BookingCancellation,
  ) => {
    if (
      !user ||
      booking.status !== 'cancelled' ||
      !cancellation.refund_eligible ||
      !cancellation.payment_id ||
      refundsByBooking.has(booking.id) ||
      (
        refundRequestsByBooking.get(booking.id) !== undefined &&
        refundRequestsByBooking.get(booking.id)?.request_status !== 'rejected'
      ) ||
      submittingRefundBookingId !== null
    ) {
      return;
    }

    setRefundRequestBooking(booking);
    setRefundRequestCancellation(cancellation);
    setRefundReason('');
    setRefundRequestIdempotencyKey(createIdempotencyKey());
  };

  const closeRefundRequest = () => {
    if (submittingRefundBookingId !== null) return;

    setRefundRequestBooking(null);
    setRefundRequestCancellation(null);
    setRefundReason('');
    setRefundRequestIdempotencyKey(null);
  };

  const handleSubmitRefundRequest = async () => {
    const booking = refundRequestBooking;
    const cancellation = refundRequestCancellation;
    const reason = refundReason.trim();

    if (
      !user ||
      !booking ||
      !cancellation ||
      booking.status !== 'cancelled' ||
      !cancellation.refund_eligible ||
      !cancellation.payment_id ||
      !refundRequestIdempotencyKey ||
      reason.length === 0 ||
      reason.length > 500 ||
      submittingRefundBookingId !== null
    ) {
      return;
    }

    if (
      refundsByBooking.has(booking.id) ||
      (
        refundRequestsByBooking.get(booking.id) !== undefined &&
        refundRequestsByBooking.get(booking.id)?.request_status !== 'rejected'
      )
    ) {
      Alert.alert(
        'Refund already requested',
        'A refund request already exists for this booking.',
      );
      closeRefundRequest();
      return;
    }

    setSubmittingRefundBookingId(booking.id);

    try {
      const { error } = await supabase.rpc('initiate_booking_refund', {
        p_cancellation_id: cancellation.id,
        p_refund_reason: reason,
        p_idempotency_key: refundRequestIdempotencyKey,
      });

      if (error) throw error;

      setRefundRequestBooking(null);
      setRefundRequestCancellation(null);
      setRefundReason('');
      setRefundRequestIdempotencyKey(null);

      await loadBookings(true);

      Alert.alert(
        'Refund request submitted',
        'Your request has been recorded for review. This does not mean the refund has been processed or that money has been returned yet.',
      );
    } catch (error) {
      console.error('[Sessions] Unable to submit refund request:', error);

      Alert.alert(
        'Unable to submit request',
        error instanceof Error
          ? error.message
          : 'We could not submit your refund request. Please try again.',
      );
    } finally {
      setSubmittingRefundBookingId(null);
    }
  };

  const handleCancelBooking = (booking: Booking) => {
    if (
      !user ||
      booking.status === 'cancelled' ||
      cancellingBookingId !== null ||
      processingPaymentBookingId !== null
    ) {
      return;
    }

    setCancellationBooking(booking);
    setCancellationReason(null);
    setCancellationComments('');
  };

  const closeCancellationModal = () => {
    if (cancellingBookingId !== null) return;

    setCancellationBooking(null);
    setCancellationReason(null);
    setCancellationComments('');
  };

  const handleSubmitCancellation = async () => {
    if (!user || !cancellationBooking || !cancellationReason) {
      return;
    }

    const comments = cancellationComments.trim();

    if (comments.length > 1000) {
      Alert.alert(
        'Comments too long',
        'Cancellation comments cannot exceed 1,000 characters.',
      );
      return;
    }

    const booking = cancellationBooking;

    setCancellingBookingId(booking.id);

    try {
      const { error } = await supabase.rpc('cancel_trainer_booking', {
        p_booking_id: booking.id,
        p_cancellation_reason: cancellationReason,
        p_cancellation_comments: comments || null,
      });

      if (error) throw error;

      setCancellationBooking(null);
      setCancellationReason(null);
      setCancellationComments('');

      await loadBookings(true);

      Alert.alert(
        'Booking cancelled',
        'Your training session has been cancelled successfully.',
      );
    } catch (error) {
      console.error('[Sessions] Unable to cancel booking:', error);

      Alert.alert(
        'Unable to cancel booking',
        error instanceof Error
          ? error.message
          : 'We couldn’t cancel this booking. Please refresh and try again.',
      );
    } finally {
      setCancellingBookingId(null);
    }
  };

  /**
   * Opens the existing booking flow for rescheduling.
   */
  const handleRescheduleBooking = (booking: Booking) => {
    router.push({
      pathname: '/(tabs)/booking/[trainerId]',
      params: {
        trainerId: booking.trainer_id,
        bookingId: booking.id,
      },
    });
  };

  /**
   * Swipe actions displayed when the user swipes a booking card left.
   */
  const renderBookingSwipeActions = (booking: Booking) => (
    <View
      style={{
        flexDirection: 'row',
        marginBottom: spacing.xs,
        marginLeft: spacing.sm,
        borderRadius: 18,
        overflow: 'hidden',
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Reschedule booking"
        disabled={cancellingBookingId !== null || processingPaymentBookingId !== null}
        onPress={() => handleRescheduleBooking(booking)}
        style={{
          width: 100,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.background.secondary,
          borderWidth: 1,
          borderColor: colors.border.default,
          gap: spacing.sm,
        }}
      >
        <MaterialCommunityIcons
          name="calendar-edit"
          size={25}
          color={colors.text.primary}
        />

        <AppText variant="caption" color={colors.text.primary}>
          Reschedule
        </AppText>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel booking"
        disabled={cancellingBookingId !== null || processingPaymentBookingId !== null}
        onPress={() => handleCancelBooking(booking)}
        style={{
          width: 100,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.brand.red,
          gap: spacing.sm,
          opacity: cancellingBookingId === booking.id ? 0.6 : 1,
        }}
      >
        {cancellingBookingId === booking.id ? (
          <ActivityIndicator color="#FFFFFF" />
        ) : (
          <MaterialCommunityIcons name="calendar-remove" size={25} color="#FFFFFF" />
        )}

        <AppText variant="caption" color="#FFFFFF">
          Cancel
        </AppText>
      </Pressable>
    </View>
  );

  const handlePayForBooking = async (booking: Booking) => {
    if (!user || booking.status !== 'confirmed') {
      Alert.alert('Payment unavailable', 'Only confirmed bookings can be paid for.');
      return;
    }

    if (processingPaymentBookingId) return;

    setProcessingPaymentBookingId(booking.id);

    try {
      const { data: existingPayments, error: lookupError } = await supabase
        .from('booking_payments')
        .select('id, booking_id, status, initialization_status, created_at')
        .eq('booking_id', booking.id)
        .eq('gym_goer_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1);

      if (lookupError) throw lookupError;

      const existingPayment = existingPayments?.[0];

      if (existingPayment?.status === 'successful') {
        await loadBookings(true);
        Alert.alert('Already paid', 'This booking has already been paid for.');
        return;
      }

      let paymentId: string | undefined = existingPayment?.id;
      let authorizationUrl: string | undefined;

      if (existingPayment?.status === 'pending') {
        if (!paymentId) {
          Alert.alert(
            'Payment needs review',
            'We could not identify the existing payment. Please contact support.',
          );
          return;
        }

        const { data: verification, error: verificationError } =
          await supabase.functions.invoke<PaymentFunctionResponse>('verify-payment', {
            body: { paymentId },
          });

        if (verificationError) {
          Alert.alert(
            'Payment status unavailable',
            'We could not verify your existing payment. No new transaction was created.',
          );
          return;
        }

        if (verification?.status === 'successful') {
          await loadBookings(true);
          Alert.alert(
            'Payment confirmed',
            'Your payment has been verified successfully.',
          );
          return;
        }

        if (verification?.status === 'failed') {
          Alert.alert(
            'Payment failed',
            'Paystack reports that this transaction failed. Please contact support before trying again.',
          );
          return;
        }

        const canResumeCheckout = existingPayment.initialization_status === 'initialized';

        const requiresRecovery =
          existingPayment.initialization_status === 'reconciliation_required';

        if (!canResumeCheckout && !requiresRecovery) {
          Alert.alert(
            'Payment needs review',
            'This payment is not in a state that can safely be recovered. Please contact support.',
          );
          return;
        }

        const { data: recovery, error: recoveryError } =
          await supabase.functions.invoke<PaymentFunctionResponse>('recover-payment', {
            body: { paymentId },
          });

        if (recoveryError) {
          Alert.alert(
            'Checkout unavailable',
            'We could not recover your existing checkout. Please try again later.',
          );
          return;
        }

        if (recovery?.status === 'successful') {
          await loadBookings(true);
          Alert.alert(
            'Payment confirmed',
            'Your payment has been verified successfully.',
          );
          return;
        }

        if (
          recovery?.recovery === 'reconciliation_required' ||
          !recovery?.authorizationUrl
        ) {
          Alert.alert(
            'Payment needs review',
            recovery?.message ??
              'We could not safely recover this checkout. No new transaction was created.',
          );
          return;
        }

        authorizationUrl = recovery.authorizationUrl;
      } else if (!existingPayment) {
        const { data: initialization, error: initializationError } =
          await supabase.functions.invoke<PaymentFunctionResponse>('initiate-payment', {
            body: {
              bookingId: booking.id,
              idempotencyKey: createIdempotencyKey(),
            },
          });

        if (initializationError) {
          Alert.alert(
            'Payment initialization unavailable',
            'Check your payment status before trying again. No automatic retry was made.',
          );
          return;
        }

        if (initialization?.status === 'successful') {
          await loadBookings(true);
          Alert.alert('Already paid', 'This booking has already been paid for.');
          return;
        }

        if (initialization?.error) {
          Alert.alert('Unable to start checkout', initialization.error);
          return;
        }

        paymentId = initialization?.paymentId;
        authorizationUrl = initialization?.authorizationUrl;
      } else {
        Alert.alert(
          'Payment needs review',
          'This payment is not in a state that can safely be retried. No new transaction was created.',
        );
        return;
      }

      if (!paymentId || !authorizationUrl?.startsWith('https://')) {
        Alert.alert(
          'Checkout unavailable',
          'TRAINR could not safely obtain a valid checkout URL.',
        );
        return;
      }

      await WebBrowser.openBrowserAsync(authorizationUrl);

      // Returning from checkout is not proof of payment; verify with Paystack.
      const { data: finalVerification, error: finalVerificationError } =
        await supabase.functions.invoke<PaymentFunctionResponse>('verify-payment', {
          body: { paymentId },
        });

      await loadBookings(true);

      if (finalVerificationError) {
        Alert.alert(
          'Payment status pending',
          'We could not confirm your payment yet. Refresh Sessions later to check again.',
        );
      } else if (finalVerification?.status === 'successful') {
        Alert.alert('Payment successful', 'Your payment has been verified.');
      } else if (finalVerification?.status === 'failed') {
        Alert.alert('Payment failed', 'Paystack reports that this transaction failed.');
      } else {
        Alert.alert(
          'Payment not confirmed',
          'Your payment is still pending. Refresh Sessions to check its status.',
        );
      }
    } catch (error) {
      console.error('[Sessions] Payment action failed:', error);

      Alert.alert(
        'Unable to process payment',
        error instanceof Error ? error.message : 'Please try again later.',
      );
    } finally {
      setProcessingPaymentBookingId(null);
    }
  };

  const handleRetryPayment = async (booking: Booking, payment: BookingPayment) => {
    if (
      !user ||
      booking.status !== 'confirmed' ||
      payment.status !== 'failed' ||
      !payment.id ||
      currentTime === null ||
      new Date(booking.scheduled_start).getTime() <= currentTime
    ) {
      Alert.alert('Payment retry unavailable', 'This payment is not eligible for retry.');
      return;
    }

    if (processingPaymentBookingId) return;

    setProcessingPaymentBookingId(booking.id);

    // Reuse this key for both retry-payment and initiate-payment.
    const idempotencyKey = createIdempotencyKey();

    try {
      const { data: retry, error: retryError } =
        await supabase.functions.invoke<PaymentFunctionResponse>('retry-payment', {
          body: {
            paymentId: payment.id,
            idempotencyKey,
          },
        });

      if (retryError) {
        console.error('[Sessions] Payment retry request failed:', retryError);

        Alert.alert(
          'Unable to retry payment',
          'TRAINR could not verify the failed transaction. No replacement checkout was started. Refresh Sessions and try again.',
        );
        return;
      }

      if (retry?.error) {
        Alert.alert('Payment retry unavailable', retry.error);
        return;
      }

      if (!retry?.paymentId || retry.bookingId !== booking.id) {
        Alert.alert(
          'Payment needs review',
          'TRAINR could not validate the replacement payment. Please contact support.',
        );
        return;
      }

      if (retry.status === 'successful') {
        await loadBookings(true);
        Alert.alert('Already paid', 'This booking has already been paid for.');
        return;
      }

      if (retry.status !== 'pending') {
        await loadBookings(true);
        Alert.alert(
          'Payment needs review',
          retry.message ?? 'The replacement payment is not ready for checkout.',
        );
        return;
      }

      const { data: initialization, error: initializationError } =
        await supabase.functions.invoke<PaymentFunctionResponse>('initiate-payment', {
          body: {
            bookingId: booking.id,
            idempotencyKey,
          },
        });

      if (initializationError) {
        console.error(
          '[Sessions] Replacement checkout initialization failed:',
          initializationError,
        );

        await loadBookings(true);

        Alert.alert(
          'Checkout unavailable',
          'The replacement payment was created, but checkout could not be initialized. Refresh Sessions before trying again.',
        );
        return;
      }

      if (initialization?.error) {
        await loadBookings(true);
        Alert.alert('Checkout unavailable', initialization.error);
        return;
      }

      if (initialization?.status === 'successful') {
        await loadBookings(true);
        Alert.alert('Payment successful', 'This booking has already been paid for.');
        return;
      }

      if (
        initialization?.paymentId !== retry.paymentId ||
        !initialization.authorizationUrl?.startsWith('https://')
      ) {
        await loadBookings(true);

        Alert.alert(
          'Checkout needs review',
          'TRAINR could not validate the replacement checkout. No further payment attempt was created.',
        );
        return;
      }

      await WebBrowser.openBrowserAsync(initialization.authorizationUrl);

      const { data: verification, error: verificationError } =
        await supabase.functions.invoke<PaymentFunctionResponse>('verify-payment', {
          body: { paymentId: retry.paymentId },
        });

      await loadBookings(true);

      if (verificationError) {
        Alert.alert(
          'Payment status pending',
          'We could not confirm your payment yet. Refresh Sessions to check again.',
        );
      } else if (verification?.status === 'successful') {
        Alert.alert('Payment successful', 'Your payment has been verified.');
      } else if (verification?.status === 'failed') {
        Alert.alert(
          'Payment failed',
          'Paystack reports that the replacement transaction failed.',
        );
      } else {
        Alert.alert(
          'Payment not confirmed',
          'Your payment is still pending. Refresh Sessions to check its status.',
        );
      }
    } catch (error) {
      console.error('[Sessions] Payment retry failed:', error);

      await loadBookings(true);

      Alert.alert(
        'Unable to retry payment',
        error instanceof Error
          ? error.message
          : 'Please refresh Sessions and check your payment status.',
      );
    } finally {
      setProcessingPaymentBookingId(null);
    }
  };

  useFocusEffect(
    useCallback(() => {
      setCurrentTime(Date.now());
      void loadBookings();
    }, [loadBookings]),
  );

  const openReviewForm = (bookingId: string) => {
    setReviewBookingId(bookingId);
    setReviewRating(0);
    setReviewText('');
    setReviewError(null);
    setReviewSuccess(null);
  };

  const closeReviewForm = () => {
    if (isSubmittingReview) return;

    setReviewBookingId(null);
    setReviewRating(0);
    setReviewText('');
    setReviewError(null);
    setReviewSuccess(null);
  };

  const handleSubmitReview = async (booking: Booking) => {
    if (!user) {
      setReviewError('Please sign in to submit a review.');
      return;
    }

    if (booking.status !== 'completed') {
      setReviewError('You can only review a completed session.');
      return;
    }

    if (reviewRating < 1 || reviewRating > 5) {
      setReviewError('Please select a rating from 1 to 5 stars.');
      return;
    }

    if (reviewedBookingIds.has(booking.id)) {
      setReviewError('You have already reviewed this session.');
      return;
    }

    setIsSubmittingReview(true);
    setReviewError(null);
    setReviewSuccess(null);

    try {
      await submitTrainerReview({
        bookingId: booking.id,
        trainerId: booking.trainer_id,
        rating: reviewRating,
        reviewText: reviewText.trim(),
      });

      setReviewedBookingIds((previous) => {
        const updated = new Set(previous);
        updated.add(booking.id);
        return updated;
      });

      setReviewSuccess('Your review has been submitted successfully.');
      setReviewBookingId(null);
      setReviewRating(0);
      setReviewText('');

      await loadBookings(true);
    } catch (error) {
      console.error('[Sessions] Unable to submit review:', error);

      setReviewError(
        error instanceof Error
          ? error.message
          : 'We couldn’t submit your review. Please try again.',
      );
    } finally {
      setIsSubmittingReview(false);
    }
  };

  const visibleBookings = bookings.filter((booking) => {
    if (activeTab === 'History') {
      return HISTORY_STATUSES.includes(booking.status);
    }

    return !HISTORY_STATUSES.includes(booking.status);
  });

  const handleShareReceipt = async (payment: BookingPayment) => {
    if (payment.status !== 'successful' || !payment.paid_at) {
      Alert.alert(
        'Receipt unavailable',
        'A receipt is only available for verified successful payments.',
      );
      return;
    }

    const booking = bookings.find((item) => item.id === payment.booking_id);

    const trainerName = [booking?.trainer?.first_name, booking?.trainer?.last_name]
      .filter(Boolean)
      .join(' ')
      .trim();

    const receipt = [
      'TRAINR — PAYMENT RECEIPT',
      '',
      `Amount: ${formatMoney(payment.amount, payment.currency)}`,
      `Status: ${payment.status.toUpperCase()}`,
      `Payment date: ${formatDate(payment.paid_at)}`,
      `Provider: ${payment.provider.toUpperCase()}`,
      `Transaction reference: ${payment.provider_reference ?? 'Unavailable'}`,
      `Booking reference: ${payment.booking_id}`,
      trainerName ? `Trainer: ${trainerName}` : null,
      '',
      'Thank you for choosing TRAINR.',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await Share.share({
        title: 'TRAINR Payment Receipt',
        message: receipt,
      });
    } catch (error) {
      console.error('[Sessions] Unable to share receipt:', error);
      Alert.alert('Unable to share receipt', 'Please try again.');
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
      <View style={{ flex: 1 }}>
        {/* Fixed page header and session tabs */}
        <View
          style={{
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.lg,
            gap: spacing.lg,
          }}
        >
          {/* Page Header */}
          <View style={{ gap: spacing.sm }}>
            <AppText variant="caption" color={colors.brand.red}>
              YOUR BOOKINGS
            </AppText>

            <AppText variant="displayLarge" color={colors.text.primary}>
              SESSIONS.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              Your training appointments, all in one place.
            </AppText>
          </View>

          {/* Session Tabs */}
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
            {(['Upcoming', 'History', 'Payments'] as const).map((tab) => {
              const selected = activeTab === tab;

              return (
                <Pressable
                  key={tab}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${tab} tab`}
                  onPress={() => setActiveTab(tab)}
                  style={{
                    flex: 1,
                    minHeight: 48,
                    alignItems: 'center',
                    justifyContent: 'center',
                    paddingVertical: spacing.md,
                    borderRadius: 999,
                    backgroundColor: selected
                      ? colors.surface.default
                      : 'transparent',
                  }}
                >
                  <AppText
                    variant="label"
                    weight="600"
                    color={selected ? colors.brand.red : colors.text.secondary}
                  >
                    {tab}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

        </View>

        {/* Refreshable content starts at the bookings section */}
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: spacing.lg,
            paddingBottom: spacing.xxl,
            gap: spacing.lg,
          }}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => void loadBookings(true)}
              tintColor={colors.brand.red}
            />
          }
          showsVerticalScrollIndicator={false}
        >
          {reviewSuccess ? (
            <View
              style={{
                padding: spacing.md,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: colors.brand.red,
                gap: spacing.xs,
              }}
            >
              <AppText variant="body" color={colors.text.primary}>
                {reviewSuccess}
              </AppText>

              <Pressable
                accessibilityRole="button"
                onPress={() => setReviewSuccess(null)}
              >
                <AppText variant="caption" color={colors.brand.red}>
                  Dismiss
                </AppText>
              </Pressable>
            </View>
          ) : null}

          {isLoading ? (
            <View
              style={{
                padding: spacing.xxl,
                alignItems: 'center',
                gap: spacing.md,
              }}
            >
              <ActivityIndicator size="large" color={colors.brand.red} />

              <AppText variant="body" color={colors.text.secondary}>
                Loading your sessions…
              </AppText>
            </View>
          ) : errorMessage ? (
            <View
              style={{
                padding: spacing.xl,
                borderRadius: 20,
                borderWidth: 1,
                borderColor: colors.border.default,
                backgroundColor: colors.background.secondary,
                gap: spacing.md,
              }}
            >
              <AppText variant="h3" color={colors.text.primary}>
                Bookings unavailable
              </AppText>

              <AppText variant="body" color={colors.text.secondary}>
                {errorMessage}
              </AppText>

              <Button variant="primary" fullWidth onPress={() => void loadBookings()}>
                Try again
              </Button>
            </View>
          ) : activeTab === 'Payments' ? (
            <View style={{ gap: spacing.md }}>
              <View style={{ gap: spacing.xs }}>
                <AppText variant="h2" color={colors.text.primary}>
                  TRANSACTION HISTORY
                </AppText>

                <AppText variant="body" color={colors.text.secondary}>
                  View your payments, transaction references and receipts.
                </AppText>
              </View>

              {payments.length === 0 ? (
                <View
                  style={{
                    padding: spacing.xl,
                    alignItems: 'center',
                    borderRadius: 20,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    backgroundColor: colors.background.secondary,
                    gap: spacing.md,
                  }}
                >
                  <AppText variant="h3" color={colors.text.primary}>
                    NO TRANSACTIONS YET
                  </AppText>

                  <AppText variant="body" color={colors.text.secondary} align="center">
                    Your training session payments will appear here once you make a
                    booking payment.
                  </AppText>
                </View>
              ) : (
                <>
                  <AppText variant="caption" color={colors.text.secondary}>
                    {payments.length} TRANSACTION
                    {payments.length === 1 ? '' : 'S'}
                  </AppText>

                  {payments.map((payment) => {
                    const expanded = expandedPaymentId === payment.id;

                    const booking = bookings.find(
                      (item) => item.id === payment.booking_id,
                    );

                    const trainerName = [
                      booking?.trainer?.first_name,
                      booking?.trainer?.last_name,
                    ]
                      .filter(Boolean)
                      .join(' ')
                      .trim();

                    const statusColor =
                      payment.status === 'successful'
                        ? '#16A34A'
                        : payment.status === 'failed'
                          ? colors.brand.red
                          : colors.text.secondary;

                    return (
                      <View
                        key={payment.id}
                        style={{
                          padding: spacing.md,
                          borderRadius: 16,
                          borderWidth: 1,
                          borderColor: colors.border.default,
                          backgroundColor: colors.background.secondary,
                          gap: spacing.md,
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ expanded }}
                          accessibilityLabel={`Payment ${formatMoney(
                            payment.amount,
                            payment.currency,
                          )}, ${payment.status}. ${expanded ? 'Hide' : 'View'} details`}
                          onPress={() =>
                            setExpandedPaymentId(expanded ? null : payment.id)
                          }
                          style={{ gap: spacing.md }}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'flex-start',
                              justifyContent: 'space-between',
                              gap: spacing.sm,
                            }}
                          >
                            <View style={{ flex: 1, gap: spacing.xs }}>
                              <AppText variant="caption" color={colors.text.secondary}>
                                PAYMENT AMOUNT
                              </AppText>

                              <AppText variant="h2" color={colors.text.primary}>
                                {formatMoney(payment.amount, payment.currency)}
                              </AppText>
                            </View>

                            <View
                              style={{
                                paddingHorizontal: spacing.sm,
                                paddingVertical: spacing.xs,
                                borderRadius: 20,
                                backgroundColor: colors.background.primary,
                              }}
                            >
                              <AppText variant="caption" color={statusColor} weight="600">
                                {payment.status.toUpperCase()}
                              </AppText>
                            </View>
                          </View>

                          <View style={{ gap: spacing.xs }}>
                            <AppText variant="body" color={colors.text.secondary}>
                              {formatDate(payment.paid_at ?? payment.created_at)}
                            </AppText>

                            <AppText variant="caption" color={colors.text.secondary}>
                              Reference: {payment.provider_reference ?? 'Pending'}
                            </AppText>
                          </View>

                          <AppText variant="caption" color={colors.brand.red}>
                            {expanded ? 'HIDE DETAILS −' : 'VIEW DETAILS +'}
                          </AppText>
                        </Pressable>

                        {expanded ? (
                          <View
                            style={{
                              paddingTop: spacing.md,
                              borderTopWidth: 1,
                              borderTopColor: colors.border.default,
                              gap: spacing.sm,
                            }}
                          >
                            <AppText variant="h3" color={colors.text.primary}>
                              TRANSACTION DETAILS
                            </AppText>

                            <View style={{ gap: spacing.xs }}>
                              <AppText variant="caption" color={colors.text.secondary}>
                                TRANSACTION ID
                              </AppText>

                              <AppText variant="body" color={colors.text.primary}>
                                {payment.id}
                              </AppText>
                            </View>

                            <View style={{ gap: spacing.xs }}>
                              <AppText variant="caption" color={colors.text.secondary}>
                                BOOKING REFERENCE
                              </AppText>

                              <AppText variant="body" color={colors.text.primary}>
                                {payment.booking_id}
                              </AppText>
                            </View>

                            <View style={{ gap: spacing.xs }}>
                              <AppText variant="caption" color={colors.text.secondary}>
                                PAYMENT PROVIDER
                              </AppText>

                              <AppText variant="body" color={colors.text.primary}>
                                {payment.provider.toUpperCase()}
                              </AppText>
                            </View>

                            {trainerName ? (
                              <View style={{ gap: spacing.xs }}>
                                <AppText variant="caption" color={colors.text.secondary}>
                                  TRAINER
                                </AppText>

                                <AppText variant="body" color={colors.text.primary}>
                                  {trainerName}
                                </AppText>
                              </View>
                            ) : null}

                            {payment.paid_at ? (
                              <View style={{ gap: spacing.xs }}>
                                <AppText variant="caption" color={colors.text.secondary}>
                                  VERIFIED PAYMENT DATE
                                </AppText>

                                <AppText variant="body" color={colors.text.primary}>
                                  {formatDate(payment.paid_at)}
                                </AppText>
                              </View>
                            ) : null}

                            {(() => {
                              const refund = refundsByBooking.get(payment.booking_id);
                              const refundRequest = refundRequestsByBooking.get(
                                payment.booking_id,
                              );

                              if (!refund && !refundRequest) return null;

                              return (
                                <View
                                  style={{
                                    padding: spacing.md,
                                    borderRadius: 12,
                                    borderWidth: 1,
                                    borderColor: colors.border.default,
                                    backgroundColor: colors.background.secondary,
                                    gap: spacing.xs,
                                  }}
                                >
                                  <AppText
                                    variant="h3"
                                    color={colors.text.primary}
                                  >
                                    REFUND DETAILS
                                  </AppText>

                                  <AppText
                                    variant="caption"
                                    color={colors.text.secondary}
                                  >
                                    REFUND STATUS
                                  </AppText>
                                  <AppText
                                    variant="body"
                                    color={colors.text.primary}
                                  >
                                    {refund
                                        ? formatRefundStatus(refund.refund_status)
                                        : formatRefundRequestStatus(
                                            refundRequest!.request_status,
                                          )}
                                  </AppText>

                                  <AppText
                                    variant="caption"
                                    color={colors.text.secondary}
                                  >
                                    REFUND AMOUNT
                                  </AppText>
                                  <AppText
                                    variant="body"
                                    color={colors.text.primary}
                                  >
                                    {formatMoney(
                                      Number(
                                        refund?.refund_amount ??
                                          refundRequest!.requested_amount,
                                      ),
                                      refund?.currency ?? refundRequest!.currency,
                                    )}
                                  </AppText>

                                  <AppText
                                    variant="caption"
                                    color={colors.text.secondary}
                                  >
                                    REFUND REQUESTED
                                  </AppText>
                                  <AppText
                                    variant="body"
                                    color={colors.text.primary}
                                  >
                                    {formatDate(
                                      refund?.created_at ?? refundRequest!.created_at,
                                    )}
                                  </AppText>

                                  {refund?.provider_reference ? (
                                    <>
                                      <AppText
                                        variant="caption"
                                        color={colors.text.secondary}
                                      >
                                        REFUND REFERENCE
                                      </AppText>
                                      <AppText
                                        variant="body"
                                        color={colors.text.primary}
                                      >
                                        {refund.provider_reference}
                                      </AppText>
                                    </>
                                  ) : null}
                                </View>
                              );
                            })()}

                            {payment.status === 'successful' && payment.paid_at ? (
                              <Button
                                variant="primary"
                                fullWidth
                                onPress={() => void handleShareReceipt(payment)}
                              >
                                Share payment receipt
                              </Button>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </>
              )}
            </View>
          ) : visibleBookings.length === 0 ? (
            <View
              style={{
                padding: spacing.xl,
                alignItems: 'center',
                borderRadius: 20,
                borderWidth: 1,
                borderColor: colors.border.default,
                backgroundColor: colors.background.secondary,
                gap: spacing.md,
              }}
            >
              <AppText variant="h3" color={colors.text.primary}>
                {activeTab === 'Upcoming' ? 'NO UPCOMING SESSIONS' : 'NO SESSION HISTORY'}
              </AppText>

              <AppText
                variant="body"
                color={colors.text.secondary}
                style={{ textAlign: 'center', lineHeight: 24 }}
              >
                {activeTab === 'Upcoming'
                  ? 'Your pending requests and confirmed sessions will appear here.'
                  : 'Declined, cancelled and completed sessions will appear here.'}
              </AppText>
            </View>
          ) : (
            <View style={{ gap: spacing.md }}>
              <AppText variant="h2" color={colors.text.primary}>
                {activeTab === 'Upcoming' ? 'UPCOMING BOOKINGS' : 'SESSION HISTORY'} (
                {visibleBookings.length})
              </AppText>

              {visibleBookings.map((booking) => {
                const trainerName = [
                  booking.trainer?.first_name,
                  booking.trainer?.last_name,
                ]
                  .filter(Boolean)
                  .join(' ')
                  .trim();

                const isReviewed = reviewedBookingIds.has(booking.id);
                const isReviewFormOpen = reviewBookingId === booking.id;
                const payment = paymentStatuses.get(booking.id);
                const isPaid = payment?.status === 'successful';

                const canRetryPayment =
                  currentTime !== null &&
                  booking.status === 'confirmed' &&
                  new Date(booking.scheduled_start).getTime() > currentTime &&
                  payment?.status === 'failed' &&
                  Boolean(payment.id);

                const canPay =
                  currentTime !== null &&
                  booking.status === 'confirmed' &&
                  new Date(booking.scheduled_start).getTime() > currentTime &&
                  !isPaid &&
                  (!payment || payment.status === 'pending');

                const canManageBooking =
                  currentTime !== null &&
                  (booking.status === 'pending' || booking.status === 'confirmed') &&
                  new Date(booking.scheduled_start).getTime() > currentTime;

                return (
                  <Swipeable
                    key={booking.id}
                    renderRightActions={() => renderBookingSwipeActions(booking)}
                    enabled={
                      canManageBooking &&
                      cancellingBookingId === null &&
                      processingPaymentBookingId === null
                    }
                    friction={2}
                    rightThreshold={45}
                    overshootRight={false}
                    containerStyle={{ overflow: 'visible' }}
                  >
                    <View
                      style={{
                        padding: spacing.lg,
                        borderRadius: 18,
                        borderWidth: 1,
                        borderColor: colors.border.default,
                        backgroundColor: colors.background.secondary,
                        gap: spacing.md,
                      }}
                    >
                      <View style={{ gap: spacing.xs }}>
                        <AppText variant="caption" color={colors.brand.red}>
                          TRAINR COACH
                        </AppText>

                        <AppText variant="h3" color={colors.text.primary}>
                          {trainerName || 'TRAINR Coach'}
                        </AppText>

                        <AppText variant="body" color={colors.text.secondary}>
                          {formatDate(booking.scheduled_start)}
                        </AppText>

                        <AppText variant="body" color={colors.text.secondary}>
                          {formatTime(booking.scheduled_start)} –{' '}
                          {formatTime(booking.scheduled_end)}
                        </AppText>
                      </View>

                      <View
                        style={{
                          paddingTop: spacing.md,
                          borderTopWidth: 1,
                          borderTopColor: colors.border.default,
                          gap: spacing.xs,
                        }}
                      >
                        <AppText variant="h3" color={colors.brand.red}>
                          {formatMoney(Number(booking.session_rate), booking.currency)}
                        </AppText>

                        <AppText variant="caption" color={colors.text.secondary}>
                          STATUS: {formatStatus(booking.status).toUpperCase()}
                        </AppText>

                        {isPaid ? (
                          <AppText variant="caption" color={colors.text.secondary}>
                            PAYMENT: PAID
                          </AppText>
                        ) : payment?.status === 'pending' ? (
                          <AppText variant="caption" color={colors.text.secondary}>
                            PAYMENT: PENDING
                          </AppText>
                        ) : payment?.status === 'failed' ? (
                          <AppText variant="caption" color={colors.text.secondary}>
                            PAYMENT: FAILED
                          </AppText>
                        ) : null}
                      </View>

                      {booking.notes ? (
                        <AppText variant="body" color={colors.text.secondary}>
                          Notes: {booking.notes}
                        </AppText>
                      ) : null}

                      {canPay ? (
                        <Button
                          variant="primary"
                          fullWidth
                          loading={processingPaymentBookingId === booking.id}
                          disabled={
                            processingPaymentBookingId !== null ||
                            cancellingBookingId !== null
                          }
                          accessibilityLabel={`Pay ${formatMoney(
                            Number(booking.session_rate),
                            booking.currency,
                          )} for this session`}
                          onPress={() => void handlePayForBooking(booking)}
                        >
                          {payment?.status === 'pending'
                            ? 'Continue payment'
                            : 'Pay for session'}
                        </Button>
                      ) : null}

                      {canRetryPayment && payment ? (
                        <Button
                          variant="primary"
                          fullWidth
                          loading={processingPaymentBookingId === booking.id}
                          disabled={
                            processingPaymentBookingId !== null ||
                            cancellingBookingId !== null
                          }
                          accessibilityLabel={`Retry payment for ${formatMoney(
                            Number(booking.session_rate),
                            booking.currency,
                          )}`}
                          onPress={() => void handleRetryPayment(booking, payment)}
                        >
                          Retry payment
                        </Button>
                      ) : null}

                      {booking.status === 'completed' ? (
                        isReviewed ? (
                          <View
                            style={{
                              padding: spacing.md,
                              borderRadius: 12,
                              backgroundColor: colors.background.primary,
                            }}
                          >
                            <AppText variant="button" color={colors.text.secondary}>
                              ✓ REVIEW SUBMITTED
                            </AppText>
                          </View>
                        ) : (
                          <View style={{ gap: spacing.md }}>
                            {!isReviewFormOpen ? (
                              <Button
                                variant="primary"
                                fullWidth
                                onPress={() => openReviewForm(booking.id)}
                              >
                                Leave a review
                              </Button>
                            ) : (
                              <View
                                style={{
                                  padding: spacing.md,
                                  borderRadius: 14,
                                  borderWidth: 1,
                                  borderColor: colors.border.default,
                                  gap: spacing.md,
                                }}
                              >
                                <AppText variant="h3" color={colors.text.primary}>
                                  RATE YOUR SESSION
                                </AppText>

                                <AppText variant="body" color={colors.text.secondary}>
                                  How was your experience with this trainer?
                                </AppText>

                                <View
                                  accessibilityRole="radiogroup"
                                  style={{
                                    flexDirection: 'row',
                                    justifyContent: 'center',
                                    gap: spacing.sm,
                                  }}
                                >
                                  {[1, 2, 3, 4, 5].map((star) => {
                                    const selected = star <= reviewRating;

                                    return (
                                      <Pressable
                                        key={star}
                                        accessibilityRole="radio"
                                        accessibilityLabel={`${star} ${
                                          star === 1 ? 'star' : 'stars'
                                        }`}
                                        accessibilityState={{
                                          selected: reviewRating === star,
                                        }}
                                        onPress={() => setReviewRating(star)}
                                        disabled={isSubmittingReview}
                                        hitSlop={6}
                                        style={{
                                          minWidth: 40,
                                          minHeight: 44,
                                          alignItems: 'center',
                                          justifyContent: 'center',
                                        }}
                                      >
                                        <AppText
                                          variant="h2"
                                          color={
                                            selected
                                              ? colors.brand.red
                                              : colors.text.secondary
                                          }
                                        >
                                          {selected ? '★' : '☆'}
                                        </AppText>
                                      </Pressable>
                                    );
                                  })}
                                </View>

                                <AppText
                                  variant="caption"
                                  color={colors.text.secondary}
                                  style={{ textAlign: 'center' }}
                                >
                                  {reviewRating === 0
                                    ? 'Select a star rating'
                                    : `${reviewRating} out of 5 stars`}
                                </AppText>

                                <TextInput
                                  value={reviewText}
                                  onChangeText={setReviewText}
                                  placeholder="Share your experience (optional)"
                                  placeholderTextColor={colors.text.secondary}
                                  multiline
                                  maxLength={2000}
                                  editable={!isSubmittingReview}
                                  textAlignVertical="top"
                                  accessibilityLabel="Written trainer review"
                                  style={{
                                    minHeight: 110,
                                    padding: spacing.md,
                                    borderRadius: 12,
                                    borderWidth: 1,
                                    borderColor: colors.border.default,
                                    color: colors.text.primary,
                                    backgroundColor: colors.background.primary,
                                    fontSize: 15,
                                    lineHeight: 22,
                                  }}
                                />

                                <AppText
                                  variant="caption"
                                  color={colors.text.secondary}
                                  style={{ textAlign: 'right' }}
                                >
                                  {reviewText.length}/2000
                                </AppText>

                                {reviewError ? (
                                  <AppText variant="body" color={colors.brand.red}>
                                    {reviewError}
                                  </AppText>
                                ) : null}

                                <Button
                                  variant="primary"
                                  fullWidth
                                  loading={isSubmittingReview}
                                  disabled={isSubmittingReview}
                                  onPress={() => void handleSubmitReview(booking)}
                                >
                                  Submit review
                                </Button>

                                <Button
                                  variant="ghost"
                                  fullWidth
                                  disabled={isSubmittingReview}
                                  onPress={closeReviewForm}
                                >
                                  Cancel
                                </Button>
                              </View>
                            )}
                          </View>
                        )
                      ) : null}

                      {booking.status === 'cancelled' &&
                      activeTab === 'History' ? (
                        (() => {
                          const cancellation = cancellationsByBooking.get(booking.id);
                          const refund = refundsByBooking.get(booking.id);
                          const refundRequest = refundRequestsByBooking.get(
                            booking.id,
                          );

                          return (
                            <View
                              style={{
                                padding: spacing.md,
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor: colors.border.default,
                                backgroundColor: colors.background.primary,
                                gap: spacing.sm,
                              }}
                            >
                              <AppText variant="label" color={colors.text.primary}>
                                REFUND DETAILS
                              </AppText>

                              {cancellation?.refund_eligible ? (
                                <>
                                  <View style={{ gap: spacing.xs }}>
                                    <AppText variant="caption" color={colors.text.secondary}>
                                      ELIGIBLE REFUND
                                    </AppText>
                                    <AppText variant="h3" color={colors.brand.red}>
                                      {formatMoney(
                                        Number(cancellation.eligible_refund_amount),
                                        cancellation.currency,
                                      )}
                                    </AppText>
                                    <AppText variant="caption" color={colors.text.secondary}>
                                      {Number(cancellation.refund_percentage)}% of the original payment
                                    </AppText>
                                  </View>

                                  {refund || refundRequest ? (
                                    <View style={{ gap: spacing.xs }}>
                                      <AppText variant="caption" color={colors.text.secondary}>
                                        REFUND REQUEST STATUS
                                      </AppText>
                                      <AppText variant="body" color={colors.text.primary}>
                                        {refund
                                        ? formatRefundStatus(refund.refund_status)
                                        : formatRefundRequestStatus(
                                            refundRequest!.request_status,
                                          )}
                                      </AppText>
                                      {refund?.provider_reference ? (
                                        <AppText variant="caption" color={colors.text.secondary}>
                                          Reference: {refund.provider_reference}
                                        </AppText>
                                      ) : null}
                                    </View>
                                  ) : cancellation.payment_id && !refundRequest ? (
                                    refundHistoryStatus === 'available' ? (
                                      <Button
                                        fullWidth
                                        variant="outline"
                                        disabled={submittingRefundBookingId !== null}
                                        onPress={() =>
                                          openRefundRequest(booking, cancellation)
                                        }
                                      >
                                        Request refund
                                      </Button>
                                    ) : (
                                      <AppText
                                        variant="caption"
                                        color={colors.text.secondary}
                                      >
                                        {refundHistoryStatus === 'loading'
                                          ? 'Checking existing refund requests...'
                                          : 'We couldn’t verify existing refund requests. Please refresh before requesting a refund.'}
                                      </AppText>
                                    )
                                  ) : (
                                    <AppText variant="caption" color={colors.text.secondary}>
                                      No eligible successful payment was recorded for this booking.
                                    </AppText>
                                  )}

                                  <AppText variant="caption" color={colors.text.secondary}>
                                    A request is subject to review. Submitting it does not mean the refund has been processed.
                                  </AppText>
                                </>
                              ) : cancellation ? (
                                <AppText variant="body" color={colors.text.secondary}>
                                  No refund is eligible under the recorded cancellation policy.
                                </AppText>
                              ) : (
                                <AppText variant="body" color={colors.text.secondary}>
                                  Refund eligibility information is not currently available. Please refresh and try again.
                                </AppText>
                              )}
                            </View>
                          );
                        })()
                      ) : null}

                      {canManageBooking ? (
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: spacing.xs,
                            paddingTop: spacing.xs,
                          }}
                        >
                          <MaterialCommunityIcons
                            name="gesture-swipe-left"
                            size={17}
                            color={colors.text.secondary}
                          />

                          <AppText variant="caption" color={colors.text.secondary}>
                            Swipe left to manage this booking
                          </AppText>
                        </View>
                      ) : null}
                    </View>
                  </Swipeable>
                );
              })}
            </View>
          )}

          {/* Session preparation reminder */}
          <View
            style={{
              padding: spacing.lg,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border.default,
              gap: spacing.sm,
            }}
          >
            <AppText variant="h3" color={colors.text.primary}>
              BEFORE YOUR SESSION
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              • Check your appointment details.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              • Arrive ready to train.
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              • Contact your trainer if plans change.
            </AppText>
          </View>
        </ScrollView>
      </View>

      <Modal
        visible={cancellationBooking !== null}
        transparent
        animationType="slide"
        onRequestClose={closeCancellationModal}
      >
        <View
          style={{
            flex: 1,
            justifyContent: 'flex-end',
            backgroundColor: 'rgba(0,0,0,0.55)',
          }}
        >
          <View
            style={{
              backgroundColor: colors.background.primary,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              padding: spacing.lg,
              paddingBottom: spacing.xxl,
              gap: spacing.lg,
            }}
          >
            <View style={{ gap: spacing.xs }}>
              <AppText variant="h2" color={colors.text.primary}>
                Cancel booking?
              </AppText>

              <AppText variant="body" color={colors.text.secondary}>
                Please tell us why you are cancelling this session.
              </AppText>

              {cancellationBooking ? (
                <AppText variant="caption" color={colors.text.secondary}>
                  {formatDate(cancellationBooking.scheduled_start)} ·{' '}
                  {formatTime(cancellationBooking.scheduled_start)}
                </AppText>
              ) : null}
            </View>

            <ScrollView
              style={{ maxHeight: 300 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <View style={{ gap: spacing.sm }}>
                {CANCELLATION_REASONS.map((reason) => {
                  const selected = cancellationReason === reason.value;

                  return (
                    <Pressable
                      key={reason.value}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      disabled={cancellingBookingId !== null}
                      onPress={() => setCancellationReason(reason.value)}
                      style={{
                        padding: spacing.md,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: selected
                          ? colors.brand.red
                          : colors.border.default,
                        backgroundColor: selected
                          ? colors.background.secondary
                          : 'transparent',
                        gap: spacing.xs,
                      }}
                    >
                      <AppText
                        variant="body"
                        color={selected ? colors.brand.red : colors.text.primary}
                      >
                        {reason.label}
                      </AppText>

                      <AppText variant="caption" color={colors.text.secondary}>
                        {reason.description}
                      </AppText>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="body" color={colors.text.primary}>
                Additional comments (optional)
              </AppText>

              <TextInput
                value={cancellationComments}
                onChangeText={setCancellationComments}
                editable={cancellingBookingId === null}
                placeholder="Tell us more..."
                placeholderTextColor={colors.text.secondary}
                multiline
                maxLength={1000}
                textAlignVertical="top"
                accessibilityLabel="Cancellation comments"
                style={{
                  minHeight: 100,
                  padding: spacing.md,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                  color: colors.text.primary,
                  backgroundColor: colors.background.secondary,
                  fontSize: 15,
                  lineHeight: 22,
                }}
              />

              <AppText
                variant="caption"
                color={colors.text.secondary}
                style={{ textAlign: 'right' }}
              >
                {cancellationComments.length}/1000
              </AppText>
            </View>

            <Button
              variant="primary"
              fullWidth
              loading={cancellingBookingId === cancellationBooking?.id}
              disabled={
                !cancellationReason ||
                cancellingBookingId !== null ||
                processingPaymentBookingId !== null
              }
              onPress={() => void handleSubmitCancellation()}
            >
              Confirm cancellation
            </Button>

            <Button
              variant="ghost"
              fullWidth
              disabled={cancellingBookingId !== null}
              onPress={closeCancellationModal}
            >
              Keep booking
            </Button>
          </View>
        </View>
      </Modal>

      <Modal
        visible={refundRequestBooking !== null}
        transparent
        animationType="slide"
        onRequestClose={closeRefundRequest}
      >
        <View
          style={{
            flex: 1,
            justifyContent: 'flex-end',
            backgroundColor: 'rgba(0,0,0,0.55)',
          }}
        >
          <View
            style={{
              backgroundColor: colors.background.primary,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              padding: spacing.lg,
              paddingBottom: spacing.xxl,
              gap: spacing.lg,
            }}
          >
            <View style={{ gap: spacing.xs }}>
              <AppText variant="h2" color={colors.text.primary}>
                Request a refund
              </AppText>
              <AppText variant="body" color={colors.text.secondary}>
                Tell us why you are requesting a refund for this cancelled session.
              </AppText>
              {refundRequestBooking && refundRequestCancellation ? (
                <>
                  <AppText variant="caption" color={colors.text.secondary}>
                    {formatDate(refundRequestBooking.scheduled_start)} ·{' '}
                    {formatTime(refundRequestBooking.scheduled_start)}
                  </AppText>
                  <AppText variant="h3" color={colors.brand.red}>
                    {formatMoney(
                      Number(refundRequestCancellation.eligible_refund_amount),
                      refundRequestCancellation.currency,
                    )}
                  </AppText>
                  <AppText variant="caption" color={colors.text.secondary}>
                    {Number(refundRequestCancellation.refund_percentage)}% eligible refund
                  </AppText>
                </>
              ) : null}
            </View>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="body" color={colors.text.primary}>
                Reason for refund request *
              </AppText>
              <TextInput
                value={refundReason}
                onChangeText={setRefundReason}
                editable={submittingRefundBookingId === null}
                placeholder="Explain why you are requesting a refund..."
                placeholderTextColor={colors.text.secondary}
                multiline
                maxLength={500}
                textAlignVertical="top"
                accessibilityLabel="Reason for refund request"
                style={{
                  minHeight: 120,
                  padding: spacing.md,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                  color: colors.text.primary,
                  backgroundColor: colors.background.secondary,
                  fontSize: 15,
                  lineHeight: 22,
                }}
              />
              <AppText
                variant="caption"
                color={colors.text.secondary}
                style={{ textAlign: 'right' }}
              >
                {refundReason.length}/500
              </AppText>
            </View>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="label" color={colors.text.primary}>
                IMPORTANT
              </AppText>
              <AppText variant="caption" color={colors.text.secondary}>
                Your request will be submitted for review. It does not initiate a Paystack refund or guarantee that money has been returned.
              </AppText>
            </View>

            <Button
              variant="primary"
              fullWidth
              loading={submittingRefundBookingId === refundRequestBooking?.id}
              disabled={
                !refundReason.trim() ||
                refundReason.trim().length > 500 ||
                submittingRefundBookingId !== null
              }
              onPress={() => void handleSubmitRefundRequest()}
            >
              Submit refund request
            </Button>

            <Button
              variant="ghost"
              fullWidth
              disabled={submittingRefundBookingId !== null}
              onPress={closeRefundRequest}
            >
              Cancel
            </Button>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
