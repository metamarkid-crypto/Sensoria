import React, { useEffect, useRef, useState } from 'react';
import {
  Image,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import {
  resolveRoutineTitle,
  resolveStepLabel,
  type ActiveRoutineSession,
  type Routine,
  type RoutineStep,
} from '../../data/routines';
import { useAACStore } from '../../store/useAACStore';
import { getSeedImageFilename } from '../../assets/seedImageKey';
import { getLocalImage } from '../../assets/imageMap';
import { playTTS } from '../../services/ai/audioManager';
import { useTranslation } from '../../i18n';
import { hapticImpact, hapticNotification } from '../../utils/haptics';

interface ChildRoutineModalProps {
  visible: boolean;
  routine: Routine | null;
  session: ActiveRoutineSession | null;
  onMinimize: () => void;
  onCompleteStep: (stepId: string) => void;
  onFinishRoutine: (routine: Routine, title: string) => void;
}

export default function ChildRoutineModal({
  visible,
  routine,
  session,
  onMinimize,
  onCompleteStep,
  onFinishRoutine,
}: ChildRoutineModalProps) {
  const { t } = useTranslation();
  const language = useAACStore((s) => s.language);
  const childGenderRaw = useAACStore((s) => s.childProfile?.gender);
  const childGender: 'boy' | 'girl' | null =
    childGenderRaw === 'Girl' ? 'girl' : childGenderRaw === 'Boy' ? 'boy' : null;

  const [celebratingTitle, setCelebratingTitle] = useState<string | null>(null);
  const lastSpokenStepKeyRef = useRef<string | null>(null);

  // Reset celebration state whenever a new session starts or modal closes
  useEffect(() => {
    if (!visible) {
      setCelebratingTitle(null);
      lastSpokenStepKeyRef.current = null;
    }
  }, [visible]);

  useEffect(() => {
    if (session?.startedAt) {
      setCelebratingTitle(null);
    }
  }, [session?.startedAt]);

  const completedSet = new Set(session?.completedStepIds ?? []);
  const steps = routine?.steps ?? [];
  const currentIndex = steps.findIndex((s) => !completedSet.has(s.id));
  const currentStep: RoutineStep | null =
    currentIndex >= 0 ? steps[currentIndex] : null;
  const nextStep: RoutineStep | null =
    currentIndex >= 0 && currentIndex + 1 < steps.length
      ? steps[currentIndex + 1]
      : null;

  // Auto-speak the active step calmly when it becomes visible
  useEffect(() => {
    if (!visible || celebratingTitle || !currentStep || !session) return;
    const key = `${session.startedAt}:${currentStep.id}`;
    if (lastSpokenStepKeyRef.current === key) return;
    lastSpokenStepKeyRef.current = key;
    const label = resolveStepLabel(currentStep, language);
    void playTTS(label, language, 'Child');
  }, [visible, celebratingTitle, currentStep, session, language]);

  const renderStepVisual = (step: RoutineStep, size: 'large' | 'small') => {
    const seedFile = step.wordId ? getSeedImageFilename(step.wordId) : undefined;
    const localImg = seedFile ? getLocalImage(seedFile, childGender) : null;

    if (size === 'large') {
      if (localImg) {
        return (
          <View style={[styles.largeVisualBox, { backgroundColor: `${step.color}14` }]}>
            <Image source={localImg} style={styles.largeImage} resizeMode="contain" />
          </View>
        );
      }
      return (
        <View style={[styles.largeVisualBox, { backgroundColor: `${step.color}1A` }]}>
          <FontAwesome5 name={step.icon as any} size={68} color={step.color} />
        </View>
      );
    }

    if (localImg) {
      return (
        <View style={[styles.smallVisualBox, { backgroundColor: `${step.color}14` }]}>
          <Image source={localImg} style={styles.smallImage} resizeMode="contain" />
        </View>
      );
    }
    return (
      <View style={[styles.smallVisualBox, { backgroundColor: `${step.color}1A` }]}>
        <FontAwesome5 name={step.icon as any} size={18} color={step.color} />
      </View>
    );
  };

  const handlePressDone = () => {
    if (!routine || !currentStep) return;
    hapticNotification(Haptics.NotificationFeedbackType.Success);

    const remainingAfterThis = steps.filter(
      (s) => s.id !== currentStep.id && !completedSet.has(s.id),
    );

    if (remainingAfterThis.length === 0) {
      const title = resolveRoutineTitle(routine, language);
      setCelebratingTitle(title);
      void playTTS(t('routine.childFinishedSpeech'), language, 'Child');
      onFinishRoutine(routine, title);
    } else {
      void playTTS(t('routine.childPraiseSpeech'), language, 'Child');
      onCompleteStep(currentStep.id);
    }
  };

  const handleCloseCelebration = () => {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    setCelebratingTitle(null);
    onMinimize();
  };

  if (!visible) return null;

  // Celebration Screen (calm, low-sensory-overload reward)
  if (celebratingTitle) {
    return (
      <Modal
        visible={visible}
        animationType="fade"
        statusBarTranslucent={false}
        onRequestClose={handleCloseCelebration}
      >
        <SafeAreaView style={styles.safeArea} edges={['top', 'bottom', 'left', 'right']}>
          <View style={styles.celebrateWrap}>
            <View style={styles.celebrateCircle}>
              <FontAwesome5 name="star" size={64} color="#F59E0B" solid />
            </View>
            <Text style={styles.celebrateTitle}>
              {t('routine.childCelebrateTitle')}
            </Text>
            <Text style={styles.celebrateDesc}>
              {t('routine.childCelebrateDesc', { title: celebratingTitle })}
            </Text>
            <TouchableOpacity
              style={styles.celebrateBtn}
              onPress={handleCloseCelebration}
              activeOpacity={0.85}
            >
              <Ionicons name="grid-outline" size={22} color="#FFF" />
              <Text style={styles.celebrateBtnText}>
                {t('routine.childBackToBoard')}
              </Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>
    );
  }

  if (!routine || !session || !currentStep) return null;

  const routineTitle = resolveRoutineTitle(routine, language);
  const currentLabel = resolveStepLabel(currentStep, language);
  const nextLabel = nextStep ? resolveStepLabel(nextStep, language) : null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      statusBarTranslucent={false}
      onRequestClose={onMinimize}
    >
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.container}>
          {/* Top Bar: Routine Title + Escape to AAC Board */}
          <View style={styles.topBar}>
            <View style={styles.titlePill}>
              <FontAwesome5 name={routine.icon as any} size={14} color={routine.color} />
              <Text style={styles.titlePillText} numberOfLines={1}>
                {routineTitle}
              </Text>
            </View>

            <TouchableOpacity
              style={styles.backBoardBtn}
              onPress={() => {
                hapticImpact(Haptics.ImpactFeedbackStyle.Light);
                onMinimize();
              }}
              activeOpacity={0.8}
            >
              <Ionicons name="grid-outline" size={16} color="#475569" />
              <Text style={styles.backBoardText}>
                {t('routine.childBackToBoard')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Step Progress Dots */}
          <View style={styles.progressSection}>
            <Text style={styles.progressText}>
              {t('routine.childStepProgress', {
                current: currentIndex + 1,
                total: steps.length,
              })}
            </Text>
            <View style={styles.dotsRow}>
              {steps.map((s, idx) => {
                const done = completedSet.has(s.id);
                const active = idx === currentIndex;
                return (
                  <View
                    key={s.id}
                    style={[
                      styles.dot,
                      done && styles.dotDone,
                      active && styles.dotActive,
                    ]}
                  />
                );
              })}
            </View>
          </View>

          {/* Focal "FIRST / SEKARANG" Card */}
          <View style={styles.focalArea}>
            <TouchableOpacity
              style={styles.focalCard}
              onPress={() => {
                hapticImpact(Haptics.ImpactFeedbackStyle.Light);
                void playTTS(currentLabel, language, 'Child');
              }}
              activeOpacity={0.88}
            >
              {renderStepVisual(currentStep, 'large')}

              <Text style={styles.focalLabel}>{currentLabel}</Text>

              <View style={styles.speakHint}>
                <FontAwesome5 name="volume-up" size={15} color="#0284C7" />
              </View>
            </TouchableOpacity>
          </View>

          {/* "THEN / SELANJUTNYA" Preview Strip */}
          <View style={styles.nextStrip}>
            <Text style={styles.nextHeading}>{t('routine.childNext')}</Text>
            {nextStep && nextLabel ? (
              <View style={styles.nextContent}>
                {renderStepVisual(nextStep, 'small')}
                <Text style={styles.nextLabel} numberOfLines={1}>
                  {nextLabel}
                </Text>
              </View>
            ) : (
              <View style={styles.nextContent}>
                <FontAwesome5 name="flag-checkered" size={16} color="#16A34A" />
                <Text style={[styles.nextLabel, { color: '#15803D' }]}>
                  {t('routine.childLastStep')}
                </Text>
              </View>
            )}
          </View>

          {/* Big Green "✓ Selesai" CTA */}
          <TouchableOpacity
            style={styles.doneBtn}
            onPress={handlePressDone}
            activeOpacity={0.85}
          >
            <Ionicons name="checkmark-circle" size={30} color="#FFF" />
            <Text style={styles.doneBtnText}>{t('routine.childDoneBtn')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F0F8FF',
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 18,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titlePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    flexShrink: 1,
  },
  titlePillText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#11427B',
  },
  backBoardBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  backBoardText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
  },
  progressSection: {
    alignItems: 'center',
    marginTop: 12,
  },
  progressText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#11427B',
    marginBottom: 8,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#CBD5E1',
  },
  dotDone: {
    backgroundColor: '#16A34A',
  },
  dotActive: {
    width: 28,
    backgroundColor: '#11427B',
  },
  focalArea: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 14,
  },
  focalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    paddingVertical: 28,
    paddingHorizontal: 24,
    alignItems: 'center',
    borderWidth: 2.5,
    borderColor: '#BAE6FD',
    elevation: 5,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 14,
  },
  largeVisualBox: {
    width: 156,
    height: 156,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
    overflow: 'hidden',
  },
  largeImage: {
    width: 136,
    height: 136,
  },
  focalLabel: {
    fontSize: 30,
    fontWeight: '900',
    color: '#0F172A',
    textAlign: 'center',
  },
  speakHint: {
    marginTop: 12,
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  nextStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    marginBottom: 14,
  },
  nextHeading: {
    fontSize: 13,
    fontWeight: '800',
    color: '#64748B',
    marginRight: 10,
  },
  nextContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 10,
  },
  smallVisualBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  smallImage: {
    width: 28,
    height: 28,
  },
  nextLabel: {
    fontSize: 15,
    fontWeight: '800',
    color: '#1E293B',
    flexShrink: 1,
  },
  doneBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    backgroundColor: '#16A34A',
    borderRadius: 20,
    paddingVertical: 18,
    elevation: 4,
    shadowColor: '#16A34A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.28,
    shadowRadius: 10,
  },
  doneBtnText: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  celebrateWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  celebrateCircle: {
    width: 132,
    height: 132,
    borderRadius: 66,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
    borderWidth: 4,
    borderColor: '#FDE68A',
  },
  celebrateTitle: {
    fontSize: 30,
    fontWeight: '900',
    color: '#11427B',
    textAlign: 'center',
    marginBottom: 10,
  },
  celebrateDesc: {
    fontSize: 17,
    fontWeight: '700',
    color: '#475569',
    textAlign: 'center',
    lineHeight: 25,
    marginBottom: 32,
  },
  celebrateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#11427B',
    paddingHorizontal: 28,
    paddingVertical: 16,
    borderRadius: 18,
  },
  celebrateBtnText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '800',
  },
});
