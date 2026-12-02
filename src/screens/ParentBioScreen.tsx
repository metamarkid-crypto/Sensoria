import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons, FontAwesome5 } from '@expo/vector-icons';
import { useNavigation, useRoute } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';
import Toast from 'react-native-toast-message';
import { useAACStore } from '../store/useAACStore';
import { fetchParentBio, normalizeParentPhone, saveParentBio } from '../services/db/parentBio';
import { useTranslation } from '../i18n';

export default function ParentBioScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { t } = useTranslation();

  const isSettings = route?.params?.isSettings === true;
  const deviceId = useAACStore((s) => s.deviceId);
  const parentBio = useAACStore((s) => s.parentBio);
  const localParentName = useAACStore((s) => s.localParentName);
  const setParentBio = useAACStore((s) => s.setParentBio);

  const [name, setName] = useState(
    parentBio?.name || (localParentName && localParentName !== 'Orang Tua' ? localParentName : ''),
  );
  const [phone, setPhone] = useState(parentBio?.phone || '');
  const [isSaving, setIsSaving] = useState(false);
  const [isHydrating, setIsHydrating] = useState(!isSettings && !parentBio && Boolean(deviceId));

  // Existing-user self-heal: if this device already has a parent_name in
  // Supabase `child_devices`, hydrate silently so they don't have to re-enter.
  useEffect(() => {
    if (isSettings || parentBio || !deviceId) {
      setIsHydrating(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      const remote = await fetchParentBio(deviceId);
      if (cancelled) return;
      if (remote && remote.name) {
        setParentBio(remote);
      }
      setIsHydrating(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [deviceId, isSettings, parentBio, setParentBio]);

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanPhone = normalizeParentPhone(phone);

    if (!cleanName) {
      Toast.show({
        type: 'error',
        text1: t('parentBio.nameRequiredTitle'),
        text2: t('parentBio.nameRequiredDesc'),
        position: 'top',
      });
      return;
    }

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setIsSaving(true);

    try {
      // 1. Sync to Supabase `child_devices` FIRST (falls back to SQLite outbox
      //    if offline) so the DB row is committed before onboarding unmounts.
      const { synced } = await saveParentBio(deviceId, { name: cleanName, phone: cleanPhone });

      // 2. Update local Zustand store — in onboarding mode this smoothly
      //    transitions AppNavigator into ParentDashboard.
      setParentBio({ name: cleanName, phone: cleanPhone });

      if (isSettings) {
        Toast.show({
          type: 'success',
          text1: t('parentBio.savedTitle'),
          text2: synced ? t('parentBio.savedDesc') : t('parentBio.savedOfflineDesc'),
          position: 'top',
        });
        setTimeout(() => navigation.goBack(), 600);
      }
    } catch {
      Toast.show({
        type: 'error',
        text1: t('common.failed'),
        text2: t('onboarding.toastFailedDesc'),
        position: 'top',
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (isHydrating) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <LinearGradient colors={['#F0F8FF', '#E0FFFF']} style={StyleSheet.absoluteFill} />
        <View style={styles.centerLoader}>
          <ActivityIndicator size="large" color="#00B5B8" />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      {!isSettings ? (
        <LinearGradient colors={['#F0F8FF', '#E0FFFF']} style={StyleSheet.absoluteFill} />
      ) : null}

      {isSettings ? (
        <View style={styles.header}>
          <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
            <Ionicons name="arrow-back" size={24} color="#1A2980" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>{t('parentBio.settingsTitle')}</Text>
          <TouchableOpacity style={styles.saveHeaderBtn} onPress={handleSave} disabled={isSaving || !name.trim()}>
            {isSaving ? (
              <ActivityIndicator size="small" color="#2488FF" />
            ) : (
              <Text style={[styles.saveHeaderText, !name.trim() && { opacity: 0.4 }]}>
                {t('common.save')}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      ) : null}

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'padding'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
        style={styles.flex}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={isSettings ? styles.settingsContent : styles.onboardingContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.badgeWrap}>
            <View style={styles.avatarBadge}>
              <FontAwesome5 name="user-shield" size={28} color="#00B5B8" />
            </View>
          </View>

          <Text style={isSettings ? styles.settingsHeading : styles.title}>
            {isSettings ? t('parentBio.settingsHeading') : t('parentBio.title')}
          </Text>
          <Text style={styles.subtitle}>{t('parentBio.subtitle')}</Text>

          <View style={styles.formCard}>
            <View style={styles.inputGroup}>
              <View style={styles.labelRow}>
                <Text style={styles.label}>{t('parentBio.nameLabel')}</Text>
                <Text style={styles.requiredTag}>{t('parentBio.requiredTag')}</Text>
              </View>
              <TextInput
                style={styles.input}
                placeholder={t('parentBio.namePlaceholder')}
                placeholderTextColor="#94A3B8"
                value={name}
                onChangeText={setName}
                autoCapitalize="words"
                returnKeyType="next"
              />
            </View>

            <View style={[styles.inputGroup, { marginBottom: 0 }]}>
              <View style={styles.labelRow}>
                <Text style={styles.label}>{t('parentBio.phoneLabel')}</Text>
                <Text style={styles.optionalTag}>{t('parentBio.optionalTag')}</Text>
              </View>
              <TextInput
                style={styles.input}
                placeholder={t('parentBio.phonePlaceholder')}
                placeholderTextColor="#94A3B8"
                value={phone}
                onChangeText={setPhone}
                keyboardType="phone-pad"
                returnKeyType="done"
                onSubmitEditing={handleSave}
              />
              <Text style={styles.helperText}>{t('parentBio.phoneHelper')}</Text>
            </View>
          </View>

          {!isSettings ? (
            <TouchableOpacity
              style={[styles.primaryBtn, (!name.trim() || isSaving) && styles.primaryBtnDisabled]}
              onPress={handleSave}
              disabled={!name.trim() || isSaving}
              activeOpacity={0.85}
            >
              {isSaving ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.primaryBtnText}>{t('parentBio.continueBtn')}</Text>
              )}
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  flex: {
    flex: 1,
  },
  centerLoader: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  backButton: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#11427B',
  },
  saveHeaderBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  saveHeaderText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#2488FF',
  },
  onboardingContent: {
    flexGrow: 1,
    padding: 24,
    justifyContent: 'center',
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
  settingsContent: {
    padding: 20,
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
  badgeWrap: {
    alignItems: 'center',
    marginBottom: 16,
  },
  avatarBadge: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#E6F9FA',
    borderWidth: 2,
    borderColor: '#B5ECEE',
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: {
    fontSize: 26,
    fontWeight: '900',
    color: '#11427B',
    textAlign: 'center',
    marginBottom: 8,
  },
  settingsHeading: {
    fontSize: 20,
    fontWeight: '800',
    color: '#11427B',
    textAlign: 'center',
    marginBottom: 6,
  },
  subtitle: {
    fontSize: 14.5,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 21,
    marginBottom: 24,
  },
  formCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#11427B',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.06,
    shadowRadius: 16,
    elevation: 3,
    marginBottom: 24,
  },
  inputGroup: {
    marginBottom: 18,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  label: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#1E293B',
  },
  requiredTag: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#0D9488',
    backgroundColor: '#CCFBF1',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  optionalTag: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#64748B',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 15.5,
    color: '#0F172A',
    fontWeight: '600',
  },
  helperText: {
    marginTop: 7,
    fontSize: 12.5,
    color: '#64748B',
    lineHeight: 18,
  },
  primaryBtn: {
    backgroundColor: '#00B5B8',
    borderRadius: 16,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#00B5B8',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 4,
  },
  primaryBtnDisabled: {
    backgroundColor: '#CBD5E1',
    shadowOpacity: 0,
    elevation: 0,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 16.5,
    fontWeight: '800',
  },
});
