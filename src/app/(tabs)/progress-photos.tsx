import { Image } from 'expo-image';
import { router } from 'expo-router';
import {
  ArrowLeft,
  ArrowLeftRight,
  CalendarDays,
  Camera,
  Grid2X2,
  Images,
  List,
  LockKeyhole,
  Trash2,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, View } from 'react-native';

import { AppText } from '@/components/AppText';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Input } from '@/components/Input';
import { Screen } from '@/components/Screen';
import type { ProgressPhotoWithUrl } from '@/hooks/gym-goer/useProgressPhotos';
import { useProgressPhotos } from '@/hooks/gym-goer/useProgressPhotos';
import {
  useEligibleProgressPhotoTrainers,
  useProgressPhotoShareMutations,
  useProgressPhotoShares,
} from '@/hooks/gym-goer/useProgressPhotoSharing';
import { useAuth } from '@/providers/AuthProvider';
import type { ProgressPhotoLayout } from '@/services/progress-photo-preferences';
import {
  getProgressPhotoLayoutPreference,
  setProgressPhotoLayoutPreference,
} from '@/services/progress-photo-preferences';
import { getLocalProgressDate } from '@/services/progress-photos';
import { useTrainrTheme } from '@/theme';
import type { ProgressPhoto } from '@/types/progress-photos';

function formatProgressDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);

  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function groupPhotosByDate(photos: ProgressPhotoWithUrl[]) {
  const groups = new Map<string, ProgressPhotoWithUrl[]>();

  photos.forEach((photo) => {
    const current = groups.get(photo.progress_date) ?? [];
    current.push(photo);
    groups.set(photo.progress_date, current);
  });

  return Array.from(groups.entries()).sort(([a], [b]) => b.localeCompare(a));
}

function isValidDateInput(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);

  return (
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  );
}

export default function ProgressPhotosScreen() {
  const { colors, spacing, radius } = useTrainrTheme();
  const { user, profile } = useAuth();

  const { galleryQuery, uploadMutation, deleteMutation } = useProgressPhotos(user?.id);

  const [sharingSheetVisible, setSharingSheetVisible] = useState(false);
  const [selectedTrainerId, setSelectedTrainerId] = useState<string | null>(null);
  const [includeCaption, setIncludeCaption] = useState(false);

  const [layout, setLayout] = useState<ProgressPhotoLayout>('grid');
  const [preferenceLoaded, setPreferenceLoaded] = useState(false);

  const [selectedPhoto, setSelectedPhoto] = useState<ProgressPhotoWithUrl | null>(null);
  const [comparisonMode, setComparisonMode] = useState(false);
  const [comparisonVisible, setComparisonVisible] = useState(false);
  const [comparisonPhotoIds, setComparisonPhotoIds] = useState<string[]>([]);

  const {
    data: eligibleTrainers = [],
    isLoading: trainersLoading,
    isError: trainersError,
    refetch: refetchTrainers,
  } = useEligibleProgressPhotoTrainers(user?.id, profile?.role === 'gym_goer');

  const {
    data: photoShares = [],
    isLoading: sharesLoading,
    isError: sharesError,
    refetch: refetchPhotoShares,
  } = useProgressPhotoShares(selectedPhoto?.id);

  const { shareMutation, revokeMutation } = useProgressPhotoShareMutations(
    selectedPhoto?.id,
  );

  const activePhotoShares = photoShares.filter((share) => !share.revoked_at);

  const [uploadSheetVisible, setUploadSheetVisible] = useState(false);
  const [progressDate, setProgressDate] = useState('');
  const [caption, setCaption] = useState('');

  const photos = galleryQuery.data ?? [];

  const groupedPhotos = useMemo(() => groupPhotosByDate(photos), [photos]);

  const comparisonPhotos = useMemo(
    () =>
      comparisonPhotoIds
        .map((id) => photos.find((photo) => photo.id === id))
        .filter((photo): photo is ProgressPhotoWithUrl => Boolean(photo)),
    [comparisonPhotoIds, photos],
  );

  useEffect(() => {
    let mounted = true;

    getProgressPhotoLayoutPreference()
      .then((savedLayout) => {
        if (mounted) {
          setLayout(savedLayout);
        }
      })
      .finally(() => {
        if (mounted) {
          setPreferenceLoaded(true);
        }
      });

    return () => {
      mounted = false;
    };
  }, []);

  const handleLayoutChange = useCallback(async (nextLayout: ProgressPhotoLayout) => {
    setLayout(nextLayout);

    try {
      await setProgressPhotoLayoutPreference(nextLayout);
    } catch (error) {
      Alert.alert(
        'Preference not saved',
        error instanceof Error
          ? error.message
          : 'Your gallery preference could not be saved.',
      );
    }
  }, []);

  const openUploadSheet = () => {
    setProgressDate(getLocalProgressDate());
    setCaption('');
    setUploadSheetVisible(true);
  };

  const handleUpload = async () => {
    if (!isValidDateInput(progressDate)) {
      Alert.alert('Invalid date', 'Enter a valid date in YYYY-MM-DD format.');
      return;
    }

    try {
      const uploadedPhoto = await uploadMutation.mutateAsync({
        progressDate,
        caption: caption.trim() || null,
      });

      if (uploadedPhoto) {
        setUploadSheetVisible(false);
        setCaption('');

        Alert.alert('Photo added', 'Your progress photo has been saved privately.');
      }
    } catch (error) {
      Alert.alert(
        'Upload unsuccessful',
        error instanceof Error ? error.message : 'Unable to upload your progress photo.',
      );
    }
  };

  const openSharingSheet = () => {
    setSelectedTrainerId(null);
    setIncludeCaption(false);
    setSharingSheetVisible(true);
  };

  const confirmShare = () => {
    if (!selectedPhoto || !selectedTrainerId) {
      Alert.alert('Choose a trainer', 'Select a trainer before sharing this photo.');
      return;
    }

    const trainer = eligibleTrainers.find(
      (item) => item.trainer_id === selectedTrainerId,
    );

    const trainerName = trainer
      ? [trainer.first_name, trainer.last_name].filter(Boolean).join(' ') ||
        'this trainer'
      : 'this trainer';

    Alert.alert(
      'Share progress photo?',
      `Give ${trainerName} access to this photo?${
        includeCaption
          ? ' Your caption will also be shared.'
          : ' Your caption will remain private.'
      }`,
      [
        {
          text: 'Cancel',
          style: 'cancel',
        },
        {
          text: 'Share photo',
          onPress: async () => {
            try {
              await shareMutation.mutateAsync({
                trainerId: selectedTrainerId,
                includeCaption,
              });

              setSelectedTrainerId(null);
              setIncludeCaption(false);

              Alert.alert('Photo shared', `${trainerName} can now view this photo.`);
            } catch (error) {
              Alert.alert(
                'Unable to share photo',
                error instanceof Error ? error.message : 'Please try again.',
              );
            }
          },
        },
      ],
    );
  };

  const confirmRevokeShare = (trainerId: string, trainerName: string) => {
    Alert.alert(
      'Revoke photo access?',
      `${trainerName} will no longer be able to access this progress photo.`,
      [
        {
          text: 'Keep access',
          style: 'cancel',
        },
        {
          text: 'Revoke access',
          style: 'destructive',
          onPress: async () => {
            try {
              await revokeMutation.mutateAsync(trainerId);

              Alert.alert('Access revoked', `${trainerName}'s access has been revoked.`);
            } catch (error) {
              Alert.alert(
                'Unable to revoke access',
                error instanceof Error ? error.message : 'Please try again.',
              );
            }
          },
        },
      ],
    );
  };

  const getTrainerName = (trainerId: string) => {
    const trainer = eligibleTrainers.find((item) => item.trainer_id === trainerId);

    return trainer
      ? [trainer.first_name, trainer.last_name].filter(Boolean).join(' ') ||
          'TRAINR trainer'
      : `Trainer ${trainerId.slice(0, 8)}`;
  };

  const confirmDelete = (photo: ProgressPhoto) => {
    Alert.alert(
      'Delete progress photo?',
      'This photo and its sharing records will be permanently removed. This action cannot be undone.',
      [
        {
          text: 'Keep photo',
          style: 'cancel',
        },
        {
          text: 'Delete photo',
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteMutation.mutateAsync(photo.id);
              setSelectedPhoto(null);
            } catch (error) {
              Alert.alert(
                'Unable to delete photo',
                error instanceof Error ? error.message : 'Please try again.',
              );
            }
          },
        },
      ],
    );
  };

  const toggleComparisonPhoto = (photoId: string) => {
    setComparisonPhotoIds((current) => {
      if (current.includes(photoId)) {
        return current.filter((id) => id !== photoId);
      }

      if (current.length >= 2) {
        return current;
      }

      return [...current, photoId];
    });
  };

  const startComparison = () => {
    setComparisonPhotoIds([]);
    setComparisonVisible(false);
    setComparisonMode(true);
  };

  const cancelComparison = () => {
    setComparisonMode(false);
    setComparisonVisible(false);
    setComparisonPhotoIds([]);
  };

  const swapComparisonPhotos = () => {
    setComparisonPhotoIds((current) => [current[1], current[0]]);
  };

  useEffect(() => {
    if (
      comparisonVisible &&
      (comparisonPhotos.length !== 2 || comparisonPhotoIds.length !== 2)
    ) {
      cancelComparison();
    }
  }, [comparisonVisible, comparisonPhotos.length, comparisonPhotoIds.length]);

  const renderPhoto = (photo: ProgressPhotoWithUrl) => {
    const selectionIndex = comparisonPhotoIds.indexOf(photo.id);
    const isComparisonSelected = selectionIndex !== -1;

    return (
      <Pressable
        key={photo.id}
        accessibilityRole="button"
        accessibilityLabel={
          comparisonMode
            ? `Select progress photo from ${formatProgressDate(photo.progress_date)}`
            : `Progress photo from ${formatProgressDate(photo.progress_date)}`
        }
        accessibilityState={
          comparisonMode ? { selected: isComparisonSelected } : undefined
        }
        onPress={() =>
          comparisonMode ? toggleComparisonPhoto(photo.id) : setSelectedPhoto(photo)
        }
        style={{
          flex: 1,
          minWidth: 0,
          marginBottom: spacing.md,
        }}
      >
        <View
          style={{
            aspectRatio: 0.82,
            overflow: 'hidden',
            borderRadius: radius.md,
            backgroundColor: colors.surface.muted,
            borderColor:
              comparisonMode && isComparisonSelected
                ? colors.primary
                : colors.border.default,
            borderWidth: comparisonMode && isComparisonSelected ? 3 : 1,
          }}
        >
          {photo.signedUrl ? (
            <Image
              source={{ uri: photo.signedUrl }}
              contentFit="cover"
              transition={180}
              style={{
                width: '100%',
                height: '100%',
              }}
            />
          ) : (
            <View
              style={{
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                gap: spacing.sm,
              }}
            >
              <Images size={28} color={colors.text.tertiary} />

              <AppText variant="caption" color={colors.text.secondary} align="center">
                {photo.imageError ? 'Image unavailable' : 'Loading image'}
              </AppText>
            </View>
          )}
        </View>

        <AppText
          variant="caption"
          color={colors.text.secondary}
          style={{ marginTop: spacing.xs }}
        >
          {formatProgressDate(photo.progress_date)}
        </AppText>

        {comparisonMode ? (
          <AppText
            variant="caption"
            color={isComparisonSelected ? colors.primary : colors.text.secondary}
            style={{ marginTop: spacing.xs }}
          >
            {isComparisonSelected ? `Selected ${selectionIndex + 1}` : 'Tap to select'}
          </AppText>
        ) : null}
      </Pressable>
    );
  };

  if (profile?.role !== 'gym_goer') {
    return (
      <Screen>
        <AppText variant="h3">Progress Photos</AppText>

        <AppText color={colors.text.secondary}>
          Progress photo galleries are available to gym-goers.
        </AppText>
      </Screen>
    );
  }

  return (
    <>
      <Screen scroll>
        <View
          style={{
            paddingTop: spacing.sm,
            paddingBottom: spacing.xxxl,
          }}
        >
          {/* Header */}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              marginBottom: spacing.xl,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Go back"
              onPress={() => router.back()}
              style={{
                width: 42,
                height: 42,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 12,
                borderWidth: 1,
                borderColor: colors.border.default,
              }}
            >
              <ArrowLeft size={20} color={colors.text.primary} />
            </Pressable>

            <View style={{ flex: 1 }}>
              <AppText variant="h2" color={colors.text.primary}>
                Progress Photos
              </AppText>

              <AppText variant="caption" color={colors.text.secondary}>
                Your private fitness journey
              </AppText>
            </View>
          </View>

          {/* Privacy Notice */}
          <Card variant="outlined" style={{ marginBottom: spacing.xl }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: spacing.md,
              }}
            >
              <LockKeyhole size={20} color={colors.primary} />

              <View
                style={{
                  flex: 1,
                  gap: spacing.xs,
                }}
              >
                <AppText variant="bodyMedium">Your photos are private</AppText>

                <AppText variant="bodySmall" color={colors.text.secondary}>
                  Only you can access your progress photos unless you explicitly choose to
                  share them with a trainer.
                </AppText>
              </View>
            </View>
          </Card>

          {/* Upload Progress Photo */}
          <Button
            fullWidth
            onPress={openUploadSheet}
            leftIcon={<Camera size={19} color="#FFFFFF" />}
          >
            Add Progress Photo
          </Button>

          {/* Photo Comparison */}
          <View
            style={{
              marginTop: spacing.md,
              gap: spacing.sm,
            }}
          >
            <Button
              fullWidth
              variant="outline"
              disabled={!comparisonMode && photos.length < 2}
              onPress={comparisonMode ? cancelComparison : startComparison}
            >
              {comparisonMode ? 'Cancel comparison' : 'Compare Photos'}
            </Button>

            {comparisonMode ? (
              <>
                <AppText variant="caption" color={colors.text.secondary}>
                  Select two photos to compare ({comparisonPhotoIds.length}/2 selected).
                </AppText>

                <Button
                  fullWidth
                  disabled={comparisonPhotoIds.length !== 2}
                  onPress={() => setComparisonVisible(true)}
                >
                  Compare selected photos
                </Button>
              </>
            ) : null}
          </View>

          {/* Gallery Header */}
          <View
            style={{
              marginTop: spacing.xl,
              marginBottom: spacing.lg,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.md,
            }}
          >
            <View style={{ flex: 1 }}>
              <AppText variant="h3">Your Gallery</AppText>

              <AppText variant="caption" color={colors.text.secondary}>
                {photos.length} {photos.length === 1 ? 'photo' : 'photos'}
              </AppText>
            </View>

            {/* Gallery Layout Toggle */}
            <View
              style={{
                flexDirection: 'row',
                padding: spacing.xs,
                borderRadius: radius.md,
                backgroundColor: colors.surface.muted,
                gap: spacing.xs,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Grid view"
                accessibilityState={{
                  selected: layout === 'grid',
                }}
                onPress={() => handleLayoutChange('grid')}
                style={{
                  width: 42,
                  height: 40,
                  borderRadius: radius.sm,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor:
                    layout === 'grid' ? colors.surface.default : 'transparent',
                }}
              >
                <Grid2X2
                  size={19}
                  color={layout === 'grid' ? colors.primary : colors.text.secondary}
                />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Timeline view"
                accessibilityState={{
                  selected: layout === 'timeline',
                }}
                onPress={() => handleLayoutChange('timeline')}
                style={{
                  width: 42,
                  height: 40,
                  borderRadius: radius.sm,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor:
                    layout === 'timeline' ? colors.surface.default : 'transparent',
                }}
              >
                <List
                  size={20}
                  color={layout === 'timeline' ? colors.primary : colors.text.secondary}
                />
              </Pressable>
            </View>
          </View>

          {/* Gallery Content */}
          {galleryQuery.isLoading || !preferenceLoaded ? (
            <View
              style={{
                paddingVertical: spacing.xxxl,
                alignItems: 'center',
                gap: spacing.md,
              }}
            >
              <ActivityIndicator color={colors.primary} />

              <AppText color={colors.text.secondary}>Loading your gallery...</AppText>
            </View>
          ) : galleryQuery.isError ? (
            <Card variant="outlined">
              <AppText variant="bodyMedium">
                We couldn't load your progress photos.
              </AppText>

              <AppText
                variant="bodySmall"
                color={colors.text.secondary}
                style={{ marginTop: spacing.xs }}
              >
                {galleryQuery.error instanceof Error
                  ? galleryQuery.error.message
                  : 'Please try again.'}
              </AppText>

              <Button
                variant="outline"
                fullWidth
                style={{ marginTop: spacing.md }}
                onPress={() => galleryQuery.refetch()}
              >
                Try again
              </Button>
            </Card>
          ) : comparisonVisible && comparisonPhotos.length === 2 ? (
            /* Photo Comparison */
            <View style={{ gap: spacing.lg }}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <AppText variant="h3">Photo comparison</AppText>

                <Button size="small" variant="ghost" onPress={cancelComparison}>
                  Done
                </Button>
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  gap: spacing.sm,
                }}
              >
                {comparisonPhotos.map((photo, index) => (
                  <View
                    key={photo.id}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      gap: spacing.sm,
                    }}
                  >
                    <AppText variant="bodyMedium" align="center">
                      {index === 0 ? 'Before' : 'After'}
                    </AppText>

                    {photo.signedUrl ? (
                      <Image
                        source={{ uri: photo.signedUrl }}
                        contentFit="contain"
                        style={{
                          width: '100%',
                          height: 280,
                          borderRadius: radius.md,
                          backgroundColor: colors.surface.muted,
                        }}
                      />
                    ) : (
                      <View
                        style={{
                          height: 280,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: colors.surface.muted,
                          borderRadius: radius.md,
                        }}
                      >
                        <AppText variant="caption" color={colors.text.secondary}>
                          Image unavailable
                        </AppText>
                      </View>
                    )}

                    <AppText
                      variant="caption"
                      color={colors.text.secondary}
                      align="center"
                    >
                      {formatProgressDate(photo.progress_date)}
                    </AppText>
                  </View>
                ))}
              </View>

              <Button
                fullWidth
                variant="outline"
                leftIcon={<ArrowLeftRight size={18} color={colors.text.primary} />}
                onPress={swapComparisonPhotos}
              >
                Swap photos
              </Button>

              <AppText variant="caption" color={colors.text.secondary} align="center">
                This comparison is private. Your original photos remain unchanged.
              </AppText>
            </View>
          ) : photos.length === 0 ? (
            /* Empty Gallery */
            <Card
              variant="outlined"
              style={{
                alignItems: 'center',
                paddingVertical: spacing.xxl,
                gap: spacing.md,
              }}
            >
              <Images size={38} color={colors.text.tertiary} />

              <AppText variant="h3" align="center">
                Your journey starts here
              </AppText>

              <AppText variant="bodySmall" color={colors.text.secondary} align="center">
                Add your first progress photo to start building a private visual record of
                your fitness journey.
              </AppText>

              <Button variant="outline" onPress={openUploadSheet}>
                Add your first photo
              </Button>
            </Card>
          ) : layout === 'grid' ? (
            /* Grid Gallery */
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
              }}
            >
              {photos.map((photo) => (
                <View key={photo.id} style={{ width: '48.5%' }}>
                  {renderPhoto(photo)}
                </View>
              ))}
            </View>
          ) : (
            /* Timeline Gallery */
            <View style={{ gap: spacing.xl }}>
              {groupedPhotos.map(([date, datePhotos]) => (
                <View key={date} style={{ gap: spacing.md }}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.sm,
                    }}
                  >
                    <CalendarDays size={17} color={colors.text.secondary} />

                    <AppText variant="bodyMedium">{formatProgressDate(date)}</AppText>
                  </View>

                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      gap: spacing.md,
                    }}
                  >
                    {datePhotos.map((photo) => (
                      <View
                        key={photo.id}
                        style={{
                          width: datePhotos.length === 1 ? '100%' : '47.5%',
                        }}
                      >
                        {renderPhoto(photo)}
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      </Screen>

      {/* Upload Progress Photo Sheet */}
      <BottomSheet
        visible={uploadSheetVisible}
        onClose={() => setUploadSheetVisible(false)}
        title="Add Progress Photo"
        subtitle="Choose a date and caption before selecting your photo."
        footer={
          <Button
            fullWidth
            loading={uploadMutation.isPending}
            disabled={uploadMutation.isPending}
            onPress={handleUpload}
          >
            Choose Photo
          </Button>
        }
      >
        <Input
          label="Progress date"
          value={progressDate}
          onChangeText={setProgressDate}
          placeholder="YYYY-MM-DD"
          autoCapitalize="none"
          keyboardType="numbers-and-punctuation"
          helperText="Use YYYY-MM-DD. Future dates aren't allowed."
        />

        <Input
          label="Caption (optional)"
          value={caption}
          onChangeText={setCaption}
          placeholder="Add a note about your progress"
          multiline
          maxLength={500}
          style={{
            minHeight: 90,
            textAlignVertical: 'top',
            paddingTop: spacing.md,
          }}
        />

        <AppText variant="caption" color={colors.text.secondary}>
          Maximum image size: 5 MB. Supported formats: JPEG, PNG and WebP.
        </AppText>
      </BottomSheet>

      {/* Progress Photo Details Sheet */}
      <BottomSheet
        visible={Boolean(selectedPhoto) && !sharingSheetVisible}
        onClose={() => setSelectedPhoto(null)}
        title="Progress Photo"
        subtitle={
          selectedPhoto ? formatProgressDate(selectedPhoto.progress_date) : undefined
        }
        footer={
          selectedPhoto ? (
            <Button
              fullWidth
              variant="destructive"
              loading={deleteMutation.isPending}
              disabled={deleteMutation.isPending}
              leftIcon={<Trash2 size={18} color="#FFFFFF" />}
              onPress={() => confirmDelete(selectedPhoto)}
            >
              Delete Photo
            </Button>
          ) : undefined
        }
      >
        {selectedPhoto?.signedUrl ? (
          <Image
            source={{ uri: selectedPhoto.signedUrl }}
            contentFit="contain"
            style={{
              width: '100%',
              height: 360,
              borderRadius: radius.md,
              backgroundColor: colors.surface.muted,
            }}
          />
        ) : (
          <View
            style={{
              height: 180,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <AppText color={colors.text.secondary}>
              This photo is currently unavailable.
            </AppText>
          </View>
        )}

        {selectedPhoto?.caption ? (
          <AppText variant="body">{selectedPhoto.caption}</AppText>
        ) : (
          <AppText variant="bodySmall" color={colors.text.tertiary}>
            No caption added.
          </AppText>
        )}

        <Button
          fullWidth
          variant="outline"
          style={{ marginTop: spacing.md }}
          onPress={openSharingSheet}
        >
          Manage sharing
        </Button>
      </BottomSheet>

      {/* Share Progress Photo Sheet */}
      <BottomSheet
        visible={sharingSheetVisible}
        closeDisabled={shareMutation.isPending || revokeMutation.isPending}
        onClose={() => setSharingSheetVisible(false)}
        title="Share Progress Photo"
        subtitle="Choose a published TRAINR trainer. Your photo stays private until you confirm sharing."
        footer={
          <Button
            fullWidth
            loading={shareMutation.isPending}
            disabled={
              !selectedTrainerId || shareMutation.isPending || revokeMutation.isPending
            }
            onPress={confirmShare}
          >
            Share Photo
          </Button>
        }
      >
        <AppText variant="bodyMedium">Trainers with access</AppText>

        {sharesLoading ? (
          <ActivityIndicator color={colors.primary} />
        ) : sharesError ? (
          <View style={{ gap: spacing.sm }}>
            <AppText color={colors.text.secondary}>
              Unable to load current sharing permissions.
            </AppText>

            <Button
              size="small"
              variant="outline"
              onPress={() => {
                void refetchPhotoShares();
              }}
            >
              Retry permissions
            </Button>
          </View>
        ) : activePhotoShares.length === 0 ? (
          <AppText variant="bodySmall" color={colors.text.secondary}>
            This photo has not been shared with anyone.
          </AppText>
        ) : (
          activePhotoShares.map((share) => {
            const trainerName = getTrainerName(share.trainer_id);

            return (
              <View
                key={share.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: spacing.md,
                  paddingVertical: spacing.sm,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border.default,
                }}
              >
                <View style={{ flex: 1 }}>
                  <AppText variant="bodyMedium">{trainerName}</AppText>

                  <AppText variant="caption" color={colors.text.secondary}>
                    {share.include_caption ? 'Caption shared' : 'Photo only'}
                  </AppText>
                </View>

                <Button
                  size="small"
                  variant="outline"
                  loading={revokeMutation.isPending}
                  disabled={revokeMutation.isPending}
                  onPress={() => confirmRevokeShare(share.trainer_id, trainerName)}
                >
                  Revoke
                </Button>
              </View>
            );
          })
        )}

        {/* Select Trainer */}
        <View
          style={{
            gap: spacing.sm,
            marginTop: spacing.lg,
          }}
        >
          <AppText variant="bodyMedium">Share with a trainer</AppText>

          {trainersLoading ? (
            <ActivityIndicator color={colors.primary} />
          ) : trainersError ? (
            <View style={{ gap: spacing.sm }}>
              <AppText color={colors.text.secondary}>
                Unable to load eligible trainers. Please try again.
              </AppText>

              <Button
                size="small"
                variant="outline"
                onPress={() => {
                  void refetchTrainers();
                }}
              >
                Retry trainers
              </Button>
            </View>
          ) : eligibleTrainers.length === 0 ? (
            <AppText variant="bodySmall" color={colors.text.secondary}>
              No eligible published trainers are currently available.
            </AppText>
          ) : (
            eligibleTrainers.map((trainer) => {
              const trainerName =
                [trainer.first_name, trainer.last_name].filter(Boolean).join(' ') ||
                'TRAINR trainer';

              const isSelected = selectedTrainerId === trainer.trainer_id;

              const alreadyShared = activePhotoShares.some(
                (share) => share.trainer_id === trainer.trainer_id,
              );

              return (
                <Pressable
                  key={trainer.trainer_id}
                  accessibilityRole="button"
                  accessibilityLabel={`Share with ${trainerName}`}
                  accessibilityState={{
                    selected: isSelected,
                    disabled: alreadyShared,
                  }}
                  disabled={alreadyShared}
                  onPress={() => setSelectedTrainerId(trainer.trainer_id)}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: spacing.md,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderColor: isSelected ? colors.primary : colors.border.default,
                    backgroundColor: isSelected
                      ? colors.surface.muted
                      : colors.surface.default,
                    opacity: alreadyShared ? 0.55 : 1,
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <AppText variant="bodyMedium">{trainerName}</AppText>

                    {alreadyShared ? (
                      <AppText variant="caption" color={colors.text.secondary}>
                        Already has access
                      </AppText>
                    ) : null}
                  </View>

                  <AppText
                    variant="caption"
                    color={isSelected ? colors.primary : colors.text.secondary}
                  >
                    {alreadyShared ? 'Shared' : isSelected ? 'Selected' : 'Select'}
                  </AppText>
                </Pressable>
              );
            })
          )}
        </View>

        {/* Caption Sharing Preference */}
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel="Include caption when sharing"
          accessibilityState={{
            checked: includeCaption,
          }}
          onPress={() => setIncludeCaption((current) => !current)}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.md,
            marginTop: spacing.lg,
            paddingVertical: spacing.sm,
          }}
        >
          <View
            style={{
              width: 22,
              height: 22,
              borderWidth: 1,
              borderColor: includeCaption ? colors.primary : colors.border.default,
              borderRadius: radius.xs,
              backgroundColor: includeCaption ? colors.primary : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {includeCaption ? (
              <AppText color="#FFFFFF" variant="caption">
                ✓
              </AppText>
            ) : null}
          </View>

          <View style={{ flex: 1 }}>
            <AppText variant="bodyMedium">Include caption when sharing</AppText>

            <AppText variant="caption" color={colors.text.secondary}>
              Off by default. Your caption remains private unless you opt in.
            </AppText>
          </View>
        </Pressable>

        <AppText variant="caption" color={colors.text.secondary}>
          Sharing a photo does not grant chat access. You can revoke photo access at any
          time.
        </AppText>
      </BottomSheet>
    </>
  );
}
