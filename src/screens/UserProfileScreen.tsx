import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import Toast from 'react-native-toast-message';
import { supabase } from '../services/db/supabase';
import { logger } from '../utils/logger';
import {
  useAACStore,
  resolveChildDeviceId,
  type ChildCommunicationProfile,
} from '../store/useAACStore';
import { queueCloudOp } from '../services/db/sqlite';
import { useTranslation, type TranslationKey } from '../i18n';
import {
  normalizeChildGender,
  normalizeBirthDate,
  computeChronologicalAge,
  buildChildProfileFromRow,
} from '../utils/childProfileHelpers';

const COMM_PROFILE_OPTIONS: ReadonlyArray<{
  id: ChildCommunicationProfile;
  labelKey: TranslationKey;
}> = [
  { id: 'non_verbal', labelKey: 'profile.commNonVerbal' },
  { id: 'minimally_verbal', labelKey: 'profile.commMinVerbal' },
  { id: 'speech_delay', labelKey: 'profile.commSpeechDelay' },
  { id: 'autism_aac', labelKey: 'profile.commAutismAac' },
  { id: 'other', labelKey: 'profile.commOther' },
];

export default function UserProfileScreen() {
  const navigation = useNavigation<any>();
  const { t } = useTranslation();
  const { childProfile, setChildProfile, language } = useAACStore();
  const role = useAACStore((state) => state.role);
  const deviceId = useAACStore((state) => state.deviceId);

  const [fullName, setFullName] = useState('');
  const [nickname, setNickname] = useState('');
  const [gender, setGender] = useState<'Boy' | 'Girl'>('Boy');
  const [birthDay, setBirthDay] = useState('');
  const [birthMonth, setBirthMonth] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [commProfile, setCommProfile] = useState<ChildCommunicationProfile | undefined>(undefined);
  const [therapistOrSchool, setTherapistOrSchool] = useState('');
  const [therapyNotes, setTherapyNotes] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (childProfile) {
      setFullName(childProfile.full_name || childProfile.fullName || '');
      setNickname(childProfile.nickname || '');
      // SAFEGUARD 3: Ensure we strictly read the normalized gender + JSONB payload
      setGender(normalizeChildGender(childProfile.gender, childProfile.settings));

      const rawBirth =
        childProfile.birthDate || childProfile.settings?.clinicalProfile?.birthDate;
      const validBirth = normalizeBirthDate(rawBirth);
      if (validBirth) {
        const [y, m, d] = validBirth.split('-');
        setBirthYear(y);
        setBirthMonth(m);
        setBirthDay(d);
      } else {
        setBirthYear('');
        setBirthMonth('');
        setBirthDay('');
      }

      setCommProfile(
        childProfile.communicationProfile ||
          childProfile.settings?.clinicalProfile?.communicationProfile,
      );
      setTherapistOrSchool(
        childProfile.therapistOrSchool ||
          childProfile.settings?.clinicalProfile?.therapistOrSchool ||
          '',
      );
      setTherapyNotes(
        childProfile.therapyNotes ||
          childProfile.settings?.clinicalProfile?.therapyNotes ||
          '',
      );
    }
  }, [childProfile]);

  const anyBirthPart = Boolean(birthDay.trim() || birthMonth.trim() || birthYear.trim());
  const assembledBirthIso =
    birthYear.trim().length === 4 && birthMonth.trim().length >= 1 && birthDay.trim().length >= 1
      ? `${birthYear.trim()}-${birthMonth.trim().padStart(2, '0')}-${birthDay.trim().padStart(2, '0')}`
      : undefined;
  const validatedBirthIso = normalizeBirthDate(assembledBirthIso);
  const liveAgeLabel = computeChronologicalAge(validatedBirthIso, language);

  const handleSave = async () => {
    if (!fullName.trim() || !nickname.trim()) {
      Toast.show({ type: 'error', text1: t('profile.toastIncomplete'), text2: t('profile.toastIncompleteDesc') });
      return;
    }

    if (anyBirthPart && !validatedBirthIso) {
      Toast.show({
        type: 'error',
        text1: t('common.error'),
        text2: t('profile.invalidBirthDate'),
      });
      return;
    }

    setIsSaving(true);
    try {
      const targetDeviceId = resolveChildDeviceId(childProfile, deviceId, role);
      if (!targetDeviceId) throw new Error(t('profile.deviceIdMissing'));

      const clinicalProfile = {
        ...(validatedBirthIso ? { birthDate: validatedBirthIso } : {}),
        ...(commProfile ? { communicationProfile: commProfile } : {}),
        ...(therapistOrSchool.trim() ? { therapistOrSchool: therapistOrSchool.trim() } : {}),
        ...(therapyNotes.trim() ? { therapyNotes: therapyNotes.trim() } : {}),
      };

      // SAFEGUARD 3: Strict Gender Payload + optional clinicalProfile in JSONB
      const updatedSettings = {
        ...(childProfile?.settings || {}),
        childProfileGender: gender,
        clinicalProfile,
      };

      const profilePayload = {
        device_id: targetDeviceId,
        full_name: fullName.trim(),
        nickname: nickname.trim(),
        settings: updatedSettings,
      };
      const { error } = await supabase
        .from('child_profiles')
        .upsert(profilePayload);

      setChildProfile(buildChildProfileFromRow(profilePayload, childProfile, targetDeviceId));

      if (error) {
        await queueCloudOp('child_profiles.upsert', profilePayload);
        Toast.show({
          type: 'success',
          text1: t('profile.toastSaved'),
          text2: t('profile.toastSavedOfflineDesc'),
          position: 'top',
        });
      } else {
        Toast.show({
          type: 'success',
          text1: t('profile.toastSaved'),
          text2: t('profile.toastSavedDesc'),
          position: 'top',
        });
      }
      
      setTimeout(() => navigation.goBack(), 900);
      
    } catch (err: any) {
      logger.logError(err, { action: 'save_user_profile', role });
      Toast.show({
        type: 'error',
        text1: t('profile.toastFailed'),
        text2: err.message || t('profile.toastSystemError'),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={24} color="#1A2980" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('profile.title')}</Text>
        <TouchableOpacity style={styles.saveButton} onPress={handleSave} disabled={isSaving}>
          {isSaving ? <ActivityIndicator size="small" color="#2488FF" /> : <Text style={styles.saveButtonText}>{t('common.save')}</Text>}
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView 
        behavior={Platform.OS === 'ios' ? 'padding' : 'padding'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}
        style={{ flex: 1 }}
      >
        <ScrollView style={styles.scrollView} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {/* Avatar Placeholder */}
          <View style={styles.avatarContainer}>
            <View style={styles.avatarPlaceholder}>
              <Text style={{ fontSize: 44 }}>{gender === 'Boy' ? '👦🏻' : '👧🏻'}</Text>
            </View>
          </View>

          {/* Form Fields */}
          <View style={styles.formGroup}>
            <Text style={styles.label}>{t('profile.fullName')}</Text>
            <View style={styles.inputContainer}>
              <Ionicons name="person-outline" size={20} color="#94A3B8" style={styles.inputIcon} />
              <TextInput
                style={styles.input}
                value={fullName}
                onChangeText={setFullName}
                placeholder={t('profile.fullNamePlaceholder')}
                placeholderTextColor="#94A3B8"
              />
            </View>
          </View>

          <View style={styles.formGroup}>
            <Text style={styles.label}>{t('profile.nickname')}</Text>
            <View style={styles.inputContainer}>
              <Ionicons name="happy-outline" size={20} color="#94A3B8" style={styles.inputIcon} />
              <TextInput
                style={styles.input}
                value={nickname}
                onChangeText={setNickname}
                placeholder={t('profile.nicknamePlaceholder')}
                placeholderTextColor="#94A3B8"
              />
            </View>
          </View>

          {/* Gender Toggle */}
          <View style={styles.formGroup}>
            <Text style={styles.label}>{t('profile.gender')}</Text>
            <View style={styles.genderRow}>
              <TouchableOpacity 
                style={[styles.genderCard, gender === 'Boy' && styles.genderCardActive]}
                onPress={() => setGender('Boy')}
              >
                <Text style={{ fontSize: 32, marginBottom: 8 }}>👦🏻</Text>
                <Text style={[styles.genderText, gender === 'Boy' && styles.genderTextActive]}>{t('profile.boy')}</Text>
              </TouchableOpacity>
              <TouchableOpacity 
                style={[styles.genderCard, gender === 'Girl' && styles.genderCardActiveFemale]}
                onPress={() => setGender('Girl')}
              >
                <Text style={{ fontSize: 32, marginBottom: 8 }}>👧🏻</Text>
                <Text style={[styles.genderText, gender === 'Girl' && styles.genderTextActiveFemale]}>{t('profile.girl')}</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Clinical & Therapist Section (Optional) */}
          <View style={styles.clinicalDivider} />
          <View style={styles.clinicalHeader}>
            <View style={styles.clinicalTitleRow}>
              <Ionicons name="medkit-outline" size={18} color="#0D9488" />
              <Text style={styles.clinicalTitle}>{t('profile.clinicalSection')}</Text>
            </View>
            <Text style={styles.clinicalHint}>{t('profile.clinicalHint')}</Text>
          </View>

          {/* Birth Date (DD / MM / YYYY) + Live Chronological Age */}
          <View style={styles.formGroup}>
            <Text style={styles.label}>{t('profile.birthDate')}</Text>
            <View style={styles.dateRow}>
              <TextInput
                style={[styles.dateInput, { flex: 1 }]}
                value={birthDay}
                onChangeText={(v) => setBirthDay(v.replace(/[^0-9]/g, '').slice(0, 2))}
                placeholder={t('profile.birthDayPlaceholder')}
                placeholderTextColor="#94A3B8"
                keyboardType="number-pad"
                maxLength={2}
              />
              <Text style={styles.dateSlash}>/</Text>
              <TextInput
                style={[styles.dateInput, { flex: 1 }]}
                value={birthMonth}
                onChangeText={(v) => setBirthMonth(v.replace(/[^0-9]/g, '').slice(0, 2))}
                placeholder={t('profile.birthMonthPlaceholder')}
                placeholderTextColor="#94A3B8"
                keyboardType="number-pad"
                maxLength={2}
              />
              <Text style={styles.dateSlash}>/</Text>
              <TextInput
                style={[styles.dateInput, { flex: 1.6 }]}
                value={birthYear}
                onChangeText={(v) => setBirthYear(v.replace(/[^0-9]/g, '').slice(0, 4))}
                placeholder={t('profile.birthYearPlaceholder')}
                placeholderTextColor="#94A3B8"
                keyboardType="number-pad"
                maxLength={4}
              />
            </View>
            {liveAgeLabel ? (
              <View style={styles.ageBadge}>
                <Ionicons name="sparkles-outline" size={14} color="#0F766E" />
                <Text style={styles.ageBadgeText}>
                  {t('profile.ageCalculated', { age: liveAgeLabel })}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Communication Profile Chips */}
          <View style={styles.formGroup}>
            <Text style={styles.label}>{t('profile.commProfile')}</Text>
            <View style={styles.chipWrap}>
              {COMM_PROFILE_OPTIONS.map((opt) => {
                const active = commProfile === opt.id;
                return (
                  <TouchableOpacity
                    key={opt.id}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() => setCommProfile(active ? undefined : opt.id)}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {t(opt.labelKey)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Therapist / School / Clinic */}
          <View style={styles.formGroup}>
            <Text style={styles.label}>{t('profile.therapistLabel')}</Text>
            <View style={styles.inputContainer}>
              <Ionicons name="school-outline" size={20} color="#94A3B8" style={styles.inputIcon} />
              <TextInput
                style={styles.input}
                value={therapistOrSchool}
                onChangeText={setTherapistOrSchool}
                placeholder={t('profile.therapistPlaceholder')}
                placeholderTextColor="#94A3B8"
                maxLength={80}
              />
            </View>
          </View>

          {/* Therapy Focus / Notes */}
          <View style={[styles.formGroup, { marginBottom: 36 }]}>
            <Text style={styles.label}>{t('profile.notesLabel')}</Text>
            <View style={[styles.inputContainer, { alignItems: 'flex-start', paddingVertical: 8 }]}>
              <TextInput
                style={[styles.input, { minHeight: 76, textAlignVertical: 'top', paddingVertical: 8 }]}
                value={therapyNotes}
                onChangeText={setTherapyNotes}
                placeholder={t('profile.notesPlaceholder')}
                placeholderTextColor="#94A3B8"
                multiline
                maxLength={240}
              />
            </View>
          </View>

        </ScrollView>
      </KeyboardAvoidingView>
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
    justifyContent: 'center', // Center the title
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    position: 'relative',
  },
  backButton: {
    position: 'absolute',
    left: 16,
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'flex-start',
    zIndex: 10,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#1A2980',
  },
  saveButton: {
    position: 'absolute',
    right: 16,
    height: 40,
    justifyContent: 'center',
    alignItems: 'flex-end',
    zIndex: 10,
  },
  saveButtonText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#2488FF',
  },
  scrollView: {
    flex: 1,
  },
  content: {
    padding: 24,
  },
  avatarContainer: {
    alignItems: 'center',
    marginBottom: 32,
  },
  avatarPlaceholder: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
    position: 'relative',
  },
  editAvatarBtn: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#1A2980',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: '#FFFFFF',
  },
  avatarLabel: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#2488FF',
  },
  formGroup: {
    marginBottom: 24,
  },
  label: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#64748B',
    marginBottom: 8,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 16,
  },
  inputIcon: {
    marginRight: 12,
  },
  input: {
    flex: 1,
    paddingVertical: 16,
    fontSize: 16,
    color: '#334155',
    fontWeight: '600',
  },
  genderRow: {
    flexDirection: 'row',
    gap: 16,
  },
  genderCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  genderCardActive: {
    borderColor: '#2488FF',
    backgroundColor: '#F0F8FF',
  },
  genderCardActiveFemale: {
    borderColor: '#FF2A7A',
    backgroundColor: '#FFF0F5',
  },
  genderText: {
    marginTop: 12,
    fontSize: 14,
    fontWeight: 'bold',
    color: '#94A3B8',
  },
  genderTextActive: {
    color: '#2488FF',
  },
  genderTextActiveFemale: {
    color: '#FF2A7A',
  },
  clinicalDivider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: 8,
    marginBottom: 20,
  },
  clinicalHeader: {
    marginBottom: 18,
  },
  clinicalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  clinicalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  clinicalHint: {
    fontSize: 13,
    color: '#64748B',
    lineHeight: 19,
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dateInput: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingVertical: 14,
    paddingHorizontal: 12,
    fontSize: 16,
    fontWeight: '700',
    color: '#1E293B',
    textAlign: 'center',
  },
  dateSlash: {
    fontSize: 18,
    fontWeight: '700',
    color: '#94A3B8',
  },
  ageBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    backgroundColor: '#CCFBF1',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    marginTop: 10,
  },
  ageBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0F766E',
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
  },
  chipActive: {
    backgroundColor: '#11427B',
    borderColor: '#11427B',
  },
  chipText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  chipTextActive: {
    color: '#FFFFFF',
  },
});
