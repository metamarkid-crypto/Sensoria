import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import Toast from 'react-native-toast-message';
import {
  AACWord,
  resolveChildDeviceId,
  resolveWordText,
  useAACStore,
} from '../../store/useAACStore';
import {
  addCustomWord,
  deleteCustomWord,
  getAllWords,
  initDB,
  setFavoriteWordIds as setDbFavoriteWordIds,
  setWordFavorite,
  upsertCustomWord,
} from '../../services/db/sqlite';
import {
  deleteCustomWordFromCloud,
  fetchCloudCustomWords,
  flushCloudOps,
  subscribeToCustomWordsChanges,
  syncCustomWordToCloud,
} from '../../services/db/supabase';
import {
  cacheRemoteCardImage,
  persistLocalCardImage,
} from '../../services/media/customCardMedia';
import {
  BASIC_FAVORITE_IDS,
  MODERATE_FAVORITE_IDS,
  getPresetFavoriteIds,
  type VocabLevel,
} from '../../data/vocabPresets';
import { useSettingsSync } from '../../hooks/useSettingsSync';
import { resolveCardImageSource } from '../../assets/seedImageKey';
import { playTTS, prefetchCustomAudio } from '../../services/ai/audioManager';
import { useTranslation, type TranslationKey } from '../../i18n';
import { hapticImpact, hapticNotification } from '../../utils/haptics';
import * as Haptics from 'expo-haptics';
import ReorderableFavoriteList from '../../components/vocab/ReorderableFavoriteList';

const CATEGORY_LABEL_KEYS: Record<string, TranslationKey> = {
  pronoun: 'aac.catPronoun',
  verb: 'aac.catVerb',
  noun: 'aac.catNoun',
  emotion: 'aac.catEmotion',
  social: 'aac.catSocial',
  body: 'aac.catBody',
  number: 'aac.catNumber',
  people: 'aac.catPeople',
  food: 'aac.catFood',
  place: 'aac.catPlace',
  time: 'aac.catTime',
  animal: 'aac.catAnimal',
  clothing: 'aac.catClothing',
  color: 'aac.catColor',
  question: 'aac.catQuestion',
  grammar: 'aac.catGrammar',
};

const FILTER_CATEGORY_IDS = [
  'all',
  'favorit',
  'custom',
  'pronoun',
  'verb',
  'food',
  'emotion',
  'social',
  'place',
  'noun',
  'people',
  'body',
  'animal',
  'clothing',
  'color',
  'number',
  'time',
] as const;

const CUSTOM_CATEGORY_IDS = [
  'noun',
  'food',
  'verb',
  'place',
  'people',
  'emotion',
  'social',
  'animal',
  'clothing',
  'body',
] as const;

export default function ParentVocabularyScreen() {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const {
    language,
    role,
    deviceId,
    childProfile,
    vocabLevel,
    setVocabLevel,
    favoriteWordIds,
    setFavoriteWordIds,
  } = useAACStore();
  const { syncSettings } = useSettingsSync();

  const childDeviceId = resolveChildDeviceId(childProfile, deviceId, role) ?? null;

  const [words, setWords] = useState<AACWord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilter, setSelectedFilter] = useState<string>('all');

  // Add Custom Card Modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('noun');
  const [newImageUri, setNewImageUri] = useState<string | null>(null);
  const [newAutoFav, setNewAutoFav] = useState(true);
  const [savingCard, setSavingCard] = useState(false);

  const getCategoryLabel = useCallback(
    (catId: string) => {
      const key = CATEGORY_LABEL_KEYS[catId];
      return key ? t(key) : catId;
    },
    [t],
  );

  const syncRemoteCustomWords = useCallback(async () => {
    if (!childDeviceId) return;
    const remoteCustom = await fetchCloudCustomWords(childDeviceId);
    if (!remoteCustom) return;
    for (const cw of remoteCustom) {
      const localImg = await cacheRemoteCardImage(cw.imageUrl || '', cw.id);
      await upsertCustomWord({ ...cw, imageUrl: localImg });
      const spoken = resolveWordText(cw, language);
      if (spoken) void prefetchCustomAudio(spoken, language, 'Child');
    }
    const refreshed = await getAllWords();
    setWords(refreshed);
  }, [childDeviceId, language]);

  const loadWords = useCallback(async () => {
    try {
      await initDB();
      const storeState = useAACStore.getState();
      if (storeState.favoriteWordIds.length > 0 || storeState.vocabLevel === 'all') {
        await setDbFavoriteWordIds(storeState.favoriteWordIds);
      }
      const localWords = await getAllWords();
      setWords(localWords);
      setLoading(false);

      // Flush any offline-queued custom cards (including auto-resizing legacy photos)
      // then pull latest cloud cards without blocking UI.
      void flushCloudOps().finally(() => {
        void syncRemoteCustomWords();
      });
    } catch (e) {
      console.warn('[ParentVocabulary] loadWords error:', e);
      setLoading(false);
    }
  }, [syncRemoteCustomWords]);

  useEffect(() => {
    void loadWords();
  }, [loadWords]);

  useEffect(() => {
    if (!childDeviceId) return;
    return subscribeToCustomWordsChanges(childDeviceId, () => {
      void syncRemoteCustomWords();
    });
  }, [childDeviceId, syncRemoteCustomWords]);

  const favoriteSet = useMemo(() => {
    const s = new Set<string>();
    for (const w of words) {
      if (w.isFavorite) s.add(w.id);
    }
    return s;
  }, [words]);

  const applyPreset = async (level: VocabLevel) => {
    hapticNotification(Haptics.NotificationFeedbackType.Success);
    const nextIds = getPresetFavoriteIds(level);
    setVocabLevel(level);
    setFavoriteWordIds(nextIds);
    await setDbFavoriteWordIds(nextIds);
    setWords((prev) =>
      prev.map((w) => ({ ...w, isFavorite: nextIds.includes(w.id) })),
    );
    syncSettings({ vocabLevel: level, favoriteWordIds: nextIds });

    const descMap: Record<VocabLevel, string> = {
      basic: t('vocab.toastBasic', { n: BASIC_FAVORITE_IDS.length }),
      moderate: t('vocab.toastModerate', { n: MODERATE_FAVORITE_IDS.length }),
      all: t('vocab.toastAll'),
      custom: t('vocab.toastCustom'),
    };
    Toast.show({
      type: 'success',
      text1: t('vocab.toastUpdated'),
      text2: descMap[level],
      position: 'top',
    });
  };

  const handleToggleFavorite = async (word: AACWord) => {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    const nextFav = !word.isFavorite;
    await setWordFavorite(word.id, nextFav);

    const nextWords = words.map((w) =>
      w.id === word.id ? { ...w, isFavorite: nextFav } : w,
    );
    setWords(nextWords);

    // Preserve the parent's custom drag order when adding/removing a favorite.
    const validFavIds = new Set(nextWords.filter((w) => w.isFavorite).map((w) => w.id));
    const ordered = favoriteWordIds.filter((id) => validFavIds.has(id));
    for (const id of validFavIds) {
      if (!ordered.includes(id)) ordered.push(id);
    }

    setVocabLevel(ordered.length === 0 ? 'all' : 'custom');
    setFavoriteWordIds(ordered);
    syncSettings({
      vocabLevel: ordered.length === 0 ? 'all' : 'custom',
      favoriteWordIds: ordered,
    });

    if (word.isCustom && childDeviceId) {
      void syncCustomWordToCloud({ ...word, isFavorite: nextFav }, childDeviceId);
    }
  };

  const handleReorderFavorites = useCallback(
    (nextOrderedIds: string[]) => {
      setVocabLevel('custom');
      setFavoriteWordIds(nextOrderedIds);
      syncSettings({
        vocabLevel: 'custom',
        favoriteWordIds: nextOrderedIds,
      });
    },
    [setVocabLevel, setFavoriteWordIds, syncSettings],
  );

  const handleDeleteCustom = (word: AACWord) => {
    const label = resolveWordText(word, language);
    Alert.alert(
      t('vocab.deleteTitle'),
      t('vocab.deleteConfirm', { name: label }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('vocab.deleteBtn'),
          style: 'destructive',
          onPress: async () => {
            await deleteCustomWord(word.id);
            if (childDeviceId) {
              void deleteCustomWordFromCloud(word.id, childDeviceId);
            }
            const nextWords = words.filter((w) => w.id !== word.id);
            setWords(nextWords);
            const validFavIds = new Set(nextWords.filter((w) => w.isFavorite).map((w) => w.id));
            const nextIds = favoriteWordIds.filter((id) => id !== word.id && validFavIds.has(id));
            for (const id of validFavIds) {
              if (!nextIds.includes(id)) nextIds.push(id);
            }
            setFavoriteWordIds(nextIds);
            syncSettings({ favoriteWordIds: nextIds });
            hapticNotification(Haptics.NotificationFeedbackType.Success);
          },
        },
      ],
    );
  };

  const pickImage = async (fromCamera: boolean) => {
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(t('vocab.permTitle'), t('vocab.permDesc'));
        return;
      }
      const res = fromCamera
        ? await ImagePicker.launchCameraAsync({ allowsEditing: true, aspect: [1, 1], quality: 0.6 })
        : await ImagePicker.launchImageLibraryAsync({ allowsEditing: true, aspect: [1, 1], quality: 0.6 });
      if (!res.canceled && res.assets?.[0]?.uri) {
        setNewImageUri(res.assets[0].uri);
      }
    } catch (e) {
      console.warn('[ParentVocabulary] pickImage failed:', e);
    }
  };

  const handleSaveCustomCard = async () => {
    const cleaned = newName.trim();
    if (!cleaned) {
      Alert.alert(t('vocab.errEmptyNameTitle'), t('vocab.errEmptyNameDesc'));
      return;
    }
    if (!newImageUri) {
      Alert.alert(t('vocab.errNoPhotoTitle'), t('vocab.errNoPhotoDesc'));
      return;
    }
    setSavingCard(true);
    try {
      const wordId = `custom_${Date.now()}`;
      const permanentUri = await persistLocalCardImage(newImageUri, wordId);
      const word: AACWord = {
        id: wordId,
        word_id: cleaned,
        word_en: language === 'en' ? cleaned : undefined,
        word_zh: cleaned,
        word_ms: language === 'ms' ? cleaned : undefined,
        imageUrl: permanentUri,
        categoryId: newCategory,
        isCustom: true,
        isFavorite: newAutoFav,
      };
      await addCustomWord(word);
      if (childDeviceId) {
        void syncCustomWordToCloud(word, childDeviceId);
      }
      void prefetchCustomAudio(cleaned, language, 'Child');

      const nextWords = [word, ...words];
      setWords(nextWords);
      if (newAutoFav) {
        const validFavIds = new Set(nextWords.filter((w) => w.isFavorite).map((w) => w.id));
        const nextIds = [
          word.id,
          ...favoriteWordIds.filter((id) => id !== word.id && validFavIds.has(id)),
        ];
        for (const id of validFavIds) {
          if (!nextIds.includes(id)) nextIds.push(id);
        }
        setVocabLevel('custom');
        setFavoriteWordIds(nextIds);
        syncSettings({ vocabLevel: 'custom', favoriteWordIds: nextIds });
      }

      setShowAddModal(false);
      setNewName('');
      setNewImageUri(null);
      setNewCategory('noun');
      setNewAutoFav(true);
      hapticNotification(Haptics.NotificationFeedbackType.Success);
      Toast.show({
        type: 'success',
        text1: t('vocab.toastAdded'),
        text2: t('vocab.toastAddedDesc', { name: cleaned }),
        position: 'top',
      });
    } finally {
      setSavingCard(false);
    }
  };

  const filteredWords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = words.filter((w) => {
      if (selectedFilter === 'favorit' && !w.isFavorite) return false;
      if (selectedFilter === 'custom' && !w.isCustom) return false;
      if (
        selectedFilter !== 'all' &&
        selectedFilter !== 'favorit' &&
        selectedFilter !== 'custom' &&
        w.categoryId !== selectedFilter
      ) {
        return false;
      }
      if (!q) return true;
      const haystack = `${w.word_id} ${w.word_en || ''} ${w.word_ms || ''} ${w.word_zh || ''}`.toLowerCase();
      return haystack.includes(q);
    });
    if (selectedFilter === 'favorit' && favoriteWordIds.length > 0) {
      const orderMap = new Map(favoriteWordIds.map((id, idx) => [id, idx]));
      return list.slice().sort((a, b) => {
        const ai = orderMap.has(a.id) ? (orderMap.get(a.id) as number) : Number.MAX_SAFE_INTEGER;
        const bi = orderMap.has(b.id) ? (orderMap.get(b.id) as number) : Number.MAX_SAFE_INTEGER;
        return ai - bi;
      });
    }
    return list;
  }, [words, selectedFilter, searchQuery, favoriteWordIds]);

  const isReorderableFavorites = selectedFilter === 'favorit' && !searchQuery.trim();

  const genderForImage = childProfile?.gender === 'Boy' ? 'boy' : 'girl';

  const renderWordRow = ({ item }: { item: AACWord }) => {
    const label = resolveWordText(item, language);
    const imgSource = resolveCardImageSource(item, genderForImage);
    return (
      <View style={styles.wordCard}>
        <View style={styles.wordThumbWrap}>
          {imgSource ? (
            <Image source={imgSource} style={styles.wordThumb} resizeMode="contain" />
          ) : (
            <FontAwesome5 name="image" size={20} color="#94A3B8" />
          )}
        </View>
        <View style={styles.wordInfo}>
          <Text style={styles.wordLabel} numberOfLines={1}>{label}</Text>
          <View style={styles.wordMetaRow}>
            <Text style={styles.wordCat}>{getCategoryLabel(item.categoryId)}</Text>
            {item.isCustom ? (
              <View style={styles.customPill}>
                <Text style={styles.customPillText}>{t('vocab.badgeCustom')}</Text>
              </View>
            ) : null}
          </View>
        </View>

        <TouchableOpacity
          style={styles.iconBtn}
          onPress={() => void playTTS(label, language, 'Child')}
          activeOpacity={0.7}
        >
          <Ionicons name="volume-high-outline" size={20} color="#0284C7" />
        </TouchableOpacity>

        {item.isCustom ? (
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => handleDeleteCustom(item)}
            activeOpacity={0.7}
          >
            <Ionicons name="trash-outline" size={19} color="#EF4444" />
          </TouchableOpacity>
        ) : null}

        <TouchableOpacity
          style={[styles.starBtn, item.isFavorite && styles.starBtnActive]}
          onPress={() => void handleToggleFavorite(item)}
          activeOpacity={0.75}
        >
          <Ionicons
            name={item.isFavorite ? 'star' : 'star-outline'}
            size={20}
            color={item.isFavorite ? '#D97706' : '#94A3B8'}
          />
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={24} color="#FFFFFF" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('vocab.title')}</Text>
        <TouchableOpacity
          style={styles.addHeaderBtn}
          onPress={() => setShowAddModal(true)}
          activeOpacity={0.8}
        >
          <Ionicons name="add" size={18} color="#FFFFFF" />
          <Text style={styles.addHeaderText}>{t('vocab.add')}</Text>
        </TouchableOpacity>
      </View>

      {/* Preset Mode Selector (applies cleanly to Child Favorites tab) */}
      <View style={styles.presetCard}>
        <View style={styles.presetHeaderRow}>
          <Text style={styles.presetTitle}>{t('vocab.levelTitle')}</Text>
          <Text style={styles.favCountBadge}>⭐ {favoriteSet.size}</Text>
        </View>
        <Text style={styles.presetHint}>{t('vocab.levelHint')}</Text>
        <View style={styles.presetRow}>
          <TouchableOpacity
            style={[styles.presetBtn, vocabLevel === 'basic' && styles.presetBtnActive]}
            onPress={() => void applyPreset('basic')}
            activeOpacity={0.8}
          >
            <Text style={[styles.presetBtnTitle, vocabLevel === 'basic' && styles.presetBtnTitleActive]}>
              {t('vocab.basic')}
            </Text>
            <Text style={[styles.presetBtnSub, vocabLevel === 'basic' && styles.presetBtnSubActive]}>
              {t('vocab.basicSub', { n: BASIC_FAVORITE_IDS.length })}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.presetBtn, vocabLevel === 'moderate' && styles.presetBtnActive]}
            onPress={() => void applyPreset('moderate')}
            activeOpacity={0.8}
          >
            <Text style={[styles.presetBtnTitle, vocabLevel === 'moderate' && styles.presetBtnTitleActive]}>
              {t('vocab.moderate')}
            </Text>
            <Text style={[styles.presetBtnSub, vocabLevel === 'moderate' && styles.presetBtnSubActive]}>
              {t('vocab.moderateSub', { n: MODERATE_FAVORITE_IDS.length })}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.presetBtn, vocabLevel === 'all' && styles.presetBtnActive]}
            onPress={() => void applyPreset('all')}
            activeOpacity={0.8}
          >
            <Text style={[styles.presetBtnTitle, vocabLevel === 'all' && styles.presetBtnTitleActive]}>
              {t('vocab.all')}
            </Text>
            <Text style={[styles.presetBtnSub, vocabLevel === 'all' && styles.presetBtnSubActive]}>
              {t('vocab.allSub')}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Search Box */}
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color="#94A3B8" style={{ marginRight: 8 }} />
        <TextInput
          style={styles.searchInput}
          placeholder={t('vocab.searchPlaceholder')}
          placeholderTextColor="#94A3B8"
          value={searchQuery}
          onChangeText={setSearchQuery}
          returnKeyType="search"
        />
        {searchQuery.length > 0 ? (
          <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close-circle" size={18} color="#94A3B8" />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Category Filter Chips */}
      <View style={{ height: 44 }}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {FILTER_CATEGORY_IDS.map((catId) => {
            const active = selectedFilter === catId;
            let chipLabel: string;
            if (catId === 'all') chipLabel = t('vocab.filterAll');
            else if (catId === 'favorit') chipLabel = t('vocab.filterFav', { n: favoriteSet.size });
            else if (catId === 'custom') chipLabel = t('vocab.filterCustom');
            else chipLabel = getCategoryLabel(catId);
            return (
              <TouchableOpacity
                key={catId}
                style={[styles.filterChip, active && styles.filterChipActive]}
                onPress={() => setSelectedFilter(catId)}
                activeOpacity={0.8}
              >
                <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                  {chipLabel}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Word List */}
      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#0B2545" />
        </View>
      ) : isReorderableFavorites ? (
        <ReorderableFavoriteList
          items={filteredWords}
          language={language}
          genderForImage={genderForImage}
          getCategoryLabel={getCategoryLabel}
          badgeCustomText={t('vocab.badgeCustom')}
          emptyText={t('vocab.empty')}
          onReorder={handleReorderFavorites}
          onPlayVoice={(label) => void playTTS(label, language, 'Child')}
          onToggleFavorite={(w) => void handleToggleFavorite(w)}
          onDeleteCustom={handleDeleteCustom}
        />
      ) : (
        <FlatList
          data={filteredWords}
          keyExtractor={(item) => item.id}
          renderItem={renderWordRow}
          contentContainerStyle={styles.listContent}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={7}
          ListEmptyComponent={
            <View style={styles.centerBox}>
              <Text style={styles.emptyText}>{t('vocab.empty')}</Text>
            </View>
          }
        />
      )}

      {/* Add Custom Card Modal (safe-area aware so Android nav bar never covers Save button) */}
      <Modal
        visible={showAddModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowAddModal(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View
            style={[
              styles.modalCard,
              { paddingBottom: Math.max(24, insets.bottom + 20) },
            ]}
          >
            <ScrollView bounces={false} showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>{t('vocab.modalTitle')}</Text>
                <TouchableOpacity onPress={() => setShowAddModal(false)}>
                  <Ionicons name="close" size={24} color="#64748B" />
                </TouchableOpacity>
              </View>

              <View style={styles.photoPickerRow}>
                <View style={styles.photoPreview}>
                  {newImageUri ? (
                    <Image source={{ uri: newImageUri }} style={styles.photoImg} />
                  ) : (
                    <Ionicons name="image-outline" size={32} color="#94A3B8" />
                  )}
                </View>
                <View style={{ flex: 1, gap: 8 }}>
                  <TouchableOpacity style={styles.photoBtn} onPress={() => void pickImage(true)}>
                    <Ionicons name="camera-outline" size={18} color="#0B2545" />
                    <Text style={styles.photoBtnText}>{t('vocab.takePhoto')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.photoBtn} onPress={() => void pickImage(false)}>
                    <Ionicons name="images-outline" size={18} color="#0B2545" />
                    <Text style={styles.photoBtnText}>{t('vocab.pickGallery')}</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <Text style={styles.inputLabel}>{t('vocab.cardNameLabel')}</Text>
              <TextInput
                style={styles.modalInput}
                placeholder={t('vocab.cardNamePlaceholder')}
                placeholderTextColor="#94A3B8"
                value={newName}
                onChangeText={setNewName}
                maxLength={32}
              />

              <Text style={styles.inputLabel}>{t('vocab.categoryLabel')}</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingVertical: 4 }}
              >
                {CUSTOM_CATEGORY_IDS.map((catId) => {
                  const active = newCategory === catId;
                  return (
                    <TouchableOpacity
                      key={catId}
                      style={[styles.filterChip, active && styles.filterChipActive]}
                      onPress={() => setNewCategory(catId)}
                    >
                      <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                        {getCategoryLabel(catId)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <View style={styles.modalToggleRow}>
                <Text style={styles.modalToggleText}>{t('vocab.autoFavLabel')}</Text>
                <Switch
                  value={newAutoFav}
                  onValueChange={setNewAutoFav}
                  trackColor={{ false: '#E2E8F0', true: '#0B2545' }}
                  thumbColor="#FFFFFF"
                />
              </View>

              <TouchableOpacity
                style={[styles.saveBtn, savingCard && { opacity: 0.6 }]}
                onPress={() => void handleSaveCustomCard()}
                disabled={savingCard}
              >
                <Text style={styles.saveBtnText}>
                  {savingCard ? t('vocab.saving') : t('vocab.saveBtn')}
                </Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0B2545',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  backButton: { padding: 4 },
  headerTitle: { fontSize: 18, fontWeight: '800', color: '#FFFFFF' },
  addHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.16)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  addHeaderText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },

  presetCard: {
    backgroundColor: '#FFFFFF',
    marginHorizontal: 16,
    marginTop: 14,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  presetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  presetTitle: { fontSize: 14, fontWeight: '800', color: '#0B2545', flex: 1, paddingRight: 8 },
  favCountBadge: {
    fontSize: 12,
    fontWeight: '800',
    color: '#B45309',
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  presetHint: { fontSize: 12, color: '#64748B', marginTop: 4, marginBottom: 10 },
  presetRow: { flexDirection: 'row', gap: 8 },
  presetBtn: {
    flex: 1,
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  presetBtnActive: {
    backgroundColor: '#EFF6FF',
    borderColor: '#2563EB',
  },
  presetBtnTitle: { fontSize: 13, fontWeight: '800', color: '#334155' },
  presetBtnTitleActive: { color: '#1D4ED8' },
  presetBtnSub: { fontSize: 11, color: '#64748B', marginTop: 2 },
  presetBtnSubActive: { color: '#2563EB', fontWeight: '600' },

  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 8,
    paddingHorizontal: 12,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  searchInput: { flex: 1, fontSize: 14, color: '#0F172A' },

  filterRow: { paddingHorizontal: 16, alignItems: 'center', gap: 8 },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#E2E8F0',
  },
  filterChipActive: { backgroundColor: '#0B2545' },
  filterChipText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  filterChipTextActive: { color: '#FFFFFF' },

  listContent: { padding: 16, paddingBottom: 36, gap: 10 },
  wordCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    padding: 10,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  wordThumbWrap: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    overflow: 'hidden',
  },
  wordThumb: { width: 42, height: 42 },
  wordInfo: { flex: 1 },
  wordLabel: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  wordMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  wordCat: { fontSize: 11, color: '#64748B' },
  customPill: {
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
  },
  customPillText: { fontSize: 10, fontWeight: '700', color: '#1D4ED8' },
  iconBtn: { padding: 8 },
  starBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
  },
  starBtnActive: { backgroundColor: '#FEF3C7' },

  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyText: { color: '#64748B', fontSize: 14, textAlign: 'center' },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.55)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 20,
    maxHeight: '88%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#0B2545' },
  photoPickerRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginVertical: 4 },
  photoPreview: {
    width: 84,
    height: 84,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  photoImg: { width: '100%', height: '100%' },
  photoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
  },
  photoBtnText: { fontSize: 13, fontWeight: '700', color: '#0B2545' },
  inputLabel: { fontSize: 12, fontWeight: '700', color: '#475569', marginTop: 4 },
  modalInput: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 44,
    fontSize: 15,
    color: '#0F172A',
  },
  modalToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  modalToggleText: { fontSize: 13, fontWeight: '600', color: '#334155', flex: 1 },
  saveBtn: {
    backgroundColor: '#0B2545',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 8,
  },
  saveBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
});
