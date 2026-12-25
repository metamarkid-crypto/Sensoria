import React, { useMemo, useState } from 'react';
import {
  Alert,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import { useNavigation, useRoute } from '@react-navigation/native';
import Toast from 'react-native-toast-message';
import * as Haptics from 'expo-haptics';
import {
  resolveRoutineTitle,
  resolveStepLabel,
  type ActiveRoutineSession,
  type Routine,
  type RoutineStep,
} from '../../data/routines';
import { useAACStore } from '../../store/useAACStore';
import { useSettingsSync } from '../../hooks/useSettingsSync';
import { getSeedImageFilename } from '../../assets/seedImageKey';
import { getLocalImage } from '../../assets/imageMap';
import { useTranslation } from '../../i18n';
import { hapticImpact, hapticNotification } from '../../utils/haptics';
import RoutineEditorModal from '../../components/routines/RoutineEditorModal';

export default function ParentRoutineDetailScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const { syncSettings } = useSettingsSync();

  const routineId: string | undefined = route.params?.routineId;

  const routines = useAACStore((s) => s.routines);
  const setRoutines = useAACStore((s) => s.setRoutines);
  const activeRoutineSession = useAACStore((s) => s.activeRoutineSession);
  const setActiveRoutineSession = useAACStore((s) => s.setActiveRoutineSession);
  const addRoutineCompletion = useAACStore((s) => s.addRoutineCompletion);
  const language = useAACStore((s) => s.language);
  const childGenderRaw = useAACStore((s) => s.childProfile?.gender);
  const childGender: 'boy' | 'girl' | null =
    childGenderRaw === 'Girl' ? 'girl' : childGenderRaw === 'Boy' ? 'boy' : null;

  const [menuVisible, setMenuVisible] = useState(false);
  const [editorVisible, setEditorVisible] = useState(false);

  const routine = useMemo(
    () => routines.find((r) => r.id === routineId) ?? null,
    [routines, routineId],
  );

  if (!routine) {
    return (
      <View style={styles.container}>
        <SafeAreaView edges={['top']} style={styles.headerSafe}>
          <View style={styles.header}>
            <TouchableOpacity style={styles.headerBtn} onPress={() => navigation.goBack()}>
              <Ionicons name="arrow-back" size={24} color="#FFF" />
            </TouchableOpacity>
            <Text style={styles.headerTitle}>{t('routine.title')}</Text>
            <View style={styles.headerBtn} />
          </View>
        </SafeAreaView>
      </View>
    );
  }

  const title = resolveRoutineTitle(routine, language);
  const isActive = activeRoutineSession?.routineId === routine.id;
  const completedSet = new Set(isActive ? activeRoutineSession.completedStepIds : []);
  const completedCount = routine.steps.filter((s) => completedSet.has(s.id)).length;
  const totalSteps = routine.steps.length;
  const firstIncompleteIdx = routine.steps.findIndex((s) => !completedSet.has(s.id));

  const handleStartRoutine = () => {
    hapticNotification(Haptics.NotificationFeedbackType.Success);
    const session: ActiveRoutineSession = {
      routineId: routine.id,
      completedStepIds: [],
      startedAt: Date.now(),
    };
    setActiveRoutineSession(session);
    syncSettings({ routines, activeRoutineSession: session });
    Toast.show({
      type: 'success',
      text1: t('routine.startedToast'),
      text2: t('routine.startedToastDesc', { title }),
      position: 'top',
    });
  };

  const handleStopRoutine = () => {
    hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
    setActiveRoutineSession(null);
    syncSettings({ activeRoutineSession: null });
  };

  const handleFinishRoutine = () => {
    hapticNotification(Haptics.NotificationFeedbackType.Success);
    addRoutineCompletion({
      id: `rc_${Date.now()}`,
      routineId: routine.id,
      routineTitle: title,
      completedAt: Date.now(),
      totalSteps: routine.steps.length,
    });
    setActiveRoutineSession(null);
    const updatedHistory = useAACStore.getState().routineHistory;
    syncSettings({ activeRoutineSession: null, routineHistory: updatedHistory });
    Toast.show({
      type: 'success',
      text1: t('routine.finishedToast'),
      text2: t('routine.finishedToastDesc', { title }),
      position: 'top',
    });
  };

  const handleToggleStepDone = (stepId: string) => {
    if (!isActive || !activeRoutineSession) return;
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    const exists = activeRoutineSession.completedStepIds.includes(stepId);
    const nextCompleted = exists
      ? activeRoutineSession.completedStepIds.filter((id) => id !== stepId)
      : [...activeRoutineSession.completedStepIds, stepId];

    const updatedSession: ActiveRoutineSession = {
      ...activeRoutineSession,
      completedStepIds: nextCompleted,
    };
    setActiveRoutineSession(updatedSession);
    syncSettings({ activeRoutineSession: updatedSession });
  };

  const handleSaveEditedRoutine = (saved: Routine) => {
    const updated = routines.map((r) => (r.id === saved.id ? saved : r));
    setRoutines(updated);
    syncSettings({ routines: updated });
    setEditorVisible(false);
  };

  const handleDeleteRoutine = () => {
    setMenuVisible(false);
    Alert.alert(
      t('routine.delete'),
      t('routine.deleteConfirm', { title }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('vocab.deleteBtn'),
          style: 'destructive',
          onPress: () => {
            const updated = routines.filter((r) => r.id !== routine.id);
            setRoutines(updated);
            if (isActive) {
              setActiveRoutineSession(null);
              syncSettings({ routines: updated, activeRoutineSession: null });
            } else {
              syncSettings({ routines: updated });
            }
            navigation.goBack();
          },
        },
      ],
    );
  };

  const renderStepVisual = (step: RoutineStep) => {
    const seedFile = step.wordId ? getSeedImageFilename(step.wordId) : undefined;
    const localImg = seedFile ? getLocalImage(seedFile, childGender) : null;
    if (localImg) {
      return (
        <View style={[styles.stepVisualBox, { backgroundColor: `${step.color}14` }]}>
          <Image source={localImg} style={styles.stepImage} resizeMode="contain" />
        </View>
      );
    }
    return (
      <View style={[styles.stepVisualBox, { backgroundColor: `${step.color}1A` }]}>
        <FontAwesome5 name={step.icon as any} size={22} color={step.color} />
      </View>
    );
  };

  return (
    <View style={styles.container}>
      {/* Navy Top Header */}
      <SafeAreaView edges={['top']} style={styles.headerSafe}>
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => navigation.goBack()}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="arrow-back" size={24} color="#FFF" />
          </TouchableOpacity>

          <Text style={styles.headerTitle} numberOfLines={1}>
            {title}
          </Text>

          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => setMenuVisible(true)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="ellipsis-horizontal" size={24} color="#FFF" />
          </TouchableOpacity>
        </View>
      </SafeAreaView>

      {/* Active Session Live Progress Banner */}
      {isActive && (
        <View style={styles.liveBanner}>
          <View style={styles.liveTopRow}>
            <View style={styles.liveBadgeRow}>
              <View style={styles.livePulseDot} />
              <Text style={styles.liveLabel}>{t('routine.activeBadge')}</Text>
            </View>
            <Text style={styles.liveCount}>
              {completedCount}/{totalSteps}
            </Text>
          </View>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${totalSteps > 0 ? Math.round((completedCount / totalSteps) * 100) : 0}%`,
                },
              ]}
            />
          </View>
        </View>
      )}

      {/* Vertical Numbered Timeline */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.timelineContent}
        showsVerticalScrollIndicator={false}
      >
        {routine.steps.map((step, index) => {
          const isLast = index === routine.steps.length - 1;
          const isDone = completedSet.has(step.id);
          const isCurrent = isActive && index === firstIncompleteIdx;
          const stepLabel = resolveStepLabel(step, language);

          return (
            <View key={step.id} style={styles.timelineRow}>
              {/* Left Number Circle + Vertical Connector */}
              <View style={styles.timelineAxis}>
                <View
                  style={[
                    styles.stepCircle,
                    isDone && styles.stepCircleDone,
                    isCurrent && styles.stepCircleCurrent,
                  ]}
                >
                  {isDone ? (
                    <Ionicons name="checkmark" size={18} color="#FFF" />
                  ) : (
                    <Text
                      style={[
                        styles.stepNumber,
                        isCurrent && styles.stepNumberCurrent,
                      ]}
                    >
                      {index + 1}
                    </Text>
                  )}
                </View>
                {!isLast && (
                  <View
                    style={[
                      styles.connectorLine,
                      isDone && styles.connectorLineDone,
                    ]}
                  />
                )}
              </View>

              {/* Right Step Card */}
              <TouchableOpacity
                style={[
                  styles.stepCard,
                  isDone && styles.stepCardDone,
                  isCurrent && styles.stepCardCurrent,
                ]}
                onPress={() => handleToggleStepDone(step.id)}
                activeOpacity={isActive ? 0.78 : 1}
              >
                {renderStepVisual(step)}
                <View style={styles.stepCardTextWrap}>
                  <Text
                    style={[
                      styles.stepCardTitle,
                      isDone && styles.stepCardTitleDone,
                    ]}
                    numberOfLines={2}
                  >
                    {stepLabel}
                  </Text>
                </View>
                {isActive && (
                  <View
                    style={[
                      styles.checkPill,
                      isDone && styles.checkPillDone,
                    ]}
                  >
                    <Ionicons
                      name={isDone ? 'checkmark-circle' : 'ellipse-outline'}
                      size={24}
                      color={isDone ? '#16A34A' : '#CBD5E1'}
                    />
                  </View>
                )}
              </TouchableOpacity>
            </View>
          );
        })}
      </ScrollView>

      {/* Bottom Pinned CTA Bar */}
      <View
        style={[
          styles.bottomBar,
          { paddingBottom: Math.max(20, insets.bottom + 14) },
        ]}
      >
        {!isActive ? (
          <TouchableOpacity
            style={styles.startBtn}
            onPress={handleStartRoutine}
            activeOpacity={0.85}
          >
            <FontAwesome5 name="play" size={14} color="#FFF" />
            <Text style={styles.startBtnText}>{t('routine.startBtn')}</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.activeActionRow}>
            <TouchableOpacity
              style={styles.stopBtn}
              onPress={handleStopRoutine}
              activeOpacity={0.82}
            >
              <Ionicons name="stop-circle-outline" size={18} color="#DC2626" />
              <Text style={styles.stopBtnText} numberOfLines={1}>
                {t('routine.stopBtn')}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.finishBtn}
              onPress={handleFinishRoutine}
              activeOpacity={0.85}
            >
              <Ionicons name="checkmark-done" size={18} color="#FFF" />
              <Text style={styles.finishBtnText} numberOfLines={1}>
                {t('routine.finishBtn')}
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* Overflow Menu Modal ("...") */}
      <Modal
        visible={menuVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuVisible(false)}
      >
        <TouchableOpacity
          style={styles.menuOverlay}
          activeOpacity={1}
          onPress={() => setMenuVisible(false)}
        >
          <View
            style={[
              styles.menuCard,
              { marginTop: Math.max(60, insets.top + 52) },
            ]}
          >
            <TouchableOpacity
              style={styles.menuItem}
              onPress={() => {
                setMenuVisible(false);
                setEditorVisible(true);
              }}
            >
              <Ionicons name="create-outline" size={20} color="#11427B" />
              <Text style={styles.menuItemText}>{t('routine.edit')}</Text>
            </TouchableOpacity>

            <View style={styles.menuDivider} />

            <TouchableOpacity style={styles.menuItem} onPress={handleDeleteRoutine}>
              <Ionicons name="trash-outline" size={20} color="#DC2626" />
              <Text style={[styles.menuItemText, { color: '#DC2626' }]}>
                {t('routine.delete')}
              </Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Edit Routine Modal */}
      <RoutineEditorModal
        visible={editorVisible}
        editingRoutine={routine}
        onClose={() => setEditorVisible(false)}
        onSave={handleSaveEditedRoutine}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F4F7FB',
  },
  headerSafe: {
    backgroundColor: '#11427B',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 14,
    backgroundColor: '#11427B',
  },
  headerBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    fontSize: 19,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    marginHorizontal: 6,
  },
  liveBanner: {
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#A7F3D0',
  },
  liveTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  liveBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  livePulseDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#16A34A',
  },
  liveLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: '#15803D',
  },
  liveCount: {
    fontSize: 13,
    fontWeight: '800',
    color: '#15803D',
  },
  progressTrack: {
    height: 7,
    borderRadius: 4,
    backgroundColor: '#D1FAE5',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: '#16A34A',
  },
  scroll: {
    flex: 1,
  },
  timelineContent: {
    paddingHorizontal: 18,
    paddingTop: 20,
    paddingBottom: 24,
  },
  timelineRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    minHeight: 82,
  },
  timelineAxis: {
    width: 38,
    alignItems: 'center',
    marginRight: 12,
  },
  stepCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
    zIndex: 2,
  },
  stepCircleCurrent: {
    backgroundColor: '#11427B',
    borderWidth: 3,
    borderColor: '#BFDBFE',
  },
  stepCircleDone: {
    backgroundColor: '#16A34A',
  },
  stepNumber: {
    fontSize: 14,
    fontWeight: '800',
    color: '#334155',
  },
  stepNumberCurrent: {
    color: '#FFFFFF',
  },
  connectorLine: {
    flex: 1,
    width: 2.5,
    backgroundColor: '#CBD5E1',
    marginTop: 4,
    marginBottom: -18,
  },
  connectorLineDone: {
    backgroundColor: '#86EFAC',
  },
  stepCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 12,
    marginBottom: 14,
    borderWidth: 1.5,
    borderColor: '#EDF2F7',
    elevation: 2,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
  },
  stepCardCurrent: {
    borderColor: '#3B82F6',
    backgroundColor: '#EFF6FF',
  },
  stepCardDone: {
    borderColor: '#86EFAC',
    backgroundColor: '#F0FDF4',
  },
  stepVisualBox: {
    width: 52,
    height: 52,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
    overflow: 'hidden',
  },
  stepImage: {
    width: 44,
    height: 44,
  },
  stepCardTextWrap: {
    flex: 1,
  },
  stepCardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  stepCardTitleDone: {
    color: '#15803D',
    textDecorationLine: 'line-through',
  },
  checkPill: {
    marginLeft: 8,
  },
  checkPillDone: {},
  bottomBar: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 18,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  startBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#11427B',
    borderRadius: 16,
    paddingVertical: 16,
    elevation: 3,
    shadowColor: '#11427B',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
  },
  startBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  activeActionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  stopBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#FEF2F2',
    borderWidth: 1.5,
    borderColor: '#FECACA',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 10,
  },
  stopBtnText: {
    color: '#DC2626',
    fontSize: 14,
    fontWeight: '800',
  },
  finishBtn: {
    flex: 1.2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#16A34A',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 10,
  },
  finishBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  menuOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.25)',
    alignItems: 'flex-end',
    paddingRight: 16,
  },
  menuCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    minWidth: 200,
    paddingVertical: 6,
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 14,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  menuItemText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  menuDivider: {
    height: 1,
    backgroundColor: '#F1F5F9',
    marginHorizontal: 12,
  },
});
