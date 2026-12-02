// =========================================================
// ACHIEVEMENT SHARING
// =========================================================

import type {
  FitnessGoalType,
  PersonalRecordType,
  PersonalWorkoutCategory,
  PersonalRecordUnit,
} from '@/types/personal-workouts';

// =========================================================
// ACHIEVEMENT TYPES
// =========================================================

export type AchievementType = 'personal_record' | 'completed_goal';

// =========================================================
// IMMUTABLE ACHIEVEMENT SNAPSHOTS
// =========================================================

export type PersonalRecordAchievementSnapshot = {
  achievement_type: 'personal_record';
  title: string;
  record_type: PersonalRecordType;
  record_value: number;
  measurement_unit: PersonalRecordUnit;
  exercise_category: PersonalWorkoutCategory;
  source_category: string | null;
  achieved_at: string;
  comparison_distance_meters: number | null;
};

export type CompletedGoalAchievementSnapshot = {
  achievement_type: 'completed_goal';
  title: string;
  goal_type: FitnessGoalType;
  target_value: number;
  current_value: number | null;
  measurement_unit: string | null;
  start_date: string;
  target_date: string | null;
  achieved_at: string;
};

export type AchievementSnapshot =
  | PersonalRecordAchievementSnapshot
  | CompletedGoalAchievementSnapshot;

// =========================================================
// SHARE INPUTS
// =========================================================

export type CreatePersonalRecordAchievementShareInput = {
  achievement_type: 'personal_record';
  /**
   * The underlying workout_sets.id, not personal_records.id.
   */
  source_id: string;
  trainer_id: string;
};

export type CreateCompletedGoalAchievementShareInput = {
  achievement_type: 'completed_goal';
  source_id: string;
  trainer_id: string;
};

export type CreateAchievementShareInput =
  | CreatePersonalRecordAchievementShareInput
  | CreateCompletedGoalAchievementShareInput;

// =========================================================
// OWNER SHARE RECORD
// =========================================================

export type AchievementShare = {
  id: string;
  owner_id: string;
  trainer_id: string;
  achievement_type: AchievementType;
  source_id: string;
  achievement_snapshot: AchievementSnapshot;
  created_at: string;
  shared_at: string;
  revoked_at: string | null;
};

// =========================================================
// TRAINER SHARED ACHIEVEMENTS
// =========================================================

export type SharedAchievement = {
  share_id: string;
  owner_id: string;
  achievement_type: AchievementType;
  achievement_snapshot: AchievementSnapshot;
  shared_at: string;
  client_first_name: string | null;
  client_last_name: string | null;
  client_avatar_url: string | null;
};
