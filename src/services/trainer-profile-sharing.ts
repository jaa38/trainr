import * as Linking from 'expo-linking';

const TRAINR_SCHEME = 'trainr';
const REFERRAL_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export function createTrainerProfileUrl(trainerId: string): string {
  const normalizedTrainerId = trainerId.trim();

  if (!normalizedTrainerId) {
    throw new Error('A trainer ID is required to create a profile link.');
  }

  return Linking.createURL(
    `trainer-profile/${encodeURIComponent(normalizedTrainerId)}`,
    { scheme: TRAINR_SCHEME },
  );
}

/**
 * Creates a trainer profile URL containing a validated referral token.
 */
export function createTrainerReferralUrl(
  trainerId: string,
  referralToken: string,
): string {
  const normalizedTrainerId = trainerId.trim();

  if (!normalizedTrainerId) {
    throw new Error('A trainer ID is required to create a referral link.');
  }

  if (!getSafeTrainerReferralToken(referralToken)) {
    throw new Error('The referral token is invalid.');
  }

  return Linking.createURL(
    `trainer-profile/${encodeURIComponent(normalizedTrainerId)}`,
    {
      scheme: TRAINR_SCHEME,
      queryParams: { ref: referralToken },
    },
  );
}

/**
 * Accepts only a 64-character lowercase hexadecimal referral token.
 */
export function getSafeTrainerReferralToken(
  value?: string | string[],
): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;

  if (!candidate || !REFERRAL_TOKEN_PATTERN.test(candidate)) {
    return null;
  }

  return candidate;
}

/**
 * Accepts only internal TRAINR trainer-profile destinations.
 */
export function getSafeTrainerProfileReturnPath(
  value?: string | string[],
): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;

  if (!candidate || candidate.length > 256) {
    return null;
  }

  const match = /^\/\(tabs\)\/trainer-profile\/([A-Za-z0-9_-]+)$/.exec(
    candidate,
  );

  if (!match) {
    return null;
  }

  return `/(tabs)/trainer-profile/${match[1]}`;
}
