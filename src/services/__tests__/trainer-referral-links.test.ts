import { supabase } from "../../lib/supabase";

import {
    generateTrainerReferralToken,
    getStoredTrainerReferralToken,
    storeTrainerReferralToken,
} from "../trainer-referrals";

import {
    ensureTrainerReferralLink,
    regenerateTrainerReferralLink,
    retryTrainerReferralLinkSync,
} from "../trainer-referral-links";

jest.mock("../../lib/supabase", () => ({
    supabase: {
        rpc: jest.fn(),
    },
}));

jest.mock("../trainer-referrals", () => ({
    generateTrainerReferralToken: jest.fn(),
    getStoredTrainerReferralToken: jest.fn(),
    storeTrainerReferralToken: jest.fn(),
}));

const mockRpc = supabase.rpc as jest.Mock;

const mockGetStoredToken =
    getStoredTrainerReferralToken as jest.MockedFunction<
        typeof getStoredTrainerReferralToken
    >;

const mockGenerateToken =
    generateTrainerReferralToken as jest.MockedFunction<
        typeof generateTrainerReferralToken
    >;

const mockStoreToken =
    storeTrainerReferralToken as jest.MockedFunction<
        typeof storeTrainerReferralToken
    >;

const TRAINER_ID = "trainer-123";
const EXISTING_TOKEN = "a".repeat(64);
const NEW_TOKEN = "b".repeat(64);
const LINK_ID = "referral-link-123";

describe("trainer-referral-links", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockStoreToken.mockResolvedValue(undefined);
    });

    describe("ensureTrainerReferralLink", () => {
        it("registers an existing locally stored token", async () => {
            mockGetStoredToken.mockResolvedValue(EXISTING_TOKEN);
            mockRpc.mockResolvedValue({ data: LINK_ID, error: null });

            const result = await ensureTrainerReferralLink(TRAINER_ID);

            expect(result).toEqual({
                linkId: LINK_ID,
                token: EXISTING_TOKEN,
            });
            expect(mockRpc).toHaveBeenCalledWith(
                "register_trainer_referral_link",
                { p_token: EXISTING_TOKEN },
            );
            expect(mockGenerateToken).not.toHaveBeenCalled();
            expect(mockStoreToken).not.toHaveBeenCalled();
        });

        it("generates and stores a token when none exists", async () => {
            mockGetStoredToken.mockResolvedValue(null);
            mockGenerateToken.mockResolvedValue(NEW_TOKEN);
            mockRpc.mockResolvedValue({ data: LINK_ID, error: null });

            const result = await ensureTrainerReferralLink(TRAINER_ID);

            expect(result).toEqual({
                linkId: LINK_ID,
                token: NEW_TOKEN,
            });
            expect(mockStoreToken).toHaveBeenCalledWith(
                TRAINER_ID,
                NEW_TOKEN,
            );
            expect(mockRpc).toHaveBeenCalledWith(
                "register_trainer_referral_link",
                { p_token: NEW_TOKEN },
            );
        });

        it("retains a newly generated token when registration fails", async () => {
            mockGetStoredToken.mockResolvedValue(null);
            mockGenerateToken.mockResolvedValue(NEW_TOKEN);
            mockRpc.mockResolvedValue({
                data: null,
                error: new Error("Registration failed"),
            });

            await expect(
                ensureTrainerReferralLink(TRAINER_ID),
            ).rejects.toThrow(
                "Your token has been saved locally. Please retry before sharing the link.",
            );

            expect(mockStoreToken).toHaveBeenCalledTimes(1);
            expect(mockStoreToken).toHaveBeenCalledWith(
                TRAINER_ID,
                NEW_TOKEN,
            );
        });

        it("retains an existing token when registration fails", async () => {
            mockGetStoredToken.mockResolvedValue(EXISTING_TOKEN);
            mockRpc.mockResolvedValue({
                data: null,
                error: new Error("Registration failed"),
            });

            await expect(
                ensureTrainerReferralLink(TRAINER_ID),
            ).rejects.toThrow("Registration failed");

            expect(mockStoreToken).not.toHaveBeenCalled();
        });

        it("rejects an empty trainer ID", async () => {
            await expect(
                ensureTrainerReferralLink(" "),
            ).rejects.toThrow("A trainer ID is required.");

            expect(mockRpc).not.toHaveBeenCalled();
        });

        it("reuses the saved token when registration is retried", async () => {
            mockGetStoredToken
                .mockResolvedValueOnce(null)
                .mockResolvedValueOnce(NEW_TOKEN);
            mockGenerateToken.mockResolvedValue(NEW_TOKEN);
            mockRpc
                .mockResolvedValueOnce({
                    data: null,
                    error: new Error("Network timeout"),
                })
                .mockResolvedValueOnce({
                    data: LINK_ID,
                    error: null,
                });

            await expect(
                ensureTrainerReferralLink(TRAINER_ID),
            ).rejects.toThrow("Please retry before sharing the link.");

            const result = await ensureTrainerReferralLink(TRAINER_ID);

            expect(result).toEqual({
                linkId: LINK_ID,
                token: NEW_TOKEN,
            });
            expect(mockGenerateToken).toHaveBeenCalledTimes(1);
            expect(mockRpc).toHaveBeenNthCalledWith(
                1,
                "register_trainer_referral_link",
                { p_token: NEW_TOKEN },
            );
            expect(mockRpc).toHaveBeenNthCalledWith(
                2,
                "register_trainer_referral_link",
                { p_token: NEW_TOKEN },
            );
        });
    });

    describe("regenerateTrainerReferralLink", () => {
        it("rotates the token and returns the new link", async () => {
            mockGenerateToken.mockResolvedValue(NEW_TOKEN);
            mockRpc.mockResolvedValue({ data: LINK_ID, error: null });

            const result =
                await regenerateTrainerReferralLink(TRAINER_ID);

            expect(result).toEqual({
                linkId: LINK_ID,
                token: NEW_TOKEN,
            });
            expect(mockStoreToken).toHaveBeenCalledWith(
                TRAINER_ID,
                NEW_TOKEN,
            );
            expect(mockRpc).toHaveBeenCalledWith(
                "rotate_trainer_referral_link",
                { p_token: NEW_TOKEN },
            );
        });

        it("retains the new token when rotation fails", async () => {
            mockGenerateToken.mockResolvedValue(NEW_TOKEN);
            mockRpc.mockResolvedValue({
                data: null,
                error: new Error("Rotation failed"),
            });

            await expect(
                regenerateTrainerReferralLink(TRAINER_ID),
            ).rejects.toThrow(
                "The new token has been saved locally. Please retry before sharing the link.",
            );

            expect(mockStoreToken).toHaveBeenCalledTimes(1);
            expect(mockStoreToken).toHaveBeenCalledWith(
                TRAINER_ID,
                NEW_TOKEN,
            );
        });

        it("rejects an empty trainer ID", async () => {
            await expect(
                regenerateTrainerReferralLink(" "),
            ).rejects.toThrow("A trainer ID is required.");

            expect(mockRpc).not.toHaveBeenCalled();
        });
    });

    describe("retryTrainerReferralLinkSync", () => {
        it("retries registration using the saved token", async () => {
            mockGetStoredToken.mockResolvedValue(NEW_TOKEN);
            mockRpc.mockResolvedValue({ data: LINK_ID, error: null });

            const result = await retryTrainerReferralLinkSync(
                TRAINER_ID,
                "registration",
            );

            expect(result).toEqual({
                linkId: LINK_ID,
                token: NEW_TOKEN,
            });
            expect(mockRpc).toHaveBeenCalledWith(
                "register_trainer_referral_link",
                { p_token: NEW_TOKEN },
            );
            expect(mockGenerateToken).not.toHaveBeenCalled();
        });

        it("retries rotation using the saved token", async () => {
            mockGetStoredToken.mockResolvedValue(NEW_TOKEN);
            mockRpc.mockResolvedValue({ data: LINK_ID, error: null });

            const result = await retryTrainerReferralLinkSync(
                TRAINER_ID,
                "regeneration",
            );

            expect(result).toEqual({
                linkId: LINK_ID,
                token: NEW_TOKEN,
            });
            expect(mockRpc).toHaveBeenCalledWith(
                "rotate_trainer_referral_link",
                { p_token: NEW_TOKEN },
            );
            expect(mockGenerateToken).not.toHaveBeenCalled();
        });

        it("rejects when no saved token exists", async () => {
            mockGetStoredToken.mockResolvedValue(null);

            await expect(
                retryTrainerReferralLinkSync(
                    TRAINER_ID,
                    "regeneration",
                ),
            ).rejects.toThrow(
                "No saved referral token is available to retry.",
            );

            expect(mockRpc).not.toHaveBeenCalled();
        });

        it("rejects an empty trainer ID", async () => {
            await expect(
                retryTrainerReferralLinkSync(" ", "registration"),
            ).rejects.toThrow("A trainer ID is required.");

            expect(mockGetStoredToken).not.toHaveBeenCalled();
            expect(mockRpc).not.toHaveBeenCalled();
        });
    });
});
