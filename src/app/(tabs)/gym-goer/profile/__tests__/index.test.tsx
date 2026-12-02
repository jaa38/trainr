import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import GymGoerProfileScreen from '../index';
import { TrainrThemeProvider } from '@/theme';

jest.mock('expo-router', () => ({
  router: {
    push: jest.fn(),
  },
}));

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: () => ({
    user: {
      email: 'gymgoer@example.com',
      user_metadata: { full_name: 'Test Gym Goer' },
    },
    profile: {
      first_name: 'Test',
      last_name: 'Gym Goer',
    },
    signOut: jest.fn(),
  }),
}));

describe('Gym-goer profile Messages navigation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('displays the Messages card and navigates to Chat when pressed', async () => {
    await render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        }}
      >
        <TrainrThemeProvider mode="light">
          <GymGoerProfileScreen />
        </TrainrThemeProvider>
      </SafeAreaProvider>,
    );

    const messagesButton = screen.getByRole('button', {
      name: 'Open messages',
    });

    expect(messagesButton).toBeTruthy();
    expect(screen.getByText('Messages')).toBeTruthy();
    expect(
      screen.getByText(
        'Chat with your trainers and manage your conversations.',
      ),
    ).toBeTruthy();

    fireEvent.press(messagesButton);

    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith('/(tabs)/chat');
  });
});
