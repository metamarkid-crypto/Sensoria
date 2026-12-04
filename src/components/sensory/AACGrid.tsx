import React from 'react';
import { View, Text, StyleSheet, FlatList, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AACWord, useAACStore } from '../../store/useAACStore';
import AACCard from './AACCard';

interface AACGridProps {
  words: AACWord[];
  onWordPress: (word: AACWord) => void;
  onWordLongPress?: (word: AACWord) => void;
  /** When set, shown centered with an icon if the grid has no words. */
  emptyState?: { icon: keyof typeof Ionicons.glyphMap; message: string };
}

export default function AACGrid({ words, onWordPress, onWordLongPress, emptyState }: AACGridProps) {
  const { cardSize, cardSpacing } = useAACStore();
  const { width, height } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = React.useState(width);

  const effectiveWidth = containerWidth > 0 ? containerWidth : width;
  const isTablet = Math.min(width, height) >= 600;
  const isLandscape = width > height;

  const getNumColumns = () => {
    if (isTablet) {
      if (isLandscape) {
        return cardSize === 'S' ? 7 : cardSize === 'M' ? 6 : cardSize === 'XL' ? 4 : 5;
      }
      return cardSize === 'S' ? 6 : cardSize === 'M' ? 5 : cardSize === 'XL' ? 3 : 4;
    }

    if (isLandscape) {
      return cardSize === 'S' ? 7 : cardSize === 'M' ? 6 : cardSize === 'XL' ? 4 : 5;
    }
    return cardSize === 'S' ? 5 : cardSize === 'M' ? 4 : cardSize === 'XL' ? 2 : 3;
  };

  const columns = getNumColumns();
  const cellWidth = Math.floor((effectiveWidth - cardSpacing) / columns);

  return (
    <View
      style={styles.container}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0 && Math.abs(w - containerWidth) > 1) setContainerWidth(w);
      }}
    >
      <FlatList
        key={`grid-${columns}`}
        data={words}
        keyExtractor={(item) => item.id}
        numColumns={columns}
        contentContainerStyle={[styles.listContainer, { padding: cardSpacing / 2 }]}
        renderItem={({ item }) => (
          <View style={{ width: cellWidth, padding: cardSpacing / 2 }}>
            <AACCard item={item} onPress={onWordPress} onLongPress={onWordLongPress} isTablet={isTablet} />
          </View>
        )}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          emptyState ? (
            <View style={styles.emptyWrap}>
              <Ionicons name={emptyState.icon} size={64} color="#FFD700" />
              <Text style={styles.emptyText}>{emptyState.message}</Text>
            </View>
          ) : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  listContainer: {
    padding: 10,
    flexGrow: 1,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingVertical: 48,
  },
  emptyText: {
    marginTop: 12,
    fontSize: 16,
    fontWeight: '700',
    color: '#64748B',
    textAlign: 'center',
  },
});
