import { fireEvent, render, waitFor } from '@testing-library/react-native';
import PersonalWorkoutOverviewScreen from '../index';

import { getFitnessGoals } from '@/services/fitness-goals';
import { Alert } from 'react-native';
import { getPersonalRecordsWithExerciseNames } from '@/services/personal-records';
import { getPersonalWorkoutHistory } from '@/services/personal-workouts';
import type { PersonalWorkoutStatistics } from '@/services/workout-statistics';
import { getPersonalWorkoutStatistics } from '@/services/workout-statistics';
import { TrainrThemeProvider } from '@/theme/ThemeProvider';
import { SafeAreaProvider } from 'react-native-safe-area-context';

jest.mock('lucide-react-native', () => ({
  ArrowLeft: jest.fn(() => null),
  Dumbbell: jest.fn(() => null),
  Flag: jest.fn(() => null),
  SlidersHorizontal: jest.fn(() => null),
  Trophy: jest.fn(() => null),
  TrendingUp: jest.fn(() => null),
}));

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');

  return {
    router: {
      back: jest.fn(),
      push: jest.fn(),
    },
    useFocusEffect: (callback: () => void) => {
      React.useEffect(() => callback(), [callback]);
    },
  };
});

const mockAuthState = {
  user: { id: 'user-123' },
  profile: { role: 'gym_goer' },
};

const mockTrainerState = {
  data: [] as Array<{
    trainer_id: string;
    first_name: string | null;
    last_name: string | null;
    avatar_url: string | null;
    avatarUrl: string | null;
  }>,
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
};

const mockAchievementSharesState = {
  data: [] as Array<{
    id: string;
    owner_id: string;
    trainer_id: string;
    achievement_type: string;
    source_id: string;
    revoked_at: string | null;
  }>,
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
};

const mockShareMutation = {
  mutateAsync: jest.fn(),
  isPending: false,
};

const mockRevokeMutation = {
  mutateAsync: jest.fn(),
  isPending: false,
};

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: () => mockAuthState,
}));

jest.mock('@/hooks/gym-goer/useProgressPhotoSharing', () => ({
  useEligibleProgressPhotoTrainers: () => mockTrainerState,
}));

jest.mock('@/hooks/gym-goer/useAchievementSharing', () => ({
  useAchievementShares: () => mockAchievementSharesState,
  useAchievementShareMutations: () => ({
    shareMutation: mockShareMutation,
    revokeMutation: mockRevokeMutation,
  }),
}));

jest.mock('@/services/fitness-goals', () => ({
  getFitnessGoals: jest.fn(),
}));

jest.mock('@/services/personal-records', () => ({
  getPersonalRecords: jest.fn(),
  getPersonalRecordsWithExerciseNames: jest.fn(),
}));

jest.mock('@/services/personal-workouts', () => ({
  getPersonalWorkoutHistory: jest.fn(),
}));

jest.mock('@/services/workout-statistics', () => ({
  getPersonalWorkoutStatistics: jest.fn(),
}));

const mockedGetGoals = jest.mocked(getFitnessGoals);
const mockedGetRecords = jest.mocked(getPersonalRecordsWithExerciseNames);
const mockedGetHistory = jest.mocked(getPersonalWorkoutHistory);
const mockedGetStatistics = jest.mocked(getPersonalWorkoutStatistics);

const statistics: PersonalWorkoutStatistics = {
  completedWorkoutCount: 24,
  recordedDurationSeconds: 5400,
  averageDurationSeconds: 1800,
  workoutsWithRecordedDuration: 3,
  workoutsThisWeek: 4,
  workoutsThisMonth: 12,
  activeDaysThisWeek: 3,
  activeDaysThisMonth: 8,
};

async function renderScreen() {
  const rendered = render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      <TrainrThemeProvider>
        <PersonalWorkoutOverviewScreen />
      </TrainrThemeProvider>
    </SafeAreaProvider>,
  );

  return rendered;
}

describe('Personal Workout Overview dashboard', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedGetGoals.mockResolvedValue([]);
    mockedGetRecords.mockResolvedValue([]);
    mockedGetHistory.mockResolvedValue([]);
    mockedGetStatistics.mockResolvedValue(statistics);

    mockAuthState.user = { id: 'user-123' };
    mockAuthState.profile = { role: 'gym_goer' };

    mockTrainerState.data = [];
    mockTrainerState.isLoading = false;
    mockTrainerState.isError = false;
    mockTrainerState.refetch.mockReset();

    mockAchievementSharesState.data = [];
    mockAchievementSharesState.isLoading = false;
    mockAchievementSharesState.isError = false;
    mockAchievementSharesState.refetch.mockReset();

    mockShareMutation.mutateAsync.mockReset();
    mockShareMutation.mutateAsync.mockResolvedValue({});
    mockShareMutation.isPending = false;

    mockRevokeMutation.mutateAsync.mockReset();
    mockRevokeMutation.mutateAsync.mockResolvedValue({});
    mockRevokeMutation.isPending = false;
  });

  it('displays the total recorded workout duration', async () => {
    const { getByText } = await renderScreen();

    await waitFor(() => {
      expect(getByText('Total recorded duration')).toBeTruthy();
      expect(getByText('90 min')).toBeTruthy();
      expect(getByText('Across 3 workouts with recorded duration')).toBeTruthy();
    });
  });

  it('displays weekly workout activity and active days', async () => {
    const { getByText } = await renderScreen();

    await waitFor(() => {
      expect(getByText('This week')).toBeTruthy();
      expect(getByText('4')).toBeTruthy();
      expect(getByText('3 active days')).toBeTruthy();
    });
  });

  it('displays monthly workout activity and active days', async () => {
    const { getByText } = await renderScreen();

    await waitFor(() => {
      expect(getByText('This month')).toBeTruthy();
      expect(getByText('12')).toBeTruthy();
      expect(getByText('8 active days')).toBeTruthy();
    });
  });

  it('does not treat missing recorded duration as zero', async () => {
    mockedGetStatistics.mockResolvedValue({
      ...statistics,
      recordedDurationSeconds: null,
      averageDurationSeconds: null,
      workoutsWithRecordedDuration: 0,
    });

    const { getByText } = await renderScreen();

    await waitFor(() => {
      expect(getByText('Duration not recorded')).toBeTruthy();
      expect(getByText('Across 0 workouts with recorded duration')).toBeTruthy();
    });
  });

  it('shows an error when workout statistics cannot be loaded', async () => {
    mockedGetStatistics.mockRejectedValue(
      new Error('Unable to load your workout statistics.'),
    );

    const { getByText } = await renderScreen();

    await waitFor(() => {
      expect(getByText('Unable to load your workout statistics.')).toBeTruthy();
    });
  });

  it('loads personal workout statistics when the overview is focused', async () => {
    await renderScreen();

    await waitFor(() => {
      expect(mockedGetStatistics).toHaveBeenCalledTimes(1);
    });
  });

  it('shares a personal record using its underlying workout set ID', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    mockedGetRecords.mockResolvedValue([
      {
        id: 'synthetic-record-id',
        user_id: 'user-123',
        workout_set_id: 'workout-set-456',
        exercise_name: 'Bench Press',
        record_type: 'max_weight',
        record_value: 80,
        measurement_unit: 'kg',
        achieved_at: '2026-11-30T10:00:00.000Z',
      } as never,
    ]);

    mockTrainerState.data = [
      {
        trainer_id: 'trainer-123',
        first_name: 'Alex',
        last_name: 'Morgan',
        avatar_url: null,
        avatarUrl: null,
      },
    ];

    const { findAllByRole, findByRole, findByText } = await renderScreen();

    const recordShareButtons = await findAllByRole('button', {
      name: 'Share achievement',
    });

    fireEvent(recordShareButtons[0], 'click', {
      nativeEvent: { pageX: 0, pageY: 0 },
    });

    expect(await findByText('Share personal record')).toBeTruthy();

    const trainerButton = await findByRole('button', {
      name: 'Alex Morgan',
    });

    fireEvent(trainerButton, 'click', {
      nativeEvent: { pageX: 0, pageY: 0 },
    });

    const shareButtons = await findAllByRole('button', {
      name: 'Share achievement',
    });

    fireEvent(shareButtons[shareButtons.length - 1], 'click', {
      nativeEvent: { pageX: 0, pageY: 0 },
    });

    const confirmation = alertSpy.mock.calls.find(
      (call) => call[0] === 'Share personal record?',
    );

    expect(confirmation).toBeTruthy();

    const alertButtons = confirmation?.[2] as Array<{
      text: string;
      onPress?: () => void | Promise<void>;
    }>;

    const confirmButton = alertButtons.find(
      (button) => button.text === 'Share achievement',
    );

    expect(confirmButton).toBeTruthy();
    await confirmButton?.onPress?.();

    await waitFor(() => {
      expect(mockShareMutation.mutateAsync).toHaveBeenCalledWith({
        achievement_type: 'personal_record',
        source_id: 'workout-set-456',
        trainer_id: 'trainer-123',
      });
    });

    expect(mockShareMutation.mutateAsync).not.toHaveBeenCalledWith(
      expect.objectContaining({ source_id: 'synthetic-record-id' }),
    );

    alertSpy.mockRestore();
  });


  it('hides personal-record sharing controls from trainer accounts', async () => {
    mockAuthState.profile = { role: 'trainer' };

    mockedGetRecords.mockResolvedValue([
      {
        id: 'synthetic-record-id',
        user_id: 'user-123',
        workout_set_id: 'workout-set-456',
        exercise_name: 'Bench Press',
        record_type: 'max_weight',
        record_value: 80,
        measurement_unit: 'kg',
        achieved_at: '2026-11-30T10:00:00.000Z',
      } as never,
    ]);

    const { findByText, queryByRole } = await renderScreen();

    expect(await findByText('Bench Press')).toBeTruthy();
    expect(queryByRole('button', { name: 'Share achievement' })).toBeNull();
  });

  it('hides personal-record sharing controls when the record belongs to another user', async () => {
    mockAuthState.user = { id: 'user-123' };

    mockedGetRecords.mockResolvedValue([
      {
        id: 'synthetic-record-id',
        user_id: 'different-user',
        workout_set_id: 'workout-set-456',
        exercise_name: 'Bench Press',
        record_type: 'max_weight',
        record_value: 80,
        measurement_unit: 'kg',
        achieved_at: '2026-11-30T10:00:00.000Z',
      } as never,
    ]);

    const { findByText, queryByRole } = await renderScreen();

    expect(await findByText('Bench Press')).toBeTruthy();
    expect(queryByRole('button', { name: 'Share achievement' })).toBeNull();
  });

  it('prevents selecting a trainer who already has access to the personal record', async () => {
    mockedGetRecords.mockResolvedValue([
      {
        id: 'synthetic-record-id',
        user_id: 'user-123',
        workout_set_id: 'workout-set-456',
        exercise_name: 'Bench Press',
        record_type: 'max_weight',
        record_value: 80,
        measurement_unit: 'kg',
        achieved_at: '2026-11-30T10:00:00.000Z',
      } as never,
    ]);

    mockTrainerState.data = [
      {
        trainer_id: 'trainer-123',
        first_name: 'Alex',
        last_name: 'Morgan',
        avatar_url: null,
        avatarUrl: null,
      },
    ];

    mockAchievementSharesState.data = [
      {
        id: 'share-123',
        owner_id: 'user-123',
        trainer_id: 'trainer-123',
        achievement_type: 'personal_record',
        source_id: 'workout-set-456',
        revoked_at: null,
      },
    ];

    const { findAllByRole, findByRole } = await renderScreen();

    const recordShareButtons = await findAllByRole('button', {
      name: 'Share achievement',
    });

    fireEvent(recordShareButtons[0], 'click', {
      nativeEvent: { pageX: 0, pageY: 0 },
    });

    const trainerButton = await findByRole('button', {
      name: 'Alex Morgan, already shared',
    });

    expect(trainerButton.props.accessibilityState?.disabled).toBe(true);

    fireEvent(trainerButton, 'click', {
      nativeEvent: { pageX: 0, pageY: 0 },
    });

    expect(mockShareMutation.mutateAsync).not.toHaveBeenCalled();
  });

  it('allows the owner to revoke an existing personal-record share', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    mockedGetRecords.mockResolvedValue([
      {
        id: 'synthetic-record-id',
        user_id: 'user-123',
        workout_set_id: 'workout-set-456',
        exercise_name: 'Bench Press',
        record_type: 'max_weight',
        record_value: 80,
        measurement_unit: 'kg',
        achieved_at: '2026-11-30T10:00:00.000Z',
      } as never,
    ]);

    mockTrainerState.data = [
      {
        trainer_id: 'trainer-123',
        first_name: 'Alex',
        last_name: 'Morgan',
        avatar_url: null,
        avatarUrl: null,
      },
    ];

    mockAchievementSharesState.data = [
      {
        id: 'share-123',
        owner_id: 'user-123',
        trainer_id: 'trainer-123',
        achievement_type: 'personal_record',
        source_id: 'workout-set-456',
        revoked_at: null,
      },
    ];

    const { findByRole, findByText } = await renderScreen();

    expect(await findByText('Shared with Alex Morgan')).toBeTruthy();

    const revokeButton = await findByRole('button', { name: 'Revoke' });

    fireEvent(revokeButton, 'click', {
      nativeEvent: { pageX: 0, pageY: 0 },
    });

    const confirmation = alertSpy.mock.calls.find(
      (call) => call[0] === 'Revoke achievement access?',
    );

    expect(confirmation).toBeTruthy();

    const alertButtons = confirmation?.[2] as Array<{
      text: string;
      onPress?: () => void | Promise<void>;
    }>;

    const confirmButton = alertButtons.find(
      (button) => button.text === 'Revoke access',
    );

    expect(confirmButton).toBeTruthy();
    await confirmButton?.onPress?.();

    await waitFor(() => {
      expect(mockRevokeMutation.mutateAsync).toHaveBeenCalledWith('share-123');
    });

    alertSpy.mockRestore();
  });

});
