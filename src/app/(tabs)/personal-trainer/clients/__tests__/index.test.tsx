import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react-native';
import { Alert } from 'react-native';

import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { useTrainerRelationshipMutations } from '@/hooks/chat/useTrainerRelationshipMutations';
import { useTrainerRelationships } from '@/hooks/chat/useTrainerRelationships';
import { createOrGetConversation } from '@/services/chat';
import type { TrainerRelationship } from '@/types/chat';
import { TrainrThemeProvider } from '@/theme/ThemeProvider';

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

jest.mock('@/lib/supabase', () => ({
  supabase: {
    from: jest.fn(),
  },
}));

jest.mock('expo-router', () => ({
  router: {
    push: jest.fn(),
  },
}));

import ClientsScreen from '../index';

const mockedUseAuth = jest.mocked(useAuth);
const mockedUseTrainerRelationships = jest.mocked(useTrainerRelationships);
const mockedUseRelationshipMutations = jest.mocked(
  useTrainerRelationshipMutations,
);
const mockedCreateOrGetConversation = jest.mocked(createOrGetConversation);
const mockedFrom = supabase.from as jest.Mock;

const mockRouterPush = jest.requireMock('expo-router').router.push as jest.Mock;
const alertSpy = jest.spyOn(Alert, 'alert');

const trainerId = 'trainer-123';

const pendingRelationship: TrainerRelationship = {
  id: 'relationship-pending',
  gym_goer_id: 'gym-goer-pending',
  trainer_id: trainerId,
  status: 'pending',
  requested_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
  responded_at: null,
};

const activeRelationship: TrainerRelationship = {
  id: 'relationship-active',
  gym_goer_id: 'gym-goer-active',
  trainer_id: trainerId,
  status: 'active',
  requested_at: '2026-11-28T10:00:00.000Z',
  created_at: '2026-11-28T10:00:00.000Z',
  updated_at: '2026-11-29T10:00:00.000Z',
  responded_at: '2026-11-29T10:00:00.000Z',
};

const declinedRelationship: TrainerRelationship = {
  ...pendingRelationship,
  id: 'relationship-declined',
  gym_goer_id: 'gym-goer-declined',
  status: 'declined',
};

const endedRelationship: TrainerRelationship = {
  ...activeRelationship,
  id: 'relationship-ended',
  gym_goer_id: 'gym-goer-ended',
  status: 'ended',
};

const profileRows = [
  {
    id: 'gym-goer-pending',
    first_name: 'Jordan',
    last_name: 'Pending',
  },
  {
    id: 'gym-goer-active',
    first_name: 'Taylor',
    last_name: 'Active',
  },
  {
    id: 'client-booked',
    first_name: 'Morgan',
    last_name: 'Booked',
  },
];

const mockRequestMutation = {
  mutate: jest.fn(),
  mutateAsync: jest.fn(),
  isPending: false,
};

const mockRespondMutation = {
  mutate: jest.fn(),
  mutateAsync: jest.fn(),
  isPending: false,
};

const mockEndMutation = {
  mutate: jest.fn(),
  mutateAsync: jest.fn(),
  isPending: false,
};

let relationshipQueryState: {
  data: TrainerRelationship[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
};

let bookingRows: Array<{
  id: string;
  gym_goer_id: string;
  status: string;
}>;

function createQuery(response: { data: unknown; error: unknown }) {
  const query: Record<string, any> = {};
  const chain = jest.fn(() => query);

  ['select', 'eq', 'in', 'order'].forEach((method) => {
    query[method] = chain;
  });

  query.then = (
    resolve: (value: typeof response) => unknown,
    reject?: (reason: unknown) => unknown,
  ) => Promise.resolve(response).then(resolve, reject);

  return query;
}

function configureSupabase() {
  mockedFrom.mockImplementation((table: string) => {
    if (table === 'trainer_bookings') {
      return createQuery({
        data: bookingRows,
        error: null,
      });
    }

    if (table === 'profiles') {
      return createQuery({
        data: profileRows,
        error: null,
      });
    }

    if (table === 'gym_goer_fitness_goals') {
      return createQuery({
        data: [],
        error: null,
      });
    }

    throw new Error(`Unexpected table query: ${table}`);
  });
}

function configureRelationships(
  relationships: TrainerRelationship[] = [],
) {
  relationshipQueryState = {
    data: relationships,
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  };

  mockedUseTrainerRelationships.mockImplementation(
    () =>
      ({
        relationshipsQuery: relationshipQueryState,
      }) as unknown as ReturnType<typeof useTrainerRelationships>,
  );
}

function renderScreen() {
  return render(
    <TrainrThemeProvider>
      <ClientsScreen />
    </TrainrThemeProvider>,
  );
}

describe('Trainer Clients screen — coaching relationships', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    bookingRows = [];

    mockedUseAuth.mockReturnValue({
      user: { id: trainerId },
    } as never);

    mockedUseRelationshipMutations.mockReturnValue({
      requestMutation: mockRequestMutation,
      respondMutation: mockRespondMutation,
      endMutation: mockEndMutation,
    } as never);

    mockRespondMutation.mutateAsync.mockResolvedValue(undefined);
    mockEndMutation.mutateAsync.mockResolvedValue(undefined);

    configureRelationships();
    configureSupabase();
  });

  afterEach(async () => {
    await cleanup();
  });

  it('renders incoming pending coaching requests with accept and decline actions', async () => {
    configureRelationships([pendingRelationship]);

    await renderScreen();

    expect(await screen.findByText('COACHING RELATIONSHIPS')).toBeTruthy();
    expect(await screen.findByText('Jordan Pending')).toBeTruthy();
    expect(screen.getByText('Incoming coaching request')).toBeTruthy();
    expect(screen.getAllByText('Pending')).toHaveLength(2);
    expect(
      screen.getByRole('button', {
        name: 'Accept coaching request from Jordan Pending',
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Decline coaching request from Jordan Pending',
      }),
    ).toBeTruthy();
  });

  it('accepts an incoming coaching request', async () => {
    configureRelationships([pendingRelationship]);

    await renderScreen();

    await waitFor(() => {
      expect(screen.getByText('Jordan Pending')).toBeTruthy();
    });

    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Accept coaching request from Jordan Pending',
      }),
    );

    expect(mockRespondMutation.mutateAsync).toHaveBeenCalledWith({
      relationshipId: pendingRelationship.id,
      response: 'accepted',
    });
    expect(alertSpy).toHaveBeenCalledWith(
      'Request accepted',
      'The coaching relationship is now active.',
    );
  });

  it('declines an incoming coaching request', async () => {
    configureRelationships([pendingRelationship]);

    await renderScreen();

    await waitFor(() => {
      expect(screen.getByText('Jordan Pending')).toBeTruthy();
    });

    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Decline coaching request from Jordan Pending',
      }),
    );

    expect(mockRespondMutation.mutateAsync).toHaveBeenCalledWith({
      relationshipId: pendingRelationship.id,
      response: 'declined',
    });
    expect(alertSpy).toHaveBeenCalledWith(
      'Request declined',
      'The coaching request has been declined.',
    );
  });

  it('opens chat for an active coaching relationship', async () => {
    configureRelationships([activeRelationship]);
    mockedCreateOrGetConversation.mockResolvedValue('conversation-123');

    await renderScreen();

    await waitFor(() => {
      expect(screen.getByText('Taylor Active')).toBeTruthy();
    });

    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Message Taylor Active',
      }),
    );

    await waitFor(() => {
      expect(mockedCreateOrGetConversation).toHaveBeenCalledWith(
        activeRelationship.gym_goer_id,
      );
      expect(mockRouterPush).toHaveBeenCalledWith(
        '/(tabs)/chat/conversation-123',
      );
    });
  });

  it('requires confirmation before ending an active relationship', async () => {
    configureRelationships([activeRelationship]);

    await renderScreen();

    await waitFor(() => {
      expect(screen.getByText('Taylor Active')).toBeTruthy();
    });

    await fireEvent.press(
      screen.getByRole('button', {
        name: 'End coaching relationship with Taylor Active',
      }),
    );

    expect(alertSpy).toHaveBeenCalledWith(
      'End coaching relationship?',
      'Are you sure you want to end your coaching relationship with Taylor Active?',
      expect.any(Array),
    );

    expect(mockEndMutation.mutateAsync).not.toHaveBeenCalled();

    const alertButtons = alertSpy.mock.calls.at(-1)?.[2] as Array<{
      text: string;
      onPress?: () => void;
    }>;

    await act(async () => {
      alertButtons[1].onPress?.();
    });

    await waitFor(() => {
      expect(mockEndMutation.mutateAsync).toHaveBeenCalledWith(
        activeRelationship.id,
      );
    });
  });

  it('does not render declined or ended relationships', async () => {
    configureRelationships([
      pendingRelationship,
      activeRelationship,
      declinedRelationship,
      endedRelationship,
    ]);

    await renderScreen();

    expect(await screen.findByText('Jordan Pending')).toBeTruthy();
    expect(await screen.findByText('Taylor Active')).toBeTruthy();
    expect(screen.queryByText('TRAINR member')).toBeNull();
    expect(screen.queryByText('Declined')).toBeNull();
    expect(screen.queryByText('Ended')).toBeNull();
    expect(screen.queryByText('gym-goer-declined')).toBeNull();
    expect(screen.queryByText('gym-goer-ended')).toBeNull();
  });

  it('shows the relationship loading state', async () => {
    relationshipQueryState = {
      data: undefined,
      isLoading: true,
      isError: false,
      refetch: jest.fn(),
    };

    mockedUseTrainerRelationships.mockReturnValue({
      relationshipsQuery: relationshipQueryState,
    } as never);

    await renderScreen();

    expect(
      screen.getByText('Loading coaching relationships...'),
    ).toBeTruthy();
  });

  it('allows retrying when relationship loading fails', async () => {
    const refetch = jest.fn();

    relationshipQueryState = {
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    };

    mockedUseTrainerRelationships.mockReturnValue({
      relationshipsQuery: relationshipQueryState,
    } as never);

    await renderScreen();

    expect(
      screen.getByText('Unable to load coaching relationships.'),
    ).toBeTruthy();

    await fireEvent.press(screen.getByText('Try again'));

    expect(refetch).toHaveBeenCalled();
  });

  it('preserves booking-based client cards and completed session counts', async () => {
    bookingRows = [
      {
        id: 'booking-1',
        gym_goer_id: 'client-booked',
        status: 'completed',
      },
      {
        id: 'booking-2',
        gym_goer_id: 'client-booked',
        status: 'confirmed',
      },
    ];

    configureRelationships([activeRelationship]);

    await renderScreen();

    expect(await screen.findByText('Morgan Booked')).toBeTruthy();
    const clientCard = screen.getByRole('button', {
      name: 'Morgan Booked, Active client',
    });

    expect(within(clientCard).getByText('COMPLETED SESSIONS')).toBeTruthy();
    expect(within(clientCard).getByText('1')).toBeTruthy();
    expect(screen.getByText('YOUR CLIENTS')).toBeTruthy();
    expect(screen.getByText('COACHING RELATIONSHIPS')).toBeTruthy();

    const activeFilter = screen
      .getAllByRole('button', { name: 'Active' })
      .find((button) => !button.props.accessibilityState?.selected);

    expect(activeFilter).toBeTruthy();
    await fireEvent.press(activeFilter!);

    expect(screen.getByText('Morgan Booked')).toBeTruthy();
    expect(screen.getByText('Taylor Active')).toBeTruthy();
  });
});
