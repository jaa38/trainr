import { Stack } from 'expo-router';

export default function TabsLayout() {
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="gym-goer" />
      <Stack.Screen name="progress-photos" />
      <Stack.Screen name="personal-trainer" />
      <Stack.Screen name="shared" />
      <Stack.Screen name="notification-settings" />
      <Stack.Screen name="notifications" />
      <Stack.Screen name="refund-review-test" />
      <Stack.Screen name="chat" />
      <Stack.Screen name="trainer-profile/[id]" />
      <Stack.Screen name="booking/[trainerId]" />
      <Stack.Screen name="personal-workout" />
      <Stack.Screen name="personal-workout/progress" />
      <Stack.Screen name="personal-workout/goals" />
      <Stack.Screen name="personal-workout/goals/[id]" />
      <Stack.Screen name="personal-workout/goals/new" />
      <Stack.Screen name="personal-workout/goals/edit/[id]" />
      <Stack.Screen name="personal-workout/new" />
      <Stack.Screen name="personal-workout/[id]" />
    </Stack>
  );
}
