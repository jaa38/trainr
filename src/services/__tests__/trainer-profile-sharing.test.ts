import * as Linking from 'expo-linking';

import {
  createTrainerProfileUrl,
  createTrainerReferralUrl,
  getSafeTrainerProfileReturnPath,
  getSafeTrainerReferralToken,
} from '../trainer-profile-sharing';

jest.mock('expo-linking', () => ({
  createURL: jest.fn(() => 'trainr://trainer-profile/trainer-123'),
}));

describe('trainer profile sharing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('creates a TRAINR app link for a trainer profile', () => {
    const url = createTrainerProfileUrl('trainer-123');

    expect(Linking.createURL).toHaveBeenCalledWith(
      'trainer-profile/trainer-123',
      { scheme: 'trainr' },
    );
    expect(url).toBe('trainr://trainer-profile/trainer-123');
  });

  it('encodes special characters in the trainer ID', () => {
    createTrainerProfileUrl('trainer 123');

    expect(Linking.createURL).toHaveBeenCalledWith(
      'trainer-profile/trainer%20123',
      { scheme: 'trainr' },
    );
  });

  it('rejects an empty trainer ID', () => {
    expect(() => createTrainerProfileUrl('  ')).toThrow(
      'A trainer ID is required to create a profile link.',
    );

    expect(Linking.createURL).not.toHaveBeenCalled();
  });

  it('creates a referral link with a valid token', () => {
    const token = 'a'.repeat(64);

    createTrainerReferralUrl('trainer-123', token);

    expect(Linking.createURL).toHaveBeenCalledWith(
      'trainer-profile/trainer-123',
      {
        scheme: 'trainr',
        queryParams: { ref: token },
      },
    );
  });

  it('rejects an invalid referral token when creating a link', () => {
    expect(() => createTrainerReferralUrl('trainer-123', 'invalid')).toThrow(
      'The referral token is invalid.',
    );

    expect(Linking.createURL).not.toHaveBeenCalled();
  });
});

describe('trainer referral token validation', () => {
  it('accepts a valid lowercase 64-character hexadecimal token', () => {
    const token = 'a'.repeat(64);

    expect(getSafeTrainerReferralToken(token)).toBe(token);
  });

  it('accepts the first token when supplied as an array', () => {
    const token = 'b'.repeat(64);

    expect(getSafeTrainerReferralToken([token, 'invalid'])).toBe(token);
  });

  it('rejects uppercase tokens', () => {
    expect(getSafeTrainerReferralToken('A'.repeat(64))).toBeNull();
  });

  it('rejects tokens with an incorrect length', () => {
    expect(getSafeTrainerReferralToken('a'.repeat(63))).toBeNull();
    expect(getSafeTrainerReferralToken('a'.repeat(65))).toBeNull();
  });

  it('rejects non-hexadecimal characters', () => {
    expect(getSafeTrainerReferralToken(`${'a'.repeat(63)}g`)).toBeNull();
  });

  it('rejects missing and empty values', () => {
    expect(getSafeTrainerReferralToken()).toBeNull();
    expect(getSafeTrainerReferralToken('')).toBeNull();
  });
});

describe('trainer profile return path validation', () => {
  it('accepts a valid internal trainer profile path', () => {
    expect(
      getSafeTrainerProfileReturnPath(
        '/(tabs)/trainer-profile/trainer-123',
      ),
    ).toBe('/(tabs)/trainer-profile/trainer-123');
  });

  it('rejects external URLs', () => {
    expect(getSafeTrainerProfileReturnPath('https://example.com')).toBeNull();
  });

  it('rejects unrelated internal routes', () => {
    expect(getSafeTrainerProfileReturnPath('/(tabs)/gym-goer')).toBeNull();
  });

  it('rejects path traversal and additional route segments', () => {
    expect(
      getSafeTrainerProfileReturnPath(
        '/(tabs)/trainer-profile/../settings',
      ),
    ).toBeNull();
  });

  it('rejects missing return paths', () => {
    expect(getSafeTrainerProfileReturnPath()).toBeNull();
  });
});
