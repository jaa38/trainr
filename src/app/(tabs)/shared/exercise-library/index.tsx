import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/AppText';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/Button';
import { useAuth } from '@/providers/AuthProvider';
import {
  createExercise,
  deleteExercise,
  getExercises,
  getTrainerSharedExerciseIds,
  getExerciseShareRecipients,
  getExerciseShares,
  revokeExerciseShare,
  shareExerciseWithGymGoer,
  updateExercise,
  type Exercise,
  type ExerciseInput,
  type ExerciseShare,
  type ExerciseShareRecipient,
} from '@/services/exercises';
import { useTrainrTheme } from '@/theme';

type ExerciseFilter = 'All' | 'Shared' | 'My Exercises';

type ExerciseForm = {
  name: string;
  description: string;
  muscle_group: string;
  category: string;
  equipment: string;
  instructions: string;
  image_url: string;
  video_url: string;
};

const filters: ExerciseFilter[] = ['All', 'Shared', 'My Exercises'];

const emptyForm: ExerciseForm = {
  name: '',
  description: '',
  muscle_group: '',
  category: '',
  equipment: '',
  instructions: '',
  image_url: '',
  video_url: '',
};

export default function ExerciseLibraryScreen() {
  const { colors, spacing, radius } = useTrainrTheme();
  const { user, profile } = useAuth();
  const isTrainer = profile?.role === 'trainer';
  const insets = useSafeAreaInsets();

  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [sharedExerciseIds, setSharedExerciseIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<ExerciseFilter>('All');

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [formVisible, setFormVisible] = useState(false);
  const [editingExercise, setEditingExercise] = useState<Exercise | null>(null);
  const [form, setForm] = useState<ExerciseForm>(emptyForm);

  const [exerciseToDelete, setExerciseToDelete] = useState<Exercise | null>(null);

  const [sharingExercise, setSharingExercise] = useState<Exercise | null>(null);
  const [shareRecipients, setShareRecipients] = useState<ExerciseShareRecipient[]>([]);
  const [exerciseShares, setExerciseShares] = useState<ExerciseShare[]>([]);
  const [selectedGymGoerIds, setSelectedGymGoerIds] = useState<string[]>([]);
  const [shareSheetVisible, setShareSheetVisible] = useState(false);
  const [isLoadingShareData, setIsLoadingShareData] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [revokingShareId, setRevokingShareId] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  const hasActiveFilters = search.trim().length > 0 || activeFilter !== 'All';

  // Reserve space for the floating NativeTabs bar and bottom safe area.
  const bottomContentPadding = spacing.xxxl + insets.bottom + 100;

  // ---------------------------------------------------------------------------
  // Load exercises
  // ---------------------------------------------------------------------------

  useEffect(() => {
    let isActive = true;

    const fetchExercises = async () => {
      try {
        const result = await getExercises();
        const sharedIds = isTrainer
          ? await getTrainerSharedExerciseIds()
          : [];

        if (isActive) {
          setExercises(result);
          setSharedExerciseIds(sharedIds);
          setErrorMessage(null);
        }
      } catch (error) {
        if (isActive) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : 'Unable to load your exercise library.',
          );
        }
      } finally {
        if (isActive) {
          setIsLoading(false);
        }
      }
    };

    void fetchExercises();

    return () => {
      isActive = false;
    };
  }, [isTrainer]);

  // Manual retry after an error.
  const handleRetry = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);

    try {
      const result = await getExercises();
      const sharedIds = isTrainer
        ? await getTrainerSharedExerciseIds()
        : [];

      setExercises(result);
      setSharedExerciseIds(sharedIds);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unable to load your exercise library.',
      );
    } finally {
      setIsLoading(false);
    }
  }, [isTrainer]);

  // ---------------------------------------------------------------------------
  // Exercise filtering
  // ---------------------------------------------------------------------------

  const filteredExercises = useMemo(() => {
    const query = search.trim().toLowerCase();

    const results = exercises.filter((exercise) => {
      const isOwned = exercise.created_by === user?.id;

      const isShared = isTrainer
        ? exercise.created_by === null ||
          sharedExerciseIds.includes(exercise.id)
        : !isOwned;

      const matchesFilter =
        activeFilter === 'All' ||
        (activeFilter === 'Shared' && isShared) ||
        (activeFilter === 'My Exercises' && isOwned);

      const searchableContent = [
        exercise.name,
        exercise.description,
        exercise.muscle_group,
        exercise.category,
        ...(exercise.equipment ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return matchesFilter && searchableContent.includes(query);
    });

    return results;
  }, [exercises, search, activeFilter, user?.id, isTrainer, sharedExerciseIds]);

  const sharedCount = exercises.filter((exercise) => {
    const isOwned = exercise.created_by === user?.id;

    return isTrainer
      ? exercise.created_by === null ||
          sharedExerciseIds.includes(exercise.id)
      : !isOwned;
  }).length;

  const personalCount = exercises.filter(
    (exercise) => exercise.created_by === user?.id,
  ).length;

  // ---------------------------------------------------------------------------
  // Create and edit exercises
  // ---------------------------------------------------------------------------

  function openCreateForm() {
    setEditingExercise(null);
    setForm(emptyForm);
    setFormError(null);
    setFormVisible(true);
  }

  function openEditForm(exercise: Exercise) {
    setEditingExercise(exercise);

    setForm({
      name: exercise.name,
      description: exercise.description ?? '',
      muscle_group: exercise.muscle_group ?? '',
      category: exercise.category ?? '',
      equipment: (exercise.equipment ?? []).join(', '),
      instructions: exercise.instructions ?? '',
      image_url: exercise.image_url ?? '',
      video_url: exercise.video_url ?? '',
    });

    setFormError(null);
    setFormVisible(true);
  }

  function updateFormField<K extends keyof ExerciseForm>(
    field: K,
    value: ExerciseForm[K],
  ) {
    setForm((current) => ({
      ...current,
      [field]: value,
    }));
  }

  async function handleSaveExercise() {
    if (isSaving) return;

    const trimmedName = form.name.trim();

    if (!trimmedName) {
      setFormError('Enter an exercise name to continue.');
      return;
    }

    const input: ExerciseInput = {
      name: trimmedName,
      description: form.description,
      muscle_group: form.muscle_group,
      category: form.category,
      equipment: form.equipment
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
      instructions: form.instructions,
      image_url: form.image_url,
      video_url: form.video_url,
    };

    setIsSaving(true);
    setFormError(null);

    try {
      if (editingExercise) {
        const updated = await updateExercise(editingExercise.id, input);

        setExercises((current) =>
          current.map((exercise) => (exercise.id === updated.id ? updated : exercise)),
        );
      } else {
        const created = await createExercise(input);

        setExercises((current) =>
          [...current, created].sort((a, b) => a.name.localeCompare(b.name)),
        );
      }

      setFormVisible(false);
      setEditingExercise(null);
      setForm(emptyForm);
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : 'Unable to save this exercise. Please try again.',
      );
    } finally {
      setIsSaving(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Delete exercises
  // ---------------------------------------------------------------------------

  async function handleDeleteExercise() {
    if (!exerciseToDelete || isDeleting) return;

    setIsDeleting(true);

    try {
      await deleteExercise(exerciseToDelete.id);

      setExercises((current) =>
        current.filter((exercise) => exercise.id !== exerciseToDelete.id),
      );

      setExerciseToDelete(null);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unable to delete this exercise.',
      );

      setExerciseToDelete(null);
    } finally {
      setIsDeleting(false);
    }
  }


  // ---------------------------------------------------------------------------
  // Exercise sharing
  // ---------------------------------------------------------------------------

  const activeShareIds = useMemo(
    () =>
      new Set(
        exerciseShares
          .filter((share) => !share.revoked_at)
          .map((share) => share.gym_goer_id),
      ),
    [exerciseShares],
  );

  async function refreshExerciseShares(exerciseId: string) {
    const result = await getExerciseShares(exerciseId);
    setExerciseShares(result);
  }

  async function openShareSheet(exercise: Exercise) {
    setSharingExercise(exercise);
    setShareSheetVisible(true);
    setShareError(null);
    setSelectedGymGoerIds([]);
    setIsLoadingShareData(true);

    try {
      const [recipients, shares] = await Promise.all([
        getExerciseShareRecipients(),
        getExerciseShares(exercise.id),
      ]);

      setShareRecipients(recipients);
      setExerciseShares(shares);
    } catch (error) {
      setShareError(
        error instanceof Error
          ? error.message
          : 'Unable to load exercise-sharing information.',
      );
    } finally {
      setIsLoadingShareData(false);
    }
  }

  function toggleGymGoerSelection(gymGoerId: string) {
    setSelectedGymGoerIds((current) =>
      current.includes(gymGoerId)
        ? current.filter((id) => id !== gymGoerId)
        : [...current, gymGoerId],
    );
  }

  async function handleShareExercise() {
    if (!sharingExercise || selectedGymGoerIds.length === 0 || isSharing) {
      return;
    }

    setIsSharing(true);
    setShareError(null);

    try {
      for (const gymGoerId of selectedGymGoerIds) {
        await shareExerciseWithGymGoer(sharingExercise.id, gymGoerId);
      }

      await refreshExerciseShares(sharingExercise.id);
      setSharedExerciseIds(await getTrainerSharedExerciseIds());
      setSelectedGymGoerIds([]);
    } catch (error) {
      setShareError(
        error instanceof Error
          ? error.message
          : 'Unable to share this exercise. Please try again.',
      );

      // Refresh history even if one of several share operations failed.
      try {
        await refreshExerciseShares(sharingExercise.id);
        setSharedExerciseIds(await getTrainerSharedExerciseIds());
      } catch {
        // Preserve the original sharing error.
      }
    } finally {
      setIsSharing(false);
    }
  }

  async function handleRevokeExerciseShare(share: ExerciseShare) {
    if (!sharingExercise || revokingShareId) return;

    setRevokingShareId(share.share_id);
    setShareError(null);

    try {
      await revokeExerciseShare(
        sharingExercise.id,
        share.gym_goer_id,
      );

      await refreshExerciseShares(sharingExercise.id);
      setSharedExerciseIds(await getTrainerSharedExerciseIds());
    } catch (error) {
      setShareError(
        error instanceof Error
          ? error.message
          : 'Unable to revoke this exercise share.',
      );
    } finally {
      setRevokingShareId(null);
    }
  }

  function getGymGoerName(
    person: { first_name: string | null; last_name: string | null },
  ) {
    const name = [person.first_name, person.last_name]
      .filter(Boolean)
      .join(' ')
      .trim();

    return name || 'TRAINR member';
  }

  // ---------------------------------------------------------------------------
  // Search and filters
  // ---------------------------------------------------------------------------

  function clearFilters() {
    setSearch('');
    setActiveFilter('All');
  }

  // ---------------------------------------------------------------------------
  // Form styles and fields
  // ---------------------------------------------------------------------------

  const inputStyle = {
    minHeight: 50,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.background.secondary,
    color: colors.text.primary,
    fontSize: 15,
  } as const;

  function renderFormField(
    label: string,
    field: keyof ExerciseForm,
    placeholder: string,
    multiline = false,
  ) {
    return (
      <View style={{ gap: spacing.xs }}>
        <AppText variant="button" color={colors.text.primary}>
          {label}
        </AppText>

        <TextInput
          value={form[field]}
          onChangeText={(value) => updateFormField(field, value)}
          placeholder={placeholder}
          placeholderTextColor={colors.text.tertiary}
          accessibilityLabel={label}
          multiline={multiline}
          textAlignVertical={multiline ? 'top' : 'center'}
          autoCapitalize={
            field === 'image_url' || field === 'video_url' ? 'none' : 'sentences'
          }
          style={{
            ...inputStyle,
            minHeight: multiline ? 110 : 50,
            textAlignVertical: multiline ? 'top' : 'center',
          }}
        />
      </View>
    );
  }

  // ---------------------------------------------------------------------------
  // Screen
  // ---------------------------------------------------------------------------

  return (
    <SafeAreaView
      edges={['top']}
      style={{
        flex: 1,
        backgroundColor: colors.background.primary,
      }}
    >
      {/* Header */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.md,
          gap: spacing.md,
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

        <AppText variant="h2" color={colors.text.primary}>
          Exercise Library
        </AppText>
      </View>

      {/* Content */}
      <ScrollView
        contentContainerStyle={{
          padding: spacing.lg,
          paddingBottom: bottomContentPadding,
          gap: spacing.lg,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Introduction */}
        <View style={{ gap: spacing.sm }}>
          <AppText
            variant="caption"
            color={colors.brand.red}
            style={{
              letterSpacing: 1.5,
              textTransform: 'uppercase',
            }}
          >
            {isTrainer ? 'TRAINER WORKSPACE' : 'YOUR FITNESS LIBRARY'}
          </AppText>

          <AppText variant="h1" color={colors.text.primary}>
            {isTrainer ? 'Your Exercise Library.' : 'Explore Exercises.'}
          </AppText>

          <AppText variant="body" color={colors.text.secondary}>
            {isTrainer
              ? 'Manage your movements and build your training knowledge. Explore shared exercises or create your own exercise collection.'
              : 'Explore the exercise library, including movements shared by your personal trainer.'}
          </AppText>
        </View>

        {/* Overview */}
        <View style={{ flexDirection: 'row', gap: spacing.md }}>
          <View
            style={{
              flex: 1,
              padding: spacing.md,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border.default,
              backgroundColor: colors.background.secondary,
              gap: spacing.xs,
            }}
          >
            <AppText variant="caption" color={colors.text.secondary}>
              {isTrainer ? 'SHARED EXERCISES' : 'TRAINER & GLOBAL'}
            </AppText>

            <AppText variant="h1" color={colors.text.primary}>
              {sharedCount}
            </AppText>
          </View>

          <View
            style={{
              flex: 1,
              padding: spacing.md,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border.default,
              backgroundColor: colors.background.secondary,
              gap: spacing.xs,
            }}
          >
            <AppText variant="caption" color={colors.text.secondary}>
              YOUR EXERCISES
            </AppText>

            <AppText variant="h1" color={colors.brand.red}>
              {personalCount}
            </AppText>
          </View>
        </View>

        {/* Trainer-only exercise creation */}
        {user && (isTrainer || profile?.role === 'gym_goer') ? (
          <Button variant="primary" fullWidth onPress={openCreateForm}>
            + Add exercise
          </Button>
        ) : null}

        {/* Search */}
        <View
          style={{
            minHeight: 52,
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: spacing.md,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.border.default,
            backgroundColor: colors.background.secondary,
          }}
        >
          <MaterialCommunityIcons name="magnify" size={21} color={colors.text.tertiary} />

          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Exercise, muscle or equipment"
            placeholderTextColor={colors.text.tertiary}
            accessibilityLabel="Search exercises"
            returnKeyType="search"
            autoCapitalize="none"
            style={{
              flex: 1,
              marginLeft: spacing.md,
              paddingVertical: spacing.sm,
              color: colors.text.primary,
              fontSize: 15,
            }}
          />

          {search.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear exercise search"
              onPress={() => setSearch('')}
              hitSlop={8}
            >
              <AppText variant="button" color={colors.brand.red}>
                Clear
              </AppText>
            </Pressable>
          ) : null}
        </View>

        {/* Filters */}
        <View style={{ gap: spacing.md }}>
          <AppText variant="h3" color={colors.text.primary}>
            EXERCISES
          </AppText>

          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            {filters.map((filter) => {
              const selected = activeFilter === filter;

              return (
                <Pressable
                  key={filter}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => setActiveFilter(filter)}
                  style={{
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: selected ? colors.brand.red : colors.border.default,
                    backgroundColor: selected
                      ? colors.brand.red
                      : colors.background.primary,
                  }}
                >
                  <AppText
                    variant="button"
                    color={selected ? '#FFFFFF' : colors.text.secondary}
                  >
                    {filter}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Error State */}
        {errorMessage ? (
          <View
            accessibilityRole="alert"
            style={{
              padding: spacing.md,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: colors.error,
              backgroundColor: colors.background.secondary,
              gap: spacing.md,
            }}
          >
            <AppText variant="bodySmall" color={colors.error}>
              {errorMessage}
            </AppText>

            <Button variant="outline" size="small" onPress={handleRetry}>
              Try again
            </Button>
          </View>
        ) : null}

        {/* Exercise List */}
        {isLoading ? (
          <View
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              paddingVertical: spacing.xxl,
              gap: spacing.md,
            }}
          >
            <MaterialCommunityIcons name="dumbbell" size={28} color={colors.brand.red} />

            <AppText variant="bodySmall" color={colors.text.secondary}>
              Loading your exercise library...
            </AppText>
          </View>
        ) : filteredExercises.length > 0 ? (
          <View style={{ gap: spacing.md }}>
            {filteredExercises.map((exercise) => {
              const isOwned = exercise.created_by === user?.id;

              const exerciseCard = (
                <View
                  style={{
                    padding: spacing.md,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderColor: colors.border.default,
                    backgroundColor: colors.background.secondary,
                    gap: spacing.md,
                  }}
                >
                  {/* Exercise Header */}
                  <View
                    style={{
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: spacing.md,
                    }}
                  >
                    <View style={{ flex: 1, gap: spacing.xs }}>
                      <AppText variant="h3" color={colors.text.primary}>
                        {exercise.name}
                      </AppText>

                      <AppText variant="bodySmall" color={colors.text.secondary}>
                        {exercise.muscle_group || 'Muscle group not specified'}
                      </AppText>
                    </View>

                    <View
                      style={{
                        paddingHorizontal: spacing.sm,
                        paddingVertical: spacing.xs,
                        borderRadius: 8,
                        backgroundColor: isOwned
                          ? colors.brand.redLight
                          : colors.background.primary,
                        borderWidth: 1,
                        borderColor: isOwned ? colors.brand.red : colors.border.default,
                      }}
                    >
                      <AppText
                        variant="caption"
                        color={isOwned ? colors.brand.red : colors.text.secondary}
                      >
                        {isOwned ? 'MY EXERCISE' : 'SHARED'}
                      </AppText>
                    </View>
                  </View>

                  {/* Description */}
                  {exercise.description ? (
                    <AppText variant="bodySmall" color={colors.text.secondary}>
                      {exercise.description}
                    </AppText>
                  ) : null}

                  <View
                    style={{
                      height: 1,
                      backgroundColor: colors.border.default,
                    }}
                  />

                  {/* Exercise Details */}
                  <View style={{ gap: spacing.sm }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: spacing.sm,
                      }}
                    >
                      <View style={{ flex: 1, gap: spacing.xs }}>
                        <AppText variant="caption" color={colors.text.tertiary}>
                          CATEGORY
                        </AppText>

                        <AppText variant="bodySmall" color={colors.text.primary}>
                          {exercise.category || 'Not specified'}
                        </AppText>
                      </View>

                      <View style={{ flex: 1, gap: spacing.xs }}>
                        <AppText variant="caption" color={colors.text.tertiary}>
                          EQUIPMENT
                        </AppText>

                        <AppText variant="bodySmall" color={colors.text.primary}>
                          {exercise.equipment?.length
                            ? exercise.equipment.join(', ')
                            : 'No equipment'}
                        </AppText>
                      </View>
                    </View>

                    {exercise.instructions ? (
                      <View style={{ gap: spacing.xs }}>
                        <AppText variant="caption" color={colors.text.tertiary}>
                          INSTRUCTIONS
                        </AppText>

                        <AppText variant="bodySmall" color={colors.text.secondary}>
                          {exercise.instructions}
                        </AppText>
                      </View>
                    ) : null}
                  </View>

                  {/* Swipe Hint */}
                  {isOwned && (isTrainer || profile?.role === 'gym_goer') ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: spacing.xs,
                        paddingTop: spacing.xs,
                      }}
                    >
                      <MaterialCommunityIcons
                        name="gesture-swipe-left"
                        size={17}
                        color={colors.text.secondary}
                      />

                      <AppText variant="caption" color={colors.text.secondary}>
                        {isTrainer
                          ? 'Swipe left to share or manage this exercise'
                          : 'Swipe left to edit or delete this exercise'}
                      </AppText>
                    </View>
                  ) : null}
                </View>
              );

              // Shared exercises are read-only.
              if (!isOwned || (!isTrainer && profile?.role !== 'gym_goer')) {
                return <View key={exercise.id}>{exerciseCard}</View>;
              }

              return (
                <ReanimatedSwipeable
                  key={exercise.id}
                  friction={2}
                  rightThreshold={45}
                  overshootRight={false}
                  containerStyle={{
                    borderRadius: 16,
                    overflow: 'visible',
                  }}
                  renderRightActions={(_progress, _translation, swipeableMethods) => (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'stretch',
                        marginLeft: spacing.sm,
                        borderRadius: 16,
                        overflow: 'hidden',
                        backgroundColor: colors.background.secondary,
                      }}
                    >
                      {/* Share Action — trainers only */}
                      {isTrainer ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Share ${exercise.name}`}
                        onPress={() => {
                          swipeableMethods.close();
                          void openShareSheet(exercise);
                        }}
                        style={{
                          width: 104,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: colors.brand.red,
                          borderRightWidth: 1,
                          borderRightColor: 'rgba(255,255,255,0.2)',
                          gap: spacing.sm,
                        }}
                      >
                        <MaterialCommunityIcons
                          name="share-variant-outline"
                          size={30}
                          color="#FFFFFF"
                        />
                        <AppText variant="button" color="#FFFFFF">
                          Share
                        </AppText>
                      </Pressable>
                      ) : null}

                      {/* Edit Action */}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Edit ${exercise.name}`}
                        onPress={() => {
                          swipeableMethods.close();
                          openEditForm(exercise);
                        }}
                        style={{
                          width: 104,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: colors.background.secondary,
                          borderRightWidth: 1,
                          borderRightColor: colors.border.default,
                          gap: spacing.sm,
                        }}
                      >
                        <MaterialCommunityIcons
                          name="pencil-outline"
                          size={30}
                          color={colors.text.primary}
                        />

                        <AppText variant="button" color={colors.text.primary}>
                          Edit
                        </AppText>
                      </Pressable>

                      {/* Delete Action */}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Delete ${exercise.name}`}
                        onPress={() => {
                          swipeableMethods.close();
                          setExerciseToDelete(exercise);
                        }}
                        style={{
                          width: 104,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: colors.brand.red,
                          gap: spacing.sm,
                        }}
                      >
                        <MaterialCommunityIcons
                          name="trash-can-outline"
                          size={30}
                          color="#FFFFFF"
                        />

                        <AppText variant="button" color="#FFFFFF">
                          Delete
                        </AppText>
                      </Pressable>
                    </View>
                  )}
                >
                  {exerciseCard}
                </ReanimatedSwipeable>
              );
            })}
          </View>
        ) : (
          /* Empty State */
          <View
            style={{
              alignItems: 'center',
              padding: spacing.xl,
              gap: spacing.md,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.border.default,
              backgroundColor: colors.background.secondary,
            }}
          >
            <MaterialCommunityIcons name="dumbbell" size={36} color={colors.brand.red} />

            <AppText variant="h3" color={colors.text.primary}>
              {hasActiveFilters ? 'NO EXERCISES FOUND.' : 'YOUR LIBRARY IS EMPTY.'}
            </AppText>

            <AppText
              variant="body"
              color={colors.text.secondary}
              style={{ textAlign: 'center', lineHeight: 24 }}
            >
              {hasActiveFilters
                ? 'Try another search term or select a different filter.'
                : 'Create your first exercise to start building your training library.'}
            </AppText>

            {hasActiveFilters ? (
              <Pressable
                accessibilityRole="button"
                onPress={clearFilters}
                style={{
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.md,
                  borderRadius: 12,
                  backgroundColor: colors.brand.red,
                }}
              >
                <AppText variant="button" color="#FFFFFF">
                  Clear filters
                </AppText>
              </Pressable>
            ) : user && (isTrainer || profile?.role === 'gym_goer') ? (
              <Button variant="primary" onPress={openCreateForm}>
                Add your first exercise
              </Button>
            ) : (
              <AppText variant="bodySmall" color={colors.text.secondary}>
                There are no exercises available in your library yet.
              </AppText>
            )}
          </View>
        )}

        {/* Footer */}
        <AppText
          variant="caption"
          color={colors.text.tertiary}
          style={{ textAlign: 'center' }}
        >
          TRAINR · YOUR EXERCISE COLLECTION
        </AppText>
      </ScrollView>

      {/* Create / Edit Exercise Bottom Sheet */}
      <BottomSheet
        visible={formVisible}
        onClose={() => {
          if (!isSaving) {
            setFormVisible(false);
            setFormError(null);
          }
        }}
        title={editingExercise ? 'EDIT EXERCISE' : 'ADD EXERCISE'}
        subtitle="Build your exercise collection with clear training information."
        footer={
          <View style={{ flexDirection: 'row', gap: spacing.md }}>
            <View style={{ flex: 1 }}>
              <Button
                variant="outline"
                fullWidth
                disabled={isSaving}
                onPress={() => {
                  setFormVisible(false);
                  setFormError(null);
                }}
              >
                Cancel
              </Button>
            </View>

            <View style={{ flex: 1 }}>
              <Button
                variant="primary"
                fullWidth
                loading={isSaving}
                onPress={handleSaveExercise}
              >
                {editingExercise ? 'Save changes' : 'Create exercise'}
              </Button>
            </View>
          </View>
        }
      >
        {renderFormField('EXERCISE NAME *', 'name', 'e.g. Barbell squat')}

        {renderFormField(
          'DESCRIPTION',
          'description',
          'Brief exercise description',
          true,
        )}

        {renderFormField('MUSCLE GROUP', 'muscle_group', 'e.g. Quadriceps')}

        {renderFormField('CATEGORY', 'category', 'e.g. Strength training')}

        {renderFormField('EQUIPMENT', 'equipment', 'e.g. Barbell, Bench')}

        {renderFormField(
          'INSTRUCTIONS',
          'instructions',
          'Explain how to perform the exercise',
          true,
        )}

        {renderFormField('IMAGE URL', 'image_url', 'https://...')}

        {renderFormField('VIDEO URL', 'video_url', 'https://...')}

        <AppText variant="caption" color={colors.text.tertiary}>
          Separate multiple equipment items with commas.
        </AppText>

        {formError ? (
          <AppText variant="bodySmall" color={colors.error} accessibilityRole="alert">
            {formError}
          </AppText>
        ) : null}
      </BottomSheet>

      {/* Delete Confirmation Bottom Sheet */}
      <BottomSheet
        visible={exerciseToDelete !== null}
        onClose={() => {
          if (!isDeleting) {
            setExerciseToDelete(null);
          }
        }}
        title="DELETE EXERCISE?"
        subtitle="This action cannot be undone."
        scrollable={false}
        footer={
          <View style={{ flexDirection: 'row', gap: spacing.md }}>
            <View style={{ flex: 1 }}>
              <Button
                variant="outline"
                fullWidth
                disabled={isDeleting}
                onPress={() => setExerciseToDelete(null)}
              >
                Cancel
              </Button>
            </View>

            <View style={{ flex: 1 }}>
              <Button
                variant="destructive"
                fullWidth
                loading={isDeleting}
                onPress={handleDeleteExercise}
              >
                Delete
              </Button>
            </View>
          </View>
        }
      >
        <AppText variant="body" color={colors.text.secondary}>
          Are you sure you want to delete{' '}
          <AppText variant="body" color={colors.text.primary}>
            {exerciseToDelete?.name}
          </AppText>
          ? It will be removed from your exercise library.
        </AppText>
      </BottomSheet>

      {/* Share Exercise Bottom Sheet */}
      <BottomSheet
        visible={shareSheetVisible}
        onClose={() => {
          if (!isSharing && !revokingShareId) {
            setShareSheetVisible(false);
            setSharingExercise(null);
            setSelectedGymGoerIds([]);
            setShareError(null);
          }
        }}
        title="SHARE EXERCISE"
        subtitle={
          sharingExercise
            ? `Give your connected Gym-Goers access to ${sharingExercise.name}.`
            : 'Share this exercise with your connected Gym-Goers.'
        }
        footer={
          <View style={{ flexDirection: 'row', gap: spacing.md }}>
            <View style={{ flex: 1 }}>
              <Button
                variant="outline"
                fullWidth
                disabled={isSharing || Boolean(revokingShareId)}
                onPress={() => {
                  setShareSheetVisible(false);
                  setSharingExercise(null);
                  setSelectedGymGoerIds([]);
                  setShareError(null);
                }}
              >
                Close
              </Button>
            </View>

            <View style={{ flex: 1 }}>
              <Button
                variant="primary"
                fullWidth
                loading={isSharing}
                disabled={
                  selectedGymGoerIds.length === 0 ||
                  isLoadingShareData ||
                  Boolean(revokingShareId)
                }
                onPress={handleShareExercise}
              >
                {`Share${selectedGymGoerIds.length ? ` (${selectedGymGoerIds.length})` : ''}`}
              </Button>
            </View>
          </View>
        }
      >
        {isLoadingShareData ? (
          <View style={{ paddingVertical: spacing.xl, alignItems: 'center' }}>
            <AppText variant="body" color={colors.text.secondary}>
              Loading your connected Gym-Goers...
            </AppText>
          </View>
        ) : (
          <View style={{ gap: spacing.xl }}>
            <View style={{ gap: spacing.md }}>
              <View style={{ gap: spacing.xs }}>
                <AppText variant="h3" color={colors.text.primary}>
                  CONNECTED GYM-GOERS
                </AppText>
                <AppText variant="caption" color={colors.text.secondary}>
                  Select who should have access to this exercise.
                </AppText>
              </View>

              {shareRecipients.length === 0 ? (
                <View
                  style={{
                    padding: spacing.lg,
                    borderRadius: 16,
                    backgroundColor: colors.background.secondary,
                    alignItems: 'center',
                    gap: spacing.sm,
                  }}
                >
                  <MaterialCommunityIcons
                    name="account-group-outline"
                    size={30}
                    color={colors.text.tertiary}
                  />
                  <AppText
                    variant="bodySmall"
                    color={colors.text.secondary}
                    style={{ textAlign: 'center' }}
                  >
                    You don't have any connected Gym-Goers yet. Once a Gym-Goer
                    accepts your trainer request, you can share exercises with them.
                  </AppText>
                </View>
              ) : (
                <View style={{ gap: spacing.sm }}>
                  {shareRecipients.map((recipient) => {
                    const alreadyShared = activeShareIds.has(recipient.gym_goer_id);
                    const selected = selectedGymGoerIds.includes(recipient.gym_goer_id);

                    return (
                      <Pressable
                        key={recipient.gym_goer_id}
                        accessibilityRole="checkbox"
                        accessibilityState={{
                          checked: alreadyShared || selected,
                          disabled: alreadyShared,
                        }}
                        disabled={alreadyShared || isSharing}
                        onPress={() => toggleGymGoerSelection(recipient.gym_goer_id)}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          padding: spacing.md,
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor:
                            selected || alreadyShared
                              ? colors.brand.red
                              : colors.border.default,
                          backgroundColor: colors.background.secondary,
                          gap: spacing.md,
                        }}
                      >
                        <View
                          style={{
                            width: 40,
                            height: 40,
                            borderRadius: 20,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: colors.background.secondary,
                          }}
                        >
                          <MaterialCommunityIcons
                            name="account-outline"
                            size={22}
                            color={colors.text.secondary}
                          />
                        </View>

                        <View style={{ flex: 1, gap: 2 }}>
                          <AppText variant="body" color={colors.text.primary}>
                            {getGymGoerName(recipient)}
                          </AppText>
                          <AppText variant="caption" color={colors.text.secondary}>
                            {alreadyShared ? 'Already has access' : 'Connected Gym-Goer'}
                          </AppText>
                        </View>

                        <MaterialCommunityIcons
                          name={
                            alreadyShared || selected
                              ? 'check-circle'
                              : 'checkbox-blank-circle-outline'
                          }
                          size={23}
                          color={
                            alreadyShared || selected
                              ? colors.brand.red
                              : colors.text.tertiary
                          }
                        />
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>

            <View style={{ gap: spacing.md }}>
              <View style={{ gap: spacing.xs }}>
                <AppText variant="h3" color={colors.text.primary}>
                  SHARE HISTORY
                </AppText>
                <AppText variant="caption" color={colors.text.secondary}>
                  Review and manage existing access to this exercise.
                </AppText>
              </View>

              {exerciseShares.length === 0 ? (
                <AppText variant="bodySmall" color={colors.text.tertiary}>
                  This exercise hasn't been shared yet.
                </AppText>
              ) : (
                <View style={{ gap: spacing.sm }}>
                  {exerciseShares.map((share) => {
                    const revoked = Boolean(share.revoked_at);

                    return (
                      <View
                        key={share.share_id}
                        style={{
                          padding: spacing.md,
                          borderRadius: 12,
                          backgroundColor: colors.background.secondary,
                          gap: spacing.sm,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: spacing.md,
                          }}
                        >
                          <MaterialCommunityIcons
                            name="account-circle-outline"
                            size={34}
                            color={colors.text.secondary}
                          />

                          <View style={{ flex: 1, gap: 2 }}>
                            <AppText variant="body" color={colors.text.primary}>
                              {getGymGoerName(share)}
                            </AppText>
                            <AppText variant="caption" color={colors.text.tertiary}>
                              Shared {new Date(share.shared_at).toLocaleDateString()}
                            </AppText>
                          </View>

                          <AppText
                            variant="caption"
                            color={colors.text.secondary}
                          >
                            {revoked ? 'Revoked' : 'Active'}
                          </AppText>
                        </View>

                        {!revoked ? (
                          <Button
                            variant="outline"
                            fullWidth
                            disabled={Boolean(revokingShareId) || isSharing}
                            loading={revokingShareId === share.share_id}
                            onPress={() => void handleRevokeExerciseShare(share)}
                          >
                            Revoke access
                          </Button>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        )}

        {shareError ? (
          <AppText
            variant="bodySmall"
            color={colors.error}
            accessibilityRole="alert"
          >
            {shareError}
          </AppText>
        ) : null}
      </BottomSheet>

    </SafeAreaView>
  );
}
