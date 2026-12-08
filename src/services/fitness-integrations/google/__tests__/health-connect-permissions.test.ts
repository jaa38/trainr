import {
  getGrantedPermissions,
  requestPermission,
} from 'react-native-health-connect';

import {
  HEALTH_CONNECT_READ_PERMISSIONS,
  getGrantedHealthConnectPermissions,
  requestHealthConnectReadAccess,
} from '../health-connect-permissions';

import { initializeHealthConnect } from '../health-connect';

jest.mock('react-native-health-connect', () => ({
  getGrantedPermissions: jest.fn(),
  requestPermission: jest.fn(),
}));

jest.mock('../health-connect', () => ({
  initializeHealthConnect: jest.fn(),
}));

const mockedGetGrantedPermissions = jest.mocked(getGrantedPermissions);
const mockedRequestPermission = jest.mocked(requestPermission);
const mockedInitializeHealthConnect = jest.mocked(initializeHealthConnect);

describe('Health Connect permissions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedInitializeHealthConnect.mockResolvedValue(true);
    mockedRequestPermission.mockResolvedValue([]);
    mockedGetGrantedPermissions.mockResolvedValue([]);
  });

  describe('HEALTH_CONNECT_READ_PERMISSIONS', () => {
    it('defines all six supported permissions as read-only', () => {
      expect(HEALTH_CONNECT_READ_PERMISSIONS).toEqual([
        { accessType: 'read', recordType: 'Steps' },
        { accessType: 'read', recordType: 'ExerciseSession' },
        { accessType: 'read', recordType: 'Distance' },
        { accessType: 'read', recordType: 'ActiveCaloriesBurned' },
        { accessType: 'read', recordType: 'HeartRate' },
        { accessType: 'read', recordType: 'Weight' },
      ]);

      expect(
        HEALTH_CONNECT_READ_PERMISSIONS.every(
          (permission) => permission.accessType === 'read',
        ),
      ).toBe(true);
    });
  });

  describe('getGrantedHealthConnectPermissions', () => {
    it('returns all supported permissions that have been granted', async () => {
      mockedGetGrantedPermissions.mockResolvedValue(
        HEALTH_CONNECT_READ_PERMISSIONS,
      );

      await expect(
        getGrantedHealthConnectPermissions(),
      ).resolves.toEqual([
        'Steps',
        'ExerciseSession',
        'Distance',
        'ActiveCaloriesBurned',
        'HeartRate',
        'Weight',
      ]);
    });

    it('returns only the permissions that have been granted', async () => {
      mockedGetGrantedPermissions.mockResolvedValue([
        { accessType: 'read', recordType: 'Steps' },
        { accessType: 'read', recordType: 'HeartRate' },
      ]);

      await expect(
        getGrantedHealthConnectPermissions(),
      ).resolves.toEqual(['Steps', 'HeartRate']);
    });

    it('does not treat write permissions as read permissions', async () => {
      mockedGetGrantedPermissions.mockResolvedValue([
        { accessType: 'write', recordType: 'Steps' },
      ]);

      await expect(
        getGrantedHealthConnectPermissions(),
      ).resolves.toEqual([]);
    });

    it('returns an empty array when no supported permissions are granted', async () => {
      mockedGetGrantedPermissions.mockResolvedValue([]);

      await expect(
        getGrantedHealthConnectPermissions(),
      ).resolves.toEqual([]);
    });

    it('throws a useful error when granted permissions cannot be retrieved', async () => {
      mockedGetGrantedPermissions.mockRejectedValue(
        new Error('Native permission query failed'),
      );

      await expect(
        getGrantedHealthConnectPermissions(),
      ).rejects.toThrow(
        'Unable to check Health Connect permissions. Please try again.',
      );
    });
  });

  describe('requestHealthConnectReadAccess', () => {
    it('initialises Health Connect before requesting permissions', async () => {
      mockedGetGrantedPermissions.mockResolvedValue(
        HEALTH_CONNECT_READ_PERMISSIONS,
      );

      await requestHealthConnectReadAccess();

      expect(mockedInitializeHealthConnect).toHaveBeenCalledTimes(1);
      expect(mockedRequestPermission).toHaveBeenCalledTimes(1);
    });

    it('requests all six permissions as read-only', async () => {
      mockedGetGrantedPermissions.mockResolvedValue(
        HEALTH_CONNECT_READ_PERMISSIONS,
      );

      await requestHealthConnectReadAccess();

      expect(mockedRequestPermission).toHaveBeenCalledWith(
        HEALTH_CONNECT_READ_PERMISSIONS,
      );

      expect(
        mockedRequestPermission.mock.calls[0][0].every(
          (permission) => permission.accessType === 'read',
        ),
      ).toBe(true);
    });

    it('returns all granted permissions after a successful request', async () => {
      mockedGetGrantedPermissions.mockResolvedValue(
        HEALTH_CONNECT_READ_PERMISSIONS,
      );

      await expect(
        requestHealthConnectReadAccess(),
      ).resolves.toEqual({
        provider: 'health_connect',
        available: true,
        requestCompleted: true,
        grantedPermissions: [
          'Steps',
          'ExerciseSession',
          'Distance',
          'ActiveCaloriesBurned',
          'HeartRate',
          'Weight',
        ],
        missingPermissions: [],
      });
    });

    it('reports partially granted permissions', async () => {
      mockedGetGrantedPermissions.mockResolvedValue([
        { accessType: 'read', recordType: 'Steps' },
        { accessType: 'read', recordType: 'HeartRate' },
      ]);

      await expect(
        requestHealthConnectReadAccess(),
      ).resolves.toEqual({
        provider: 'health_connect',
        available: true,
        requestCompleted: true,
        grantedPermissions: ['Steps', 'HeartRate'],
        missingPermissions: [
          'ExerciseSession',
          'Distance',
          'ActiveCaloriesBurned',
          'Weight',
        ],
      });
    });

    it('reports when the user grants none of the requested permissions', async () => {
      mockedGetGrantedPermissions.mockResolvedValue([]);

      await expect(
        requestHealthConnectReadAccess(),
      ).resolves.toEqual({
        provider: 'health_connect',
        available: true,
        requestCompleted: true,
        grantedPermissions: [],
        missingPermissions: [
          'Steps',
          'ExerciseSession',
          'Distance',
          'ActiveCaloriesBurned',
          'HeartRate',
          'Weight',
        ],
      });
    });

    it('does not request permissions when initialisation fails', async () => {
      mockedInitializeHealthConnect.mockResolvedValue(false);

      await expect(
        requestHealthConnectReadAccess(),
      ).resolves.toEqual({
        provider: 'health_connect',
        available: false,
        requestCompleted: false,
        grantedPermissions: [],
        missingPermissions: [
          'Steps',
          'ExerciseSession',
          'Distance',
          'ActiveCaloriesBurned',
          'HeartRate',
          'Weight',
        ],
      });

      expect(mockedRequestPermission).not.toHaveBeenCalled();
    });

    it('throws a useful error when the permission request fails', async () => {
      mockedRequestPermission.mockRejectedValue(
        new Error('Native permission request failed'),
      );

      await expect(
        requestHealthConnectReadAccess(),
      ).rejects.toThrow(
        'Unable to request Health Connect access. Please try again.',
      );
    });
  });
});
