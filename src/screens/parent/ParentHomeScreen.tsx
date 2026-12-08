import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, Modal, Share, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { supabase, sendAACMessage } from '../../services/db/supabase';
import { queuePendingMessage, getMessagesCache, appendMessageToCache } from '../../services/db/sqlite';
import {
  buildWordCategoryMap,
  computeActivity,
  computeTherapyReport,
  formatTherapyReportText,
  previousRangeStartMs,
  EMPTY_ACTIVITY,
  rangeStartMs,
  type ActivityStats,
} from '../../services/db/analytics';
import { exportTherapyReportPdf } from '../../services/report/therapyReportPdf';
import { useAACStore } from '../../store/useAACStore';
import { formatDate, formatTime, toTimestampMs } from '../../utils/format';
import { buildChildProfileFromRow, computeChronologicalAge } from '../../utils/childProfileHelpers';
import { LinearGradient } from 'expo-linear-gradient';
import Toast from 'react-native-toast-message';
import * as Haptics from 'expo-haptics';
import { useAccessibleAction } from '../../hooks/useAccessibleAction';
import { useTranslation } from '../../i18n';

const seedWordsList: Array<{
  word_id?: string;
  word_en?: string;
  word_ms?: string;
  word_zh?: string;
  categoryId?: string;
}> = require('../../../assets/data/arasaac.json');

export default function ParentHomeScreen() {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const { pairingCode, language, deviceId, childProfile, localParentName, routineHistory } = useAACStore();
  
  const [recentMessage, setRecentMessage] = useState<any>(null);
  const [exportModalVisible, setExportModalVisible] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const wordCategoryMap = useMemo(() => buildWordCategoryMap(seedWordsList), []);
  
  const { childStatus } = useAACStore();
  const currentAddress = childStatus.lastAddress || t('home.locationUnavailable');
  
  // Comprehensive Activity Widget State
  const ACTIVITY_TABS = [
    { id: 'today', labelKey: 'home.tabToday' },
    { id: '7d', labelKey: 'home.tab7Days' },
    { id: '30d', labelKey: 'home.tab30Days' },
  ] as const;
  type TabId = typeof ACTIVITY_TABS[number]['id'];

  const [activeTab, setActiveTab] = useState<TabId>('today');
  const [activity, setActivity] = useState<ActivityStats>(EMPTY_ACTIVITY);
  const [activityRows, setActivityRows] = useState<Array<{ sender_role?: string; text_content?: string | null; timestamp?: unknown }>>([]);
  const [prevActivityRows, setPrevActivityRows] = useState<Array<{ sender_role?: string; text_content?: string | null; timestamp?: unknown }>>([]);
  // Bumped on every child realtime INSERT so the active range re-fetches —
  // a live tap on the child's board is reflected in the stats immediately.
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Switching range clears the previous range's numbers immediately so the
  // widget never shows 7d/30d data under the wrong tab while re-fetching.
  const selectTab = (tab: TabId) => {
    if (tab === activeTab) return;
    setActivity(EMPTY_ACTIVITY);
    setActivityRows([]);
    setPrevActivityRows([]);
    setActiveTab(tab);
  };

  // ── Proactive Upgrade Banner (stealth kill-switch) ──────────────────────────
  // Reads the SHARED store flag, refreshed by the app lifecycle on boot and
  // every foreground resume (see App.tsx / useAACStore). FAILS SAFE to `false`
  // (missing row / DB error / unapplied migration) — the banner can therefore
  // never exist during App Review. Parents receive ZERO grace, so the only
  // eligible proactive window on this node is an ACTIVE free trial.
  const premium = useAACStore((s) => s.premium);
  const webPaymentActive = useAACStore((s) => s.webPaymentActive);

  const showUpgradeBanner =
    webPaymentActive && premium.isPremium && premium.status === 'trial';

  // ── Recent message + realtime ─────────────────────────────────────────────
  useEffect(() => {
    if (!pairingCode) return;

    let cancelled = false;

    // 1. Recent child message (initial load) — offline-first: when the
    // network fetch returns nothing (airplane mode / dead socket), fall back
    // to the newest CACHED row so the "last message" card survives weeks of
    // not opening the app.
    (async () => {
      const { data } = await supabase
        .from('messages')
        .select('*')
        .eq('channel_id', pairingCode)
        .eq('sender_role', 'Child')
        .order('timestamp', { ascending: false })
        .limit(1)
        .single();
      if (!cancelled && data) {
        setRecentMessage(data);
      } else if (!cancelled) {
        const cached = await getMessagesCache(pairingCode, 1);
        const lastChild = cached.find((m: any) => m.sender_role === 'Child');
        if (lastChild) setRecentMessage(lastChild);
      }
    })();

    // 2. Realtime: new child message → refresh recent + bump activity re-fetch.
    const msgSub = supabase.channel('home_recent_message')
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'messages',
        filter: `channel_id=eq.${pairingCode}`
      }, (payload) => {
        if (payload.new.sender_role === 'Child') {
          setRecentMessage(payload.new);
          setRefreshTick((t) => t + 1);
          void appendMessageToCache(payload.new);
        }
      })
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(msgSub);
    };
  }, [pairingCode]);

  // ── Child profile sync — authoritative initial fetch + live re-sync ──────
  // TWO-STAGE subscription: the linked child id is resolved FIRST into state,
  // and the realtime channel is created ONLY AFTER that. The postgres_changes
  // filter can therefore never be `device_id=eq.` (empty) — the old single
  // effect subscribed with an empty filter at mount, which matched nothing and
  // silently dropped every profile edit until an unrelated re-render rebuilt
  // the effect. Re-runs on pairingCode too, so unlink/relink to a different
  // child mid-session re-targets fetch + channel instead of watching the
  // previous child forever.
  const [linkedChildId, setLinkedChildId] = useState<string | null>(null);

  useEffect(() => {
    if (!deviceId) return;

    let cancelled = false;

    // 1. Resolve the child's device_id from family_links (authoritative;
    //    .limit(1) — NOT .single() — so a multi-row anomaly can never kill the
    //    pipeline), then fetch the LATEST profile — never trust a stale
    //    persisted copy.
    (async () => {
      const { data: links } = await supabase
        .from('family_links')
        .select('child_device_id')
        .eq('parent_device_id', deviceId)
        .limit(1);
      const childId = links?.[0]?.child_device_id ?? childProfile?.device_id;
      if (cancelled) return;
      setLinkedChildId(childId ?? null);
      if (!childId) return;

      const { data: profile } = await supabase
        .from('child_profiles')
        .select('*')
        .eq('device_id', childId)
        .single();
      if (cancelled || !profile) return;
      const current = useAACStore.getState().childProfile;
      useAACStore.getState().setChildProfile(buildChildProfileFromRow(profile, current, childId));
      // Mirror the child's preferences into this device's store so the
      // Parent-mode Appearance/Voice screens open on the CHILD's real values
      // (applySettingsPatch is whitelisted + diff-only).
      useAACStore.getState().applySettingsPatch(profile.settings ?? {});
    })();

    return () => {
      cancelled = true;
    };
  }, [deviceId, pairingCode, childProfile?.device_id]);

  // 2. Live re-sync: child edits their profile → mirror it immediately.
  //    Subscribed against the RESOLVED id only — the filter is never empty,
  //    and the callback reads the store fresh so it can never go stale.
  useEffect(() => {
    if (!linkedChildId) return;

    const profileSub = supabase.channel('home_child_profile')
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'child_profiles',
        filter: `device_id=eq.${linkedChildId}`
      }, (payload: any) => {
        if (payload.new) {
          const currentProfile = useAACStore.getState().childProfile;
          useAACStore.getState().setChildProfile(
            buildChildProfileFromRow(payload.new, currentProfile, linkedChildId),
          );
          if (payload.new.settings) {
            useAACStore.getState().applySettingsPatch(payload.new.settings);
          }
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(profileSub);
    };
  }, [linkedChildId]);

  // ── Activity analytics: real data for today / 7d / 30d (+ previous period) ─
  useEffect(() => {
    if (!pairingCode) return;

    let cancelled = false;

    (async () => {
      const nowMs = Date.now();
      const startMs = rangeStartMs(activeTab, nowMs);
      const prevStartMs = previousRangeStartMs(activeTab, nowMs);

      // Single query spanning previous + current window for period-over-period trends.
      const { data, error } = await supabase
        .from('messages')
        .select('sender_role, text_content, timestamp')
        .eq('channel_id', pairingCode)
        .gte('timestamp', prevStartMs)
        .order('timestamp', { ascending: true });

      if (cancelled) return;

      let allRows = !error && data ? data : [];
      if (error && pairingCode) {
        const cached = await getMessagesCache(pairingCode, 500);
        allRows = cached.filter((m: any) => toTimestampMs(m.timestamp) >= prevStartMs);
      }

      const currentRows = allRows.filter((m: any) => toTimestampMs(m.timestamp) >= startMs);
      const previousRows = allRows.filter((m: any) => {
        const ts = toTimestampMs(m.timestamp);
        return ts >= prevStartMs && ts < startMs;
      });

      setActivityRows(currentRows);
      setPrevActivityRows(previousRows);
      setActivity(computeActivity(currentRows, activeTab, nowMs));
    })();

    return () => {
      cancelled = true;
    };
  }, [pairingCode, activeTab, refreshTick]);

  const buildCurrentTherapyReport = () => {
    const nowMs = Date.now();
    const startMs = rangeStartMs(activeTab, nowMs);
    return computeTherapyReport(activityRows, {
      previousRows: prevActivityRows,
      wordCategoryMap,
      routineHistory,
      rangeStart: startMs,
    });
  };

  const handleExportReport = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setExportModalVisible(true);
  };

  const handleExportPdf = async () => {
    if (isGeneratingPdf) return;
    setIsGeneratingPdf(true);
    try {
      const activeTabObj = ACTIVITY_TABS.find((tab) => tab.id === activeTab);
      const rangeLabel = activeTabObj ? t(activeTabObj.labelKey) : activeTab;
      const childName = childProfile?.nickname || childProfile?.full_name || t('aac.childFallback');
      const report = buildCurrentTherapyReport();

      await exportTherapyReportPdf({
        childProfile,
        fallbackChildName: t('aac.childFallback'),
        rangeLabel,
        generatedDate: formatDate(new Date().toISOString()),
        language,
        report,
        dialogTitle: t('home.exportReportTitle', { name: childName }),
      });
      setExportModalVisible(false);
    } catch {
      Toast.show({
        type: 'error',
        text1: t('common.failed'),
        text2: t('home.exportReportFailed'),
        position: 'top',
      });
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handleExportText = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const activeTabObj = ACTIVITY_TABS.find((tab) => tab.id === activeTab);
    const rangeLabel = activeTabObj ? t(activeTabObj.labelKey) : activeTab;
    const childName = childProfile?.nickname || childProfile?.full_name || t('aac.childFallback');
    const report = buildCurrentTherapyReport();
    const text = formatTherapyReportText({
      childName,
      ageDisplay: computeChronologicalAge(childProfile?.birthDate, language),
      therapistOrSchool: childProfile?.therapistOrSchool,
      rangeLabel,
      generatedDate: formatDate(new Date().toISOString()),
      report,
    });

    try {
      setExportModalVisible(false);
      await Share.share({
        title: t('home.exportReportTitle', { name: childName }),
        message: text,
      });
    } catch {
      Toast.show({
        type: 'error',
        text1: t('common.failed'),
        text2: t('home.exportReportFailed'),
        position: 'top',
      });
    }
  };

  const handleQuickReply = async (text: string) => {
    if (!pairingCode) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const payload = {
      sender: 'Parent' as const,
      senderName: localParentName || t('home.parentFallback'),
      text: text,
      timestamp: Date.now()
    };
    const delivered = await sendAACMessage(pairingCode, payload);
    if (delivered) {
      Toast.show({ type: 'success', text1: t('aac.toastSent'), text2: t('home.toastReplied', { text }), position: 'top' });
    } else {
      // Offline: park in the outbox — the message must never vanish silently.
      await queuePendingMessage({
        channel_id: pairingCode,
        sender_role: payload.sender,
        sender_name: payload.senderName,
        text_content: payload.text,
        timestamp: payload.timestamp,
        location_lat: null,
        location_lng: null,
      });
      Toast.show({ type: 'info', text1: t('aac.toastSent'), text2: t('aac.toastQueuedOffline'), position: 'top' });
    }
  };

  // ── AAC-Safe Tremor Filter on Quick Replies ─────────────────────────────
  // One filter per surface (NOT per pill): Oke/Ya/Tidak share the same
  // handler, and rapid ghost-taps between adjacent pills must be absorbed
  // too. haptics:false — handleQuickReply already fires its own Medium
  // impact on the accepted send, so the hook's Light impact would double-buzz.
  const quickReplyFiltered = useAccessibleAction(handleQuickReply, { haptics: false });

  return (
    <View style={styles.container}>
      <View style={styles.overlapWrapper}>
        <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent} bounces={false}>
        
        {/* PROACTIVE UPGRADE BANNER — trial-only, hard-gated by web_payment_active */}
        {showUpgradeBanner ? (
          <TouchableOpacity
            style={styles.upgradeCard}
            onPress={() => navigation.navigate('Paywall')}
            activeOpacity={0.9}
          >
            <LinearGradient
              colors={['#FBBF24', '#F59E0B', '#D97706']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={styles.upgradeGradient}
            >
              <View style={styles.upgradeIcon}>
                <FontAwesome5 name="crown" size={18} color="#FFF" />
              </View>
              <View style={styles.upgradeTextWrap}>
                <Text style={styles.upgradeTitle}>
                  {t('home.upgradeTitle')}
                </Text>
                {premium.trialEndsAt ? (
                  <Text style={styles.upgradeSub}>
                    {t('home.trialUntil', { date: formatDate(premium.trialEndsAt) })}
                  </Text>
                ) : null}
              </View>
              <FontAwesome5 name="chevron-right" size={16} color="#FFF" />
            </LinearGradient>
          </TouchableOpacity>
        ) : null}

        {/* WIDGET A: Pesan Terbaru */}
      <View style={styles.card}>
        <View style={styles.messageHeader}>
          <View style={styles.messageTitleRow}>
            <FontAwesome5 name="comment-dots" size={16} color="#00B5B8" />
            <Text style={styles.widgetTitle}>{t('home.recentMessages')}</Text>
          </View>
          {recentMessage && (
            <Text style={styles.messageTime}>
              {formatTime(recentMessage.timestamp)}
            </Text>
          )}
        </View>

        {recentMessage ? (
          <>
            {/* Notif style (lock-screen): avatar + nama + waktu di header ringkas,
                teks pesan di bawahnya — lebih pendek dan modern. */}
            <View style={styles.notifCard}>
              <View style={styles.notifHeader}>
                <Image
                  source={require('../../../assets/icon.png')}
                  style={styles.notifAvatar}
                />
                <View style={styles.notifHeaderText}>
                  <Text style={styles.notifName} numberOfLines={1}>
                    {childProfile?.nickname || t('aac.childFallback')}
                  </Text>
                  <Text style={styles.notifSubtitle} numberOfLines={1}>{t('aac.childFallback')}</Text>
                </View>
                <Text style={styles.notifTime}>{formatTime(recentMessage.timestamp)}</Text>
              </View>
              <Text style={styles.notifMessage} numberOfLines={3}>
                {recentMessage.text_content}
              </Text>
            </View>

            <View style={styles.quickReplyRow}>
              <TouchableOpacity style={styles.flexBtn} onPress={() => quickReplyFiltered(t('home.quickOke'))} activeOpacity={0.8}>
                <LinearGradient colors={['#FF9800', '#F57C00']} style={styles.btnGradient}>
                  <Text style={styles.btnText}>{t('home.quickOke')}</Text>
                </LinearGradient>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.flexBtn, { flex: 1.6 }]} onPress={() => quickReplyFiltered(t('home.quickWait'))} activeOpacity={0.8}>
                <LinearGradient colors={['#34D399', '#10B981']} style={styles.btnGradient}>
                  <Text style={styles.btnText}>{t('home.quickWait')}</Text>
                </LinearGradient>
              </TouchableOpacity>
              <TouchableOpacity style={styles.flexBtn} onPress={() => quickReplyFiltered(t('home.quickNo'))} activeOpacity={0.8}>
                <LinearGradient colors={['#F87171', '#EF4444']} style={styles.btnGradient}>
                  <Text style={styles.btnText}>{t('home.quickNo')}</Text>
                </LinearGradient>
              </TouchableOpacity>
            </View>

            <TouchableOpacity style={styles.viewAllBtn} onPress={() => navigation.navigate('Pesan')}>
              <Text style={styles.viewAllText}>{t('home.viewAllMessages')}</Text>
            </TouchableOpacity>
          </>
        ) : (
          <Text style={styles.emptyText}>{t('home.noMessagesToday')}</Text>
        )}
      </View>

      {/* WIDGET B: Lokasi (Full Width) */}
      <TouchableOpacity 
        style={[styles.card, { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16 }]} 
        onPress={() => navigation.navigate('Lokasi')} 
        activeOpacity={0.8}
      >
        <View style={[styles.summaryIconBox, { backgroundColor: '#D1FAE5', width: 48, height: 48 }]}>
          <FontAwesome5 name="map-marker-alt" size={24} color="#059669" />
        </View>
        <View style={{ marginLeft: 16, flex: 1 }}>
          <Text style={styles.widgetTitle}>{t('home.currentLocation')}</Text>
          <Text style={[styles.summaryValue, { fontSize: 16, marginTop: 2 }]} numberOfLines={1}>{currentAddress}</Text>
          <Text style={[styles.summarySub, { fontSize: 13, marginTop: 2 }]} numberOfLines={1}>{t('home.safeZone')}</Text>
        </View>
        <FontAwesome5 name="chevron-right" size={16} color="#CBD5E1" />
      </TouchableOpacity>

      {/* WIDGET C: Aksi Cepat */}
      <View style={[styles.card, { marginTop: 8 }]}>
        <View style={[styles.sectionTitleRow, { marginBottom: 16 }]}>
          <FontAwesome5 name="bolt" size={16} color="#FACC15" />
          <Text style={styles.widgetTitle}>{t('home.quickActions')}</Text>
        </View>
        <View style={styles.grid}>
          
          <TouchableOpacity style={styles.gridItem} onPress={() => navigation.navigate('VoiceSettings')}>
            <View style={[styles.gridIconBox, { backgroundColor: '#F3E8FF' }]}>
              <FontAwesome5 name="volume-up" size={20} color="#9333EA" />
            </View>
            <Text style={[styles.gridText, { color: '#9333EA' }]} numberOfLines={1}>{t('home.voice')}</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.gridItem} onPress={() => navigation.navigate('AppearanceSettings')}>
            <View style={[styles.gridIconBox, { backgroundColor: '#EEF2FF' }]}>
              <FontAwesome5 name="palette" size={20} color="#4F46E5" />
            </View>
            <Text style={[styles.gridText, { color: '#4F46E5' }]} numberOfLines={1}>{t('home.appearance')}</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.gridItem} onPress={() => navigation.navigate('ParentVocabulary')}>
            <View style={[styles.gridIconBox, { backgroundColor: '#DCFCE7' }]}>
              <FontAwesome5 name="book-open" size={20} color="#16A34A" />
            </View>
            <Text style={[styles.gridText, { color: '#16A34A' }]} numberOfLines={1} adjustsFontSizeToFit>{t('home.vocab')}</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.gridItem} onPress={() => navigation.navigate('ParentRoutines')}>
            <View style={[styles.gridIconBox, { backgroundColor: '#FEF3C7' }]}>
              <FontAwesome5 name="calendar-check" size={20} color="#D97706" />
            </View>
            <Text style={[styles.gridText, { color: '#D97706' }]} numberOfLines={1} adjustsFontSizeToFit>{t('home.routines')}</Text>
          </TouchableOpacity>

        </View>
      </View>

      {/* NEW WIDGET: Comprehensive Activity */}
      <View style={[styles.card, { padding: 0, overflow: 'hidden' }]}>
        <View style={{ padding: 16 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <View style={styles.sectionTitleRow}>
              <FontAwesome5 name="chart-line" size={16} color="#00B5B8" />
              <Text style={styles.widgetTitle}>{t('home.activity')}</Text>
            </View>
            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                backgroundColor: '#F0FDFA',
                borderWidth: 1,
                borderColor: '#99F6E4',
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: 999,
              }}
              onPress={handleExportReport}
              activeOpacity={0.75}
            >
              <FontAwesome5 name="file-export" size={12} color="#0D9488" />
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F766E' }}>
                {t('home.exportReport')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Activity Tabs */}
          <View style={styles.activityTabsRow}>
            {ACTIVITY_TABS.map((tab) => (
              <TouchableOpacity 
                key={tab.id}
                style={[styles.activityTab, activeTab === tab.id && styles.activityTabActive]}
                onPress={() => selectTab(tab.id)}
              >
                <Text style={[styles.activityTabText, activeTab === tab.id && styles.activityTabTextActive]}>
                  {t(tab.labelKey)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* 2x2 Stats Grid — all REAL values for the active range */}
          <View style={styles.statsGrid}>
            <View style={styles.statBox}>
              <View style={[styles.statIconWrap, { backgroundColor: '#E0F2FE' }]}>
                <FontAwesome5 name="comment-dots" size={16} color="#0284C7" />
              </View>
              <View>
                <Text style={styles.statValue}>{activity.messages}</Text>
                <Text style={styles.statLabel}>{t('home.statMessages')}</Text>
              </View>
            </View>

            <View style={styles.statBox}>
              <View style={[styles.statIconWrap, { backgroundColor: '#D1FAE5' }]}>
                <FontAwesome5 name="comment-medical" size={16} color="#059669" />
              </View>
              <View>
                <Text style={styles.statValue}>{activity.uniqueWords}</Text>
                <Text style={styles.statLabel}>{t('home.statUniqueWords')}</Text>
              </View>
            </View>

            <View style={styles.statBox}>
              <View style={[styles.statIconWrap, { backgroundColor: '#FFEDD5' }]}>
                <FontAwesome5 name="sun" size={16} color="#EA580C" />
              </View>
              <View>
                <Text style={styles.statValue}>{activity.requests}</Text>
                <Text style={styles.statLabel}>{t('home.statRequests')}</Text>
              </View>
            </View>

            <View style={styles.statBox}>
              <View style={[styles.statIconWrap, { backgroundColor: '#F3E8FF' }]}>
                <FontAwesome5 name="puzzle-piece" size={16} color="#9333EA" />
              </View>
              <View>
                <Text style={styles.statValue}>{activity.responses}</Text>
                <Text style={styles.statLabel}>{t('home.statSocialResponses')}</Text>
              </View>
            </View>
          </View>

          <Text style={[styles.widgetTitle, { fontSize: 14, marginTop: 24, marginBottom: 16 }]}>
            {t('home.commActivity')}
          </Text>

          {/* Custom Flexbox Bar Chart — buckets & axis follow the active range */}
          <View style={styles.chartContainer}>
            <View style={styles.barsRow}>
              {activity.chart.map((val, idx) => {
                // Determine bar color intensity based on value relative to max
                const max = Math.max(...activity.chart, 1);
                const heightPct = Math.max((val / max) * 100, 5); // min 5% height
                
                let color = '#93C5FD'; // Low intensity
                if (val > max * 0.75) color = '#2563EB'; // High intensity
                else if (val > max * 0.4) color = '#3B82F6'; // Med intensity
                else if (val === 0) color = '#F1F5F9'; // Zero

                return (
                  <View key={idx} style={styles.barWrap}>
                    <View style={[styles.barFill, { height: `${heightPct}%`, backgroundColor: color }]} />
                  </View>
                );
              })}
            </View>
            
            <View style={styles.chartXAxis}>
              {activity.chartLabels.map((label, idx) => (
                <Text key={idx} style={styles.chartLabel}>{label}</Text>
              ))}
            </View>
          </View>
          
          {/* Chart Legend */}
          <View style={styles.chartLegend}>
            <View style={[styles.legendDot, { backgroundColor: '#3B82F6' }]} />
            <Text style={styles.legendText}>{t('home.legendLow')}</Text>
            
            <View style={styles.legendDotsRow}>
              <View style={[styles.legendDotSmall, { backgroundColor: '#34D399' }]} />
              <View style={[styles.legendDotSmall, { backgroundColor: '#FCD34D' }]} />
              <View style={[styles.legendDotSmall, { backgroundColor: '#FBBF24' }]} />
              <View style={[styles.legendDotSmall, { backgroundColor: '#F59E0B' }]} />
            </View>

            <View style={[styles.legendDot, { backgroundColor: '#9333EA', marginLeft: 8 }]} />
            <Text style={styles.legendText}>{t('home.legendHigh')}</Text>
          </View>
        </View>
      </View>

        <Modal
          visible={exportModalVisible}
          transparent
          animationType="slide"
          onRequestClose={() => !isGeneratingPdf && setExportModalVisible(false)}
        >
          <TouchableOpacity
            style={styles.exportOverlay}
            activeOpacity={1}
            onPress={() => !isGeneratingPdf && setExportModalVisible(false)}
          >
            <TouchableOpacity
              activeOpacity={1}
              style={[
                styles.exportSheet,
                { paddingBottom: Math.max(24, insets.bottom + 18) },
              ]}
            >
              <View style={styles.exportHeader}>
                <Text style={styles.exportTitle}>{t('report.modalTitle')}</Text>
                <TouchableOpacity
                  onPress={() => !isGeneratingPdf && setExportModalVisible(false)}
                  style={styles.exportCloseBtn}
                >
                  <Ionicons name="close" size={20} color="#64748B" />
                </TouchableOpacity>
              </View>
              <Text style={styles.exportSub}>
                {t('report.modalSub', {
                  range: t(
                    (ACTIVITY_TABS.find((tab) => tab.id === activeTab) ?? ACTIVITY_TABS[0]).labelKey,
                  ),
                })}
              </Text>

              {/* Option 1: Analytical PDF Report */}
              <TouchableOpacity
                style={styles.exportPrimaryOption}
                onPress={handleExportPdf}
                disabled={isGeneratingPdf}
                activeOpacity={0.85}
              >
                <View style={styles.exportPrimaryIcon}>
                  {isGeneratingPdf ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <FontAwesome5 name="file-pdf" size={20} color="#FFFFFF" />
                  )}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.exportPrimaryTitle}>
                    {isGeneratingPdf ? t('report.generating') : t('report.pdfBtn')}
                  </Text>
                  <Text style={styles.exportPrimarySub}>{t('report.pdfBtnSub')}</Text>
                </View>
                <FontAwesome5 name="chevron-right" size={14} color="#BFDBFE" />
              </TouchableOpacity>

              {/* Option 2: Plain Text Summary */}
              <TouchableOpacity
                style={styles.exportSecondaryOption}
                onPress={handleExportText}
                disabled={isGeneratingPdf}
                activeOpacity={0.82}
              >
                <View style={styles.exportSecondaryIcon}>
                  <FontAwesome5 name="share-alt" size={18} color="#0D9488" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.exportSecondaryTitle}>{t('report.textBtn')}</Text>
                  <Text style={styles.exportSecondarySub}>{t('report.textBtnSub')}</Text>
                </View>
                <FontAwesome5 name="chevron-right" size={14} color="#94A3B8" />
              </TouchableOpacity>

              {/* Subtle nudge if birth date or therapist info is missing */}
              {(!childProfile?.birthDate || !childProfile?.therapistOrSchool) && (
                <TouchableOpacity
                  style={styles.profileNudge}
                  onPress={() => {
                    setExportModalVisible(false);
                    navigation.navigate('UserProfile');
                  }}
                  activeOpacity={0.8}
                >
                  <Ionicons name="information-circle-outline" size={18} color="#0F766E" />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.profileNudgeText}>{t('report.completeProfileHint')}</Text>
                    <Text style={styles.profileNudgeLink}>{t('report.completeProfileAction')} →</Text>
                  </View>
                </TouchableOpacity>
              )}
            </TouchableOpacity>
          </TouchableOpacity>
        </Modal>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#181824', // Base color to blend with header gradient
  },
  overlapWrapper: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    marginTop: -60, // Overlap the fixed 220 height gradient header
    zIndex: 10,
    elevation: 5,
    overflow: 'hidden', // CRITICAL: Fixes touch zone offset bug on Android
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 20,
    paddingTop: 24,
    paddingBottom: 120, // Keep content above bottom tabs
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 16,
    marginBottom: 16,
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
  },
  upgradeCard: {
    borderRadius: 20,
    marginBottom: 16,
    overflow: 'hidden',
    elevation: 3,
    shadowColor: '#92400E',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 8,
  },
  upgradeGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 12,
  },
  upgradeIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  upgradeTextWrap: {
    flex: 1,
  },
  upgradeTitle: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 19,
  },
  upgradeSub: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },
  messageHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  messageTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  widgetTitle: {
    fontSize: 16,
    fontWeight: '900',
    color: '#11427B',
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  messageTime: {
    fontSize: 13,
    color: '#94A3B8',
  },
  notifCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 12,
    marginBottom: 12,
  },
  notifHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  notifAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E0F2FE',
    marginRight: 10,
  },
  notifHeaderText: {
    flex: 1,
  },
  notifName: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#1E293B',
  },
  notifSubtitle: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 1,
  },
  notifTime: {
    fontSize: 12,
    color: '#94A3B8',
    marginLeft: 8,
  },
  notifMessage: {
    fontSize: 17,
    fontWeight: '600',
    color: '#1E293B',
    lineHeight: 24,
  },
  quickReplyRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },
  flexBtn: {
    flex: 1,
  },
  btnGradient: {
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
  },
  btnText: {
    color: '#FFFFFF',
    fontWeight: 'bold',
    fontSize: 14,
  },
  viewAllBtn: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  viewAllText: {
    color: '#3B82F6',
    fontWeight: 'bold',
    fontSize: 14,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
  },
  modalIconBox: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#DCFCE7',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '900',
    color: '#11427B',
    textAlign: 'center',
    marginBottom: 8,
  },
  modalDesc: {
    fontSize: 14,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 20,
  },
  modalBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF9C3',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 20,
    gap: 6,
  },
  modalBadgeText: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#A16207',
  },
  modalCloseBtn: {
    backgroundColor: '#11427B',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 32,
  },
  modalCloseText: {
    color: '#FFFFFF',
    fontWeight: 'bold',
    fontSize: 14,
  },
  row: {
    flexDirection: 'row',
    gap: 16,
  },
  halfCard: {
    flex: 1,
    padding: 16,
  },
  summaryTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  summaryIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  summaryTitle: {
    fontSize: 11,
    fontWeight: 'bold',
    color: '#11427B',
    flex: 1,
  },
  summaryValue: {
    fontSize: 16,
    fontWeight: '900',
    color: '#059669',
  },
  summarySub: {
    fontSize: 12,
    color: '#34D399',
    fontWeight: 'bold',
  },
  summaryValueDark: {
    fontSize: 24,
    fontWeight: '900',
    color: '#0F172A',
  },
  summarySubDark: {
    fontSize: 11,
    color: '#64748B',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  gridItem: {
    flex: 1,
    alignItems: 'center',
  },
  gridIconBox: {
    width: 52,
    height: 52,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
  },
  gridText: {
    fontSize: 11,
    fontWeight: 'bold',
    textAlign: 'center',
  },
  emptyText: {
    textAlign: 'center',
    color: '#94A3B8',
    fontStyle: 'italic',
    paddingVertical: 20,
  },
  
  /* NEW ACTIVITY WIDGET STYLES */
  activityTabsRow: {
    flexDirection: 'row',
    backgroundColor: '#F8FAFC',
    borderRadius: 24,
    padding: 4,
    marginBottom: 20,
  },
  activityTab: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 20,
  },
  activityTabActive: {
    backgroundColor: '#3B82F6',
  },
  activityTabText: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#64748B',
  },
  activityTabTextActive: {
    color: '#FFFFFF',
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  statBox: {
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#F1F5F9',
    borderRadius: 16,
    padding: 12,
  },
  statIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  statValue: {
    fontSize: 18,
    fontWeight: '900',
    color: '#0F172A',
  },
  statLabel: {
    fontSize: 11,
    color: '#64748B',
  },
  chartContainer: {
    height: 120,
    marginTop: 8,
  },
  barsRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  barWrap: {
    flex: 1,
    height: '100%',
    marginHorizontal: 1,
    justifyContent: 'flex-end',
  },
  barFill: {
    width: '100%',
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
  },
  chartXAxis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  chartLabel: {
    fontSize: 10,
    color: '#94A3B8',
  },
  chartLegend: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 20,
    marginBottom: 8,
  },
  legendDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginRight: 6,
  },
  legendDotSmall: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginHorizontal: 3,
  },
  legendText: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '500',
  },
  legendDotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 12,
  },
  exportOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'flex-end',
  },
  exportSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 18,
  },
  exportHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  exportTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
  },
  exportCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  exportSub: {
    fontSize: 13,
    color: '#64748B',
    marginBottom: 16,
    lineHeight: 19,
  },
  exportPrimaryOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: '#11427B',
    borderRadius: 16,
    padding: 15,
    marginBottom: 12,
  },
  exportPrimaryIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  exportPrimaryTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  exportPrimarySub: {
    fontSize: 12,
    color: '#DBEAFE',
    marginTop: 2,
    lineHeight: 17,
  },
  exportSecondaryOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    padding: 15,
  },
  exportSecondaryIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#CCFBF1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  exportSecondaryTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: '#0F172A',
  },
  exportSecondarySub: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
    lineHeight: 17,
  },
  profileNudge: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#F0FDFA',
    borderWidth: 1,
    borderColor: '#99F6E4',
    borderRadius: 14,
    padding: 12,
    marginTop: 14,
  },
  profileNudgeText: {
    fontSize: 12,
    color: '#115E59',
    lineHeight: 17,
  },
  profileNudgeLink: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0F766E',
    marginTop: 4,
  },
});
