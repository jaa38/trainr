import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

import {
    deleteStoredTrainerReferralToken,
    generateTrainerReferralToken,
    getStoredTrainerReferralToken,
    hashTrainerReferralToken,
    storeTrainerReferralToken,
} from "../trainer-referrals";

jest.mock("expo-crypto", () => ({
    getRandomBytesAsync: jest.fn(),
    digestStringAsync: jest.fn(),
    CryptoDigestAlgorithm: {
        SHA256: "SHA-256",
    },
}));

jest.mock("expo-secure-store", () => ({
    getItemAsync: jest.fn(),
    setItemAsync: jest.fn(),
    deleteItemAsync: jest.fn(),
}));

const mockGetRandomBytesAsync = Crypto
    .getRandomBytesAsync as jest.MockedFunction<
        typeof Crypto.getRandomBytesAsync
    >;

const mockDigestStringAsync = Crypto.digestStringAsync as jest.MockedFunction<
    typeof Crypto.digestStringAsync
>;

const mockGetItemAsync = SecureStore.getItemAsync as jest.MockedFunction<
    typeof SecureStore.getItemAsync
>;

const mockSetItemAsync = SecureStore.setItemAsync as jest.MockedFunction<
    typeof SecureStore.setItemAsync
>;

const mockDeleteItemAsync = SecureStore.deleteItemAsync as jest.MockedFunction<
    typeof SecureStore.deleteItemAsync
>;

const TRAINER_ID = "trainer-123";
const VALID_TOKEN = "a".repeat(64);

describe("trainer-referrals", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe("generateTrainerReferralToken", () => {
        it("generates a 64-character hexadecimal token", async () => {
            const bytes = new Uint8Array(32);

            bytes.forEach((_, index) => {
                bytes[index] = index;
            });

            mockGetRandomBytesAsync.mockResolvedValue(bytes);

            const token = await generateTrainerReferralToken();

            expect(token).toHaveLength(64);
            expect(token).toMatch(/^[a-f0-9]{64}$/);
            expect(mockGetRandomBytesAsync).toHaveBeenCalledWith(32);
        });
    });

    describe("hashTrainerReferralToken", () => {
        it("hashes a valid token using SHA-256", async () => {
            mockDigestStringAsync.mockResolvedValue("hashed-token");

            const result = await hashTrainerReferralToken(VALID_TOKEN);

            expect(result).toBe("hashed-token");
            expect(mockDigestStringAsync).toHaveBeenCalledWith(
                Crypto.CryptoDigestAlgorithm.SHA256,
                VALID_TOKEN,
            );
        });

        it("rejects an invalid token", async () => {
            await expect(hashTrainerReferralToken("invalid")).rejects.toThrow(
                "The referral token is invalid.",
            );

            expect(mockDigestStringAsync).not.toHaveBeenCalled();
        });
    });

    describe("getStoredTrainerReferralToken", () => {
        it("retrieves a valid token from SecureStore", async () => {
            mockGetItemAsync.mockResolvedValue(VALID_TOKEN);

            const result = await getStoredTrainerReferralToken(TRAINER_ID);

            expect(result).toBe(VALID_TOKEN);
            expect(mockGetItemAsync).toHaveBeenCalledWith(
                "trainr.trainer-referral-token.v1.trainer-123",
            );
        });

        it("returns null when no token exists", async () => {
            mockGetItemAsync.mockResolvedValue(null);

            const result = await getStoredTrainerReferralToken(TRAINER_ID);

            expect(result).toBeNull();
        });

        it("returns null when the stored token is invalid", async () => {
            mockGetItemAsync.mockResolvedValue("invalid-token");

            const result = await getStoredTrainerReferralToken(TRAINER_ID);

            expect(result).toBeNull();
        });
    });

    describe("storeTrainerReferralToken", () => {
        it("stores a valid token in SecureStore", async () => {
            mockSetItemAsync.mockResolvedValue();

            await storeTrainerReferralToken(TRAINER_ID, VALID_TOKEN);

            expect(mockSetItemAsync).toHaveBeenCalledWith(
                "trainr.trainer-referral-token.v1.trainer-123",
                VALID_TOKEN,
            );
        });

        it("rejects an invalid token", async () => {
            await expect(
                storeTrainerReferralToken(TRAINER_ID, "invalid"),
            ).rejects.toThrow("The referral token is invalid.");

            expect(mockSetItemAsync).not.toHaveBeenCalled();
        });
    });

    describe("deleteStoredTrainerReferralToken", () => {
        it("deletes the trainer token from SecureStore", async () => {
            mockDeleteItemAsync.mockResolvedValue();

            await deleteStoredTrainerReferralToken(TRAINER_ID);

            expect(mockDeleteItemAsync).toHaveBeenCalledWith(
                "trainr.trainer-referral-token.v1.trainer-123",
            );
        });
    });
});
