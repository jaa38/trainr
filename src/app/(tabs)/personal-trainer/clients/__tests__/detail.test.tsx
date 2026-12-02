import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { useSharedAchievements } from '@/hooks/trainer/useSharedAchievements';
import {
  getClientWorkoutAssignments,
} from '@/services/workout-assignments';
import { getPublishedWorkoutPlans } from '@/services/workout-plans';
import { getTrainerFeedback } from '@/services/trainer-feedback';
import { getTrainerSessionNotes } from '@/services/trainer-session-notes';
import { TrainrThemeProvider } from '@/theme/ThemeProvider';

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/hooks/trainer/useSharedAchievements', () => ({
  useSharedAchievements: jest.fn(),
}));

jest.mock('@/lib/supabase', () => ({
  supabase: {
    from: jest.fn(),
    rpc: jest.fn(),
  },
}));

jest.mock('@/services/workout-assignments', () => ({
  getClientWorkoutAssignments: jest.fn(),
  assignWorkoutPlan: jest.fn(),
}));

jest.mock('@/services/workout-plans', () => ({
  getPublishedWorkoutPlans: jest.fn(),
}));

jest.mock('@/services/trainer-feedback', () => ({
  getTrainerFeedback: jest.fn(),
  createTrainerFeedback: jest.fn(),
  updateTrainerFeedback: jest.fn(),
}));

jest.mock('@/services/trainer-session-notes', () => ({
  getTrainerSessionNotes: jest.fn(),
}));

jest.mock('expo-router', () => {
  const React = require('react');

  return {
    useLocalSearchParams: () => ({ clientId: 'client-123' }),
    useRouter: () => ({
      back: jest.fn(),
      push: jest.fn(),
    }),
    useFocusEffect: (callback: () => void) => {
      React.useEffect(() => callback(), [callback]);
    },
  };
});

import ClientDetailScreen from '../[clientId]';

const mockedUseAuth = jest.mocked(useAuth);
const mockedUseSharedAchievements = jest.mocked(useSharedAchievements);

const mockedFrom = supabase.from as jest.Mock;
const mockedRpc = supabase.rpc as jest.Mock;

const mockedAssignments = jest.mocked(getClientWorkoutAssignments);
const mockedPlans = jest.mocked(getPublishedWorkoutPlans);
const mockedFeedback = jest.mocked(getTrainerFeedback);
const mockedSessionNotes = jest.mocked(getTrainerSessionNotes);

const mockRefetchAchievements = jest.fn();

const clientProfile = {
  id: 'client-123',
  first_name: 'Jordan',
  last_name: 'Smith',
};

const personalRecordAchievement = {
  share_id: 'share-record-1',
  owner_id: 'client-123',
  achievement_type: 'personal_record' as const,
  achievement_snapshot: {
    achievement_type: 'personal_record' as const,
    title: 'Bench Press',
    record_type: 'max_weight' as const,
    record_value: 100,
    measurement_unit: 'kg' as const,
    exercise_category: 'strength' as const,
    source_category: 'shared',
    achieved_at: '2026-11-20T10:00:00.000Z',
    comparison_distance_meters: null,
  },
  shared_at: '2026-11-21T10:00:00.000Z',
  client_first_name: 'Jordan',
  client_last_name: 'Smith',
  client_avatar_url: null,
};

const completedGoalAchievement = {
  share_id: 'share-goal-1',
  owner_id: 'client-123',
  achievement_type: 'completed_goal' as const,
  achievement_snapshot: {
    achievement_type: 'completed_goal' as const,
    title: '100kg Bench Press',
    goal_type: 'strength_target' as const,
    target_value: 100,
    current_value: 100,
    measurement_unit: 'kg',
    start_date: '2026-10-01',
    target_date: '2026-11-20',
    achieved_at: '2026-11-20T10:00:00.000Z',
  },
  shared_at: '2026-11-21T10:00:00.000Z',
  client_first_name: 'Jordan',
  client_last_name: 'Smith',
  client_avatar_url: null,
};

function createQuery(response: {
  data: unknown;
  error: unknown;
}) {
  const query: Record<string, any> = {};

  const chain = jest.fn(() => query);

  ['select', 'eq', 'order'].forEach((method) => {
    query[method] = chain;
  });

  query.maybeSingle = jest.fn().mockResolvedValue(response);

  query.then = (
    resolve: (value: typeof response) => unknown,
    reject?: (reason: unknown) => unknown,
  ) => Promise.resolve(response).then(resolve, reject);

  return query;
}

function configureClientData() {
  mockedFrom.mockImplementation((table: string) => {
    if (table === 'profiles') {
      return createQuery({
        data: clientProfile,
        error: null,
      });
    }

    if (table === 'trainer_bookings') {
      return createQuery({
        data: [],
        error: null,
      });
    }

    throw new Error(`Unexpected table query: ${table}`);
  });

  mockedRpc.mockResolvedValue({
    data: [],
    error: null,
  });

  mockedAssignments.mockResolvedValue([]);
  mockedPlans.mockResolvedValue([]);
  mockedFeedback.mockResolvedValue([]);
  mockedSessionNotes.mockResolvedValue([]);
}

function configureAchievements(
  overrides: Partial<{
    data: Array<
      typeof personalRecordAchievement | typeof completedGoalAchievement
    >;
    isLoading: boolean;
    isError: boolean;
  }> = {},
) {
  mockedUseSharedAchievements.mockReturnValue({
    data: [],
    isLoading: false,
    isError: false,
    refetch: mockRefetchAchievements,
  } as never);

  mockedUseSharedAchievements.mockReturnValue({
    data: [],
    isLoading: false,
    isError: false,
    refetch: mockRefetchAchievements,
    ...overrides,
  } as never);
}

function renderScreen() {
  return render(
    <TrainrThemeProvider>
      <ClientDetailScreen />
    </TrainrThemeProvider>,
  );
}

async function openAchievementsTab() {
  await waitFor(() => {
    expect(screen.getByText('Jordan Smith')).toBeTruthy();
  });

  fireEvent.press(screen.getByText('Achievements'));

  await waitFor(() => {
    expect(screen.getByText('SHARED ACHIEVEMENTS')).toBeTruthy();
  });
}

describe('Trainer client detail — shared achievements', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      user: { id: 'trainer-123' },
    } as never);

    configureClientData();
    configureAchievements();
  });

  it('renders shared personal records and completed goals', async () => {
    configureAchievements({
      data: [
        personalRecordAchievement,
        completedGoalAchievement,
      ],
    });

    renderScreen();

    await openAchievementsTab()

    expect(screen.getByText('SHARED ACHIEVEMENTS')).toBeTruthy();
    expect(screen.getByText('PERSONAL RECORD')).toBeTruthy();
    expect(screen.getByText('Bench Press')).toBeTruthy();
    expect(screen.getByText('100 kg')).toBeTruthy();

    expect(screen.getByText('COMPLETED GOAL')).toBeTruthy();
    expect(screen.getByText('100kg Bench Press')).toBeTruthy();
    expect(screen.getByText('Target: 100 kg')).toBeTruthy();
    expect(screen.getByText('Recorded value: 100 kg')).toBeTruthy();
  });

  it('only displays achievements belonging to the selected client', async () => {
    const anotherClientsAchievement = {
      ...personalRecordAchievement,
      share_id: 'share-other-client',
      owner_id: 'another-client',
      achievement_snapshot: {
        ...personalRecordAchievement.achievement_snapshot,
        title: 'Should not be visible',
      },
    };

    configureAchievements({
      data: [
        personalRecordAchievement,
        anotherClientsAchievement,
      ],
    });

    renderScreen();

    await openAchievementsTab()

    expect(screen.getByText('Bench Press')).toBeTruthy();
    expect(screen.queryByText('Should not be visible')).toBeNull();
  });

  it('shows an empty state when the client has no shared achievements', async () => {
    configureAchievements({ data: [] });

    renderScreen();

    await openAchievementsTab()

    expect(screen.getByText('No shared achievements yet')).toBeTruthy();
  });

  it('shows a loading state while achievements are being fetched', async () => {
    configureAchievements({
      data: [],
      isLoading: true,
    });

    renderScreen();

    await openAchievementsTab()

    expect(screen.getByText('Loading shared achievements...')).toBeTruthy();
  });

  it('shows an error state and allows retrying the achievements query', async () => {
    configureAchievements({
      data: [],
      isError: true,
    });

    renderScreen();

    await openAchievementsTab()

    expect(
      screen.getByText("We couldn't load this client's shared achievements."),
    ).toBeTruthy();

    fireEvent.press(screen.getByText('Try again'));

    expect(mockRefetchAchievements).toHaveBeenCalledTimes(1);
  });
});
