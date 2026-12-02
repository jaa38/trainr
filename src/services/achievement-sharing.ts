import { supabase } from '@/lib/supabase';
import { getProfileImageUrl } from '@/services/profile-images';

import type {
  AchievementShare,
  CreateAchievementShareInput,
  SharedAchievement,
} from '@/types/achievement-sharing';

// =========================================================
// CONFIGURATION
// =========================================================

const ACHIEVEMENT_SHARE_COLUMNS = `
  id,
  owner_id,
  trainer_id,
  achievement_type,
  source_id,
  achievement_snapshot,
  created_at,
  shared_at,
  revoked_at
`;

type SharedAchievementResponse = {
  share_id: string;
  owner_id: string;
  achievement_type: SharedAchievement['achievement_type'];
  achievement_snapshot: SharedAchievement['achievement_snapshot'];
  shared_at: string;
  client_first_name: string | null;
  client_last_name: string | null;
  client_avatar_url: string | null;
};

// =========================================================
// AUTHENTICATION
// =========================================================

async function requireAuthenticatedUser() {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    throw new Error('Please sign in to continue.');
  }

  return user;
}

// =========================================================
// VALIDATION
// =========================================================

function validateId(value: string, field: string) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`A valid ${field} is required.`);
  }
}

function validateCreateInput(input: CreateAchievementShareInput) {
  if (!input || typeof input !== 'object') {
    throw new Error('Valid achievement-sharing details are required.');
  }

  if (
    input.achievement_type !== 'personal_record' &&
    input.achievement_type !== 'completed_goal'
  ) {
    throw new Error('Please select a valid achievement type.');
  }

  validateId(input.source_id, 'achievement');
  validateId(input.trainer_id, 'trainer ID');
}

// =========================================================
// OWNER: RETRIEVE SHARES
// =========================================================

/**
 * Retrieves the authenticated gym-goer's achievement-sharing records.
 * RLS restricts results to shares owned by the current user.
 */
export async function getAchievementShares(): Promise<AchievementShare[]> {
  await requireAuthenticatedUser();

  const { data, error } = await supabase
    .from('achievement_shares')
    .select(ACHIEVEMENT_SHARE_COLUMNS)
    .order('created_at', { ascending: false });

  if (error) {
    console.error(
      '[Achievement Sharing] Unable to load sharing records:',
      error,
    );

    throw new Error('Unable to load achievement sharing settings. Please try again.');
  }

  return (data ?? []) as unknown as AchievementShare[];
}

// =========================================================
// OWNER: CREATE SHARE
// =========================================================

/**
 * Explicitly shares a personal record or completed goal with an
 * eligible published trainer.
 *
 * Personal-record source_id must be workout_sets.id, not the
 * synthetic personal_records view ID.
 */
export async function createAchievementShare(
  input: CreateAchievementShareInput,
): Promise<string> {
  validateCreateInput(input);
  await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc('create_achievement_share', {
    p_achievement_type: input.achievement_type,
    p_source_id: input.source_id,
    p_trainer_id: input.trainer_id,
  });

  if (error || !data) {
    console.error(
      '[Achievement Sharing] Unable to create share:',
      error,
    );

    throw new Error(
      'Unable to share this achievement. Check that the achievement is eligible and the trainer is still available, then try again.',
    );
  }

  return data as string;
}

// =========================================================
// OWNER: REVOKE SHARE
// =========================================================

/**
 * Revokes a previously created achievement share.
 */
export async function revokeAchievementShare(
  shareId: string,
): Promise<boolean> {
  validateId(shareId, 'achievement share ID');
  await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc('revoke_achievement_share', {
    p_share_id: shareId,
  });

  if (error) {
    console.error(
      '[Achievement Sharing] Unable to revoke share:',
      error,
    );

    throw new Error('Unable to revoke achievement sharing. Please try again.');
  }

  return data === true;
}

// =========================================================
// TRAINER: RETRIEVE SHARED ACHIEVEMENTS
// =========================================================

/**
 * Retrieves achievements explicitly shared with the authenticated
 * trainer. The database RPC enforces trainer eligibility and access.
 */
export async function getSharedAchievements(): Promise<SharedAchievement[]> {
  await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc('get_shared_achievements');

  if (error) {
    console.error(
      '[Achievement Sharing] Unable to load shared achievements:',
      error,
    );

    throw new Error('Unable to load shared achievements. Please try again.');
  }

  return Promise.all(
    ((data ?? []) as SharedAchievementResponse[]).map(async (achievement) => {
      let clientAvatarUrl: string | null = null;

      try {
        clientAvatarUrl = await getProfileImageUrl(
          achievement.client_avatar_url,
        );
      } catch (avatarError) {
        const statusCode =
          typeof avatarError === 'object' && avatarError !== null &&
          'statusCode' in avatarError
            ? avatarError.statusCode
            : undefined;

        // A missing avatar is non-critical; the trainer UI can use initials.
        if (statusCode !== '404' && statusCode !== 404) {
          console.warn(
            '[Achievement Sharing] Unable to resolve client avatar:',
            avatarError,
          );
        }
      }

      return {
        share_id: achievement.share_id,
        owner_id: achievement.owner_id,
        achievement_type: achievement.achievement_type,
        achievement_snapshot: achievement.achievement_snapshot,
        shared_at: achievement.shared_at,
        client_first_name: achievement.client_first_name,
        client_last_name: achievement.client_last_name,
        client_avatar_url: clientAvatarUrl,
      };
    }),
  );
}
