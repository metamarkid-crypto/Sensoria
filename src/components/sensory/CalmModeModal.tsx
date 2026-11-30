import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Animated,
  Easing,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { FontAwesome5 } from '@expo/vector-icons';
import { useTranslation } from '../../i18n';

interface CalmModeModalProps {
  visible: boolean;
  onClose: () => void;
  parentNotified: boolean;
}

type BreathPhase = 'inhale' | 'hold' | 'exhale';

/**
 * CalmModeModal — Layar Regulasi Sensorik ("Aku Butuh Tenang").
 *
 * Dirancang khusus untuk anak autisme / speech delay saat mengalami
 * overstimulasi atau frustrasi:
 *  • Warna biru-mint lembut ber-kontras ramah sensorik (nol warna mencolok).
 *  • Siklus napas visual lambat 4 dtk tarik → 2 dtk tahan → 4 dtk hembuskan.
 *  • Tombol keluar besar di bawah agar anak kembali ke papan AAC kapan saja.
 */
export default function CalmModeModal({
  visible,
  onClose,
  parentNotified,
}: CalmModeModalProps) {
  const { t } = useTranslation();
  const scale = useRef(new Animated.Value(0.72)).current;
  const ringOpacity = useRef(new Animated.Value(0.35)).current;
  const [phase, setPhase] = useState<BreathPhase>('inhale');

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let timerA: ReturnType<typeof setTimeout> | null = null;
    let timerB: ReturnType<typeof setTimeout> | null = null;
    let timerC: ReturnType<typeof setTimeout> | null = null;

    const runCycle = () => {
      if (!alive) return;
      setPhase('inhale');
      Animated.parallel([
        Animated.timing(scale, {
          toValue: 1.12,
          duration: 4000,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(ringOpacity, {
          toValue: 0.75,
          duration: 4000,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]).start();

      timerA = setTimeout(() => {
        if (!alive) return;
        setPhase('hold');
      }, 4000);

      timerB = setTimeout(() => {
        if (!alive) return;
        setPhase('exhale');
        Animated.parallel([
          Animated.timing(scale, {
            toValue: 0.72,
            duration: 4000,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(ringOpacity, {
            toValue: 0.35,
            duration: 4000,
            easing: Easing.inOut(Easing.ease),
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
      ringOpacity.stopAnimation();
    };
  }, [visible, scale, ringOpacity]);

  const phaseText =
    phase === 'inhale'
      ? t('calm.inhale')
      : phase === 'hold'
        ? t('calm.hold')
        : t('calm.exhale');

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
        <LinearGradient
          colors={['#E0F7FA', '#E8F5E9', '#F0F9FF']}
          style={StyleSheet.absoluteFill}
        />

        <View style={styles.container}>
          <View style={styles.topSection}>
            <Text style={styles.title}>{t('calm.title')}</Text>
            <Text style={styles.subtitle}>{t('calm.subtitle')}</Text>
            {parentNotified ? (
              <View style={styles.notifiedPill}>
                <FontAwesome5 name="heart" size={12} color="#E11D48" solid />
                <Text style={styles.notifiedText}>{t('calm.parentNotified')}</Text>
              </View>
            ) : null}
          </View>

          <View style={styles.breathArea}>
            <Animated.View
              style={[
                styles.outerRing,
                { transform: [{ scale }], opacity: ringOpacity },
              ]}
            />
            <Animated.View
              style={[styles.innerCircle, { transform: [{ scale }] }]}
            >
              <FontAwesome5 name="heart" size={44} color="#FFFFFF" solid />
            </Animated.View>
            <Text style={styles.phaseLabel}>{phaseText}</Text>
          </View>

          <TouchableOpacity
            style={styles.doneBtn}
            onPress={onClose}
            activeOpacity={0.85}
          >
            <FontAwesome5 name="check" size={18} color="#FFFFFF" style={{ marginRight: 10 }} />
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
  container: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 28,
    paddingVertical: 32,
  },
  topSection: {
    alignItems: 'center',
  },
  title: {
    fontSize: 28,
    fontWeight: '900',
    color: '#11427B',
    textAlign: 'center',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 16,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 22,
  },
  notifiedPill: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFF1F2',
    borderWidth: 1,
    borderColor: '#FECDD3',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  notifiedText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#BE123C',
  },
  breathArea: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 280,
  },
  outerRing: {
    position: 'absolute',
    width: 220,
    height: 220,
    borderRadius: 110,
    backgroundColor: '#99F6E4',
  },
  innerCircle: {
    width: 150,
    height: 150,
    borderRadius: 75,
    backgroundColor: '#00B5B8',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#00B5B8',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 18,
    elevation: 8,
  },
  phaseLabel: {
    marginTop: 58,
    fontSize: 22,
    fontWeight: '800',
    color: '#0F766E',
    textAlign: 'center',
  },
  doneBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#00B5B8',
    paddingVertical: 18,
    borderRadius: 20,
    shadowColor: '#00B5B8',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 4,
  },
  doneBtnText: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '900',
  },
});
