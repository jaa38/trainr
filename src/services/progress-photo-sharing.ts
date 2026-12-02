import { supabase } from '@/lib/supabase';
import { getProfileImageUrl } from '@/services/profile-images';
import { getProgressPhotoUrl } from '@/services/progress-photos';
import type {
  EligibleProgressPhotoTrainer,
  ProgressPhotoShare,
  SharedProgressPhoto,
} from '@/types/progress-photos';

type EligibleTrainerResponse = {
  trainer_id: string;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
};

type SharedProgressPhotoResponse = {
  photo_id: string;
  owner_id: string;
  storage_path: string;
  progress_date: string;
  caption: string | null;
  shared_at: string;
  client_first_name: string | null;
  client_last_name: string | null;
  client_avatar_url: string | null;
};

const SHARE_COLUMNS = `
  id,
  photo_id,
  owner_id,
  trainer_id,
  include_caption,
  created_at,
  revoked_at
`;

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

/**
 * Retrieves published, onboarded trainers eligible for explicit
 * progress-photo sharing. No booking or session-rate is required.
 */
export async function getEligibleProgressPhotoTrainers(): Promise<
  EligibleProgressPhotoTrainer[]
> {
  await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc(
    'list_eligible_progress_photo_trainers',
  );

  if (error) {
    console.error(
      '[Progress Photo Sharing] Unable to load eligible trainers:',
      error,
    );
    throw new Error('Unable to load eligible trainers. Please try again.');
  }

  return Promise.all(
    (data ?? []).map(async (trainer: EligibleTrainerResponse) => {
      let avatarUrl: string | null = null;

      try {
        avatarUrl = await getProfileImageUrl(trainer.avatar_url);
      } catch (avatarError) {
        console.error(
          '[Progress Photo Sharing] Unable to load trainer avatar:',
          avatarError,
        );
      }

      return {
        ...trainer,
        avatarUrl,
      };
    }),
  );
}

/**
 * Retrieves the authenticated gym-goer's sharing records for one photo.
 * RLS restricts this query to records owned by the current gym-goer.
 */
export async function getProgressPhotoShares(
  photoId: string,
): Promise<ProgressPhotoShare[]> {
  if (!photoId?.trim()) {
    throw new Error('A valid progress photo is required.');
  }

  await requireAuthenticatedUser();

  const { data, error } = await supabase
    .from('progress_photo_shares')
    .select(SHARE_COLUMNS)
    .eq('photo_id', photoId)
    .order('created_at', { ascending: false });

  if (error) {
    console.error(
      '[Progress Photo Sharing] Unable to load sharing records:',
      error,
    );
    throw new Error('Unable to load photo sharing settings. Please try again.');
  }

  return (data ?? []) as unknown as ProgressPhotoShare[];
}

/**
 * Creates or reactivates an explicit share with an eligible trainer.
 * Caption access is opt-in and defaults to false.
 */
export async function shareProgressPhoto(
  photoId: string,
  trainerId: string,
  includeCaption = false,
): Promise<string> {
  if (!photoId?.trim() || !trainerId?.trim()) {
    throw new Error('A valid photo and trainer are required.');
  }

  if (typeof includeCaption !== 'boolean') {
    throw new Error('Invalid caption-sharing preference.');
  }

  await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc(
    'create_progress_photo_share',
    {
      p_photo_id: photoId,
      p_trainer_id: trainerId,
      p_include_caption: includeCaption,
    },
  );

  if (error || !data) {
    console.error(
      '[Progress Photo Sharing] Unable to share photo:',
      error,
    );
    throw new Error(
      'Unable to share this photo. Check that the trainer is still eligible and try again.',
    );
  }

  return data;
}

/**
 * Revokes a trainer's access to one progress photo.
 */
export async function revokeProgressPhotoShare(
  photoId: string,
  trainerId: string,
): Promise<boolean> {
  if (!photoId?.trim() || !trainerId?.trim()) {
    throw new Error('A valid photo and trainer are required.');
  }

  await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc(
    'revoke_progress_photo_share',
    {
      p_photo_id: photoId,
      p_trainer_id: trainerId,
    },
  );

  if (error) {
    console.error(
      '[Progress Photo Sharing] Unable to revoke photo share:',
      error,
    );
    throw new Error('Unable to revoke photo sharing. Please try again.');
  }

  return data === true;
}

/**
 * Retrieves photos explicitly shared with the authenticated trainer.
 * The database RPC controls metadata visibility and caption consent.
 */
export async function getSharedProgressPhotos(): Promise<
  SharedProgressPhoto[]
> {
  await requireAuthenticatedUser();

  const { data, error } = await supabase.rpc('get_shared_progress_photos');

  if (error) {
    console.error(
      '[Progress Photo Sharing] Unable to load shared photos:',
      error,
    );
    throw new Error('Unable to load shared progress photos. Please try again.');
  }

  return Promise.all(
    (data ?? []).map(async (photo: SharedProgressPhotoResponse) => {
      const [photoUrlResult, avatarUrlResult] = await Promise.allSettled([
        getProgressPhotoUrl(photo.storage_path),
        getProfileImageUrl(photo.client_avatar_url),
      ]);

      const imageError = photoUrlResult.status === 'rejected';
      const signedUrl =
        photoUrlResult.status === 'fulfilled' ? photoUrlResult.value : null;
      const clientAvatarUrl =
        avatarUrlResult.status === 'fulfilled' ? avatarUrlResult.value : null;

      if (imageError) {
        console.error(
          '[Progress Photo Sharing] Unable to generate shared photo URL:',
          photoUrlResult.reason,
        );
      }

      if (avatarUrlResult.status === 'rejected') {
        const avatarError = avatarUrlResult.reason;
        const statusCode =
          typeof avatarError === 'object' &&
          avatarError !== null &&
          'statusCode' in avatarError
            ? avatarError.statusCode
            : undefined;

        // A missing optional avatar is non-critical; the UI can use client initials.
        if (statusCode !== '404' && statusCode !== 404) {
          console.warn(
            '[Progress Photo Sharing] Unable to resolve client avatar URL:',
            avatarError,
          );
        }
      }

      return {
        ...photo,
        clientAvatarUrl,
        signedUrl,
        imageError,
      };
    }),
  );
}
