import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import * as Haptics from 'expo-haptics';
import {
  QUICK_STEP_TEMPLATES,
  ROUTINE_ICON_OPTIONS,
  resolveRoutineTitle,
  resolveStepLabel,
  type Routine,
  type RoutineStep,
} from '../../data/routines';
import { useAACStore } from '../../store/useAACStore';
import { useTranslation } from '../../i18n';
import { hapticImpact, hapticNotification } from '../../utils/haptics';

interface RoutineEditorModalProps {
  visible: boolean;
  editingRoutine?: Routine | null;
  onClose: () => void;
  onSave: (routine: Routine) => void;
}

export default function RoutineEditorModal({
  visible,
  editingRoutine,
  onClose,
  onSave,
}: RoutineEditorModalProps) {
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const language = useAACStore((s) => s.language);

  const [title, setTitle] = useState('');
  const [selectedIcon, setSelectedIcon] = useState<string>(ROUTINE_ICON_OPTIONS[0].icon);
  const [selectedColor, setSelectedColor] = useState<string>(ROUTINE_ICON_OPTIONS[0].color);
  const [steps, setSteps] = useState<RoutineStep[]>([]);
  const [customStepText, setCustomStepText] = useState('');

  useEffect(() => {
    if (!visible) return;
    if (editingRoutine) {
      setTitle(resolveRoutineTitle(editingRoutine, language));
      setSelectedIcon(editingRoutine.icon);
      setSelectedColor(editingRoutine.color);
      setSteps(editingRoutine.steps.map((s) => ({ ...s })));
    } else {
      setTitle('');
      setSelectedIcon(ROUTINE_ICON_OPTIONS[0].icon);
      setSelectedColor(ROUTINE_ICON_OPTIONS[0].color);
      setSteps([]);
    }
    setCustomStepText('');
  }, [visible, editingRoutine, language]);

  const handleAddQuickStep = (tpl: (typeof QUICK_STEP_TEMPLATES)[number]) => {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    const newStep: RoutineStep = {
      ...tpl,
      id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    };
    setSteps((prev) => [...prev, newStep]);
  };

  const handleAddCustomStep = () => {
    const trimmed = customStepText.trim();
    if (!trimmed) return;
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    const newStep: RoutineStep = {
      id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label_id: trimmed,
      label_en: trimmed,
      label_ms: trimmed,
      label_zh: trimmed,
      icon: 'check-circle',
      color: selectedColor,
    };
    setSteps((prev) => [...prev, newStep]);
    setCustomStepText('');
  };

  const handleMoveStep = (index: number, direction: -1 | 1) => {
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= steps.length) return;
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    setSteps((prev) => {
      const next = prev.slice();
      const [moved] = next.splice(index, 1);
      next.splice(nextIdx, 0, moved);
      return next;
    });
  };

  const handleRemoveStep = (id: string) => {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    setSteps((prev) => prev.filter((s) => s.id !== id));
  };

  const handleSave = () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      Toast.show({
        type: 'error',
        text1: t('common.error'),
        text2: t('routine.errName'),
        position: 'top',
      });
      return;
    }
    if (steps.length === 0) {
      Toast.show({
        type: 'error',
        text1: t('common.error'),
        text2: t('routine.errSteps'),
        position: 'top',
      });
      return;
    }

    hapticNotification(Haptics.NotificationFeedbackType.Success);

    const saved: Routine = editingRoutine
      ? {
          ...editingRoutine,
          title_id: language === 'id' ? trimmedTitle : editingRoutine.title_id,
          title_en: language === 'en' ? trimmedTitle : editingRoutine.title_en ?? trimmedTitle,
          title_ms: language === 'ms' ? trimmedTitle : editingRoutine.title_ms ?? trimmedTitle,
          title_zh: language === 'zh' ? trimmedTitle : editingRoutine.title_zh ?? trimmedTitle,
          icon: selectedIcon,
          color: selectedColor,
          steps,
        }
      : {
          id: `routine_custom_${Date.now()}`,
          title_id: trimmedTitle,
          title_en: trimmedTitle,
          title_ms: trimmedTitle,
          title_zh: trimmedTitle,
          icon: selectedIcon,
          color: selectedColor,
          isFavorite: false,
          isCustom: true,
          steps,
        };

    onSave(saved);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          style={[
            styles.sheet,
            { paddingBottom: Math.max(24, insets.bottom + 18) },
          ]}
        >
          {/* Sheet Header */}
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>
              {editingRoutine ? t('routine.modalEditTitle') : t('routine.modalAddTitle')}
            </Text>
            <TouchableOpacity
              onPress={onClose}
              style={styles.closeBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close" size={22} color="#64748B" />
            </TouchableOpacity>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scrollContent}
          >
            {/* Routine Name */}
            <Text style={styles.label}>{t('routine.nameLabel')}</Text>
            <TextInput
              style={styles.input}
              value={title}
              onChangeText={setTitle}
              placeholder={t('routine.namePlaceholder')}
              placeholderTextColor="#94A3B8"
              maxLength={48}
            />

            {/* Icon Picker */}
            <Text style={styles.label}>{t('routine.iconLabel')}</Text>
            <View style={styles.iconRow}>
              {ROUTINE_ICON_OPTIONS.map((opt) => {
                const active = selectedIcon === opt.icon;
                return (
                  <TouchableOpacity
                    key={opt.icon}
                    style={[
                      styles.iconChoice,
                      { backgroundColor: `${opt.color}1A` },
                      active && { borderColor: opt.color, borderWidth: 2.5 },
                    ]}
                    onPress={() => {
                      hapticImpact(Haptics.ImpactFeedbackStyle.Light);
                      setSelectedIcon(opt.icon);
                      setSelectedColor(opt.color);
                    }}
                    activeOpacity={0.8}
                  >
                    <FontAwesome5 name={opt.icon as any} size={18} color={opt.color} />
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Current Steps List */}
            <Text style={styles.label}>
              {t('routine.stepsLabel', { n: steps.length })}
            </Text>

            {steps.length > 0 && (
              <View style={styles.stepsList}>
                {steps.map((step, idx) => (
                  <View key={step.id} style={styles.stepRow}>
                    <View style={styles.stepBadge}>
                      <Text style={styles.stepBadgeText}>{idx + 1}</Text>
                    </View>
                    <View style={[styles.stepMiniIcon, { backgroundColor: `${step.color}1A` }]}>
                      <FontAwesome5 name={step.icon as any} size={13} color={step.color} />
                    </View>
                    <Text style={styles.stepLabel} numberOfLines={1}>
                      {resolveStepLabel(step, language)}
                    </Text>

                    <View style={styles.stepControls}>
                      <TouchableOpacity
                        style={[styles.stepMoveBtn, idx === 0 && styles.stepMoveBtnDisabled]}
                        onPress={() => handleMoveStep(idx, -1)}
                        disabled={idx === 0}
                      >
                        <Ionicons name="chevron-up" size={16} color={idx === 0 ? '#CBD5E1' : '#334155'} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[
                          styles.stepMoveBtn,
                          idx === steps.length - 1 && styles.stepMoveBtnDisabled,
                        ]}
                        onPress={() => handleMoveStep(idx, 1)}
                        disabled={idx === steps.length - 1}
                      >
                        <Ionicons
                          name="chevron-down"
                          size={16}
                          color={idx === steps.length - 1 ? '#CBD5E1' : '#334155'}
                        />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.stepRemoveBtn}
                        onPress={() => handleRemoveStep(step.id)}
                      >
                        <Ionicons name="trash-outline" size={16} color="#EF4444" />
                      </TouchableOpacity>
                    </View>
                  </View>
                ))}
              </View>
            )}

            {/* Quick Step Chips */}
            <Text style={styles.subLabel}>{t('routine.quickStepsLabel')}</Text>
            <View style={styles.quickChipsWrap}>
              {QUICK_STEP_TEMPLATES.map((tpl) => {
                const lbl = resolveStepLabel({ ...tpl, id: 'tmp' }, language);
                return (
                  <TouchableOpacity
                    key={tpl.label_id}
                    style={styles.quickChip}
                    onPress={() => handleAddQuickStep(tpl)}
                    activeOpacity={0.75}
                  >
                    <FontAwesome5 name={tpl.icon as any} size={12} color={tpl.color} />
                    <Text style={styles.quickChipText}>{lbl}</Text>
                    <Ionicons name="add" size={14} color="#0D9488" />
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Custom Step Input */}
            <View style={styles.customStepRow}>
              <TextInput
                style={styles.customStepInput}
                value={customStepText}
                onChangeText={setCustomStepText}
                placeholder={t('routine.customStepPlaceholder')}
                placeholderTextColor="#94A3B8"
                returnKeyType="done"
                onSubmitEditing={handleAddCustomStep}
                maxLength={40}
              />
              <TouchableOpacity
                style={[
                  styles.customStepAddBtn,
                  !customStepText.trim() && styles.customStepAddBtnDisabled,
                ]}
                onPress={handleAddCustomStep}
                disabled={!customStepText.trim()}
                activeOpacity={0.8}
              >
                <Ionicons name="add" size={22} color="#FFF" />
              </TouchableOpacity>
            </View>
          </ScrollView>

          {/* Pinned Save CTA */}
          <TouchableOpacity
            style={styles.saveBtn}
            onPress={handleSave}
            activeOpacity={0.85}
          >
            <FontAwesome5 name="check" size={15} color="#FFF" />
            <Text style={styles.saveBtnText}>{t('routine.saveBtn')}</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '88%',
    paddingHorizontal: 20,
    paddingTop: 18,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    paddingBottom: 16,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    marginTop: 12,
    marginBottom: 8,
  },
  subLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748B',
    marginTop: 10,
    marginBottom: 8,
  },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
    color: '#0F172A',
    fontWeight: '600',
  },
  iconRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  iconChoice: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  stepsList: {
    gap: 8,
    marginBottom: 6,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 8,
  },
  stepBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#11427B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBadgeText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '800',
  },
  stepMiniIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: '#1E293B',
  },
  stepControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  stepMoveBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepMoveBtnDisabled: {
    backgroundColor: '#F1F5F9',
  },
  stepRemoveBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
  },
  quickChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F0FDFA',
    borderWidth: 1,
    borderColor: '#CCFBF1',
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  quickChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0F172A',
  },
  customStepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  customStepInput: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0F172A',
  },
  customStepAddBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#00B5B8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  customStepAddBtnDisabled: {
    backgroundColor: '#CBD5E1',
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#11427B',
    borderRadius: 14,
    paddingVertical: 15,
    marginTop: 12,
  },
  saveBtnText: {
    color: '#FFF',
    fontSize: 15,
    fontWeight: '800',
  },
});
