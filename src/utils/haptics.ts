import * as Haptics from 'expo-haptics';
import { useAACStore } from '../store/useAACStore';

/**
 * Trigger tactile impact feedback only when `hapticFeedbackEnabled` is ON
 * in Accessibility Settings (protects tactile-hypersensitive children).
 */
export const hapticImpact = (
  style: Haptics.ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle.Light,
) => {
  if (!useAACStore.getState().hapticFeedbackEnabled) return;
  void Haptics.impactAsync(style).catch(() => {});
};

/**
 * Trigger tactile notification feedback only when `hapticFeedbackEnabled` is ON.
 */
export const hapticNotification = (
  type: Haptics.NotificationFeedbackType = Haptics.NotificationFeedbackType.Success,
) => {
  if (!useAACStore.getState().hapticFeedbackEnabled) return;
  void Haptics.notificationAsync(type).catch(() => {});
};
