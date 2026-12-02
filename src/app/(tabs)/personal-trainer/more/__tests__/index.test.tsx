import { fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import TrainerProfileScreen from '../index';
import { TrainrThemeProvider } from '@/theme';

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: () => ({
    user: {
      email: 'trainer@example.com',
      user_metadata: { full_name: 'Test Trainer' },
    },
    signOut: jest.fn(),
  }),
}));

describe('Personal trainer profile Messages navigation', () => {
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
          <TrainerProfileScreen />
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
        'Chat with your clients and manage your conversations.',
      ),
    ).toBeTruthy();

    fireEvent.press(messagesButton);

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/chat');
  });
});
