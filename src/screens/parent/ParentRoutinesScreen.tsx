import React, { useMemo, useState } from 'react';
import {
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';
import {
  resolveRoutineTitle,
  type Routine,
} from '../../data/routines';
import { useAACStore } from '../../store/useAACStore';
import { useSettingsSync } from '../../hooks/useSettingsSync';
import { useTranslation } from '../../i18n';
import { hapticImpact } from '../../utils/haptics';
import RoutineEditorModal from '../../components/routines/RoutineEditorModal';

type FilterTab = 'all' | 'active' | 'fav';

export default function ParentRoutinesScreen() {
  const navigation = useNavigation<any>();
  const { t } = useTranslation();
  const { syncSettings } = useSettingsSync();

  const routines = useAACStore((s) => s.routines);
  const setRoutines = useAACStore((s) => s.setRoutines);
  const activeRoutineSession = useAACStore((s) => s.activeRoutineSession);
  const language = useAACStore((s) => s.language);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [editorVisible, setEditorVisible] = useState(false);

  const filteredRoutines = useMemo(() => {
    if (filter === 'active') {
      if (!activeRoutineSession) return [];
      return routines.filter((r) => r.id === activeRoutineSession.routineId);
    }
    if (filter === 'fav') {
      return routines.filter((r) => r.isFavorite);
    }
    return routines;
  }, [routines, filter, activeRoutineSession]);

  const handleToggleFavorite = (routineId: string) => {
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    const updated = routines.map((r) =>
      r.id === routineId ? { ...r, isFavorite: !r.isFavorite } : r,
    );
    setRoutines(updated);
    syncSettings({ routines: updated });
  };

  const handleSaveNewRoutine = (saved: Routine) => {
    const updated = [...routines, saved];
    setRoutines(updated);
    syncSettings({ routines: updated });
    setEditorVisible(false);
    navigation.navigate('ParentRoutineDetail', { routineId: saved.id });
  };

  const emptyMessage =
    filter === 'active'
      ? t('routine.emptyActive')
      : filter === 'fav'
        ? t('routine.emptyFav')
        : t('routine.emptyAll');

  const renderItem = ({ item }: { item: Routine }) => {
    const isActive = activeRoutineSession?.routineId === item.id;
    const completedCount = isActive ? activeRoutineSession.completedStepIds.length : 0;
    const title = resolveRoutineTitle(item, language);

    return (
      <TouchableOpacity
        style={[styles.card, isActive && styles.cardActive]}
        onPress={() => navigation.navigate('ParentRoutineDetail', { routineId: item.id })}
        activeOpacity={0.82}
      >
        {/* Left Soft Icon Box */}
        <View style={[styles.iconBox, { backgroundColor: `${item.color}1A` }]}>
          <FontAwesome5 name={item.icon as any} size={22} color={item.color} />
        </View>

        {/* Center Title & Steps */}
        <View style={styles.cardBody}>
          <Text style={styles.cardTitle} numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.metaRow}>
            <Text style={styles.cardSub}>
              {t('routine.stepsCount', { n: item.steps.length })}
            </Text>
            {isActive && (
              <View style={styles.activeBadge}>
                <View style={styles.activeDot} />
                <Text style={styles.activeBadgeText}>
                  {t('routine.activeBadge')} ({completedCount}/{item.steps.length})
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* Right Favorite Star */}
        <TouchableOpacity
          style={styles.starBtn}
          onPress={() => handleToggleFavorite(item.id)}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          activeOpacity={0.7}
        >
          <Ionicons
            name={item.isFavorite ? 'star' : 'star-outline'}
            size={22}
            color={item.isFavorite ? '#F59E0B' : '#CBD5E1'}
          />
        </TouchableOpacity>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      {/* Navy Top Header */}
      <SafeAreaView edges={['top']} style={styles.headerSafe}>
        <View style={styles.header}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => navigation.goBack()}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="arrow-back" size={24} color="#FFF" />
          </TouchableOpacity>

          <Text style={styles.headerTitle} numberOfLines={1}>
            {t('routine.title')}
          </Text>

          <TouchableOpacity
            style={styles.addPill}
            onPress={() => {
              hapticImpact(Haptics.ImpactFeedbackStyle.Light);
              setEditorVisible(true);
            }}
            activeOpacity={0.85}
          >
            <Ionicons name="add" size={18} color="#11427B" />
            <Text style={styles.addPillText}>{t('routine.add')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>

      {/* 3 Pill Filter Tabs */}
      <View style={styles.filterRow}>
        {(
          [
            { id: 'all', label: t('routine.filterAll') },
            { id: 'active', label: t('routine.filterActive') },
            { id: 'fav', label: t('routine.filterFav') },
          ] as const
        ).map((tab) => {
          const active = filter === tab.id;
          const showDot = tab.id === 'active' && activeRoutineSession !== null;
          return (
            <TouchableOpacity
              key={tab.id}
              style={[styles.filterPill, active && styles.filterPillActive]}
              onPress={() => {
                hapticImpact(Haptics.ImpactFeedbackStyle.Light);
                setFilter(tab.id);
              }}
              activeOpacity={0.8}
            >
              {showDot && (
                <View
                  style={[
                    styles.filterActiveDot,
                    active && { backgroundColor: '#4ADE80' },
                  ]}
                />
              )}
              <Text
                style={[
                  styles.filterPillText,
                  active && styles.filterPillTextActive,
                ]}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Routine List */}
      <FlatList
        data={filteredRoutines}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <View style={styles.emptyIconCircle}>
              <FontAwesome5 name="calendar-check" size={28} color="#94A3B8" />
            </View>
            <Text style={styles.emptyText}>{emptyMessage}</Text>
          </View>
        }
      />

      {/* Add Routine Modal */}
      <RoutineEditorModal
        visible={editorVisible}
        editingRoutine={null}
        onClose={() => setEditorVisible(false)}
        onSave={handleSaveNewRoutine}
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
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#11427B',
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    fontSize: 20,
    fontWeight: '800',
    color: '#FFFFFF',
    marginLeft: 8,
  },
  addPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
  },
  addPillText: {
    color: '#11427B',
    fontSize: 13,
    fontWeight: '800',
  },
  filterRow: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 10,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  filterPillActive: {
    backgroundColor: '#11427B',
    borderColor: '#11427B',
  },
  filterActiveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#16A34A',
  },
  filterPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#475569',
  },
  filterPillTextActive: {
    color: '#FFFFFF',
  },
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 32,
    gap: 12,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 14,
    borderWidth: 1.5,
    borderColor: '#EDF2F7',
    elevation: 2,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
  },
  cardActive: {
    borderColor: '#10B981',
    backgroundColor: '#F0FDF4',
  },
  iconBox: {
    width: 52,
    height: 52,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
  },
  cardBody: {
    flex: 1,
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  cardSub: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748B',
  },
  activeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  activeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#16A34A',
  },
  activeBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#15803D',
  },
  starBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 64,
    paddingHorizontal: 32,
  },
  emptyIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 21,
  },
});
