import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Animated,
  Easing,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { useTranslation } from '../../i18n';
import { CALM_AMBIENT_PAD, getCalmVoiceClip, type CalmVoiceCue } from '../../assets/calmAudioMap';

interface CalmModeModalProps {
  visible: boolean;
  onClose: () => void;
  parentNotified: boolean;
}

type BreathPhase = 'inhale' | 'hold' | 'exhale';

/**
 * CalmModeModal — Layar Regulasi Sensorik ("Mari Tenang Sebentar").
 *
 * Dirancang secara terapeutik untuk anak autisme / sensitif sensorik:
 *  • Palet sage-teal-langit ultra-lembut ber-kontras ramah mata.
 *  • 3 cincin halo lembut berlapis mengikuti ritme 4 dtk tarik → 2 dtk tahan → 4 dtk hembuskan.
 *  • Suara narator lembut dari Gemini TTS (4 bahasa, offline-bundled) + ambient pad hangat
 *    volume rendah yang sinkron dengan ritme napas, dengan tombol Hening 1-ketuk.
 */
export default function CalmModeModal({
  visible,
  onClose,
  parentNotified,
}: CalmModeModalProps) {
  const { t, language } = useTranslation();
  const [phase, setPhase] = useState<BreathPhase>('inhale');
  const [soundEnabled, setSoundEnabled] = useState(true);

  const scale = useRef(new Animated.Value(0.74)).current;
  const midScale = useRef(new Animated.Value(0.8)).current;
  const outerOpacity = useRef(new Animated.Value(0.24)).current;
  const phaseFade = useRef(new Animated.Value(1)).current;

  const ambientPlayerRef = useRef<ReturnType<typeof createAudioPlayer> | null>(null);
  const voicePlayerRef = useRef<ReturnType<typeof createAudioPlayer> | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const stopVoicePlayer = useCallback(() => {
    if (voicePlayerRef.current) {
      try {
        voicePlayerRef.current.pause();
        voicePlayerRef.current.remove();
      } catch {
        /* already released */
      }
      voicePlayerRef.current = null;
    }
  }, []);

  const stopAmbientPlayer = useCallback(() => {
    if (ambientPlayerRef.current) {
      try {
        ambientPlayerRef.current.pause();
        ambientPlayerRef.current.remove();
      } catch {
        /* already released */
      }
      ambientPlayerRef.current = null;
    }
  }, []);

  const playGentleCue = useCallback(
    (cue: CalmVoiceCue, volume = 0.7) => {
      if (!soundEnabledRef.current) return;
      const clip = getCalmVoiceClip(language, cue);
      if (!clip) return;
      try {
        if (voicePlayerRef.current) {
          voicePlayerRef.current.pause();
          voicePlayerRef.current.replace(clip);
          voicePlayerRef.current.volume = volume;
          voicePlayerRef.current.play();
        } else {
          const player = createAudioPlayer(clip);
          player.volume = volume;
          voicePlayerRef.current = player;
          player.play();
        }
      } catch {
        stopVoicePlayer();
      }
    },
    [language, stopVoicePlayer],
  );

  // Start / stop warm ambient breathing pad according to modal visibility & mute state
  useEffect(() => {
    if (!visible || !soundEnabled) {
      stopAmbientPlayer();
      stopVoicePlayer();
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        await setAudioModeAsync({
          playsInSilentMode: true,
          shouldPlayInBackground: false,
          interruptionMode: 'duckOthers',
        });
      } catch {
        /* non-fatal */
      }
      if (cancelled || !soundEnabledRef.current) return;
      try {
        const amb = createAudioPlayer(CALM_AMBIENT_PAD);
        amb.loop = true;
        amb.volume = 0.2;
        ambientPlayerRef.current = amb;
        amb.play();
      } catch {
        /* non-fatal */
      }
    })();

    return () => {
      cancelled = true;
      stopAmbientPlayer();
      stopVoicePlayer();
    };
  }, [visible, soundEnabled, stopAmbientPlayer, stopVoicePlayer]);

  // Smooth breathing animation + soft guided narrator (intro on cycle 0,
  // gentle inhale/hold/exhale voice cues on cycles 1..2, then peaceful ambient)
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let cycleCount = 0;
    let timerA: ReturnType<typeof setTimeout> | null = null;
    let timerB: ReturnType<typeof setTimeout> | null = null;
    let timerC: ReturnType<typeof setTimeout> | null = null;

    const animatePhaseText = (next: BreathPhase) => {
      Animated.timing(phaseFade, {
        toValue: 0.35,
        duration: 160,
        useNativeDriver: true,
      }).start(() => {
        if (!alive) return;
        setPhase(next);
        Animated.timing(phaseFade, {
          toValue: 1,
          duration: 280,
          useNativeDriver: true,
        }).start();
      });
    };

    const runCycle = () => {
      if (!alive) return;
      const currentCycle = cycleCount;
      cycleCount += 1;

      animatePhaseText('inhale');
      if (currentCycle === 0) {
        playGentleCue('intro', 0.8);
      } else if (currentCycle <= 2) {
        playGentleCue('inhale', 0.65);
      }

      Animated.parallel([
        Animated.timing(scale, {
          toValue: 1.12,
          duration: 4000,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(midScale, {
          toValue: 1.18,
          duration: 4000,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(outerOpacity, {
          toValue: 0.52,
          duration: 4000,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]).start();

      timerA = setTimeout(() => {
        if (!alive) return;
        animatePhaseText('hold');
        if (currentCycle >= 1 && currentCycle <= 2) {
          playGentleCue('hold', 0.62);
        }
      }, 4000);

      timerB = setTimeout(() => {
        if (!alive) return;
        animatePhaseText('exhale');
        if (currentCycle >= 1 && currentCycle <= 2) {
          playGentleCue('exhale', 0.65);
        }
        Animated.parallel([
          Animated.timing(scale, {
            toValue: 0.74,
            duration: 4000,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(midScale, {
            toValue: 0.8,
            duration: 4000,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(outerOpacity, {
            toValue: 0.22,
            duration: 4000,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]).start();
      }, 6000);

      timerC = setTimeout(runCycle, 10000);
    };

    runCycle();

    return () => {
      alive = false;
      if (timerA) clearTimeout(timerA);
      if (timerB) clearTimeout(timerB);
      if (timerC) clearTimeout(timerC);
      scale.stopAnimation();
      midScale.stopAnimation();
      outerOpacity.stopAnimation();
      phaseFade.stopAnimation();
      stopVoicePlayer();
    };
  }, [visible, scale, midScale, outerOpacity, phaseFade, playGentleCue, stopVoicePlayer]);

  const handleClose = () => {
    stopAmbientPlayer();
    stopVoicePlayer();
    onClose();
  };

  const phaseText =
    phase === 'inhale'
      ? t('calm.inhale')
      : phase === 'hold'
        ? t('calm.hold')
        : t('calm.exhale');

  const { height: winHeight } = useWindowDimensions();
  const isCompactHeight = winHeight < 560;
  const orbScaleFactor = isCompactHeight ? 0.68 : 1;

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={handleClose}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
        <LinearGradient
          colors={['#EBF7FA', '#E6F5F1', '#F3FAF8']}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.9, y: 1 }}
          style={StyleSheet.absoluteFill}
        />

        {/* Subtle decorative ambient blobs for a serene sensory backdrop */}
        <View style={styles.bgOrbTop} pointerEvents="none" />
        <View style={styles.bgOrbBottom} pointerEvents="none" />

        <View style={[styles.container, { maxWidth: 620, width: '100%', alignSelf: 'center' }]}>
          {/* Top utility strip: soft status badge + 1-tap Sound/Silent toggle */}
          <View style={styles.topBar}>
            {parentNotified ? (
              <View style={styles.statusPill}>
                <Ionicons name="checkmark-circle" size={15} color="#0D9488" />
                <Text style={styles.statusPillText}>{t('calm.parentNotified')}</Text>
              </View>
            ) : (
              <View style={styles.statusPill}>
                <Ionicons name="leaf" size={14} color="#0D9488" />
                <Text style={styles.statusPillText}>{t('calm.soundOn')}</Text>
              </View>
            )}

            <TouchableOpacity
              style={[styles.soundToggle, !soundEnabled && styles.soundToggleMuted]}
              onPress={() => setSoundEnabled((prev) => !prev)}
              activeOpacity={0.75}
            >
              <Ionicons
                name={soundEnabled ? 'volume-medium' : 'volume-mute'}
                size={17}
                color={soundEnabled ? '#0F766E' : '#64748B'}
              />
              <Text style={[styles.soundToggleText, !soundEnabled && styles.soundToggleTextMuted]}>
                {soundEnabled ? t('calm.soundOn') : t('calm.soundOff')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Header copy */}
          <View style={styles.headerSection}>
            <Text style={[styles.title, isCompactHeight && { fontSize: 22 }]}>{t('calm.title')}</Text>
            <Text style={styles.subtitle}>{t('calm.safeHint')}</Text>
          </View>

          {/* Breathing Sanctuary */}
          <View style={styles.breathArea}>
            <View style={[styles.orbStage, { transform: [{ scale: orbScaleFactor }], height: 256 * orbScaleFactor }]}>
              <Animated.View
                style={[
                  styles.outerHalo,
                  { transform: [{ scale: midScale }], opacity: outerOpacity },
                ]}
              />
              <Animated.View
                style={[
                  styles.middleHalo,
                  { transform: [{ scale }] },
                ]}
              />
              <Animated.View style={[styles.coreWrap, { transform: [{ scale }] }]}>
                <LinearGradient
                  colors={['#38BDF8', '#2DD4BF', '#14B8A6']}
                  start={{ x: 0.2, y: 0.1 }}
                  end={{ x: 0.85, y: 0.9 }}
                  style={styles.innerCircle}
                >
                  <Ionicons name="leaf-outline" size={46} color="#FFFFFF" />
                </LinearGradient>
              </Animated.View>
            </View>

            {/* Phase pill & 3-dot rhythm indicator */}
            <Animated.View style={[styles.phaseCard, { opacity: phaseFade }]}>
              <Text style={styles.phaseLabel}>{phaseText}</Text>
            </Animated.View>

            <View style={styles.dotsRow}>
              <View style={[styles.dot, phase === 'inhale' && styles.dotActive]} />
              <View style={[styles.dot, phase === 'hold' && styles.dotActive]} />
              <View style={[styles.dot, phase === 'exhale' && styles.dotActive]} />
            </View>
          </View>

          {/* Large calm exit button */}
          <TouchableOpacity
            style={styles.doneBtn}
            onPress={handleClose}
            activeOpacity={0.85}
          >
            <Ionicons name="checkmark-circle-outline" size={22} color="#FFFFFF" style={{ marginRight: 10 }} />
            <Text style={styles.doneBtnText}>{t('calm.doneBtn')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  bgOrbTop: {
    position: 'absolute',
    top: -80,
    right: -70,
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: 'rgba(153, 246, 228, 0.28)',
  },
  bgOrbBottom: {
    position: 'absolute',
    bottom: -90,
    left: -80,
    width: 260,
    height: 260,
    borderRadius: 130,
    backgroundColor: 'rgba(186, 230, 253, 0.3)',
  },
  container: {
    flex: 1,
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: 28,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.82)',
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(20, 184, 166, 0.16)',
  },
  statusPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0F766E',
  },
  soundToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.9)',
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(15, 118, 110, 0.18)',
  },
  soundToggleMuted: {
    backgroundColor: 'rgba(241, 245, 249, 0.85)',
    borderColor: 'rgba(100, 116, 139, 0.2)',
  },
  soundToggleText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0F766E',
  },
  soundToggleTextMuted: {
    color: '#64748B',
  },
  headerSection: {
    alignItems: 'center',
    marginTop: 8,
  },
  title: {
    fontSize: 27,
    fontWeight: '800',
    color: '#115E59',
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  subtitle: {
    marginTop: 8,
    fontSize: 14,
    color: '#3F7D7A',
    textAlign: 'center',
    lineHeight: 20,
    fontWeight: '500',
  },
  breathArea: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  orbStage: {
    width: 256,
    height: 256,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outerHalo: {
    position: 'absolute',
    width: 236,
    height: 236,
    borderRadius: 118,
    backgroundColor: '#99F6E4',
  },
  middleHalo: {
    position: 'absolute',
    width: 184,
    height: 184,
    borderRadius: 92,
    backgroundColor: 'rgba(94, 234, 212, 0.34)',
  },
  coreWrap: {
    width: 134,
    height: 134,
    borderRadius: 67,
    shadowColor: '#0D9488',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.24,
    shadowRadius: 20,
    elevation: 8,
  },
  innerCircle: {
    width: 134,
    height: 134,
    borderRadius: 67,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phaseCard: {
    marginTop: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.78)',
    paddingHorizontal: 24,
    paddingVertical: 11,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(20, 184, 166, 0.14)',
  },
  phaseLabel: {
    fontSize: 20,
    fontWeight: '700',
    color: '#115E59',
    letterSpacing: 0.2,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 16,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(15, 118, 110, 0.22)',
  },
  dotActive: {
    width: 24,
    backgroundColor: '#14B8A6',
  },
  doneBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0F766E',
    paddingVertical: 17,
    paddingHorizontal: 28,
    borderRadius: 20,
    shadowColor: '#0F766E',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22,
    shadowRadius: 14,
    elevation: 5,
  },
  doneBtnText: {
    fontSize: 17,
    fontWeight: '700',
    color: '#FFFFFF',
    letterSpacing: 0.2,
  },
});
