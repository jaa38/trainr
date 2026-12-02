import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';

import { supabase } from '@/lib/supabase';
import {
  PROGRESS_PHOTOS_BUCKET,
  PROGRESS_PHOTO_MAX_SIZE_BYTES,
  PROGRESS_PHOTO_SIGNED_URL_TTL_SECONDS,
  type CreateProgressPhotoInput,
  type ProgressPhoto,
} from '@/types/progress-photos';

const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

type AllowedMimeType = (typeof ALLOWED_MIME_TYPES)[number];

const PROGRESS_PHOTO_COLUMNS = `
  id,
  user_id,
  storage_path,
  progress_date,
  caption,
  deleted_at,
  created_at,
  updated_at
`;

function getImageMimeType(asset: ImagePicker.ImagePickerAsset): AllowedMimeType | null {
  const mimeType = asset.mimeType?.toLowerCase();

  if (mimeType && ALLOWED_MIME_TYPES.includes(mimeType as AllowedMimeType)) {
    return mimeType as AllowedMimeType;
  }

  const fileName = asset.fileName ?? asset.uri;
  const extension = fileName.split(/[?#]/)[0].split('.').pop()?.toLowerCase();

  switch (extension) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    default:
      return null;
  }
}

function getImageExtension(mimeType: AllowedMimeType): string {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
  }
}

/**
 * Returns today's date using the device's local calendar.
 * Avoids UTC date conversion changing the selected day.
 */
export function getLocalProgressDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

function validateProgressDate(progressDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(progressDate)) {
    throw new Error('Please provide a valid progress date.');
  }

  const [year, month, day] = progressDate.split('-').map(Number);
  const parsedDate = new Date(year, month - 1, day);

  if (
    parsedDate.getFullYear() !== year ||
    parsedDate.getMonth() !== month - 1 ||
    parsedDate.getDate() !== day
  ) {
    throw new Error('Please provide a valid progress date.');
  }

  if (progressDate > getLocalProgressDate()) {
    throw new Error('Progress date cannot be in the future.');
  }
}

function normaliseCaption(caption?: string | null): string | null {
  return caption?.trim() || null;
}

async function getAuthenticatedUser() {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error) {
    console.error('[Progress Photos] Unable to verify user:', error);
    throw new Error('Unable to verify your account. Please try again.');
  }

  if (!user) {
    throw new Error('Please sign in to continue.');
  }

  return user;
}

async function cleanUpFailedUpload(photoId: string) {
  try {
    const { data: storagePath, error: requestError } = await supabase.rpc(
      'request_progress_photo_deletion',
      { p_photo_id: photoId },
    );

    if (requestError || !storagePath) {
      throw requestError ?? new Error('Deletion request did not return a storage path.');
    }

    const { error: storageError } = await supabase.storage
      .from(PROGRESS_PHOTOS_BUCKET)
      .remove([storagePath]);

    if (storageError) {
      throw storageError;
    }

    const { data: finalised, error: finaliseError } = await supabase.rpc(
      'finalize_progress_photo_deletion',
      { p_photo_id: photoId },
    );

    if (finaliseError || !finalised) {
      throw finaliseError ?? new Error('Photo deletion could not be finalised.');
    }
  } catch (error) {
    console.error(
      '[Progress Photos] Failed to clean up an incomplete upload. The pending deletion may need retrying:',
      error,
    );
  }
}

/**
 * Retrieves the authenticated gym-goer's own progress photos.
 * Photos pending deletion are excluded.
 */
export async function getProgressPhotos(): Promise<ProgressPhoto[]> {
  const user = await getAuthenticatedUser();

  const { data, error } = await supabase
    .from('progress_photos')
    .select(PROGRESS_PHOTO_COLUMNS)
    .eq('user_id', user.id)
    .is('deleted_at', null)
    .order('progress_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    console.error('[Progress Photos] Unable to load photos:', error);
    throw new Error('Unable to load your progress photos. Please try again.');
  }

  return (data ?? []) as unknown as ProgressPhoto[];
}

/**
 * Opens the device photo library and uploads a selected progress photo.
 *
 * Metadata is inserted first because the Storage INSERT policy requires
 * a matching, non-deleted progress_photos row.
 */
export async function pickAndUploadProgressPhoto(
  input: CreateProgressPhotoInput = {},
): Promise<ProgressPhoto | null> {
  const progressDate = input.progressDate ?? getLocalProgressDate();
  validateProgressDate(progressDate);

  const caption = normaliseCaption(input.caption);
  const user = await getAuthenticatedUser();

  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();

  if (!permission.granted) {
    if (!permission.canAskAgain) {
      throw new Error(
        'Photo library access is disabled. Open your device Settings, find TRAINR, and allow photo access.',
      );
    }

    throw new Error(
      'TRAINR needs photo library permission to select a progress photo. Please allow access and try again.',
    );
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
  });

  if (result.canceled || !result.assets[0]) {
    return null;
  }

  const asset = result.assets[0];
  const mimeType = getImageMimeType(asset);

  if (!mimeType) {
    throw new Error('Choose a JPEG, PNG or WebP image.');
  }

  if (
    typeof asset.fileSize === 'number' &&
    asset.fileSize > PROGRESS_PHOTO_MAX_SIZE_BYTES
  ) {
    throw new Error('Choose an image no larger than 5 MB.');
  }

  const response = await fetch(asset.uri);

  if (!response.ok) {
    throw new Error('Unable to read the selected image. Please try again.');
  }

  const arrayBuffer = await response.arrayBuffer();

  if (arrayBuffer.byteLength === 0) {
    throw new Error('The selected image is empty. Please choose another.');
  }

  if (arrayBuffer.byteLength > PROGRESS_PHOTO_MAX_SIZE_BYTES) {
    throw new Error('Choose an image no larger than 5 MB.');
  }

  const photoId = Crypto.randomUUID();
  const extension = getImageExtension(mimeType);
  const storagePath = `${user.id}/${photoId}.${extension}`;

  const { data: photo, error: insertError } = await supabase
    .from('progress_photos')
    .insert({
      id: photoId,
      user_id: user.id,
      storage_path: storagePath,
      progress_date: progressDate,
      caption,
    })
    .select(PROGRESS_PHOTO_COLUMNS)
    .single();

  if (insertError || !photo) {
    console.error('[Progress Photos] Unable to create photo metadata:', insertError);
    throw new Error('Unable to prepare your progress photo. Please try again.');
  }

  const { error: uploadError } = await supabase.storage
    .from(PROGRESS_PHOTOS_BUCKET)
    .upload(storagePath, arrayBuffer, {
      contentType: mimeType,
      upsert: false,
    });

  if (uploadError) {
    console.error('[Progress Photos] Upload failed:', uploadError);
    await cleanUpFailedUpload(photoId);
    throw new Error('Unable to upload your progress photo. Please try again.');
  }

  return photo as unknown as ProgressPhoto;
}

/**
 * Generates a short-lived signed URL for a private progress photo.
 * Do not persist this URL beyond its five-minute expiry.
 */
export async function getProgressPhotoUrl(storagePath: string): Promise<string> {
  if (!storagePath?.trim()) {
    throw new Error('A valid progress photo is required.');
  }

  const { data, error } = await supabase.storage
    .from(PROGRESS_PHOTOS_BUCKET)
    .createSignedUrl(storagePath, PROGRESS_PHOTO_SIGNED_URL_TTL_SECONDS);

  if (error) {
    console.error('[Progress Photos] Unable to generate photo URL:', error);
    throw new Error('Unable to display this progress photo. Please try again.');
  }

  return data.signedUrl;
}

/**
 * Deletes a progress photo using the deployed two-stage deletion workflow.
 *
 * If Storage deletion fails, metadata remains marked for deletion and
 * the finalisation RPC is deliberately not called.
 */
export async function deleteProgressPhoto(photoId: string): Promise<void> {
  if (!photoId?.trim()) {
    throw new Error('A valid progress photo is required.');
  }

  await getAuthenticatedUser();

  const { data: storagePath, error: requestError } = await supabase.rpc(
    'request_progress_photo_deletion',
    { p_photo_id: photoId },
  );

  if (requestError || !storagePath) {
    console.error('[Progress Photos] Unable to request deletion:', requestError);
    throw new Error('Unable to delete your progress photo. Please try again.');
  }

  const { error: storageError } = await supabase.storage
    .from(PROGRESS_PHOTOS_BUCKET)
    .remove([storagePath]);

  if (storageError) {
    console.error('[Progress Photos] Unable to remove Storage object:', storageError);
    throw new Error(
      'Your photo is marked for deletion, but its file could not be removed. Please retry deletion.',
    );
  }

  const { data: finalised, error: finaliseError } = await supabase.rpc(
    'finalize_progress_photo_deletion',
    { p_photo_id: photoId },
  );

  if (finaliseError || !finalised) {
    console.error('[Progress Photos] Unable to finalise deletion:', finaliseError);
    throw new Error(
      'The photo file was removed, but its record could not be finalised. Please retry deletion.',
    );
  }
}
