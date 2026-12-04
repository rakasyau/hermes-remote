import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import GatewaysScreen from './hosts';
import { AutomationsPane } from '../components/AutomationsPane';
import { CapabilitiesPane } from '../components/CapabilitiesPane';
import { useHermesNotifications } from '../components/HermesNotificationProvider';
import { ProjectWorkspace } from '../components/ProjectWorkspace';
import { SessionsPane } from '../components/SessionsPane';
import { Button } from '../components/ui';
import { useGateways } from '../lib/hermes/context';
import { createGeneralSession } from '../lib/hermes/projects';
import { LanguageSwitch, useI18n } from '../lib/i18n';
import { theme } from '../theme';

type WorkspaceTab = 'sessions' | 'projects' | 'capabilities' | 'automations' | 'hosts';

type ProfileEntry = {
  name: string;
  displayName?: string;
  model?: string;
  isDefault?: boolean;
};

export default function WorkspaceScreen() {
  const { tx } = useI18n();
  const {
    gateways,
    activeGateway,
    activeVia,
    statuses,
    connectionStates,
    socketEpoch,
    ready,
    connect,
    ensureConnected,
    getConnection,
    selectGateway,
    setGatewayProfile,
  } = useGateways();
  const { activeAlert, dismissAlert } = useHermesNotifications();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<WorkspaceTab>('sessions');
  const [hostOpen, setHostOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profiles, setProfiles] = useState<ProfileEntry[]>([]);
  const [profilesLoading, setProfilesLoading] = useState(false);
  const [creatingSession, setCreatingSession] = useState(false);
  const [quickError, setQuickError] = useState('');
  const [connectedRefreshKey, setConnectedRefreshKey] = useState(0);

  const gateway = activeGateway;
  const activeGatewayId = gateway?.id;
  const activeConnState = activeGatewayId ? connectionStates[activeGatewayId] : undefined;
  useEffect(() => {
    if (activeConnState !== 'connected') return;
    const t = setTimeout(() => setConnectedRefreshKey((n) => n + 1), 0);
    return () => clearTimeout(t);
  }, [activeConnState, socketEpoch]);
  const isTablet = width >= 768;
  const wideProjects = width >= 980;

  const navItems: { id: WorkspaceTab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
    { id: 'sessions', label: tx('Sesi', 'Sessions'), icon: 'chatbubbles-outline' },
    { id: 'projects', label: tx('Proyek', 'Projects'), icon: 'folder-outline' },
    { id: 'capabilities', label: tx('Kemampuan', 'Capabilities'), icon: 'extension-puzzle-outline' },
    { id: 'automations', label: tx('Otomasi', 'Automations'), icon: 'time-outline' },
    { id: 'hosts', label: tx('Komputer', 'Computers'), icon: 'laptop-outline' },
  ];

  const rpc = useCallback(async () => {
    if (!gateway) throw new Error(tx('Belum ada komputer terhubung.', 'No computer connected yet.'));
    return getConnection(gateway.id) ?? await connect(gateway.id);
  }, [gateway, connect, getConnection, tx]);

  const openSession = useCallback((sessionId: string) => {
    if (!gateway) return;
    router.push(`/session/${gateway.id}/${encodeURIComponent(sessionId)}`);
  }, [gateway]);

  const switchTab = (next: WorkspaceTab) => {
    setHostOpen(false);
    setProfileOpen(false);
    setTab(next);
  };

  const toggleProfileMenu = async () => {
    const nextOpen = !profileOpen;
    setProfileOpen(nextOpen);
    setHostOpen(false);
    if (!nextOpen || !gateway) return;
    setProfilesLoading(true);
    try {
      const conn = await rpc();
      const res = await conn.request('profiles.list', {}) as any;
      const list: ProfileEntry[] = (Array.isArray(res?.profiles) ? res.profiles : []).map((p: any) => ({
        name: String(p?.name || ''),
        displayName: p?.display_name ? String(p.display_name) : undefined,
        model: p?.model ? String(p.model) : undefined,
        isDefault: Boolean(p?.is_default),
      })).filter((p: ProfileEntry) => p.name);
      setProfiles(list);
    } catch {
      setProfiles([]);
    } finally {
      setProfilesLoading(false);
    }
  };

  const quickNewSession = async () => {
    if (!gateway || creatingSession) return;
    setCreatingSession(true);
    setQuickError('');
    try {
      const conn = await rpc();
      const created = await createGeneralSession(conn, {
        title: tx('Sesi baru', 'New session'),
        profile: gateway.profile,
      });
      openSession(created.sessionId);
    } catch (e) {
      setQuickError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreatingSession(false);
    }
  };

  if (!ready) {
    return <View style={styles.center}><ActivityIndicator color={theme.accent} /></View>;
  }

  if (!gateway) {
    return (
      <SafeAreaView style={styles.center}>
        <Ionicons name="laptop-outline" size={34} color={theme.muted} />
        <Text style={styles.emptyTitle}>{tx('Belum ada komputer terhubung', 'No computer connected')}</Text>
        <Text style={styles.emptyText}>
          {tx('Pair dulu komputer yang menjalankan Hermes Desktop.', 'Pair a computer running Hermes Desktop first.')}
        </Text>
        <Button label={tx('Pair komputer', 'Pair computer')} onPress={() => router.push('/hosts')} />
      </SafeAreaView>
    );
  }

  const hostStatus = statuses[gateway.id];
  const connState = connectionStates[gateway.id];
  const isConnecting = connState === 'connecting' || connState === 'reconnecting';
  const dotColor = isConnecting
    ? theme.accent
    : connState === 'connected'
      ? theme.ok
      : hostStatus?.state === 'hermes_stopped'
        ? theme.warn
        : connState === 'offline' || hostStatus?.state === 'offline'
          ? theme.danger
          : theme.muted;

  const connTag = connState === 'reconnecting'
    ? tx('Menyambung ulang…', 'Reconnecting…')
    : connState === 'connecting'
      ? tx('Menyambung…', 'Connecting…')
      : connState === 'connected' && activeVia === 'relay'
        ? tx('Relay E2EE', 'E2EE Relay')
        : connState === 'offline'
          ? tx('Terputus', 'Offline')
          : null;

  return (
    <SafeAreaView style={styles.screen} edges={['left', 'right']}>
      <View style={[styles.header, { paddingTop: Math.max(10, insets.top + 6) }]}>
        <View style={styles.headerTopRow}>
          <Text style={styles.brand}>Hermes</Text>
          <View style={styles.headerRight}>
            <LanguageSwitch />
            <Pressable
              onPress={quickNewSession}
              disabled={creatingSession}
              hitSlop={4}
              style={({ pressed }) => [styles.quickSessionBtn, pressed && { opacity: 0.82 }]}
              accessibilityRole="button"
              accessibilityLabel={tx('Mulai sesi cepat', 'Quick new session')}
            >
              {creatingSession
                ? <ActivityIndicator size="small" color={theme.bg} />
                : <Ionicons name="add" size={20} color={theme.bg} />}
            </Pressable>
          </View>
        </View>

        <View style={styles.contextStrip}>
          <Pressable
            onPress={() => {
              if (connState === 'offline') {
                void ensureConnected(gateway.id);
              }
              setHostOpen((v) => !v);
              setProfileOpen(false);
            }}
            style={({ pressed }) => [styles.selectorChip, pressed && styles.selectorChipPressed]}
            accessibilityRole="button"
            accessibilityLabel={tx('Ganti komputer', 'Switch computer')}
          >
            {isConnecting ? (
              <ActivityIndicator size="small" color={theme.accent} style={styles.chipSpinner} />
            ) : (
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
            )}
            <Text style={styles.selectorText} numberOfLines={1}>{gateway.name}</Text>
            {connTag ? (
              <Text style={styles.connTagText} numberOfLines={1}>· {connTag}</Text>
            ) : null}
            <Ionicons name="chevron-down" size={13} color={theme.dim} />
          </Pressable>

          <Pressable
            onPress={toggleProfileMenu}
            style={({ pressed }) => [styles.selectorChip, pressed && styles.selectorChipPressed]}
            accessibilityRole="button"
            accessibilityLabel={tx('Ganti profil', 'Switch profile')}
          >
            <Ionicons name="person-outline" size={13} color={theme.muted} />
            <Text style={styles.selectorText} numberOfLines={1}>{gateway.profile || 'default'}</Text>
            <Ionicons name="chevron-down" size={13} color={theme.dim} />
          </Pressable>
        </View>
      </View>

      {activeAlert ? (
        <View
          style={[
            styles.alertBanner,
            activeAlert.channel === 'input_needed' ? styles.alertBannerInput : styles.alertBannerDone,
          ]}
          testID="workspace-alert-banner"
        >
          <Ionicons
            name={activeAlert.channel === 'input_needed' ? 'help-circle' : 'checkmark-circle'}
            size={20}
            color={activeAlert.channel === 'input_needed' ? theme.accent : theme.ok}
          />
          <View style={styles.alertCopy}>
            <Text style={styles.alertTitle} numberOfLines={1}>{activeAlert.title}</Text>
            <Text style={styles.alertBody} numberOfLines={2}>{activeAlert.body}</Text>
          </View>
          <Button
            label={activeAlert.channel === 'input_needed' ? tx('Jawab', 'Reply') : tx('Buka', 'Open')}
            onPress={() => {
              const gwId = encodeURIComponent(activeAlert.gatewayId);
              const sessId = encodeURIComponent(activeAlert.sessionId);
              dismissAlert();
              router.push(`/session/${gwId}/${sessId}`);
            }}
            compact
          />
          <Pressable
            onPress={dismissAlert}
            accessibilityRole="button"
            accessibilityLabel={tx('Tutup notifikasi', 'Dismiss notification')}
            hitSlop={6}
            style={styles.alertDismissBtn}
          >
            <Ionicons name="close" size={17} color={theme.muted} />
          </Pressable>
        </View>
      ) : null}

      {quickError ? (
        <View style={styles.errorStrip} accessibilityRole="alert">
          <Text style={styles.errorStripText} numberOfLines={2}>{quickError}</Text>
          <Pressable onPress={() => setQuickError('')} hitSlop={8}>
            <Ionicons name="close" size={16} color={theme.danger} />
          </Pressable>
        </View>
      ) : null}

      {hostOpen ? (
        <View style={styles.dropdownMenu}>
          {gateways.map((item) => {
            const selected = item.id === gateway.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => { setHostOpen(false); selectGateway(item.id); }}
                style={styles.dropdownRow}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.dropdownTitle} numberOfLines={1}>{item.name}</Text>
                  <Text style={styles.dropdownSub} numberOfLines={1}>{item.baseUrl}</Text>
                </View>
                {selected ? <Ionicons name="checkmark" size={16} color={theme.accent} /> : null}
              </Pressable>
            );
          })}
          <Pressable
            onPress={() => { setHostOpen(false); setTab('hosts'); }}
            style={styles.dropdownRow}
          >
            <Text style={[styles.dropdownTitle, { color: theme.accent }]}>
              {tx('Kelola komputer…', 'Manage computers…')}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {profileOpen ? (
        <View style={styles.dropdownMenu}>
          {profilesLoading ? (
            <View style={styles.dropdownRow}><ActivityIndicator size="small" color={theme.accent} /></View>
          ) : (
            <>
              <Pressable
                onPress={() => { setProfileOpen(false); setGatewayProfile(gateway.id, undefined).catch(() => {}); }}
                style={styles.dropdownRow}
              >
                <Text style={styles.dropdownTitle}>{tx('Default host', 'Host default')}</Text>
                {!gateway.profile ? <Ionicons name="checkmark" size={16} color={theme.accent} /> : null}
              </Pressable>
              {profiles.map((p) => {
                const selected = gateway.profile === p.name;
                return (
                  <Pressable
                    key={p.name}
                    onPress={() => { setProfileOpen(false); setGatewayProfile(gateway.id, p.name).catch(() => {}); }}
                    style={styles.dropdownRow}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.dropdownTitle}>{p.displayName || p.name}</Text>
                      {p.model ? <Text style={styles.dropdownSub} numberOfLines={1}>{p.model}</Text> : null}
                    </View>
                    {selected ? <Ionicons name="checkmark" size={16} color={theme.accent} /> : null}
                  </Pressable>
                );
              })}
            </>
          )}
        </View>
      ) : null}

      <View style={[styles.workspaceBody, isTablet && styles.workspaceBodyTablet]}>
        {isTablet ? (
          <View style={styles.rail}>
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => switchTab(item.id)}
                  style={[styles.railItem, active && styles.railItemActive]}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                >
                  <Ionicons name={item.icon} size={18} color={active ? theme.accent : theme.muted} />
                  <Text style={[styles.railLabel, active && styles.railLabelActive]}>{item.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        <View style={styles.pane}>
          {tab === 'sessions' ? (
            <SessionsPane gateway={gateway} rpc={rpc} refreshKey={connectedRefreshKey} onOpenSession={openSession} />
          ) : tab === 'projects' ? (
            <ProjectWorkspace gateway={gateway} wide={wideProjects} rpc={rpc} onOpenSession={openSession} />
          ) : tab === 'capabilities' ? (
            <CapabilitiesPane profile={gateway.profile} rpc={rpc} />
          ) : tab === 'automations' ? (
            <AutomationsPane profile={gateway.profile} rpc={rpc} />
          ) : (
            <GatewaysScreen embedded onSelectedHost={() => setTab('sessions')} />
          )}
        </View>
      </View>

      {!isTablet ? (
        <View style={[styles.bottomBar, { paddingBottom: Math.max(8, insets.bottom) }]}>
          {navItems.map((item) => {
            const active = tab === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => switchTab(item.id)}
                style={styles.bottomItem}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
              >
                <View style={[styles.bottomIconPill, active && styles.bottomIconPillActive]}>
                  <Ionicons name={item.icon} size={19} color={active ? theme.accentText : theme.muted} />
                </View>
                <Text style={[styles.bottomLabel, active && styles.bottomLabelActive]} numberOfLines={1}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  center: { flex: 1, backgroundColor: theme.bg, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  header: {
    paddingHorizontal: 14, paddingBottom: 10, gap: 8, backgroundColor: theme.panel,
    borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  headerTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  contextStrip: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brand: { color: theme.text, fontSize: 18, fontWeight: '700', letterSpacing: -0.2 },
  selectorChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    minHeight: 36, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
    maxWidth: 210,
  },
  selectorChipPressed: { backgroundColor: theme.surfaceHover },
  chipSpinner: { transform: [{ scale: 0.7 }] },
  dot: { width: 7, height: 7, borderRadius: 4 },
  selectorText: { color: theme.text, fontSize: 12, fontWeight: '500', flexShrink: 1 },
  connTagText: { color: theme.muted, fontSize: 11, flexShrink: 1 },
  quickSessionBtn: {
    width: 44, height: 44, borderRadius: theme.radiusSmall,
    backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center',
  },
  alertBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    marginHorizontal: 14, marginTop: 10, marginBottom: 2,
    paddingHorizontal: 12, paddingVertical: 10,
    borderRadius: theme.radius, borderWidth: 1,
  },
  alertBannerInput: { backgroundColor: theme.accentSoft, borderColor: '#3A5B91' },
  alertBannerDone: { backgroundColor: theme.okSoft, borderColor: '#325640' },
  alertCopy: { flex: 1, minWidth: 0, gap: 2 },
  alertTitle: { color: theme.text, fontSize: 13, fontWeight: '700' },
  alertBody: { color: theme.muted, fontSize: 12, lineHeight: 16 },
  alertDismissBtn: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
  },
  errorStrip: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    paddingHorizontal: 14, paddingVertical: 8, backgroundColor: theme.surfaceAlt,
    borderBottomWidth: 1, borderBottomColor: theme.danger,
  },
  errorStripText: { color: theme.danger, fontSize: 12, flex: 1 },
  dropdownMenu: {
    marginHorizontal: 14, marginTop: 6, borderWidth: 1, borderColor: theme.border,
    borderRadius: theme.radiusSmall, backgroundColor: theme.surface,
  },
  dropdownRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  dropdownTitle: { color: theme.text, fontSize: 13, fontWeight: '500' },
  dropdownSub: { color: theme.dim, fontSize: 11, marginTop: 2 },
  workspaceBody: { flex: 1 },
  workspaceBodyTablet: { flexDirection: 'row' },
  rail: {
    width: 196, backgroundColor: theme.panel, borderRightWidth: 1, borderRightColor: theme.border,
    padding: 10, gap: 4,
  },
  railItem: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: theme.radiusSmall,
  },
  railItemActive: { backgroundColor: theme.accentSoft },
  railLabel: { color: theme.muted, fontSize: 13, fontWeight: '500' },
  railLabelActive: { color: theme.accent, fontWeight: '600' },
  pane: { flex: 1, minWidth: 0 },
  bottomBar: {
    flexDirection: 'row', backgroundColor: theme.panel,
    borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 6,
  },
  bottomItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 52 },
  bottomIconPill: {
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 14,
    backgroundColor: 'transparent',
    overflow: 'hidden',
  },
  bottomIconPillActive: { backgroundColor: theme.accentSoft },
  bottomLabel: { color: theme.muted, fontSize: 11, fontWeight: '500' },
  bottomLabelActive: { color: theme.accentText, fontWeight: '600' },
  emptyTitle: { color: theme.text, fontSize: 16, fontWeight: '600' },
  emptyText: { color: theme.muted, fontSize: 12, textAlign: 'center', lineHeight: 18 },
});
