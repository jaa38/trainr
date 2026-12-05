import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

const REFERRAL_TOKEN_BYTES = 32;
const REFERRAL_TOKEN_LENGTH = REFERRAL_TOKEN_BYTES * 2;
const REFERRAL_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

const REFERRAL_STORAGE_KEY_PREFIX = "trainr.trainer-referral-token.v1";

function getStorageKey(trainerId: string): string {
    const normalizedTrainerId = trainerId.trim();

    if (!normalizedTrainerId) {
        throw new Error("A trainer ID is required.");
    }

    return `${REFERRAL_STORAGE_KEY_PREFIX}.${normalizedTrainerId}`;
}

function isValidReferralToken(token: string): boolean {
    return (
        token.length === REFERRAL_TOKEN_LENGTH &&
        REFERRAL_TOKEN_PATTERN.test(token)
    );
}

/**
 * Generates a cryptographically secure 256-bit referral token.
 * The returned token is intended to be shared with prospective gym-goers.
 */
export async function generateTrainerReferralToken(): Promise<string> {
    const bytes = await Crypto.getRandomBytesAsync(REFERRAL_TOKEN_BYTES);

    return Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

/**
 * Hashes a referral token using SHA-256.
 * Only this hash should be persisted in the database.
 */
export async function hashTrainerReferralToken(
    token: string,
): Promise<string> {
    if (!isValidReferralToken(token)) {
        throw new Error("The referral token is invalid.");
    }

    return Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        token,
    );
}

/**
 * Retrieves the locally stored raw referral token for a trainer.
 */
export async function getStoredTrainerReferralToken(
    trainerId: string,
): Promise<string | null> {
    const token = await SecureStore.getItemAsync(getStorageKey(trainerId));

    if (!token || !isValidReferralToken(token)) {
        return null;
    }

    return token;
}

/**
 * Stores a trainer's raw referral token securely on the device.
 */
export async function storeTrainerReferralToken(
    trainerId: string,
    token: string,
): Promise<void> {
    if (!isValidReferralToken(token)) {
        throw new Error("The referral token is invalid.");
    }

    await SecureStore.setItemAsync(getStorageKey(trainerId), token);
}

/**
 * Removes the locally stored referral token.
 * Intended for explicit referral-link regeneration.
 */
export async function deleteStoredTrainerReferralToken(
    trainerId: string,
): Promise<void> {
    await SecureStore.deleteItemAsync(getStorageKey(trainerId));
}
