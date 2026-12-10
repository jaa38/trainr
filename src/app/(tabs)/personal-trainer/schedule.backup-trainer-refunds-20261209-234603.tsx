import { MaterialCommunityIcons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/Button';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { updateTrainerBookingStatus } from '@/services/trainer-bookings';
import {
  createTrainerSessionNote,
  getTrainerSessionNote,
  updateTrainerSessionNote,
  type TrainerSessionNote,
} from '@/services/trainer-session-notes';
import { useTrainrTheme } from '@/theme';
import { formatCurrency } from '@/utils/formatCurrency';

type ScheduleView = 'Upcoming' | 'Availability' | 'History';

type BookingStatus = 'pending' | 'confirmed' | 'declined' | 'cancelled' | 'completed';

type Booking = {
  id: string;
  gym_goer_id: string;
  scheduled_start: string;
  scheduled_end: string;
  session_rate: number;
  currency: string;
  status: BookingStatus;
  notes: string | null;
  client: {
    first_name: string | null;
    last_name: string | null;
  } | null;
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
  cancellation_id: string;
  booking_id: string;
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

type CancellationReason =
  | 'change_of_plans'
  | 'scheduling_conflict'
  | 'trainer_unavailable'
  | 'found_another_trainer'
  | 'other';

const TRAINER_CANCELLATION_REASONS: {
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
    description: 'I can no longer accommodate the scheduled time.',
  },
  {
    value: 'trainer_unavailable',
    label: 'Unavailable',
    description: 'I am unable to deliver this session.',
  },
  {
    value: 'found_another_trainer',
    label: 'Alternative arrangement',
    description: 'The client and I have agreed on another arrangement.',
  },
  {
    value: 'other',
    label: 'Other',
    description: 'Another reason.',
  },
];

const DEFAULT_TIMEZONE = 'Africa/Lagos';

const views: ScheduleView[] = ['Upcoming', 'Availability', 'History'];

const availabilityOptions = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

type AvailableDay = (typeof availabilityOptions)[number];

type DailyTimeWindow = {
  start: string;
  end: string;
};

type WeeklySchedule = Partial<Record<AvailableDay, DailyTimeWindow>>;

const HISTORY_STATUSES: BookingStatus[] = ['declined', 'cancelled', 'completed'];

const STATUS_LABELS: Record<BookingStatus, string> = {
  pending: 'Pending',
  confirmed: 'Confirmed',
  declined: 'Declined',
  cancelled: 'Cancelled',
  completed: 'Completed',
};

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

function createDefaultTimeWindow(): DailyTimeWindow {
  return { start: '09:00', end: '17:00' };
}

function isValidTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function timeToDate(value: string): Date {
  const [hours, minutes] = value.split(':').map(Number);
  const date = new Date();

  date.setHours(hours, minutes, 0, 0);

  return date;
}

function dateToTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`;
}

function formatTimeLabel(value: string): string {
  const [hours, minutes] = value.split(':').map(Number);
  const date = new Date();

  date.setHours(hours, minutes, 0, 0);

  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

function formatDate(value: string, timezone: string) {
  return new Date(value).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: timezone,
  });
}

function formatTime(value: string, timezone: string) {
  return new Date(value).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  });
}

function formatMoney(amount: number, currency: string) {
  return formatCurrency(amount, {
    currency,
    maximumFractionDigits: 2,
  });
}

export default function ScheduleScreen() {
  const { user } = useAuth();
  const { colors, spacing, mode } = useTrainrTheme();

  const appIcon =
    mode === 'dark'
      ? require('../../../../assets/images/icons/darkModeAppIcon.png')
      : require('../../../../assets/images/icons/lightModeAppIcon.png');

  const [now, setNow] = useState(() => new Date());
  const [activeView, setActiveView] = useState<ScheduleView>('Upcoming');
  const [trainerTimezone, setTrainerTimezone] = useState(DEFAULT_TIMEZONE);
  const [bookings, setBookings] = useState<Booking[]>([]);

  const [availableDays, setAvailableDays] = useState<AvailableDay[]>([]);
  const [savedDays, setSavedDays] = useState<AvailableDay[]>([]);

  const [weeklySchedule, setWeeklySchedule] = useState<WeeklySchedule>({});
  const [savedWeeklySchedule, setSavedWeeklySchedule] = useState<WeeklySchedule>({});

  const [activeTimePicker, setActiveTimePicker] = useState<{
    day: AvailableDay;
    field: 'start' | 'end';
  } | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSavingAvailability, setIsSavingAvailability] = useState(false);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [updatingBookingId, setUpdatingBookingId] = useState<string | null>(null);
  const [cancellationBooking, setCancellationBooking] = useState<Booking | null>(null);
  const [cancellationReason, setCancellationReason] = useState<CancellationReason | null>(
    null,
  );
  const [cancellationComments, setCancellationComments] = useState('');
  const [cancellingBookingId, setCancellingBookingId] = useState<string | null>(null);

  const [cancellationsByBooking, setCancellationsByBooking] = useState<
    Map<string, BookingCancellation>
  >(new Map());
  const [refundsByCancellation, setRefundsByCancellation] = useState<
    Map<string, BookingRefund>
  >(new Map());

  const [refundRequestBooking, setRefundRequestBooking] = useState<Booking | null>(null);
  const [refundRequestCancellation, setRefundRequestCancellation] =
    useState<BookingCancellation | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [submittingRefundBookingId, setSubmittingRefundBookingId] =
    useState<string | null>(null);

  const [expandedSessionNoteBookingId, setExpandedSessionNoteBookingId] = useState<
    string | null
  >(null);
  const [sessionNote, setSessionNote] = useState<TrainerSessionNote | null>(null);
  const [sessionSummary, setSessionSummary] = useState('');
  const [sessionObservations, setSessionObservations] = useState('');
  const [sessionRecommendations, setSessionRecommendations] = useState('');
  const [isLoadingSessionNote, setIsLoadingSessionNote] = useState(false);
  const [hasLoadedSessionNote, setHasLoadedSessionNote] = useState(false);
  const [isSavingSessionNote, setIsSavingSessionNote] = useState(false);
  const [sessionNoteError, setSessionNoteError] = useState<string | null>(null);
  const sessionNoteRequestId = useRef(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setNow(new Date());
    }, 30_000);

    return () => clearInterval(interval);
  }, []);

  const loadSchedule = useCallback(
    async (refresh = false, silent = false) => {
      if (!user) {
        setBookings([]);
        setCancellationsByBooking(new Map());
        setRefundsByCancellation(new Map());
        setAvailableDays([]);
        setSavedDays([]);
        setWeeklySchedule({});
        setSavedWeeklySchedule({});
        setIsLoading(false);
        setIsRefreshing(false);
        return;
      }

      if (refresh) {
        setIsRefreshing(true);
      } else if (!silent) {
        setIsLoading(true);
      }

      setErrorMessage(null);
      setAvailabilityError(null);

      try {
        const [
          { data: bookingRows, error: bookingsError },
          { data: trainerProfile, error: availabilityLoadError },
        ] = await Promise.all([
          supabase
            .from('trainer_bookings')
            .select(
              'id, gym_goer_id, scheduled_start, scheduled_end, session_rate, currency, status, notes',
            )
            .eq('trainer_id', user.id)
            .order('scheduled_start', { ascending: true }),

          supabase
            .from('trainer_profiles')
            .select('availability, timezone')
            .eq('user_id', user.id)
            .maybeSingle(),
        ]);

        if (bookingsError) throw bookingsError;
        if (availabilityLoadError) throw availabilityLoadError;

        setTrainerTimezone(trainerProfile?.timezone || DEFAULT_TIMEZONE);

        const rows = bookingRows ?? [];
        const clientIds = [...new Set(rows.map((booking) => booking.gym_goer_id))];

        const { data: clientProfiles, error: profilesError } = clientIds.length
          ? await supabase
              .from('profiles')
              .select('id, first_name, last_name')
              .in('id', clientIds)
          : { data: [], error: null };

        if (profilesError) throw profilesError;

        const profilesById = new Map(
          (clientProfiles ?? []).map((profile) => [
            profile.id,
            {
              first_name: profile.first_name,
              last_name: profile.last_name,
            },
          ]),
        );

        const bookingsWithClients: Booking[] = rows.map((booking) => ({
          ...booking,
          client: profilesById.get(booking.gym_goer_id) ?? null,
        })) as Booking[];

        setBookings(bookingsWithClients);

        const bookingIds = bookingsWithClients.map((booking) => booking.id);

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
              '[Trainer Schedule] Unable to load cancellations:',
              cancellationsError,
            );
          } else {
            const cancellationRecords = (cancellationRows ??
              []) as BookingCancellation[];

            const cancellationMap = new Map<string, BookingCancellation>();

            for (const cancellation of cancellationRecords) {
              cancellationMap.set(cancellation.booking_id, cancellation);
            }

            setCancellationsByBooking(cancellationMap);

            const cancellationIds = cancellationRecords.map(
              (cancellation) => cancellation.id,
            );

            if (cancellationIds.length > 0) {
              const { data: refundRows, error: refundsError } = await supabase
                .from('payment_refunds')
                .select(
                  'id, cancellation_id, booking_id, refund_amount, currency, refund_status, provider_reference, created_at, updated_at',
                )
                .in('cancellation_id', cancellationIds)
                .order('updated_at', { ascending: false });

              if (refundsError) {
                console.error(
                  '[Trainer Schedule] Unable to load refund requests:',
                  refundsError,
                );
              } else {
                const refundMap = new Map<string, BookingRefund>();

                for (const refund of (refundRows ?? []) as BookingRefund[]) {
                  if (!refundMap.has(refund.cancellation_id)) {
                    refundMap.set(refund.cancellation_id, refund);
                  }
                }

                setRefundsByCancellation(refundMap);
              }
            } else {
              setRefundsByCancellation(new Map());
            }
          }
        } else {
          setCancellationsByBooking(new Map());
          setRefundsByCancellation(new Map());
        }

        const availability = trainerProfile?.availability;
        let loadedDays: AvailableDay[] = [];
        let loadedSchedule: WeeklySchedule = {};

        if (
          availability &&
          typeof availability === 'object' &&
          !Array.isArray(availability)
        ) {
          if ('days' in availability && Array.isArray(availability.days)) {
            const validDays = availability.days.filter(
              (day: unknown): day is AvailableDay =>
                typeof day === 'string' &&
                availabilityOptions.includes(day as AvailableDay),
            );

            loadedDays = [...new Set<AvailableDay>(validDays)];
          }

          if (
            'schedule' in availability &&
            availability.schedule &&
            typeof availability.schedule === 'object' &&
            !Array.isArray(availability.schedule)
          ) {
            const storedSchedule = availability.schedule as Record<string, unknown>;

            for (const day of availabilityOptions) {
              const window = storedSchedule[day];

              if (
                window &&
                typeof window === 'object' &&
                'start' in window &&
                'end' in window &&
                typeof window.start === 'string' &&
                typeof window.end === 'string' &&
                isValidTime(window.start) &&
                isValidTime(window.end)
              ) {
                loadedSchedule[day] = {
                  start: window.start,
                  end: window.end,
                };
              }
            }
          }
        }

        setAvailableDays(loadedDays);
        setSavedDays(loadedDays);
        setWeeklySchedule(loadedSchedule);
        setSavedWeeklySchedule(loadedSchedule);
        setActiveTimePicker(null);
      } catch (error) {
        console.error('[Trainer Schedule] Unable to load schedule:', error);
        setErrorMessage('We couldn’t load your sessions. Please try again.');
      } finally {
        if (!silent) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [user],
  );

  useFocusEffect(
    useCallback(() => {
      void loadSchedule();
    }, [loadSchedule]),
  );

  function toggleDay(day: AvailableDay) {
    if (isSavingAvailability || isLoading) return;

    setAvailableDays((current) =>
      current.includes(day)
        ? current.filter((item) => item !== day)
        : availabilityOptions.filter(
            (option) => option === day || current.includes(option),
          ),
    );

    setAvailabilityError(null);
  }

  function updateDailyTime(day: AvailableDay, field: 'start' | 'end', value: string) {
    setWeeklySchedule((current) => ({
      ...current,
      [day]: {
        ...(current[day] ?? createDefaultTimeWindow()),
        [field]: value,
      },
    }));

    setAvailabilityError(null);
  }

  function handleTimePickerChange(event: { type: string }, selectedDate?: Date) {
    if (event.type === 'dismissed' || !selectedDate || !activeTimePicker) {
      setActiveTimePicker(null);
      return;
    }

    updateDailyTime(
      activeTimePicker.day,
      activeTimePicker.field,
      dateToTime(selectedDate),
    );

    setActiveTimePicker(null);
  }

  async function saveAvailability() {
    if (!user || isSavingAvailability || isLoading) return;

    if (availableDays.length === 0) {
      setAvailabilityError('Select at least one training day.');
      return;
    }

    for (const day of availableDays) {
      const window = weeklySchedule[day] ?? createDefaultTimeWindow();

      if (!isValidTime(window.start) || !isValidTime(window.end)) {
        setAvailabilityError(`Set valid start and end times for ${day}.`);
        return;
      }

      if (window.end <= window.start) {
        setAvailabilityError(`${day}: the end time must be later than the start time.`);
        return;
      }
    }

    setIsSavingAvailability(true);
    setAvailabilityError(null);
    setActiveTimePicker(null);

    try {
      const orderedDays = availabilityOptions.filter((day) =>
        availableDays.includes(day),
      );

      const { data: trainerProfile, error: loadError } = await supabase
        .from('trainer_profiles')
        .select('availability')
        .eq('user_id', user.id)
        .single();

      if (loadError) throw loadError;

      const existingAvailability = trainerProfile?.availability;

      const existingObject =
        existingAvailability &&
        typeof existingAvailability === 'object' &&
        !Array.isArray(existingAvailability)
          ? existingAvailability
          : {};

      const existingSchedule =
        'schedule' in existingObject &&
        existingObject.schedule &&
        typeof existingObject.schedule === 'object' &&
        !Array.isArray(existingObject.schedule)
          ? existingObject.schedule
          : {};

      const updatedSchedule = {
        ...existingSchedule,
        ...weeklySchedule,
      };

      const updatedAvailability = {
        ...existingObject,
        days: orderedDays,
        schedule: updatedSchedule,
      };

      const { error: saveError } = await supabase
        .from('trainer_profiles')
        .update({
          availability: updatedAvailability,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', user.id);

      if (saveError) throw saveError;

      setAvailableDays(orderedDays);
      setSavedDays(orderedDays);
      setSavedWeeklySchedule({ ...weeklySchedule });

      Alert.alert(
        'Availability saved',
        'Your training days and hours have been updated.',
      );
    } catch (error) {
      console.error('[Trainer Schedule] Unable to save availability:', error);

      setAvailabilityError('Unable to save your availability. Please try again.');
    } finally {
      setIsSavingAvailability(false);
    }
  }

  function openTrainerCancellation(booking: Booking) {
    setCancellationBooking(booking);
    setCancellationReason(null);
    setCancellationComments('');
  }

  function closeTrainerCancellation() {
    if (cancellingBookingId) return;

    setCancellationBooking(null);
    setCancellationReason(null);
    setCancellationComments('');
  }

  async function submitTrainerCancellation() {
    if (!user || !cancellationBooking || !cancellationReason || cancellingBookingId) {
      return;
    }

    const booking = cancellationBooking;
    const comments = cancellationComments.trim();

    if (booking.status !== 'confirmed') {
      Alert.alert(
        'Booking already updated',
        'Refresh your schedule before trying again.',
      );
      return;
    }

    if (new Date(booking.scheduled_start).getTime() <= now.getTime()) {
      Alert.alert(
        'Cannot cancel session',
        'Only upcoming confirmed sessions can be cancelled here.',
      );
      return;
    }

    if (comments.length > 1000) {
      Alert.alert(
        'Comments too long',
        'Cancellation comments must be 1,000 characters or fewer.',
      );
      return;
    }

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

      await loadSchedule(false, true);

      Alert.alert(
        'Session cancelled',
        'The confirmed session has been cancelled successfully.',
      );
    } catch (error) {
      console.error('[Trainer Schedule] Unable to cancel booking:', error);

      Alert.alert(
        'Unable to cancel session',
        'Please refresh your schedule and try again. If the problem continues, contact support.',
      );
    } finally {
      setCancellingBookingId(null);
    }
  }

  function openRefundRequest(
    booking: Booking,
    cancellation: BookingCancellation,
  ) {
    if (!cancellation.refund_eligible || Number(cancellation.eligible_refund_amount) <= 0) {
      Alert.alert(
        'Refund unavailable',
        'This cancellation does not have an eligible refund.',
      );
      return;
    }

    if (refundsByCancellation.has(cancellation.id)) {
      Alert.alert(
        'Refund request already exists',
        'A refund request has already been recorded for this cancellation.',
      );
      return;
    }

    setRefundRequestBooking(booking);
    setRefundRequestCancellation(cancellation);
    setRefundReason('');
  }

  function closeRefundRequest() {
    if (submittingRefundBookingId !== null) return;

    setRefundRequestBooking(null);
    setRefundRequestCancellation(null);
    setRefundReason('');
  }

  async function submitRefundRequest() {
    if (
      !user ||
      !refundRequestBooking ||
      !refundRequestCancellation ||
      submittingRefundBookingId !== null
    ) {
      return;
    }

    const reason = refundReason.trim();

    if (!reason) {
      Alert.alert('Reason required', 'Please provide a reason for this refund request.');
      return;
    }

    if (reason.length > 500) {
      Alert.alert(
        'Reason too long',
        'The refund reason must be 500 characters or fewer.',
      );
      return;
    }

    const booking = refundRequestBooking;
    const cancellation = refundRequestCancellation;

    setSubmittingRefundBookingId(booking.id);

    try {
      const { data: refundId, error } = await supabase.rpc(
        'initiate_booking_refund',
        {
          p_cancellation_id: cancellation.id,
          p_refund_reason: reason,
        },
      );

      if (error) throw error;

      if (!refundId) {
        throw new Error('The refund request did not return a reference.');
      }

      setRefundRequestBooking(null);
      setRefundRequestCancellation(null);
      setRefundReason('');

      await loadSchedule(false, true);

      Alert.alert(
        'Refund request recorded',
        'The refund request is recorded. Check the refund status in session history. This does not mean the money has been refunded.',
      );
    } catch (error) {
      console.error(
        '[Trainer Schedule] Unable to initiate refund request:',
        error,
      );

      const message =
        error instanceof Error ? error.message : '';

      Alert.alert(
        'Unable to submit refund request',
        message.includes('no eligible refund')
          ? 'This cancellation is no longer eligible for a refund.'
          : message.includes('Only the booking trainer')
            ? 'Only the trainer assigned to this booking can request its refund.'
            : 'Please refresh your schedule and try again. If the problem continues, contact support.',
      );

      await loadSchedule(false, true);
    } finally {
      setSubmittingRefundBookingId(null);
    }
  }

  async function updateBookingStatus(
    booking: Booking,
    status: 'confirmed' | 'declined' | 'completed',
  ) {
    if (!user || updatingBookingId !== null) return;

    if (status === 'completed') {
      if (booking.status !== 'confirmed') {
        Alert.alert(
          'Cannot complete session',
          'Only confirmed sessions can be marked as completed.',
        );
        return;
      }

      if (new Date(booking.scheduled_end).getTime() > now.getTime()) {
        Alert.alert(
          'Session has not ended',
          'You can mark this session as completed after its scheduled end time.',
        );
        return;
      }
    } else if (booking.status !== 'pending') {
      Alert.alert(
        'Booking already updated',
        'Refresh your schedule before trying again.',
      );
      return;
    }

    const action =
      status === 'confirmed' ? 'confirm' : status === 'declined' ? 'decline' : 'complete';

    setUpdatingBookingId(booking.id);

    try {
      const updatedBookingId = await updateTrainerBookingStatus(
        booking.id,
        user.id,
        booking.status,
        status,
      );

      if (!updatedBookingId) {
        Alert.alert(
          'Booking not updated',
          'The booking may have changed. Refresh your schedule and try again.',
        );

        await loadSchedule(false, true);
        return;
      }

      await loadSchedule(false, true);

      Alert.alert(
        status === 'confirmed'
          ? 'Session confirmed'
          : status === 'declined'
            ? 'Request declined'
            : 'Session completed',
        status === 'confirmed'
          ? 'The session has been confirmed.'
          : status === 'declined'
            ? 'The booking request has been declined.'
            : 'The session is now marked as completed. The gym-goer can leave a review.',
      );
    } catch (error) {
      console.error(`[Trainer Schedule] Unable to ${action} booking:`, error);

      Alert.alert(
        'Unable to update booking',
        'Please check your connection and try again.',
      );
    } finally {
      setUpdatingBookingId(null);
    }
  }

  function confirmSessionCancellation(booking: Booking) {
    openTrainerCancellation(booking);
  }

  function renderBookingSwipeActions(booking: Booking, closeSwipeable: () => void) {
    const isPending = booking.status === 'pending';
    const isConfirmed = booking.status === 'confirmed';

    const canCancel =
      isConfirmed && new Date(booking.scheduled_start).getTime() > now.getTime();

    const canComplete =
      isConfirmed && new Date(booking.scheduled_end).getTime() <= now.getTime();

    const isUpdating = updatingBookingId === booking.id;

    if (isPending) {
      return (
        <View
          style={{
            flexDirection: 'row',
            marginLeft: spacing.sm,
            borderRadius: 18,
            overflow: 'hidden',
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Decline booking"
            disabled={isUpdating}
            onPress={() => {
              closeSwipeable();
              void updateBookingStatus(booking, 'declined');
            }}
            style={{
              width: 112,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: colors.background.secondary,
              gap: spacing.sm,
            }}
          >
            <MaterialCommunityIcons
              name="calendar-remove"
              size={28}
              color={colors.text.primary}
            />

            <AppText variant="button" color={colors.text.primary}>
              Decline
            </AppText>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Confirm booking"
            disabled={isUpdating}
            onPress={() => {
              closeSwipeable();
              void updateBookingStatus(booking, 'confirmed');
            }}
            style={{
              width: 112,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: colors.brand.red,
              gap: spacing.sm,
            }}
          >
            <MaterialCommunityIcons name="calendar-check" size={28} color="#FFFFFF" />

            <AppText variant="button" color="#FFFFFF">
              Confirm
            </AppText>
          </Pressable>
        </View>
      );
    }

    if (canCancel) {
      return (
        <View
          style={{
            marginLeft: spacing.sm,
            borderRadius: 18,
            overflow: 'hidden',
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel confirmed session"
            disabled={isUpdating}
            onPress={() => {
              closeSwipeable();
              confirmSessionCancellation(booking);
            }}
            style={{
              width: 120,
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: colors.brand.red,
              gap: spacing.sm,
            }}
          >
            <MaterialCommunityIcons name="calendar-remove" size={28} color="#FFFFFF" />

            <AppText variant="button" color="#FFFFFF">
              Cancel
            </AppText>
          </Pressable>
        </View>
      );
    }

    if (canComplete) {
      return (
        <View
          style={{
            marginLeft: spacing.sm,
            borderRadius: 18,
            overflow: 'hidden',
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Complete session"
            disabled={isUpdating}
            onPress={() => {
              closeSwipeable();

              Alert.alert(
                'Complete session?',
                'Confirm that this training session has taken place.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Complete session',
                    onPress: () => void updateBookingStatus(booking, 'completed'),
                  },
                ],
              );
            }}
            style={{
              width: 140,
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: colors.brand.red,
              gap: spacing.sm,
            }}
          >
            <MaterialCommunityIcons
              name="check-circle-outline"
              size={28}
              color="#FFFFFF"
            />

            <AppText variant="button" color="#FFFFFF">
              Complete
            </AppText>
          </Pressable>
        </View>
      );
    }

    return null;
  }

  function closeSessionNoteSheet() {
    if (isSavingSessionNote) return;

    sessionNoteRequestId.current += 1;
    setExpandedSessionNoteBookingId(null);
    setIsLoadingSessionNote(false);
    setHasLoadedSessionNote(false);
    setSessionNoteError(null);
  }

  async function loadSessionNote(booking: Booking) {
    const requestId = ++sessionNoteRequestId.current;

    setIsLoadingSessionNote(true);
    setHasLoadedSessionNote(false);
    setSessionNoteError(null);

    try {
      const note = await getTrainerSessionNote(booking.id);

      if (sessionNoteRequestId.current !== requestId) return;

      setSessionNote(note);
      setSessionSummary(note?.session_summary ?? '');
      setSessionObservations(note?.observations ?? '');
      setSessionRecommendations(note?.recommendations ?? '');
      setHasLoadedSessionNote(true);
    } catch (error) {
      if (sessionNoteRequestId.current !== requestId) return;

      console.error('[Trainer Schedule] Unable to load session note:', error);

      setSessionNoteError(
        error instanceof Error
          ? error.message
          : 'Unable to load session notes. Please try again.',
      );
    } finally {
      if (sessionNoteRequestId.current === requestId) {
        setIsLoadingSessionNote(false);
      }
    }
  }

  async function toggleSessionNoteEditor(booking: Booking) {
    if (booking.status !== 'completed' || isSavingSessionNote) return;

    if (expandedSessionNoteBookingId === booking.id) {
      closeSessionNoteSheet();
      return;
    }

    setExpandedSessionNoteBookingId(booking.id);
    setSessionNote(null);
    setSessionSummary('');
    setSessionObservations('');
    setSessionRecommendations('');

    await loadSessionNote(booking);
  }

  async function saveSessionNote(booking: Booking) {
    if (booking.status !== 'completed' || isSavingSessionNote || !hasLoadedSessionNote) {
      return;
    }

    if (!sessionSummary.trim()) {
      setSessionNoteError('Please enter a session summary before saving.');
      return;
    }

    setIsSavingSessionNote(true);
    setSessionNoteError(null);

    try {
      const input = {
        sessionSummary: sessionSummary.trim(),
        observations: sessionObservations,
        recommendations: sessionRecommendations,
      };

      const savedNote = sessionNote
        ? await updateTrainerSessionNote(sessionNote.id, input)
        : await createTrainerSessionNote({
            ...input,
            bookingId: booking.id,
            gymGoerId: booking.gym_goer_id,
          });

      setSessionNote(savedNote);
      setSessionSummary(savedNote.session_summary);
      setSessionObservations(savedNote.observations ?? '');
      setSessionRecommendations(savedNote.recommendations ?? '');

      Alert.alert(
        'Session notes saved',
        'Your private coaching notes have been saved successfully.',
        [
          {
            text: 'OK',
            onPress: () => closeSessionNoteSheet(),
          },
        ],
      );
    } catch (error) {
      console.error('[Trainer Schedule] Unable to save session note:', error);

      setSessionNoteError(
        error instanceof Error
          ? error.message
          : 'Unable to save session notes. Please try again.',
      );
    } finally {
      setIsSavingSessionNote(false);
    }
  }

  const visibleBookings = bookings.filter((booking) => {
    if (activeView === 'Availability') return false;

    if (activeView === 'History') {
      return HISTORY_STATUSES.includes(booking.status);
    }

    return !HISTORY_STATUSES.includes(booking.status);
  });

  const selectedSessionNoteBooking =
    bookings.find((booking) => booking.id === expandedSessionNoteBookingId) ?? null;

  const selectedSessionNoteClientName = selectedSessionNoteBooking?.client
    ? `${selectedSessionNoteBooking.client.first_name ?? ''} ${
        selectedSessionNoteBooking.client.last_name ?? ''
      }`.trim()
    : 'Client';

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
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.lg,
          paddingBottom: spacing.xxxl,
          gap: spacing.xl,
        }}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => void loadSchedule(true)}
            tintColor={colors.brand.red}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        {/* <View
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
        </View> */}

        {/* Schedule Welcome */}
        <View style={{ gap: spacing.xs }}>
          <AppText
            variant="caption"
            color={colors.brand.red}
            style={{ letterSpacing: 1.4 }}
          >
            YOUR BUSINESS. YOUR IMPACT.
          </AppText>

          <AppText variant="displayLarge" color={colors.text.primary}>
            SCHEDULE.
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            Plan your time. Show up for your clients.
          </AppText>
        </View>

        {/* Schedule Tabs */}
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
          {views.map((view) => {
            const selected = activeView === view;

            return (
              <Pressable
                key={view}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${view} tab`}
                onPress={() => setActiveView(view)}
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
                  {view}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        {/* Weekly availability editor */}
        {activeView === 'Availability' ? (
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
              WEEKLY AVAILABILITY
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              Select the days you can train clients, then set your start and finish times.
              Your changes are saved to your trainer profile.
            </AppText>

            {isLoading ? (
              <ActivityIndicator size="large" color={colors.brand.red} />
            ) : (
              availabilityOptions.map((day) => {
                const selected = availableDays.includes(day);
                const window = weeklySchedule[day] ?? createDefaultTimeWindow();

                return (
                  <View key={day} style={{ gap: spacing.sm }}>
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityLabel={day}
                      accessibilityState={{
                        checked: selected,
                        disabled: isSavingAvailability,
                      }}
                      disabled={isSavingAvailability}
                      onPress={() => toggleDay(day)}
                      style={({ pressed }) => ({
                        minHeight: 54,
                        paddingHorizontal: spacing.md,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: selected ? colors.brand.red : colors.border.default,
                        backgroundColor: selected
                          ? colors.background.primary
                          : colors.background.secondary,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        opacity: isSavingAvailability ? 0.6 : pressed ? 0.8 : 1,
                      })}
                    >
                      <AppText
                        variant="body"
                        color={selected ? colors.brand.red : colors.text.primary}
                      >
                        {day}
                      </AppText>

                      <AppText
                        variant="button"
                        color={selected ? colors.brand.red : colors.text.tertiary}
                      >
                        {selected ? '✓' : '+'}
                      </AppText>
                    </Pressable>

                    {selected ? (
                      <View
                        style={{
                          padding: spacing.md,
                          borderRadius: 12,
                          backgroundColor: colors.background.primary,
                          borderWidth: 1,
                          borderColor: colors.border.default,
                          gap: spacing.md,
                        }}
                      >
                        <AppText variant="caption" color={colors.text.secondary}>
                          TRAINING HOURS
                        </AppText>

                        <View
                          style={{
                            flexDirection: 'row',
                            gap: spacing.sm,
                          }}
                        >
                          {(['start', 'end'] as const).map((field) => (
                            <Pressable
                              key={field}
                              accessibilityRole="button"
                              accessibilityLabel={`${day} ${
                                field === 'start' ? 'start' : 'end'
                              } time`}
                              accessibilityState={{
                                disabled: isSavingAvailability,
                              }}
                              disabled={isSavingAvailability}
                              onPress={() => setActiveTimePicker({ day, field })}
                              style={({ pressed }) => ({
                                flex: 1,
                                minHeight: 64,
                                padding: spacing.sm,
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor:
                                  activeTimePicker?.day === day &&
                                  activeTimePicker.field === field
                                    ? colors.brand.red
                                    : colors.border.default,
                                justifyContent: 'center',
                                gap: spacing.xs,
                                opacity: pressed ? 0.75 : 1,
                              })}
                            >
                              <AppText variant="caption" color={colors.text.secondary}>
                                {field === 'start' ? 'START TIME' : 'END TIME'}
                              </AppText>

                              <AppText variant="h3" color={colors.text.primary}>
                                {formatTimeLabel(window[field])}
                              </AppText>
                            </Pressable>
                          ))}
                        </View>

                        {activeTimePicker?.day === day ? (
                          <View style={{ alignItems: 'center' }}>
                            <DateTimePicker
                              value={timeToDate(window[activeTimePicker.field])}
                              mode="time"
                              display="spinner"
                              onChange={handleTimePickerChange}
                            />

                            <Pressable
                              accessibilityRole="button"
                              onPress={() => setActiveTimePicker(null)}
                              style={{
                                paddingHorizontal: spacing.lg,
                                paddingVertical: spacing.sm,
                                borderRadius: 10,
                                backgroundColor: colors.brand.red,
                              }}
                            >
                              <AppText variant="button" color="#FFFFFF">
                                DONE
                              </AppText>
                            </Pressable>
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}

            {availabilityError ? (
              <AppText
                variant="bodySmall"
                color={colors.text.error}
                accessibilityRole="alert"
              >
                {availabilityError}
              </AppText>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: isLoading || isSavingAvailability || availableDays.length === 0,
                busy: isSavingAvailability,
              }}
              disabled={isLoading || isSavingAvailability || availableDays.length === 0}
              onPress={() => void saveAvailability()}
              style={({ pressed }) => ({
                minHeight: 54,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 14,
                backgroundColor: colors.brand.red,
                opacity:
                  isLoading || isSavingAvailability || availableDays.length === 0
                    ? 0.6
                    : pressed
                      ? 0.8
                      : 1,
              })}
            >
              {isSavingAvailability ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <AppText variant="buttonLarge" color="#FFFFFF">
                  SAVE AVAILABILITY
                </AppText>
              )}
            </Pressable>

            {savedDays.length > 0 ? (
              <View style={{ gap: spacing.sm }}>
                <AppText variant="bodySmall" color={colors.text.secondary}>
                  Saved days: {savedDays.join(', ')}
                </AppText>

                {savedDays.map((day) => {
                  const savedWindow = savedWeeklySchedule[day];

                  return (
                    <AppText key={day} variant="bodySmall" color={colors.text.secondary}>
                      {day}:{' '}
                      {savedWindow
                        ? `${formatTimeLabel(
                            savedWindow.start,
                          )} – ${formatTimeLabel(savedWindow.end)}`
                        : 'Hours not configured'}
                    </AppText>
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : isLoading ? (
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
              SESSIONS UNAVAILABLE
            </AppText>

            <AppText variant="body" color={colors.text.secondary}>
              {errorMessage}
            </AppText>

            <Pressable
              accessibilityRole="button"
              onPress={() => void loadSchedule()}
              style={{
                padding: spacing.md,
                alignItems: 'center',
                borderRadius: 12,
                backgroundColor: colors.brand.red,
              }}
            >
              <AppText variant="button" color="#FFFFFF">
                Try again
              </AppText>
            </Pressable>
          </View>
        ) : visibleBookings.length === 0 ? (
          <View
            style={{
              padding: spacing.xl,
              borderRadius: 20,
              borderWidth: 1,
              borderColor: colors.border.default,
              backgroundColor: colors.background.secondary,
              alignItems: 'center',
              gap: spacing.md,
            }}
          >
            <AppText variant="h3" color={colors.text.primary}>
              {activeView === 'History' ? 'NO SESSION HISTORY' : 'NO UPCOMING SESSIONS'}
            </AppText>

            <AppText
              variant="body"
              color={colors.text.secondary}
              style={{ textAlign: 'center', lineHeight: 24 }}
            >
              {activeView === 'History'
                ? 'Completed, declined and cancelled sessions will appear here.'
                : 'New booking requests and confirmed appointments will appear here.'}
            </AppText>
          </View>
        ) : (
          <View style={{ gap: spacing.md }}>
            <AppText variant="h2" color={colors.text.primary}>
              {activeView === 'History' ? 'SESSION HISTORY' : 'YOUR SESSIONS'} (
              {visibleBookings.length})
            </AppText>

            {visibleBookings.map((booking) => {
              const clientName = [booking.client?.first_name, booking.client?.last_name]
                .filter(Boolean)
                .join(' ')
                .trim();

              const cancellationRecord = cancellationsByBooking.get(booking.id);
              const refundRecord = cancellationRecord
                ? refundsByCancellation.get(cancellationRecord.id)
                : undefined;

              const canCancel =
                booking.status === 'confirmed' &&
                new Date(booking.scheduled_start).getTime() > now.getTime();

              const canComplete =
                booking.status === 'confirmed' &&
                new Date(booking.scheduled_end).getTime() <= now.getTime();

              const canSwipe =
                activeView === 'Upcoming' &&
                (booking.status === 'pending' || canCancel || canComplete);

              const statusColors: Record<BookingStatus, string> = {
                pending: '#D97706',
                confirmed: '#16A34A',
                declined: colors.text.tertiary,
                cancelled: colors.text.tertiary,
                completed: colors.brand.red,
              };

              const statusColor = statusColors[booking.status];

              return (
                <Swipeable
                  key={booking.id}
                  renderRightActions={(_, __, swipeableMethods) =>
                    renderBookingSwipeActions(booking, swipeableMethods.close)
                  }
                  enabled={canSwipe && updatingBookingId === null}
                  friction={2}
                  rightThreshold={45}
                  overshootRight={false}
                  containerStyle={{
                    overflow: 'visible',
                  }}
                >
                  <View
                    style={{
                      padding: spacing.lg,
                      borderRadius: 18,
                      borderWidth: 1,
                      borderColor: colors.border.default,
                      borderLeftWidth: 4,
                      borderLeftColor: statusColor,
                      backgroundColor: colors.background.secondary,
                      gap: spacing.md,
                    }}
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
                        <AppText variant="caption" color={colors.brand.red}>
                          TRAINR CLIENT
                        </AppText>

                        <AppText variant="h3" color={colors.text.primary}>
                          {clientName || 'TRAINR Client'}
                        </AppText>
                      </View>

                      <View
                        style={{
                          paddingHorizontal: spacing.sm,
                          paddingVertical: spacing.xs,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: statusColor,
                          backgroundColor: colors.background.primary,
                        }}
                      >
                        <AppText variant="caption" color={statusColor}>
                          {STATUS_LABELS[booking.status].toUpperCase()}
                        </AppText>
                      </View>
                    </View>

                    <View
                      style={{
                        padding: spacing.md,
                        borderRadius: 12,
                        backgroundColor: colors.background.primary,
                        gap: spacing.xs,
                      }}
                    >
                      <AppText variant="body" color={colors.text.primary}>
                        {formatDate(booking.scheduled_start, trainerTimezone)}
                      </AppText>

                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: spacing.sm,
                        }}
                      >
                        <AppText variant="h3" color={colors.brand.red}>
                          {formatTime(booking.scheduled_start, trainerTimezone)}
                        </AppText>

                        <AppText variant="body" color={colors.text.tertiary}>
                          –
                        </AppText>

                        <AppText variant="h3" color={colors.text.primary}>
                          {formatTime(booking.scheduled_end, trainerTimezone)}
                        </AppText>
                      </View>
                    </View>

                    <View
                      style={{
                        paddingTop: spacing.sm,
                        borderTopWidth: 1,
                        borderTopColor: colors.border.default,
                        gap: spacing.xs,
                      }}
                    >
                      <AppText variant="caption" color={colors.text.secondary}>
                        SESSION FEE
                      </AppText>

                      <AppText variant="h3" color={colors.brand.red}>
                        {formatMoney(Number(booking.session_rate), booking.currency)}
                      </AppText>
                    </View>

                    {booking.notes ? (
                      <AppText variant="body" color={colors.text.secondary}>
                        Notes: {booking.notes}
                      </AppText>
                    ) : null}

                    {booking.status === 'cancelled' && activeView === 'History' &&
                    cancellationRecord ? (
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

                        {cancellationRecord.refund_eligible ? (
                          <>
                            <View style={{ gap: spacing.xs }}>
                              <AppText variant="caption" color={colors.text.secondary}>
                                ELIGIBLE REFUND
                              </AppText>
                              <AppText variant="h3" color={colors.brand.red}>
                                {formatMoney(
                                  Number(cancellationRecord.eligible_refund_amount),
                                  cancellationRecord.currency,
                                )}
                              </AppText>
                              <AppText variant="caption" color={colors.text.secondary}>
                                {Number(cancellationRecord.refund_percentage)}% of the original payment
                              </AppText>
                            </View>

                            {refundRecord ? (
                              <View style={{ gap: spacing.xs }}>
                                <AppText variant="caption" color={colors.text.secondary}>
                                  REFUND REQUEST STATUS
                                </AppText>
                                <AppText variant="body" color={colors.text.primary}>
                                  {formatRefundStatus(refundRecord.refund_status)}
                                </AppText>

                                {refundRecord.provider_reference ? (
                                  <>
                                    <AppText variant="caption" color={colors.text.secondary}>
                                      PROVIDER REFERENCE
                                    </AppText>
                                    <AppText variant="body" color={colors.text.primary}>
                                      {refundRecord.provider_reference}
                                    </AppText>
                                  </>
                                ) : null}
                              </View>
                            ) : (
                              <Button
                                fullWidth
                                variant="outline"
                                disabled={submittingRefundBookingId !== null}
                                onPress={() =>
                                  openRefundRequest(booking, cancellationRecord)
                                }
                              >
                                Request refund
                              </Button>
                            )}

                            <AppText variant="caption" color={colors.text.secondary}>
                              A refund request is subject to review and processing. This amount has not necessarily been returned to the client.
                            </AppText>
                          </>
                        ) : (
                          <AppText variant="body" color={colors.text.secondary}>
                            No refund is eligible under the recorded cancellation policy.
                          </AppText>
                        )}
                      </View>
                    ) : null}

                    {booking.status === 'completed' && activeView === 'History' ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Add or edit private session notes"
                        onPress={() => void toggleSessionNoteEditor(booking)}
                        style={({ pressed }) => ({
                          minHeight: 48,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          paddingHorizontal: spacing.md,
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: colors.border.default,
                          backgroundColor: colors.background.primary,
                          opacity: pressed ? 0.75 : 1,
                        })}
                      >
                        <AppText variant="button" color={colors.brand.red}>
                          Session notes
                        </AppText>

                        <AppText variant="caption" color={colors.text.secondary}>
                          Add / Edit
                        </AppText>
                      </Pressable>
                    ) : null}

                    {canSwipe ? (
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
                          Swipe left to manage this session
                        </AppText>
                      </View>
                    ) : null}
                  </View>
                </Swipeable>
              );
            })}
          </View>
        )}

        {/* Session checklist */}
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
            SESSION CHECKLIST
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            Review the booking details.
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            Prepare the client&apos;s workout.
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            Record session completion when available.
          </AppText>
        </View>
      </ScrollView>


      {/* TRAINER CANCELLATION BOTTOM SHEET */}
      <BottomSheet
        visible={Boolean(cancellationBooking)}
        onClose={closeTrainerCancellation}
        closeDisabled={cancellingBookingId !== null}
        title="Cancel session?"
        subtitle="Please tell us why you need to cancel this session."
        maxHeight="90%"
        footer={
          <View style={{ flexDirection: 'row', gap: spacing.md }}>
            <View style={{ flex: 1 }}>
              <Button
                variant="ghost"
                fullWidth
                disabled={cancellingBookingId !== null}
                onPress={closeTrainerCancellation}
              >
                Keep session
              </Button>
            </View>

            <View style={{ flex: 1 }}>
              <Button
                variant="primary"
                fullWidth
                loading={cancellingBookingId === cancellationBooking?.id}
                disabled={
                  !cancellationReason ||
                  cancellingBookingId !== null
                }
                onPress={() => void submitTrainerCancellation()}
              >
                Confirm cancellation
              </Button>
            </View>
          </View>
        }
      >
        {cancellationBooking ? (
          <View
            style={{
              padding: spacing.md,
              borderRadius: 12,
              backgroundColor: colors.background.secondary,
              gap: spacing.xs,
            }}
          >
            <AppText variant="label" color={colors.text.primary}>
              BOOKING DETAILS
            </AppText>
            <AppText variant="body" color={colors.text.primary}>
              {new Date(
                cancellationBooking.scheduled_start,
              ).toLocaleString()}
            </AppText>
          </View>
        ) : null}

        <View style={{ gap: spacing.sm }}>
          <AppText variant="label" color={colors.text.primary}>
            REASON FOR CANCELLATION *
          </AppText>

          {TRAINER_CANCELLATION_REASONS.map((reason) => {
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
                  color={
                    selected
                      ? colors.brand.red
                      : colors.text.primary
                  }
                >
                  {reason.label}
                </AppText>

                <AppText
                  variant="caption"
                  color={colors.text.secondary}
                >
                  {reason.description}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        <View style={{ gap: spacing.xs }}>
          <AppText variant="label" color={colors.text.primary}>
            Additional comments (optional)
          </AppText>

          <TextInput
            value={cancellationComments}
            onChangeText={setCancellationComments}
            editable={cancellingBookingId === null}
            placeholder="Tell us more about the cancellation..."
            placeholderTextColor={colors.text.secondary}
            multiline
            maxLength={1000}
            textAlignVertical="top"
            accessibilityLabel="Cancellation comments"
            style={{
              minHeight: 110,
              borderWidth: 1,
              borderColor: colors.border.default,
              borderRadius: 12,
              padding: spacing.md,
              color: colors.text.primary,
              backgroundColor: colors.background.secondary,
              fontSize: 14,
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

        <View
          style={{
            padding: spacing.md,
            borderRadius: 12,
            backgroundColor: colors.background.secondary,
            gap: spacing.xs,
          }}
        >
          <AppText variant="label" color={colors.text.primary}>
            IMPORTANT
          </AppText>
          <AppText variant="caption" color={colors.text.secondary}>
            Cancelling this session does not mean a refund has already
            been processed. Any applicable refund is subject to the
            cancellation policy and the separate refund process.
          </AppText>
        </View>
      </BottomSheet>

      {/* TRAINER REFUND REQUEST BOTTOM SHEET */}
      <BottomSheet
        visible={Boolean(refundRequestBooking)}
        onClose={closeRefundRequest}
        closeDisabled={submittingRefundBookingId !== null}
        title="Request refund"
        subtitle="Submit a refund request for this cancelled session."
        maxHeight="85%"
        footer={
          <View style={{ gap: spacing.sm }}>
            <Button
              fullWidth
              loading={submittingRefundBookingId === refundRequestBooking?.id}
              disabled={
                !refundReason.trim() ||
                submittingRefundBookingId !== null
              }
              onPress={() => void submitRefundRequest()}
            >
              Submit refund request
            </Button>

            <Button
              fullWidth
              variant="ghost"
              disabled={submittingRefundBookingId !== null}
              onPress={closeRefundRequest}
            >
              Cancel
            </Button>
          </View>
        }
      >
        {refundRequestBooking && refundRequestCancellation ? (
          <>
            <View
              style={{
                padding: spacing.md,
                borderRadius: 12,
                backgroundColor: colors.background.secondary,
                gap: spacing.xs,
              }}
            >
              <AppText variant="label" color={colors.text.primary}>
                BOOKING DETAILS
              </AppText>
              <AppText variant="body" color={colors.text.primary}>
                {formatDate(
                  refundRequestBooking.scheduled_start,
                  trainerTimezone,
                )}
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
            </View>

            <View style={{ gap: spacing.xs }}>
              <AppText variant="label" color={colors.text.primary}>
                REASON FOR REFUND REQUEST *
              </AppText>

              <TextInput
                value={refundReason}
                onChangeText={setRefundReason}
                editable={submittingRefundBookingId === null}
                placeholder="Explain why this refund should be reviewed..."
                placeholderTextColor={colors.text.secondary}
                multiline
                maxLength={500}
                textAlignVertical="top"
                accessibilityLabel="Reason for refund request"
                style={{
                  minHeight: 120,
                  borderWidth: 1,
                  borderColor: colors.border.default,
                  borderRadius: 12,
                  padding: spacing.md,
                  color: colors.text.primary,
                  backgroundColor: colors.background.secondary,
                  fontSize: 14,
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

            <View
              style={{
                padding: spacing.md,
                borderRadius: 12,
                backgroundColor: colors.background.secondary,
                gap: spacing.xs,
              }}
            >
              <AppText variant="label" color={colors.text.primary}>
                IMPORTANT
              </AppText>
              <AppText variant="caption" color={colors.text.secondary}>
                Submitting this request records it for review. It does not initiate a Paystack transfer or guarantee that the refund has been completed.
              </AppText>
            </View>
          </>
        ) : null}
      </BottomSheet>

      {/* Private trainer session notes */}
      <BottomSheet
        visible={Boolean(expandedSessionNoteBookingId)}
        onClose={closeSessionNoteSheet}
        title={sessionNote ? 'Edit session notes' : 'Add session notes'}
        subtitle={
          selectedSessionNoteBooking
            ? `${selectedSessionNoteClientName} · ${formatDate(
                selectedSessionNoteBooking.scheduled_start,
                trainerTimezone,
              )}`
            : 'Private coaching record'
        }
        scrollable
        maxHeight="85%"
        footer={
          <View style={{ gap: spacing.sm }}>
            <Button
              fullWidth
              loading={isSavingSessionNote}
              disabled={
                !hasLoadedSessionNote || !sessionSummary.trim() || isLoadingSessionNote
              }
              onPress={() => {
                if (selectedSessionNoteBooking) {
                  void saveSessionNote(selectedSessionNoteBooking);
                }
              }}
            >
              {sessionNote ? 'Update session notes' : 'Save session notes'}
            </Button>

            <Button
              fullWidth
              variant="ghost"
              disabled={isSavingSessionNote}
              onPress={closeSessionNoteSheet}
            >
              Cancel
            </Button>
          </View>
        }
      >
        <View style={{ gap: spacing.lg }}>
          <View
            style={{
              padding: spacing.md,
              borderRadius: 12,
              backgroundColor: colors.background.secondary,
              gap: spacing.xs,
            }}
          >
            <AppText variant="label" color={colors.text.primary}>
              PRIVATE COACHING NOTES
            </AppText>

            <AppText variant="caption" color={colors.text.secondary}>
              Only you can access these notes. They are not shared with the client.
            </AppText>
          </View>

          {isLoadingSessionNote ? (
            <View
              style={{
                minHeight: 120,
                alignItems: 'center',
                justifyContent: 'center',
                gap: spacing.sm,
              }}
            >
              <ActivityIndicator color={colors.brand.red} />

              <AppText variant="caption" color={colors.text.secondary}>
                Loading session notes...
              </AppText>
            </View>
          ) : sessionNoteError && !hasLoadedSessionNote ? (
            <View style={{ gap: spacing.md }}>
              <AppText variant="body" color={colors.brand.red}>
                {sessionNoteError}
              </AppText>

              {selectedSessionNoteBooking ? (
                <Button
                  fullWidth
                  variant="outline"
                  onPress={() => void loadSessionNote(selectedSessionNoteBooking)}
                >
                  Retry loading notes
                </Button>
              ) : null}
            </View>
          ) : hasLoadedSessionNote ? (
            <>
              <View style={{ gap: spacing.sm }}>
                <AppText variant="label" color={colors.text.primary}>
                  Session summary *
                </AppText>

                <TextInput
                  value={sessionSummary}
                  onChangeText={(value) => {
                    setSessionSummary(value);
                    setSessionNoteError(null);
                  }}
                  placeholder="Summarise the training session"
                  placeholderTextColor={colors.text.tertiary}
                  multiline
                  textAlignVertical="top"
                  accessibilityLabel="Session summary"
                  style={{
                    minHeight: 100,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    borderRadius: 12,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.md,
                    color: colors.text.primary,
                    backgroundColor: colors.background.secondary,
                    fontSize: 14,
                  }}
                />
              </View>

              <View style={{ gap: spacing.sm }}>
                <AppText variant="label" color={colors.text.primary}>
                  Observations
                </AppText>

                <TextInput
                  value={sessionObservations}
                  onChangeText={setSessionObservations}
                  placeholder="Record the client's performance, form or progress"
                  placeholderTextColor={colors.text.tertiary}
                  multiline
                  textAlignVertical="top"
                  accessibilityLabel="Session observations"
                  style={{
                    minHeight: 100,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    borderRadius: 12,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.md,
                    color: colors.text.primary,
                    backgroundColor: colors.background.secondary,
                    fontSize: 14,
                  }}
                />
              </View>

              <View style={{ gap: spacing.sm }}>
                <AppText variant="label" color={colors.text.primary}>
                  Recommendations
                </AppText>

                <TextInput
                  value={sessionRecommendations}
                  onChangeText={setSessionRecommendations}
                  placeholder="Add recommendations or next-session actions"
                  placeholderTextColor={colors.text.tertiary}
                  multiline
                  textAlignVertical="top"
                  accessibilityLabel="Session recommendations"
                  style={{
                    minHeight: 100,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    borderRadius: 12,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.md,
                    color: colors.text.primary,
                    backgroundColor: colors.background.secondary,
                    fontSize: 14,
                  }}
                />
              </View>
            </>
          ) : null}

          {sessionNoteError && hasLoadedSessionNote ? (
            <AppText variant="caption" color={colors.brand.red}>
              {sessionNoteError}
            </AppText>
          ) : null}
        </View>
      </BottomSheet>
    </SafeAreaView>
  );
}
