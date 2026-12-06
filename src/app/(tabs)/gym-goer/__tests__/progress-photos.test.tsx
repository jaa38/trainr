import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

import { useAuth } from '@/providers/AuthProvider';
import { useProgressPhotos } from '@/hooks/gym-goer/useProgressPhotos';
import {
  getProgressPhotoLayoutPreference,
  setProgressPhotoLayoutPreference,
} from '@/services/progress-photo-preferences';
import { getLocalProgressDate } from '@/services/progress-photos';
import { TrainrThemeProvider } from '@/theme/ThemeProvider';

jest.mock('expo-router', () => ({
  router: {
    back: jest.fn(),
  },
}));

jest.mock('expo-image', () => ({
  Image: () => null,
}));

jest.mock('lucide-react-native', () => {
  const React = require('react');
  const { View } = require('react-native');

  const Icon = () => React.createElement(View);

  return {
    ArrowLeft: Icon,
    ArrowLeftRight: Icon,
    CalendarDays: Icon,
    Camera: Icon,
    Grid2X2: Icon,
    Images: Icon,
    List: Icon,
    LockKeyhole: Icon,
    Trash2: Icon,
  };
});

jest.mock('@/providers/AuthProvider', () => ({
  useAuth: jest.fn(),
}));

jest.mock('@/hooks/gym-goer/useProgressPhotos', () => ({
  useProgressPhotos: jest.fn(),
}));

jest.mock('@/hooks/gym-goer/useProgressPhotoSharing', () => ({
  useEligibleProgressPhotoTrainers: jest.fn(() => ({
    data: [],
    isLoading: false,
    isError: false,
  })),
  useProgressPhotoShares: jest.fn(() => ({
    data: [],
    isLoading: false,
    isError: false,
  })),
  useProgressPhotoShareMutations: jest.fn(() => ({
    shareMutation: {
      mutateAsync: jest.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    revokeMutation: {
      mutateAsync: jest.fn().mockResolvedValue(undefined),
      isPending: false,
    },
  })),
}));

jest.mock('@/services/progress-photo-preferences', () => ({
  getProgressPhotoLayoutPreference: jest.fn(),
  setProgressPhotoLayoutPreference: jest.fn(),
}));

jest.mock('@/services/progress-photos', () => ({
  getLocalProgressDate: jest.fn(),
}));

jest.mock('@/components/BottomSheet', () => {
  const React = require('react');
  const { View, Text } = require('react-native');

  return {
    BottomSheet: ({
      visible,
      title,
      subtitle,
      children,
      footer,
    }: {
      visible: boolean;
      title: string;
      subtitle?: string;
      children: React.ReactNode;
      footer?: React.ReactNode;
    }) =>
      visible
        ? React.createElement(
            View,
            null,
            React.createElement(Text, null, title),
            subtitle
              ? React.createElement(Text, null, subtitle)
              : null,
            children,
            footer,
          )
        : null,
  };
});

import ProgressPhotosScreen from '../../progress-photos';

const mockedUseAuth = jest.mocked(useAuth);
const mockedUseProgressPhotos = jest.mocked(useProgressPhotos);
const mockedGetLayout = jest.mocked(getProgressPhotoLayoutPreference);
const mockedSetLayout = jest.mocked(setProgressPhotoLayoutPreference);
const mockedGetLocalDate = jest.mocked(getLocalProgressDate);

const photo = {
  id: 'photo-1',
  user_id: 'gym-goer-123',
  storage_path: 'gym-goer-123/photo-1.jpg',
  progress_date: '2026-11-20',
  caption: 'First progress check-in',
  deleted_at: null,
  created_at: '2026-11-20T10:00:00.000Z',
  updated_at: '2026-11-20T10:00:00.000Z',
  signedUrl: 'https://example.com/photo.jpg',
  imageError: false,
};

const secondPhoto = {
  ...photo,
  id: 'photo-2',
  storage_path: 'gym-goer-123/photo-2.jpg',
  progress_date: '2026-11-21',
  caption: 'Second progress check-in',
  signedUrl: 'https://example.com/photo-2.jpg',
};

const thirdPhoto = {
  ...photo,
  id: 'photo-3',
  storage_path: 'gym-goer-123/photo-3.jpg',
  progress_date: '2026-11-22',
  caption: 'Third progress check-in',
  signedUrl: 'https://example.com/photo-3.jpg',
};

const createHookResult = (overrides: Record<string, unknown> = {}) => ({
  galleryQuery: {
    data: [],
    isLoading: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  },
  uploadMutation: {
    mutateAsync: jest.fn().mockResolvedValue(null),
    isPending: false,
  },
  deleteMutation: {
    mutateAsync: jest.fn().mockResolvedValue(undefined),
    isPending: false,
  },
  ...overrides,
});

async function renderScreen() {
  return await render(
    <TrainrThemeProvider mode="light">
      <ProgressPhotosScreen />
    </TrainrThemeProvider>,
  );
}

describe('Gym-Goer Progress Photos Screen', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    mockedUseAuth.mockReturnValue({
      user: { id: 'gym-goer-123' },
      profile: { role: 'gym_goer' },
    } as never);

    mockedGetLayout.mockResolvedValue('grid');
    mockedSetLayout.mockResolvedValue(undefined);
    mockedGetLocalDate.mockReturnValue('2026-11-30');

    mockedUseProgressPhotos.mockReturnValue(
      createHookResult() as never,
    );
  });

  it('shows the private empty-gallery state', async () => {
    const { getByText, getByRole } = await renderScreen();

    expect(
      getByText('Your photos are private'),
    ).toBeTruthy();

    expect(
      getByText('Your journey starts here'),
    ).toBeTruthy();

    expect(
      getByRole('button', { name: 'Add Progress Photo' }),
    ).toBeTruthy();

    await waitFor(() => {
      expect(mockedGetLayout).toHaveBeenCalledTimes(1);
    });
  });

  it('switches to timeline view and saves the preference', async () => {
    const { getByRole } = await renderScreen();

    await waitFor(() => {
      expect(mockedGetLayout).toHaveBeenCalled();
    });

    fireEvent.press(
      getByRole('button', { name: 'Timeline view' }),
    );

    await waitFor(() => {
      expect(mockedSetLayout).toHaveBeenCalledWith('timeline');
    });
  });

  it('renders photos and opens their details', async () => {
    mockedUseProgressPhotos.mockReturnValue(
      createHookResult({
        galleryQuery: {
          data: [photo],
          isLoading: false,
          isError: false,
          error: null,
          refetch: jest.fn(),
        },
      }) as never,
    );

    const { getByText, getByRole } = await renderScreen();

    await waitFor(() => {
      expect(getByText('1 photo')).toBeTruthy();
    });

    await fireEvent.press(
      getByRole('button', {
        name: 'Progress photo from November 20, 2026',
      }),
    );

    expect(getByText('Progress Photo')).toBeTruthy();
    expect(getByText('First progress check-in')).toBeTruthy();
  });

  it('limits comparison selection to two photos', async () => {
    mockedUseProgressPhotos.mockReturnValue(
      createHookResult({
        galleryQuery: {
          data: [photo, secondPhoto, thirdPhoto],
          isLoading: false,
          isError: false,
          error: null,
          refetch: jest.fn(),
        },
      }) as never,
    );

    const { getByRole, getByText } = await renderScreen();

    await fireEvent.press(getByRole('button', { name: 'Compare Photos' }));

    await fireEvent.press(
      getByRole('button', { name: 'Select progress photo from November 20, 2026' }),
    );
    await fireEvent.press(
      getByRole('button', { name: 'Select progress photo from November 21, 2026' }),
    );
    await fireEvent.press(
      getByRole('button', { name: 'Select progress photo from November 22, 2026' }),
    );

    expect(getByText('Select two photos to compare (2/2 selected).')).toBeTruthy();
    expect(getByText('Selected 1')).toBeTruthy();
    expect(getByText('Selected 2')).toBeTruthy();
  });

  it('compares two selected photos and swaps their order', async () => {
    mockedUseProgressPhotos.mockReturnValue(
      createHookResult({
        galleryQuery: {
          data: [photo, secondPhoto],
          isLoading: false,
          isError: false,
          error: null,
          refetch: jest.fn(),
        },
      }) as never,
    );

    const { getByRole, getByText, getAllByText } = await renderScreen();

    await fireEvent.press(getByRole('button', { name: 'Compare Photos' }));

    await fireEvent.press(
      getByRole('button', { name: 'Select progress photo from November 20, 2026' }),
    );
    await fireEvent.press(
      getByRole('button', { name: 'Select progress photo from November 21, 2026' }),
    );

    await fireEvent.press(getByRole('button', { name: 'Compare selected photos' }));

    expect(getByText('Photo comparison')).toBeTruthy();
    expect(getByText('Before')).toBeTruthy();
    expect(getByText('After')).toBeTruthy();

    let dates = getAllByText(/November (20|21), 2026/);
    expect(dates.map((item) => item.props.children)).toEqual([
      'November 20, 2026',
      'November 21, 2026',
    ]);

    await fireEvent.press(getByRole('button', { name: 'Swap photos' }));

    dates = getAllByText(/November (20|21), 2026/);
    expect(dates.map((item) => item.props.children)).toEqual([
      'November 21, 2026',
      'November 20, 2026',
    ]);

    await fireEvent.press(getByRole('button', { name: 'Done' }));

    expect(getByText('Your Gallery')).toBeTruthy();
    expect(getByText('2 photos')).toBeTruthy();
  });

  it('opens the upload form with the current local date', async () => {
    const { getByRole, getByText } = await renderScreen();

    await fireEvent.press(
      getByRole('button', { name: 'Add Progress Photo' }),
    );

    expect(getByText('Progress date')).toBeTruthy();
    expect(getByText('Choose a date and caption before selecting your photo.')).toBeTruthy();

    await waitFor(() => {
      expect(mockedGetLocalDate).toHaveBeenCalled();
    });
  });

  it('submits the selected date and optional caption', async () => {
    const mutateAsync = jest.fn().mockResolvedValue(null);

    mockedUseProgressPhotos.mockReturnValue(
      createHookResult({
        uploadMutation: {
          mutateAsync,
          isPending: false,
        },
      }) as never,
    );

    const { getByRole, getByLabelText } = await renderScreen();

    await fireEvent.press(
      getByRole('button', { name: 'Add Progress Photo' }),
    );

    await fireEvent.changeText(
      getByLabelText('Progress date'),
      '2026-11-25',
    );

    await fireEvent.changeText(
      getByLabelText('Caption (optional)'),
      'Progress update',
    );

    await fireEvent.press(
      getByRole('button', { name: 'Choose Photo' }),
    );

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith({
        progressDate: '2026-11-25',
        caption: 'Progress update',
      });
    });
  });

  it('prevents trainer accounts from accessing the gym-goer gallery', async () => {
    mockedUseAuth.mockReturnValue({
      user: { id: 'trainer-123' },
      profile: { role: 'trainer' },
    } as never);

    const { getByText } = await renderScreen();

    expect(
      getByText('Progress photo galleries are available to gym-goers.'),
    ).toBeTruthy();
  });

  it('shows a retry action when gallery loading fails', async () => {
    mockedUseProgressPhotos.mockReturnValue(
      createHookResult({
        galleryQuery: {
          data: undefined,
          isLoading: false,
          isError: true,
          error: new Error('Unable to load your progress photos.'),
          refetch: jest.fn(),
        },
      }) as never,
    );

    const { getByText } = await renderScreen();

    expect(
      getByText('Unable to load your progress photos.'),
    ).toBeTruthy();

    expect(getByText('Try again')).toBeTruthy();
  });

  it('confirms deletion and removes the selected photo', async () => {
    const mutateAsync = jest.fn().mockResolvedValue(undefined);

    mockedUseProgressPhotos.mockReturnValue(
      createHookResult({
        galleryQuery: {
          data: [photo],
          isLoading: false,
          isError: false,
          error: null,
          refetch: jest.fn(),
        },
        deleteMutation: {
          mutateAsync,
          isPending: false,
        },
      }) as never,
    );

    const alertSpy = jest.spyOn(Alert, 'alert');

    const { getByRole } = await renderScreen();

    await fireEvent.press(
      getByRole('button', {
        name: 'Progress photo from November 20, 2026',
      }),
    );

    await fireEvent.press(
      getByRole('button', { name: 'Delete Photo' }),
    );

    expect(alertSpy).toHaveBeenCalledWith(
      'Delete progress photo?',
      expect.any(String),
      expect.any(Array),
    );

    const buttons = alertSpy.mock.calls[0][2] as Array<{
      text: string;
      onPress?: () => void;
    }>;

    const deleteButton = buttons.find(
      (button) => button.text === 'Delete photo',
    );

    expect(deleteButton?.onPress).toBeDefined();

    await act(async () => {
      await deleteButton?.onPress?.();
    });

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith('photo-1');
    });

    alertSpy.mockRestore();
  });

  it('keeps the selected photo available when deletion fails', async () => {
    const mutateAsync = jest
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'Your photo is marked for deletion, but its file could not be removed. Please retry deletion.',
        ),
      );

    mockedUseProgressPhotos.mockReturnValue(
      createHookResult({
        galleryQuery: {
          data: [photo],
          isLoading: false,
          isError: false,
          error: null,
          refetch: jest.fn(),
        },
        deleteMutation: {
          mutateAsync,
          isPending: false,
        },
      }) as never,
    );

    const alertSpy = jest.spyOn(Alert, 'alert');

    const { getByRole } = await renderScreen();

    await fireEvent.press(
      getByRole('button', {
        name: 'Progress photo from November 20, 2026',
      }),
    );

    await fireEvent.press(
      getByRole('button', { name: 'Delete Photo' }),
    );

    const confirmationButtons = alertSpy.mock.calls[0][2] as Array<{
      text: string;
      onPress?: () => void;
    }>;

    const deleteButton = confirmationButtons.find(
      (button) => button.text === 'Delete photo',
    );

    await act(async () => {
      await deleteButton?.onPress?.();
    });

    expect(mutateAsync).toHaveBeenCalledWith('photo-1');

    expect(alertSpy).toHaveBeenLastCalledWith(
      'Unable to delete photo',
      expect.stringContaining('Please retry deletion.'),
    );

    expect(getByRole('button', { name: 'Delete Photo' })).toBeTruthy();

    alertSpy.mockRestore();
  });


});
