import {
    generateTrainerReferralToken,
    getStoredTrainerReferralToken,
    storeTrainerReferralToken,
} from "./trainer-referrals";
import { supabase } from "../lib/supabase";

type TrainerReferralLink = {
    linkId: string;
    token: string;
};

function getLinkId(data: unknown): string {
    if (typeof data !== "string" || !data.trim()) {
        throw new Error("Unable to retrieve the trainer referral link.");
    }

    return data;
}

function getRetryableError(
    operation: "registration" | "regeneration",
    error: unknown,
): Error {
    const details =
        error instanceof Error ? error.message : "Unknown server error";

    const message =
        operation === "registration"
            ? "TRAINR could not confirm referral-link registration. Your token has been saved locally. Please retry before sharing the link."
            : "TRAINR could not confirm referral-link regeneration. The new token has been saved locally. Please retry before sharing the link.";

    return new Error(`${message} Details: ${details}`);
}

/**
 * Registers a trainer's referral link.
 * Reuses the locally stored token whenever possible.
 *
 * A token is retained after RPC errors because the server may have
 * completed the operation even if the client did not receive its response.
 */
export async function ensureTrainerReferralLink(
    trainerId: string,
): Promise<TrainerReferralLink> {
    const normalizedTrainerId = trainerId.trim();

    if (!normalizedTrainerId) {
        throw new Error("A trainer ID is required.");
    }

    const storedToken =
        await getStoredTrainerReferralToken(normalizedTrainerId);

    const token = storedToken ?? await generateTrainerReferralToken();

    if (!storedToken) {
        await storeTrainerReferralToken(normalizedTrainerId, token);
    }

    const { data, error } = await supabase.rpc(
        "register_trainer_referral_link",
        { p_token: token },
    );

    if (error) {
        throw getRetryableError("registration", error);
    }

    return {
        linkId: getLinkId(data),
        token,
    };
}

/**
 * Explicitly regenerates a trainer's referral token.
 * The caller must obtain confirmation before invoking this function.
 *
 * The new token is saved before the RPC and retained if the response fails.
 */
export async function regenerateTrainerReferralLink(
    trainerId: string,
): Promise<TrainerReferralLink> {
    const normalizedTrainerId = trainerId.trim();

    if (!normalizedTrainerId) {
        throw new Error("A trainer ID is required.");
    }

    const newToken = await generateTrainerReferralToken();

    await storeTrainerReferralToken(normalizedTrainerId, newToken);

    return syncTrainerReferralToken(normalizedTrainerId, newToken);
}

/**
 * Retries a previously saved referral-token registration or rotation.
 * It never generates a new token.
 *
 * Use this after a failed registration or regeneration attempt.
 */
export async function retryTrainerReferralLinkSync(
    trainerId: string,
    operation: "registration" | "regeneration",
): Promise<TrainerReferralLink> {
    const normalizedTrainerId = trainerId.trim();

    if (!normalizedTrainerId) {
        throw new Error("A trainer ID is required.");
    }

    const storedToken =
        await getStoredTrainerReferralToken(normalizedTrainerId);

    if (!storedToken) {
        throw new Error(
            "No saved referral token is available to retry.",
        );
    }

    return syncTrainerReferralToken(
        normalizedTrainerId,
        storedToken,
        operation,
    );
}

async function syncTrainerReferralToken(
    trainerId: string,
    token: string,
    operation: "registration" | "regeneration" = "regeneration",
): Promise<TrainerReferralLink> {
    const rpcName =
        operation === "registration"
            ? "register_trainer_referral_link"
            : "rotate_trainer_referral_link";

    const { data, error } = await supabase.rpc(rpcName, {
        p_token: token,
    });

    if (error) {
        throw getRetryableError(operation, error);
    }

    return {
        linkId: getLinkId(data),
        token,
    };
}
