import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Modal, View } from 'react-native';

import { AppText } from '@/components/AppText';
import { BottomSheet } from '../index';
import { TrainrThemeProvider } from '../../../theme/ThemeProvider';

async function renderBottomSheet(
  props: Partial<React.ComponentProps<typeof BottomSheet>> = {},
) {
  const onClose = props.onClose ?? jest.fn();

  const result = await render(
    <TrainrThemeProvider>
      <BottomSheet
        visible
        title="Test bottom sheet"
        onClose={onClose}
        {...props}
      >
        {props.children ?? (
          <View testID="sheet-content">
            <AppText>Default sheet content</AppText>
          </View>
        )}
      </BottomSheet>
    </TrainrThemeProvider>,
  );

  return { ...result, onClose };
}

describe('BottomSheet', () => {
  it('renders its title and children', async () => {
    const { getByText, getByTestId } = await renderBottomSheet({
      children: (
        <View testID="custom-sheet-content">
          <AppText>Sheet content</AppText>
        </View>
      ),
    });

    expect(getByText('Test bottom sheet')).toBeTruthy();
    expect(getByText('Sheet content')).toBeTruthy();
    expect(getByTestId('custom-sheet-content')).toBeTruthy();
  });

  it('closes when the backdrop is pressed by default', async () => {
    const onClose = jest.fn();
    const { getAllByRole } = await renderBottomSheet({ onClose });

    const buttons = getAllByRole('button');
    const backdrop = buttons[0];

    expect(backdrop.props.accessibilityState.disabled).toBe(false);
    fireEvent.press(backdrop);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes when the header close button is pressed by default', async () => {
    const onClose = jest.fn();
    const { getByTestId } = await renderBottomSheet({ onClose });

    fireEvent.press(getByTestId('bottom-sheet-close-button'));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('blocks backdrop dismissal when closeDisabled is true', async () => {
    const onClose = jest.fn();
    const { getAllByRole } = await renderBottomSheet({
      onClose,
      closeDisabled: true,
    });

    const buttons = getAllByRole('button');
    const backdrop = buttons[0];

    expect(backdrop.props.accessibilityState.disabled).toBe(true);
    fireEvent.press(backdrop);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('blocks header dismissal when closeDisabled is true', async () => {
    const onClose = jest.fn();
    const { getByTestId } = await renderBottomSheet({
      onClose,
      closeDisabled: true,
    });

    const closeButton = getByTestId('bottom-sheet-close-button');

    expect(closeButton.props.accessibilityState.disabled).toBe(true);

    fireEvent.press(closeButton);

    expect(onClose).not.toHaveBeenCalled();
  });

  it('disables Android back dismissal when closeDisabled is true', async () => {
    const onClose = jest.fn();
    const { getByTestId } = await renderBottomSheet({
      onClose,
      closeDisabled: true,
    });

    const modal = getByTestId('bottom-sheet-modal');

    expect(modal.props.onRequestClose).toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('supports Android back dismissal when closeDisabled is false', async () => {
    const onClose = jest.fn();
    const { getByTestId } = await renderBottomSheet({ onClose });

    const modal = getByTestId('bottom-sheet-modal');

    expect(typeof modal.props.onRequestClose).toBe('function');

    modal.props.onRequestClose();

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
