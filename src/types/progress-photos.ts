export type ProgressPhoto = {
  id: string;
  user_id: string;
  storage_path: string;
  progress_date: string;
  caption: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type CreateProgressPhotoInput = {
  progressDate?: string;
  caption?: string | null;
};

export type ProgressPhotoShare = {
  id: string;
  photo_id: string;
  owner_id: string;
  trainer_id: string;
  include_caption: boolean;
  created_at: string;
  revoked_at: string | null;
};

export const PROGRESS_PHOTOS_BUCKET = 'progress-photos';
export const PROGRESS_PHOTO_MAX_SIZE_BYTES = 5 * 1024 * 1024;
export const PROGRESS_PHOTO_SIGNED_URL_TTL_SECONDS = 5 * 60;

export type EligibleProgressPhotoTrainer = {
  trainer_id: string;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  avatarUrl: string | null;
};

export type SharedProgressPhoto = {
  photo_id: string;
  owner_id: string;
  storage_path: string;
  progress_date: string;
  caption: string | null;
  shared_at: string;
  client_first_name: string | null;
  client_last_name: string | null;
  client_avatar_url: string | null;
  clientAvatarUrl: string | null;
  signedUrl: string | null;
  imageError: boolean;
};
