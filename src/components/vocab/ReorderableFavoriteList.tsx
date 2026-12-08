import React, { useMemo, useRef, useState } from 'react';
import {
  Animated,
  Image,
  PanResponder,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { AACWord, resolveWordText } from '../../store/useAACStore';
import { resolveCardImageSource } from '../../assets/seedImageKey';
import { hapticImpact } from '../../utils/haptics';

const ROW_HEIGHT = 72;
const ROW_GAP = 10;
const ROW_STRIDE = ROW_HEIGHT + ROW_GAP;

interface Props {
  items: AACWord[];
  language: 'id' | 'en' | 'zh' | 'ms';
  genderForImage: 'boy' | 'girl';
  getCategoryLabel: (catId: string) => string;
  badgeCustomText: string;
  emptyText: string;
  onReorder: (nextOrderedIds: string[]) => void;
  onPlayVoice: (label: string) => void;
  onToggleFavorite: (word: AACWord) => void;
  onDeleteCustom: (word: AACWord) => void;
}

/**
 * Zero-dependency Todo-style drag-and-drop + quick Up/Down arrow reorder list
 * exclusively for the Parent Mode Favorites tab.
 *
 * Uses PanResponder strictly on the left drag handle (`≡`) so normal scrolling
 * never fights dragging. Sibling rows shift live to preview the exact drop slot.
 */
export default function ReorderableFavoriteList({
  items,
  language,
  genderForImage,
  getCategoryLabel,
  badgeCustomText,
  emptyText,
  onReorder,
  onPlayVoice,
  onToggleFavorite,
  onDeleteCustom,
}: Props) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const dragY = useRef(new Animated.Value(0)).current;
  const dragFromRef = useRef<number | null>(null);
  const dragOverRef = useRef<number | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const commitMove = (fromIdx: number, toIdx: number) => {
    const current = itemsRef.current;
    if (
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= current.length ||
      toIdx >= current.length ||
      fromIdx === toIdx
    ) {
      return;
    }
    const next = current.slice();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onReorder(next.map((w) => w.id));
  };

  const handleQuickMove = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    hapticImpact(Haptics.ImpactFeedbackStyle.Light);
    commitMove(index, target);
  };

  const panResponders = useMemo(
    () =>
      items.map((_, index) =>
        PanResponder.create({
          onStartShouldSetPanResponder: () => true,
          onMoveShouldSetPanResponder: () => true,
          onPanResponderTerminationRequest: () => false,
          onPanResponderGrant: () => {
            dragFromRef.current = index;
            dragOverRef.current = index;
            dragY.setValue(0);
            setDragFrom(index);
            setDragOver(index);
            hapticImpact(Haptics.ImpactFeedbackStyle.Medium);
          },
          onPanResponderMove: (_evt, gesture) => {
            dragY.setValue(gesture.dy);
            const count = itemsRef.current.length;
            const rawTarget = index + Math.round(gesture.dy / ROW_STRIDE);
            const clamped = Math.max(0, Math.min(count - 1, rawTarget));
            if (clamped !== dragOverRef.current) {
              dragOverRef.current = clamped;
              setDragOver(clamped);
              hapticImpact(Haptics.ImpactFeedbackStyle.Light);
            }
          },
          onPanResponderRelease: () => {
            const from = dragFromRef.current;
            const to = dragOverRef.current;
            dragFromRef.current = null;
            dragOverRef.current = null;
            dragY.setValue(0);
            setDragFrom(null);
            setDragOver(null);
            if (from !== null && to !== null && from !== to) {
              commitMove(from, to);
            }
          },
          onPanResponderTerminate: () => {
            dragFromRef.current = null;
            dragOverRef.current = null;
            dragY.setValue(0);
            setDragFrom(null);
            setDragOver(null);
          },
        }),
      ),
    // Rebuild responders when item order/length changes so `index` stays exact.
    [items],
  );

  if (items.length === 0) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>{emptyText}</Text>
      </View>
    );
  }

  return (
    <ScrollView
      scrollEnabled={dragFrom === null}
      contentContainerStyle={styles.listContent}
      showsVerticalScrollIndicator={false}
    >
      {items.map((item, index) => {
        const label = resolveWordText(item, language);
        const imgSource = resolveCardImageSource(item, genderForImage);
        const isDragging = dragFrom === index;

        let shiftY = 0;
        if (dragFrom !== null && dragOver !== null && !isDragging) {
          if (dragFrom < dragOver && index > dragFrom && index <= dragOver) {
            shiftY = -ROW_STRIDE;
          } else if (dragFrom > dragOver && index >= dragOver && index < dragFrom) {
            shiftY = ROW_STRIDE;
          }
        }

        const rowTransform = isDragging
          ? [{ translateY: dragY }, { scale: 1.02 }]
          : [{ translateY: shiftY }];

        return (
          <Animated.View
            key={item.id}
            style={[
              styles.wordCard,
              isDragging && styles.wordCardDragging,
              { transform: rowTransform, zIndex: isDragging ? 50 : 1 },
            ]}
          >
            {/* Drag Handle (≡) + Position Number */}
            <View
              style={styles.dragHandle}
              {...panResponders[index].panHandlers}
            >
              <Text style={styles.orderNum}>{index + 1}</Text>
              <Ionicons name="reorder-three" size={22} color={isDragging ? '#2563EB' : '#64748B'} />
            </View>

            {/* Quick Up / Down Arrows (Opsi B) */}
            <View style={styles.arrowCol}>
              <TouchableOpacity
                style={[styles.arrowBtn, index === 0 && styles.arrowBtnDisabled]}
                onPress={() => handleQuickMove(index, -1)}
                disabled={index === 0}
                hitSlop={{ top: 4, bottom: 2, left: 6, right: 6 }}
              >
                <Ionicons
                  name="chevron-up"
                  size={15}
                  color={index === 0 ? '#CBD5E1' : '#334155'}
                />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.arrowBtn, index === items.length - 1 && styles.arrowBtnDisabled]}
                onPress={() => handleQuickMove(index, 1)}
                disabled={index === items.length - 1}
                hitSlop={{ top: 2, bottom: 4, left: 6, right: 6 }}
              >
                <Ionicons
                  name="chevron-down"
                  size={15}
                  color={index === items.length - 1 ? '#CBD5E1' : '#334155'}
                />
              </TouchableOpacity>
            </View>

            <View style={styles.wordThumbWrap}>
              {imgSource ? (
                <Image source={imgSource} style={styles.wordThumb} resizeMode="contain" />
              ) : (
                <FontAwesome5 name="image" size={18} color="#94A3B8" />
              )}
            </View>

            <View style={styles.wordInfo}>
              <Text style={styles.wordLabel} numberOfLines={1}>{label}</Text>
              <View style={styles.wordMetaRow}>
                <Text style={styles.wordCat} numberOfLines={1}>
                  {getCategoryLabel(item.categoryId)}
                </Text>
                {item.isCustom ? (
                  <View style={styles.customPill}>
                    <Text style={styles.customPillText}>{badgeCustomText}</Text>
                  </View>
                ) : null}
              </View>
            </View>

            <TouchableOpacity
              style={styles.iconBtn}
              onPress={() => onPlayVoice(label)}
              activeOpacity={0.7}
            >
              <Ionicons name="volume-high-outline" size={19} color="#0284C7" />
            </TouchableOpacity>

            {item.isCustom ? (
              <TouchableOpacity
                style={styles.iconBtn}
                onPress={() => onDeleteCustom(item)}
                activeOpacity={0.7}
              >
                <Ionicons name="trash-outline" size={18} color="#EF4444" />
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              style={[styles.starBtn, styles.starBtnActive]}
              onPress={() => onToggleFavorite(item)}
              activeOpacity={0.75}
            >
              <Ionicons name="star" size={19} color="#D97706" />
            </TouchableOpacity>
          </Animated.View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  listContent: {
    padding: 16,
    paddingBottom: 40,
    gap: ROW_GAP,
  },
  wordCard: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  wordCardDragging: {
    borderColor: '#2563EB',
    backgroundColor: '#EFF6FF',
    shadowColor: '#0B2545',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 12,
    elevation: 8,
  },
  dragHandle: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 4,
    gap: 2,
  },
  orderNum: {
    width: 18,
    fontSize: 11,
    fontWeight: '800',
    color: '#94A3B8',
    textAlign: 'center',
  },
  arrowCol: {
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 6,
    gap: 2,
  },
  arrowBtn: {
    width: 22,
    height: 20,
    borderRadius: 6,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrowBtnDisabled: {
    backgroundColor: 'transparent',
  },
  wordThumbWrap: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    overflow: 'hidden',
  },
  wordThumb: { width: 38, height: 38 },
  wordInfo: { flex: 1, minWidth: 60 },
  wordLabel: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  wordMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  wordCat: { fontSize: 11, color: '#64748B' },
  customPill: {
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
  customPillText: { fontSize: 9, fontWeight: '700', color: '#1D4ED8' },
  iconBtn: { padding: 6 },
  starBtn: {
    width: 34,
    height: 34,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
  },
  starBtnActive: { backgroundColor: '#FEF3C7' },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyText: { color: '#64748B', fontSize: 14, textAlign: 'center' },
});
