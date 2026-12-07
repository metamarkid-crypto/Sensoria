import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Switch, ScrollView, Platform, ActionSheetIOS } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import Slider from '@react-native-community/slider';
import { useAACStore } from '../store/useAACStore';
import { useSettingsSync } from '../hooks/useSettingsSync';
import { playTTS, playWordSequence } from '../services/ai/audioManager';
import { requestNotificationPermission } from '../services/notifications/messageAlerts';
import { useTranslation } from '../i18n';

const AVAILABLE_VOICES = [
  { id: 'id-female-1', labelKey: 'voice.female1' as const },
  { id: 'id-female-2', labelKey: 'voice.female2' as const },
  { id: 'id-male-1', labelKey: 'voice.male1' as const },
  { id: 'id-male-2', labelKey: 'voice.male2' as const },
];

export default function VoiceSettingsScreen() {
  const navigation = useNavigation<any>();
  const { t } = useTranslation();
  const {
    language,
    selectedVoice, setSelectedVoice,
    speechRate, setSpeechRate,
    volume, setVolume,
    speakOnTap, setSpeakOnTap,
    soundFeedback, setSoundFeedback,
    notificationsEnabled, setNotificationsEnabled,
  } = useAACStore();
  // ONE shared write path: local mirror + instant peer push + offline-queued
  // cloud write, so a voice change is heard on the other device immediately
  // and survives an offline edit.
  const { syncSettings: debouncedSync } = useSettingsSync();

  // Handlers
  const handleSelectVoice = () => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [t('common.cancel'), ...AVAILABLE_VOICES.map(v => t(v.labelKey))],
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex === 0) return;
          const voice = AVAILABLE_VOICES[buttonIndex - 1];
          setSelectedVoice(voice.id);
          debouncedSync({ selectedVoice: voice.id });
        }
      );
    } else {
      // For Android, a simple cyclic toggle or we'd build a custom modal. 
      // Keeping it simple for the MVP: cycle through options
      const currentIndex = AVAILABLE_VOICES.findIndex(v => v.id === selectedVoice);
      const nextIndex = (currentIndex + 1) % AVAILABLE_VOICES.length;
      const voice = AVAILABLE_VOICES[nextIndex];
      setSelectedVoice(voice.id);
      debouncedSync({ selectedVoice: voice.id });
    }
  };

  const handleSpeechRate = (val: number) => {
    setSpeechRate(val);
    debouncedSync({ speechRate: val });
  };

  const handleVolume = (val: number) => {
    setVolume(val);
    debouncedSync({ volume: val });
  };

  const toggleSpeakOnTap = (val: boolean) => {
    setSpeakOnTap(val);
    debouncedSync({ speakOnTap: val });
  };

  const toggleSoundFeedback = (val: boolean) => {
    setSoundFeedback(val);
    debouncedSync({ soundFeedback: val });
  };

  const toggleNotifications = (val: boolean) => {
    setNotificationsEnabled(val);
    debouncedSync({ notificationsEnabled: val });
    // Izin OS hanya diminta saat pengguna MENGAKTIFKAN — bukan di tengah sesi
    // AAC. Bila sebelumnya ditolak, menyalakan toggle ini memunculkan dialog
    // izin lagi (Android 13+ / iOS).
    if (val) void requestNotificationPermission();
  };

  const handleTestVoice = () => {
    const testWordsByLang: Record<'id' | 'en' | 'zh' | 'ms', string[]> = {
      id: ['Halo', 'Saya', 'Senang'],
      en: ['Hello', 'I', 'Happy'],
      ms: ['Helo', 'Saya', 'Gembira'],
      zh: ['你好', '我', '开心'],
    };
    const words = testWordsByLang[language];
    if (words) {
      void playWordSequence(words, language, 'Child');
      return;
    }
    playTTS(t('voice.testSentence'), language, 'Child');
  };

  const activeVoice = AVAILABLE_VOICES.find(v => v.id === selectedVoice);
  const activeVoiceLabel = activeVoice ? t(activeVoice.labelKey) : t('voice.choosePlaceholder');

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={24} color="#1A2980" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('voice.title')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView style={styles.scrollView} contentContainerStyle={styles.content}>
        
        {/* Pilih Suara */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('voice.selectTitle')}</Text>
          <TouchableOpacity style={styles.dropdownBtn} onPress={handleSelectVoice}>
            <View style={styles.dropdownLeft}>
              <View style={styles.avatarIconBox}>
                <Text style={{ fontSize: 20 }}>{selectedVoice.includes('female') ? '👧🏻' : '👦🏻'}</Text>
              </View>
              <Text style={styles.dropdownText}>{activeVoiceLabel}</Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color="#94A3B8" />
          </TouchableOpacity>
        </View>

        {/* Kecepatan Bicara */}
        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>{t('voice.speechRate')}</Text>
            <View style={styles.valueBadge}>
              <Text style={styles.valueBadgeText}>
                {Math.min(1.6, Math.max(0.4, Math.round(speechRate * 10) / 10)).toFixed(1)}x
              </Text>
            </View>
          </View>
          <Slider
            style={styles.slider}
            minimumValue={0.4}
            maximumValue={1.6}
            step={0.1}
            value={Math.min(1.6, Math.max(0.4, speechRate))}
            onValueChange={(val) => handleSpeechRate(Math.round(val * 10) / 10)}
            minimumTrackTintColor="#2488FF"
            maximumTrackTintColor="#E2E8F0"
            thumbTintColor="#2488FF"
          />
          <View style={styles.sliderLabels}>
            <Text style={styles.sliderLabelText}>{t('voice.slow')} (0.4x)</Text>
            <TouchableOpacity onPress={() => handleSpeechRate(1.0)} activeOpacity={0.7}>
              <Text
                style={[
                  styles.sliderLabelText,
                  Math.abs(speechRate - 1.0) < 0.05 && styles.sliderLabelActive,
                ]}
              >
                {t('voice.normal')} (1.0x)
              </Text>
            </TouchableOpacity>
            <Text style={styles.sliderLabelText}>{t('voice.fast')} (1.6x)</Text>
          </View>
        </View>

        {/* Volume */}
        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionTitle, { marginBottom: 0 }]}>{t('voice.volume')}</Text>
            <View style={styles.valueBadge}>
              <Text style={styles.valueBadgeText}>{Math.round(volume * 100)}%</Text>
            </View>
          </View>
          <Slider
            style={styles.slider}
            minimumValue={0}
            maximumValue={1.0}
            step={0.1}
            value={volume}
            onValueChange={(val) => handleVolume(Math.round(val * 10) / 10)}
            minimumTrackTintColor="#2488FF"
            maximumTrackTintColor="#E2E8F0"
            thumbTintColor="#2488FF"
          />
        </View>

        <View style={styles.divider} />

        {/* Toggles */}
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>{t('voice.speakOnTap')}</Text>
          <Switch
            value={speakOnTap}
            onValueChange={toggleSpeakOnTap}
            trackColor={{ false: '#E2E8F0', true: '#2488FF' }}
            thumbColor={'#FFFFFF'}
          />
        </View>

        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>{t('voice.soundFeedback')}</Text>
          <Switch
            value={soundFeedback}
            onValueChange={toggleSoundFeedback}
            trackColor={{ false: '#E2E8F0', true: '#2488FF' }}
            thumbColor={'#FFFFFF'}
          />
        </View>

        {/* Notifikasi pesan masuk — ikut settings mirror, jadi parent bisa
            membisukan notifikasi di perangkat anak (dan sebaliknya). */}
        <View style={styles.toggleRow}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={styles.toggleLabel}>{t('voice.notifications')}</Text>
            <Text style={styles.notifHint}>{t('voice.notificationsDesc')}</Text>
          </View>
          <Switch
            value={notificationsEnabled}
            onValueChange={toggleNotifications}
            trackColor={{ false: '#E2E8F0', true: '#2488FF' }}
            thumbColor={'#FFFFFF'}
          />
        </View>

      </ScrollView>

      {/* Test Button Footer */}
      <View style={styles.footer}>
        <TouchableOpacity style={styles.testBtn} onPress={handleTestVoice}>
          <Ionicons name="volume-medium" size={20} color="#FFFFFF" style={{ marginRight: 8 }} />
          <Text style={styles.testBtnText}>{t('voice.test')}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  backButton: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#1A2980',
  },
  scrollView: {
    flex: 1,
  },
  content: {
    padding: 20,
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#64748B',
    marginBottom: 12,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  valueBadge: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
  },
  valueBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1D4ED8',
  },
  dropdownBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    padding: 12,
  },
  dropdownLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  dropdownText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#334155',
  },
  slider: {
    width: '100%',
    height: 40,
  },
  sliderLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  sliderLabelText: {
    fontSize: 12,
    color: '#94A3B8',
    fontWeight: 'bold',
  },
  sliderLabelActive: {
    color: '#2488FF',
  },
  divider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 12,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 16,
  },
  toggleLabel: {
    fontSize: 16,
    fontWeight: '600',
    color: '#334155',
  },
  notifHint: {
    fontSize: 12,
    lineHeight: 16,
    color: '#64748B',
    marginTop: 2,
  },
  footer: {
    padding: 20,
    paddingBottom: Platform.OS === 'ios' ? 0 : 20,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  testBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#2488FF',
    borderRadius: 16,
    paddingVertical: 16,
  },
  testBtnText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#FFFFFF',
  },
});
