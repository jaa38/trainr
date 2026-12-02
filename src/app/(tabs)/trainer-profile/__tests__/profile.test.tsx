import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAuth } from '@/providers/AuthProvider';
import { useTrainerRelationshipMutations } from '@/hooks/chat/useTrainerRelationshipMutations';
import { useTrainerRelationships } from '@/hooks/chat/useTrainerRelationships';
import {
  createOrGetConversation,
} from '@/services/chat';
import { discoverPublishedTrainers } from '@/services/trainer-discovery';
import {
  getTrainerProfileExtras,
  getTrainerReviews,
} from '@/services/trainer-reviews';
import { TrainrThemeProvider } from '@/theme/ThemeProvider';

jest.mock('expo-router', () => {
  const React = require('react');

  return {
    router: {
      push: jest.fn(),
      back: jest.fn(),
      replace: jest.fn(),
      canGoBack: jest.fn(() => false),
    },
    useLocalSearchParams: () => ({ id: 'trainer-123' }),
    useFocusEffect: (callback: () => void) =>
      React.useEffect(() => callback(), [callback]),
  };
});

const mockPush = jest.requireMock('expo-router').router.push as jest.Mock;
const mockBack = jest.requireMock('expo-router').router.back as jest.Mock;
const mockReplace = jest.requireMock('expo-router').router.replace as jest.Mock;

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/hooks/chat/useTrainerRelationships', () => ({
  useTrainerRelationships: jest.fn(),
}));

jest.mock('@/hooks/chat/useTrainerRelationshipMutations', () => ({
  useTrainerRelationshipMutations: jest.fn(),
}));

jest.mock('@/services/chat', () => ({
  createOrGetConversation: jest.fn(),
}));

jest.mock('@/services/trainer-discovery', () => ({
  discoverPublishedTrainers: jest.fn(),
}));

jest.mock('@/services/trainer-reviews', () => ({
  getTrainerProfileExtras: jest.fn(),
  getTrainerReviews: jest.fn(),
}));

import TrainerProfileScreen from '../[id]';

const mockedUseAuth = jest.mocked(useAuth);
const mockedUseTrainerRelationships = jest.mocked(useTrainerRelationships);
const mockedUseTrainerRelationshipMutations = jest.mocked(
  useTrainerRelationshipMutations,
);
const mockedCreateOrGetConversation = jest.mocked(createOrGetConversation);
const mockedDiscoverPublishedTrainers = jest.mocked(discoverPublishedTrainers);
const mockedGetTrainerProfileExtras = jest.mocked(getTrainerProfileExtras);
const mockedGetTrainerReviews = jest.mocked(getTrainerReviews);

const trainer = {
  trainer_id: 'trainer-123',
  first_name: 'Jordan',
  last_name: 'Smith',
  avatar_url: null,
  professional_bio: 'Strength and conditioning coach.',
  qualifications: [],
  specialities: ['Strength training'],
  years_experience: 5,
  location: 'Lagos',
  coaching_approach: 'Progressive, practical coaching.',
  certifications: [],
  session_rate: null,
  currency: 'NGN',
  session_duration_minutes: null,
  session_rates: [],
  availability: null,
  timezone: 'Africa/Lagos',
};

const relationship = (
  status: 'pending' | 'active' | 'declined' | 'ended',
) => ({
  id: 'relationship-123',
  gym_goer_id: 'gym-goer-123',
  trainer_id: 'trainer-123',
  status,
  requested_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
  responded_at: null,
});

const refetch = jest.fn();
const mutate = jest.fn();

let relationshipQueryState: {
  data: ReturnType<typeof relationship>[] | undefined;
  isPending: boolean;
  isError: boolean;
  refetch: jest.Mock;
};

let account: {
  user: { id: string } | null;
  profile: { role: 'gym_goer' | 'trainer' } | null;
};

async function renderScreen() {
  const result = await render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      <TrainrThemeProvider>
        <TrainerProfileScreen />
      </TrainrThemeProvider>
    </SafeAreaProvider>,
  );

  await waitFor(() => {
    expect(result.getByText('Jordan Smith')).toBeTruthy();
  });

  return result;
}

describe('Trainer profile relationship actions', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();

    account = {
      user: { id: 'gym-goer-123' },
      profile: { role: 'gym_goer' },
    };

    relationshipQueryState = {
      data: [],
      isPending: false,
      isError: false,
      refetch,
    };

    mockedUseAuth.mockReturnValue(
      account as ReturnType<typeof useAuth>,
    );

    mockedUseTrainerRelationships.mockImplementation(
      () =>
        ({
          relationshipsQuery: relationshipQueryState,
        }) as unknown as ReturnType<typeof useTrainerRelationships>,
    );

    mockedUseTrainerRelationshipMutations.mockReturnValue({
      requestMutation: {
        mutate,
        isPending: false,
      },
      respondMutation: {
        mutate: jest.fn(),
        isPending: false,
      },
      endMutation: {
        mutate: jest.fn(),
        isPending: false,
      },
    } as unknown as ReturnType<typeof useTrainerRelationshipMutations>);

    mockedDiscoverPublishedTrainers.mockResolvedValue([trainer]);
    mockedGetTrainerProfileExtras.mockResolvedValue(null as never);
    mockedGetTrainerReviews.mockResolvedValue([]);
    mockedCreateOrGetConversation.mockResolvedValue(
      'conversation-123',
    );

    alertSpy = jest
      .spyOn(Alert, 'alert')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    alertSpy.mockRestore();
  });

  it('shows the relationship request action when no relationship exists', async () => {
    const { getByText } = await renderScreen();

    expect(getByText('Coaching relationship')).toBeTruthy();
    expect(getByText('Request coaching relationship')).toBeTruthy();
    expect(
      getByText(
        'A completed session with this trainer is required before you can send a request.',
      ),
    ).toBeTruthy();
  });

  it('asks for confirmation before sending a relationship request', async () => {
    const { getByText } = await renderScreen();

    fireEvent.press(getByText('Request coaching relationship'));

    expect(alertSpy).toHaveBeenCalledWith(
      'Request coaching relationship',
      expect.stringContaining('completed a session'),
      expect.any(Array),
    );

    expect(mutate).not.toHaveBeenCalled();
  });

  it('shows a pending state and hides the request action', async () => {
    relationshipQueryState.data = [relationship('pending')];

    const { getByText, queryByText } = await renderScreen();

    expect(getByText('Request pending')).toBeTruthy();
    expect(
      getByText('Your request is waiting for the trainer’s response.'),
    ).toBeTruthy();
    expect(queryByText('Request coaching relationship')).toBeNull();
  });

  it('opens the conversation for an active relationship', async () => {
    relationshipQueryState.data = [relationship('active')];

    const { getByText } = await renderScreen();

    await act(async () => {
      fireEvent.press(getByText('Message trainer'));

      await waitFor(() => {
        expect(mockPush).toHaveBeenCalledWith(
          '/(tabs)/chat/conversation-123',
        );
      });
    });

    expect(mockedCreateOrGetConversation).toHaveBeenCalledWith(
      'trainer-123',
    );
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('allows a new request action after a declined relationship', async () => {
    relationshipQueryState.data = [relationship('declined')];

    const { getByText } = await renderScreen();

    expect(getByText('Request coaching relationship')).toBeTruthy();
  });

  it('allows a new request action after an ended relationship', async () => {
    relationshipQueryState.data = [relationship('ended')];

    const { getByText } = await renderScreen();

    expect(getByText('Request coaching relationship')).toBeTruthy();
  });

  it('shows a retry action when relationship status cannot be loaded', async () => {
    relationshipQueryState = {
      data: undefined,
      isPending: false,
      isError: true,
      refetch,
    };

    const { getByText } = await renderScreen();

    expect(
      getByText('Unable to check your relationship status.'),
    ).toBeTruthy();

    fireEvent.press(getByText('Try again'));

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('does not show gym-goer relationship actions to trainer accounts', async () => {
    account = {
      user: { id: 'trainer-viewer-123' },
      profile: { role: 'trainer' },
    };

    mockedUseAuth.mockReturnValue(
      account as ReturnType<typeof useAuth>,
    );

    const { queryByText } = await renderScreen();

    expect(queryByText('Coaching relationship')).toBeNull();
    expect(queryByText('Request coaching relationship')).toBeNull();
    expect(queryByText('Message trainer')).toBeNull();
  });

  it('does not show gym-goer relationship actions when signed out', async () => {
    account = {
      user: null,
      profile: null,
    };

    mockedUseAuth.mockReturnValue(
      account as ReturnType<typeof useAuth>,
    );

    const { queryByText } = await renderScreen();

    expect(queryByText('Coaching relationship')).toBeNull();
    expect(queryByText('Request coaching relationship')).toBeNull();
  });
});
