import {
  isHealthDataAvailable,
  requestAuthorization,
} from '@kingstinct/react-native-healthkit';

import {
  isAppleHealthAvailable,
  requestAppleHealthReadAccess,
} from '../apple-health';

jest.mock('@kingstinct/react-native-healthkit', () => ({
  isHealthDataAvailable: jest.fn(),
  requestAuthorization: jest.fn(),
}));

const mockedIsHealthDataAvailable = jest.mocked(isHealthDataAvailable);
const mockedRequestAuthorization = jest.mocked(requestAuthorization);

describe('Apple Health integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('isAppleHealthAvailable', () => {
    it('returns true when HealthKit is available', () => {
      mockedIsHealthDataAvailable.mockReturnValue(true);

      expect(isAppleHealthAvailable()).toBe(true);
    });

    it('returns false when HealthKit is unavailable', () => {
      mockedIsHealthDataAvailable.mockReturnValue(false);

      expect(isAppleHealthAvailable()).toBe(false);
    });

    it('returns false when the availability check throws', () => {
      mockedIsHealthDataAvailable.mockImplementation(() => {
        throw new Error('HealthKit unavailable');
      });

      expect(isAppleHealthAvailable()).toBe(false);
    });
  });

  describe('requestAppleHealthReadAccess', () => {
    it('does not request permissions when HealthKit is unavailable', async () => {
      mockedIsHealthDataAvailable.mockReturnValue(false);

      await expect(requestAppleHealthReadAccess()).resolves.toEqual({
        provider: 'apple_health',
        available: false,
        requestCompleted: false,
      });

      expect(mockedRequestAuthorization).not.toHaveBeenCalled();
    });

    it('requests read-only access when HealthKit is available', async () => {
      mockedIsHealthDataAvailable.mockReturnValue(true);
      mockedRequestAuthorization.mockResolvedValue(true);

      await expect(requestAppleHealthReadAccess()).resolves.toEqual({
        provider: 'apple_health',
        available: true,
        requestCompleted: true,
      });

      expect(mockedRequestAuthorization).toHaveBeenCalledWith({
        toRead: [
          'HKQuantityTypeIdentifierStepCount',
          'HKWorkoutTypeIdentifier',
        ],
      });
    });

    it('does not request write permissions', async () => {
      mockedIsHealthDataAvailable.mockReturnValue(true);
      mockedRequestAuthorization.mockResolvedValue(true);

      await requestAppleHealthReadAccess();

      const authorizationRequest =
        mockedRequestAuthorization.mock.calls[0][0];

      expect(authorizationRequest).not.toHaveProperty('toShare');
    });

    it('throws a useful error when the permission request fails', async () => {
      mockedIsHealthDataAvailable.mockReturnValue(true);
      mockedRequestAuthorization.mockRejectedValue(
        new Error('Native authorization error'),
      );

      await expect(requestAppleHealthReadAccess()).rejects.toThrow(
        'Unable to request Apple Health access. Please try again.',
      );
    });
  });
});
