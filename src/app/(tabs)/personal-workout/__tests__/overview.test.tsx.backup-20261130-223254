import { render, waitFor } from '@testing-library/react-native';
import PersonalWorkoutOverviewScreen from '../index';

import { getFitnessGoals } from '@/services/fitness-goals';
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
});
