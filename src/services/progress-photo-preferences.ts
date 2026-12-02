import * as SecureStore from 'expo-secure-store';

export type ProgressPhotoLayout = 'grid' | 'timeline';

const LAYOUT_PREFERENCE_KEY = 'trainr.progress-photos.layout';

export async function getProgressPhotoLayoutPreference(): Promise<ProgressPhotoLayout> {
  try {
    const value = await SecureStore.getItemAsync(LAYOUT_PREFERENCE_KEY);

    return value === 'timeline' ? 'timeline' : 'grid';
  } catch (error) {
    console.error('[Progress Photos] Unable to load layout preference:', error);
    return 'grid';
  }
}

export async function setProgressPhotoLayoutPreference(
  layout: ProgressPhotoLayout,
): Promise<void> {
  try {
    await SecureStore.setItemAsync(LAYOUT_PREFERENCE_KEY, layout);
  } catch (error) {
    console.error('[Progress Photos] Unable to save layout preference:', error);
    throw new Error('Unable to save your gallery display preference.');
  }
}
