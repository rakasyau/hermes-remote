import { Ionicons } from '@expo/vector-icons';
import * as Network from 'expo-network';
import { router } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAppUpdate } from '../components/AppUpdateProvider';
import { useHermesNotifications } from '../components/HermesNotificationProvider';
import { Button, Card, Pill } from '../components/ui';
import {
  discoverAndRedeemLanCode,
  isLoopbackUrl,
  mergeGatewayEndpoints,
  normalizeBaseUrl,
  parseAttachJson,
  parsePairingLink,
  redeemPairCode,
  testPairingConnection,
} from '../lib/hermes/connect';
import { useGateways } from '../lib/hermes/context';
import { decodePairInput } from '../lib/hermes/pairing';
import { DEFAULT_RELAY_URL, normalizeRelayUrl } from '../lib/hermes/relayClient';
import type { AuthMode, GatewayConfig, GatewayConnectionState, HostStatus, NetworkVia } from '../lib/hermes/types';
import { LanguageSwitch, useI18n } from '../lib/i18n';
import { KeyboardShiftView } from '../lib/useKeyboardInset';
import { theme } from '../theme';

const newId = () => `gw-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const viaLabels: Record<NetworkVia, { id: string; en: string }> = {
  lan: { id: 'LAN', en: 'LAN' },
  tailscale: { id: 'Tailscale', en: 'Tailscale' },
  public: { id: 'Internet', en: 'Internet' },
  relay: { id: 'Relay E2EE', en: 'E2EE Relay' },
  local: { id: 'Lokal', en: 'Local' },
};

function statusBadge(
  status: HostStatus | undefined,
  lang: 'id' | 'en',
  connState?: GatewayConnectionState,
  activeVia?: NetworkVia,
): { tone: 'ok' | 'accent' | 'muted' | 'danger'; label: string } {
  if (connState === 'reconnecting') {
    return { tone: 'accent', label: lang === 'en' ? 'Reconnecting…' : 'Menyambung ulang…' };
  }
  if (connState === 'connecting') {
    return { tone: 'accent', label: lang === 'en' ? 'Connecting…' : 'Menyambung…' };
  }
  if (connState === 'connected') {
    const viaKey = activeVia ?? status?.via;
    const via = viaKey ? viaLabels[viaKey][lang] : '';
    const onlineWord = lang === 'en' ? 'Online' : 'Aktif';
    return { tone: 'ok', label: via ? `${onlineWord} · ${via}` : onlineWord };
  }
  if (!status || status.state === 'checking') {
    return { tone: 'muted', label: lang === 'en' ? 'Checking…' : 'Mengecek…' };
  }
  if (status.state === 'online') {
    if (connState === 'offline') {
      return { tone: 'danger', label: lang === 'en' ? 'Disconnected' : 'Terputus' };
    }
    const via = status.via ? viaLabels[status.via][lang] : '';
    const onlineWord = lang === 'en' ? 'Online' : 'Aktif';
    return { tone: 'ok', label: via ? `${onlineWord} · ${via}` : onlineWord };
  }
  if (status.state === 'hermes_stopped') {
    return { tone: 'accent', label: lang === 'en' ? 'Hermes sleeping' : 'Hermes tidur' };
  }
  return { tone: 'danger', label: 'Offline' };
}

async function wifiAddress(): Promise<string | null> {
  try {
    const state = await Network.getNetworkStateAsync();
    if (state.type !== Network.NetworkStateType.WIFI || state.isConnected === false) return null;
    const ip = await Network.getIpAddressAsync();
    return ip === '0.0.0.0' ? null : ip;
  } catch {
    return null;
  }
}

export default function GatewaysScreen({
  embedded = false,
  onSelectedHost,
}: {
  embedded?: boolean;
  onSelectedHost?: () => void;
} = {}) {
  const { tx, lang } = useI18n();
  const {
    gateways,
    activeId,
    statuses,
    connectionStates,
    getActiveVia,
    refreshStatuses,
    addGateway,
    removeGateway,
    connect,
    selectGateway,
    error,
    clearError,
  } = useGateways();
  const {
    installedVersion,
    checking: updateChecking,
    release: updateRelease,
    statusMessage: updateStatus,
    checkNow,
    openPrompt,
  } = useAppUpdate();
  const {
    supported: notifSupported,
    permissionGranted: notifGranted,
    enabled: notifEnabled,
    setEnabled: setNotifEnabled,
    requestPermission: requestNotifPermission,
  } = useHermesNotifications();
  const [modal, setModal] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [pairCode, setPairCode] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [relayUrl, setRelayUrl] = useState('');
  const [manualHostId, setManualHostId] = useState('');
  const [token, setToken] = useState('');
  const [authMode, setAuthMode] = useState<AuthMode>('bearer');
  const [attachJson, setAttachJson] = useState('');

  const [saving, setSaving] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formHint, setFormHint] = useState<string | null>(null);
  const [testFailed, setTestFailed] = useState(false);

  const reset = () => {
    setPairCode('');
    setShowManual(false);
    setName('');
    setUrl('');
    setRelayUrl('');
    setManualHostId('');
    setToken('');
    setAttachJson('');
    setAuthMode('bearer');
    setFormError(null);
    setFormHint(null);
    setTestFailed(false);
  };

  const finishHostSelection = (id: string) => {
    selectGateway(id);
    setModal(false);
    reset();
    if (onSelectedHost) onSelectedHost();
    else router.replace('/workspace');
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshStatuses();
    } finally {
      setRefreshing(false);
    }
  };

  const onUrlChange = (value: string) => {
    setTestFailed(false);
    try {
      const pairing = parsePairingLink(value);
      if (pairing) {
        setUrl(pairing.urls[0] ?? '');
        setRelayUrl(pairing.relayUrl ?? '');
        setManualHostId(pairing.hostId ?? '');
        setToken(pairing.token);
        setAuthMode(pairing.auth || (pairing.token ? 'bearer' : 'none'));
        if (pairing.name && !name) setName(pairing.name);
        return;
      }
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    }
    setUrl(value);
  };

  const submitPairingCode = async () => {
    const raw = pairCode.trim();
    if (!raw) {
      setFormError(tx('Masukkan kode pairing atau tempel link hermesremote://pair', 'Enter a pairing code or paste a hermesremote://pair link'));
      return;
    }
    setFormError(null);
    setFormHint(null);
    setSaving(true);
    try {
      const parsedLink = parsePairingLink(raw);
      if (parsedLink) {
        const mode: AuthMode = parsedLink.auth || (parsedLink.token ? 'bearer' : 'none');
        setFormHint(tx('Menguji koneksi ke komputer host…', 'Testing connection to host computer…'));
        const config: GatewayConfig = {
          id: newId(),
          name: parsedLink.name || parsedLink.url,
          kind: 'remote',
          baseUrl: parsedLink.url,
          urls: parsedLink.urls,
          hostId: parsedLink.hostId,
          ...(parsedLink.relayUrl ? { relayUrl: parsedLink.relayUrl } : {}),
          authMode: mode,
        };
        const verified = await testPairingConnection(config, parsedLink.token || null);
        const paired = mergeGatewayEndpoints(
          { ...config, hostId: verified.syncedHostId ?? config.hostId },
          verified.via === 'relay' ? undefined : verified.activeUrl,
          verified.syncedUrls,
          verified.syncedRelayUrl,
        );
        if (verified.syncedRelayUrl === null) paired.relayUrl = undefined;
        const id = await addGateway(paired, parsedLink.token);
        await connect(id);
        finishHostSelection(id);
        return;
      }

      const decoded = decodePairInput(raw);
      setFormHint(
        decoded.kind === 'lan'
          ? tx('Mencari komputer Hermes di Wi-Fi lokal…', 'Searching for Hermes on your local Wi-Fi…')
          : tx(`Menghubungi ${decoded.url}…`, `Connecting to ${decoded.url}…`),
      );
      const redeemed = decoded.kind === 'direct'
        ? await redeemPairCode(decoded.url, decoded.code)
        : await discoverAndRedeemLanCode(decoded.code, await wifiAddress());

      const id = await addGateway(
        {
          id: newId(),
          name: redeemed.name,
          kind: 'remote',
          baseUrl: redeemed.urls[0],
          urls: redeemed.urls,
          hostId: redeemed.hostId,
          relayUrl: redeemed.relayUrl,
          authMode: redeemed.authMode,
        },
        redeemed.token,
      );
      await connect(id);
      finishHostSelection(id);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setFormHint(null);
      setSaving(false);
    }
  };

  const submitManual = async (skipTest = false) => {
    setFormError(null);
    setTestFailed(false);
    setSaving(true);
    try {
      let config: GatewayConfig;
      if (attachJson.trim()) {
        const parsed = parseAttachJson(attachJson);
        config = {
          id: newId(),
          name: name.trim() || tx('Gateway lokal', 'Local gateway'),
          kind: 'local',
          baseUrl: parsed.baseUrl,
          authMode: 'none',
          ticket: parsed.ticket,
        };
      } else {
        const directUrl = url.trim() ? normalizeBaseUrl(url) : undefined;
        const cleanRelay = relayUrl.trim() ? normalizeRelayUrl(relayUrl) : undefined;
        const hostId = manualHostId.trim() || undefined;
        const cleanToken = token.trim();
        const baseUrl = directUrl ?? cleanRelay;
        if (!baseUrl) {
          throw new Error(tx('Isi URL gateway atau URL Relay E2EE.', 'Enter a gateway URL or an E2EE Relay URL.'));
        }
        if (cleanRelay && !cleanToken) {
          throw new Error(tx('Token pairing wajib diisi untuk Relay E2EE.', 'A pairing token is required for E2EE Relay.'));
        }
        if (authMode !== 'none' && !cleanToken) {
          throw new Error(tx('Token wajib diisi untuk mode bearer/session', 'Token is required for bearer/session auth mode'));
        }
        const missingHostId = tx('Isi Host ID untuk memakai Relay E2EE.', 'Enter the Host ID to use E2EE Relay.');
        if (!directUrl && !hostId) {
          throw new Error(missingHostId);
        }
        config = {
          id: newId(),
          name: name.trim() || baseUrl,
          kind: 'remote',
          baseUrl,
          urls: directUrl ? [directUrl] : [],
          hostId,
          ...(cleanRelay ? { relayUrl: cleanRelay } : {}),
          authMode,
        };
        if (!skipTest || cleanRelay) {
          try {
            const relayOnly = cleanRelay ? { ...config, baseUrl: cleanRelay, urls: [] } : undefined;
            const verified = relayOnly && hostId
              ? await testPairingConnection(relayOnly, cleanToken)
              : await testPairingConnection(config, cleanToken || null, undefined, true);
            const verifiedHostId = verified.syncedHostId ?? hostId;
            if (relayOnly && !hostId) {
              if (!verifiedHostId) throw new Error(missingHostId);
              await testPairingConnection({ ...relayOnly, hostId: verifiedHostId }, cleanToken);
            }
            config = mergeGatewayEndpoints(
              { ...config, hostId: verifiedHostId },
              verified.via === 'relay' ? undefined : verified.activeUrl,
              verified.syncedUrls,
              verified.syncedRelayUrl,
            );
            if (verified.syncedRelayUrl === null) config.relayUrl = undefined;
          } catch (e) {
            if (!cleanRelay) setTestFailed(true);
            throw e;
          }
        }
      }
      const savedId = await addGateway(config, attachJson.trim() ? undefined : token.trim());
      finishHostSelection(savedId);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const openGateway = async (id: string) => {
    clearError();
    setOpeningId(id);
    try {
      await connect(id);
      finishHostSelection(id);
    } catch {
      // the provider exposes the error message via `error`
    } finally {
      setOpeningId(null);
    }
  };

  const openScanner = () => {
    setModal(false);
    reset();
    router.push('/scan');
  };

  const attachIsLoopback = (() => {
    try {
      return attachJson.trim() ? isLoopbackUrl(parseAttachJson(attachJson).baseUrl) : false;
    } catch {
      return false;
    }
  })();

  const renderPairingControls = () => (
    <>
      <View style={styles.pairCard}>
        <Pressable
          onPress={openScanner}
          accessibilityRole="button"
          accessibilityLabel={tx('Pindai Kode QR', 'Scan QR Code')}
          style={({ pressed }) => [styles.qrButton, pressed && styles.pressed]}
        >
          <Ionicons name="qr-code-outline" size={18} color={theme.bg} />
          <Text style={styles.qrButtonText}>{tx('Pindai Kode QR', 'Scan QR Code')}</Text>
        </Pressable>

        <View style={styles.dividerRow}>
          <View style={styles.dividerLine} />
          <Text style={styles.dividerLabel}>{tx('atau kode pairing', 'or pairing code')}</Text>
          <View style={styles.dividerLine} />
        </View>

        <TextInput
          value={pairCode}
          onChangeText={(value) => {
            setFormError(null);
            setPairCode(value);
          }}
          placeholder="XXXX-XXXX"
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={() => { submitPairingCode().catch(() => {}); }}
          placeholderTextColor={theme.dim}
          accessibilityLabel={tx('Kode unik pairing', 'Pairing code')}
          style={[styles.input, styles.codeInput]}
        />

        <Text style={styles.hint}>
          {tx(
            '8 karakter untuk Wi-Fi lokal atau USB, 15 karakter untuk lintas jaringan, atau tempel link pairing.',
            '8 characters on local Wi-Fi or USB, 15 characters across networks, or paste a pairing link.',
          )}
        </Text>

        {formHint ? <Text style={styles.info}>{formHint}</Text> : null}
        {formError ? <Text style={styles.error} accessibilityRole="alert">{formError}</Text> : null}

        <Pressable
          onPress={() => { submitPairingCode().catch(() => {}); }}
          disabled={!pairCode.trim() || saving}
          accessibilityRole="button"
          accessibilityLabel={tx('Hubungkan dengan kode', 'Connect with code')}
          style={({ pressed }) => [
            styles.connectButton,
            (!pairCode.trim() || saving) && styles.buttonDisabled,
            pressed && styles.pressed,
          ]}
        >
          {saving ? (
            <ActivityIndicator size="small" color={theme.bg} />
          ) : (
            <Text style={styles.connectButtonText}>{tx('Hubungkan', 'Connect')}</Text>
          )}
        </Pressable>
      </View>

      <View style={styles.setupBox}>
        <Text style={styles.setupTitle}>
          {tx('Pasang plugin lalu lihat kode pairing di komputer:', 'Install the plugin and view the pairing code on your computer:')}
        </Text>
        <View style={styles.codeBlock}>
          <Text style={styles.codeText} selectable>
            {'hermes plugins install rakasyau/hermes-remote/plugins/hermes-remote --enable\nhermes remote pair'}
          </Text>
        </View>
        <Text style={styles.setupNote}>
          {tx(
            'Tanpa clone repo. Cukup pair sekali — bridge aktif otomatis setiap kali komputer dinyalakan.',
            'No repo clone needed. Pair once — the bridge starts automatically on PC boot.',
          )}
        </Text>
      </View>

      <Pressable
        onPress={() => setShowManual((v) => !v)}
        style={styles.manualToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: showManual }}
      >
        <Ionicons name={showManual ? 'chevron-down' : 'chevron-forward'} size={14} color={theme.muted} />
        <Text style={styles.manualToggleText}>
          {tx('Koneksi manual / URL gateway', 'Manual connection / gateway URL')}
        </Text>
      </Pressable>

      {showManual ? (
        <View style={styles.manualBox}>
          <Text style={styles.fieldLabel}>{tx('Nama komputer', 'Computer name')}</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={tx('Mis. PC Kerja', 'e.g. Work PC')}
            placeholderTextColor={theme.dim}
            style={styles.input}
          />

          <Text style={styles.fieldLabel}>{tx('URL gateway / bridge', 'Gateway / bridge URL')}</Text>
          <TextInput
            value={url}
            onChangeText={onUrlChange}
            placeholder="http://192.168.1.5:8765"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholderTextColor={theme.dim}
            style={styles.input}
          />

          <Text style={styles.fieldLabel}>{tx('URL Relay E2EE (opsional)', 'E2EE Relay URL (optional)')}</Text>
          <TextInput
            value={relayUrl}
            onChangeText={setRelayUrl}
            placeholder={DEFAULT_RELAY_URL || 'https://hermes-relay.example.workers.dev'}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholderTextColor={theme.dim}
            style={styles.input}
          />

          <Text style={styles.fieldLabel}>{tx('Host ID (opsional)', 'Host ID (optional)')}</Text>
          <TextInput
            value={manualHostId}
            onChangeText={setManualHostId}
            placeholder="Host ID"
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={theme.dim}
            style={styles.input}
          />
          <Text style={styles.setupNote}>
            {tx(
              'Isi Host ID, URL Relay, dan token untuk terhubung lewat Relay E2EE tanpa akses LAN. Jika Host ID kosong dan URL gateway berhasil, aplikasi mengambil Host ID dan URL Relay dari bridge jika tersedia.',
              'Enter the Host ID, Relay URL, and token to connect through E2EE Relay without LAN access. If you leave Host ID blank and the gateway URL works, the app gets the Host ID and Relay URL from the bridge when available.',
            )}
          </Text>

          <Text style={styles.fieldLabel}>{tx('Metode autentikasi', 'Auth mode')}</Text>
          <View style={styles.actions}>
            {(['bearer', 'session', 'none'] as AuthMode[]).map((mode) => (
              <Pressable
                key={mode}
                onPress={() => setAuthMode(mode)}
                style={[styles.mode, authMode === mode && styles.modeActive]}
              >
                <Text style={[styles.modeText, authMode === mode && styles.modeTextActive]}>{mode}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.fieldLabel}>{tx('Token', 'Token')}</Text>
          <TextInput
            value={token}
            onChangeText={setToken}
            placeholder={tx('Disimpan aman di perangkat', 'Stored securely on device')}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={theme.dim}
            style={styles.input}
          />

          <Text style={styles.fieldLabel}>{tx('Atau JSON attach debug lokal', 'Or local debug attach JSON')}</Text>
          <TextInput
            value={attachJson}
            onChangeText={setAttachJson}
            placeholder='{"url":"ws://127.0.0.1:.../api/ws","ticket":"..."}'
            multiline
            numberOfLines={3}
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor={theme.dim}
            style={[styles.input, styles.multiline]}
          />

          {attachIsLoopback ? (
            <Text style={styles.warn}>
              {tx(
                'Alamat 127.0.0.1 hanya bisa diakses di komputer yang sama.',
                'Loopback 127.0.0.1 is only reachable on the same computer.',
              )}
            </Text>
          ) : null}

          <View style={styles.actions}>
            <Button
              label={attachJson.trim() ? tx('Simpan', 'Save') : tx('Tes & simpan', 'Test & save')}
              onPress={() => submitManual(false)}
              loading={saving}
              compact
            />
            {testFailed && !relayUrl.trim() ? (
              <Button
                label={tx('Simpan tanpa tes', 'Save anyway')}
                tone="ghost"
                onPress={() => submitManual(true)}
                disabled={saving}
                compact
              />
            ) : null}
          </View>
        </View>
      ) : null}
    </>
  );

  const renderUpdateFooter = () => (
    <View style={styles.updateFooter}>
      {notifSupported ? (
        <View style={styles.updateFooterRow}>
          <View style={styles.notifLabelGroup}>
            <Ionicons
              name={notifEnabled && notifGranted ? 'notifications-outline' : 'notifications-off-outline'}
              size={15}
              color={notifEnabled && notifGranted ? theme.ok : theme.muted}
            />
            <Text style={styles.notifLabelText}>
              {!notifGranted
                ? tx('Notifikasi: perlu izin', 'Notifications: permission needed')
                : notifEnabled
                  ? tx('Notifikasi: aktif', 'Notifications: on')
                  : tx('Notifikasi: nonaktif', 'Notifications: off')}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              if (!notifGranted) {
                void requestNotifPermission().then((ok) => {
                  if (ok && !notifEnabled) void setNotifEnabled(true);
                });
              } else {
                void setNotifEnabled(!notifEnabled);
              }
            }}
            accessibilityRole="button"
            accessibilityLabel={tx('Pengaturan notifikasi', 'Notification settings')}
            hitSlop={6}
            style={({ pressed }) => [
              styles.updateCheckBtn,
              notifEnabled && notifGranted && styles.notifActiveBtn,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.updateCheckText, notifEnabled && notifGranted && styles.notifActiveText]}>
              {!notifGranted
                ? tx('Izinkan', 'Allow')
                : notifEnabled
                  ? tx('Matikan', 'Turn off')
                  : tx('Aktifkan', 'Turn on')}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.updateFooterRow}>
        <Text style={styles.updateVersionText}>{`Hermes Remote v${installedVersion}`}</Text>
        <Pressable
          onPress={() => {
            if (updateRelease?.hasUpdate) {
              openPrompt();
            } else {
              checkNow(true).catch(() => {});
            }
          }}
          disabled={updateChecking}
          accessibilityRole="button"
          accessibilityLabel={
            updateRelease?.hasUpdate
              ? tx(`Perbarui ke v${updateRelease.latestVersion}`, `Update to v${updateRelease.latestVersion}`)
              : tx('Cek pembaruan aplikasi', 'Check for app update')
          }
          hitSlop={6}
          style={({ pressed }) => [
            styles.updateCheckBtn,
            updateRelease?.hasUpdate && styles.updateCheckBtnActive,
            pressed && styles.pressed,
          ]}
        >
          {updateChecking ? (
            <ActivityIndicator size="small" color={theme.accent} />
          ) : (
            <Text style={[styles.updateCheckText, updateRelease?.hasUpdate && styles.updateCheckTextActive]}>
              {updateRelease?.hasUpdate
                ? tx(`Update v${updateRelease.latestVersion}`, `Update v${updateRelease.latestVersion}`)
                : tx('Cek pembaruan', 'Check update')}
            </Text>
          )}
        </Pressable>
      </View>
      {updateStatus ? <Text style={styles.updateStatusText}>{updateStatus}</Text> : null}
    </View>
  );

  // Zero-host first-run view: focused pairing workspace with clear hierarchy and keyboard lift.
  if (gateways.length === 0 && !embedded) {
    return (
      <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
        <KeyboardShiftView>
          <View style={styles.onboardingHeader}>
            <View style={styles.brandGroup}>
              <View style={styles.brandIcon}>
                <Image
                  source={require('../../assets/splash-icon.png')}
                  style={styles.brandLogoImg}
                  resizeMode="contain"
                />
              </View>
              <Text style={styles.brandName}>Hermes Remote</Text>
            </View>
            <LanguageSwitch />
          </View>

          <ScrollView
            contentContainerStyle={styles.onboardingScroll}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.onboardingInner}>
              <Text style={styles.heroTitle} accessibilityRole="header">
                {tx('Hubungkan ke komputer', 'Connect to your computer')}
              </Text>
              <Text style={styles.heroSubtitle}>
                {tx(
                  'Pindai kode QR atau masukkan kode pairing untuk mengontrol Hermes secara jarak jauh.',
                  'Scan a QR code or enter a pairing code to control Hermes remotely.',
                )}
              </Text>
              {renderPairingControls()}
              {renderUpdateFooter()}
            </View>
          </ScrollView>
        </KeyboardShiftView>
      </SafeAreaView>
    );
  }

  const onlineCount = Object.values(statuses).filter((s) => s.state === 'online').length;

  const listContent = (
    <>
      <View style={styles.listToolbar}>
        <View style={styles.listTitleGroup}>
          <Text style={styles.listHeading} accessibilityRole="header">
            {tx('Komputer', 'Computers')}
          </Text>
          <Text style={styles.listSummary}>
            {tx(`${onlineCount} dari ${gateways.length} aktif`, `${onlineCount} of ${gateways.length} online`)}
          </Text>
        </View>
        <View style={styles.toolbarActions}>
          {!embedded ? <LanguageSwitch /> : null}
          {gateways.length > 0 ? (
            <Pressable
              onPress={onRefresh}
              disabled={refreshing}
              style={styles.iconActionBtn}
              accessibilityRole="button"
              accessibilityLabel={tx('Cek ulang status host', 'Refresh host status')}
            >
              <Ionicons name="refresh-outline" size={17} color={theme.muted} />
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => {
              reset();
              setModal(true);
            }}
            style={({ pressed }) => [styles.addHostBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={tx('Tambah komputer', 'Add computer')}
          >
            <Ionicons name="add" size={16} color={theme.bg} />
            <Text style={styles.addHostText}>{tx('Tambah', 'Add')}</Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.accent} />}
      >
        {error ? (
          <Card style={styles.errorCard}>
            <Text style={styles.error}>{error}</Text>
            <Pressable onPress={clearError} accessibilityRole="button">
              <Text style={styles.dismiss}>{tx('Tutup', 'Dismiss')}</Text>
            </Pressable>
          </Card>
        ) : null}

        {gateways.length === 0 ? (
          <View style={styles.emptyBlock}>
            <Ionicons name="laptop-outline" size={28} color={theme.dim} />
            <Text style={styles.emptyTitle}>{tx('Belum ada komputer terhubung', 'No computers connected')}</Text>
            <Text style={styles.emptySub}>
              {tx('Ketuk Tambah untuk pindai QR atau memasukkan kode pairing.', 'Tap Add to scan a QR code or enter a pairing code.')}
            </Text>
          </View>
        ) : null}

        {gateways.map((gateway) => {
          const st = statuses[gateway.id];
          const connState = connectionStates[gateway.id];
          const activeVia = getActiveVia(gateway.id);
          const badge = statusBadge(st, lang, gateway.id === activeId ? connState : undefined, activeVia);
          const routeCount = (gateway.urls?.length || 0) + (gateway.relayUrl ? 1 : 0) || 1;
          const routeWord = routeCount === 1 ? tx('jalur', 'route') : tx('jalur', 'routes');
          const liveUrl = connState === 'connected' && activeVia === 'relay'
            ? (gateway.relayUrl || st?.activeUrl || gateway.baseUrl)
            : (st?.activeUrl || gateway.baseUrl);
          const statusSub = st?.state === 'online' || st?.state === 'hermes_stopped' || connState === 'connected'
            ? `${liveUrl}${typeof st?.latencyMs === 'number' ? ` · ${st.latencyMs} ms` : ''} · ${routeCount} ${routeWord}`
            : st?.state === 'offline'
              ? tx(`Tidak terjangkau · ${routeCount} ${routeWord} tersimpan`, `Unreachable · ${routeCount} saved ${routeWord}`)
              : gateway.baseUrl;
          const confirmingDelete = confirmRemoveId === gateway.id;

          return (
            <Card key={gateway.id}>
              <View style={styles.row}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.gatewayName} numberOfLines={1}>{gateway.name}</Text>
                  <Text style={styles.url} numberOfLines={1}>{statusSub}</Text>
                </View>
                <Pill text={badge.label} tone={badge.tone} />
              </View>

              <View style={styles.actions}>
                <Button
                  label={
                    st?.state === 'hermes_stopped'
                      ? tx('Bangunkan & buka', 'Wake & open')
                      : tx('Buka', 'Open')
                  }
                  onPress={() => openGateway(gateway.id)}
                  loading={openingId === gateway.id}
                  disabled={openingId !== null && openingId !== gateway.id}
                  compact
                />
                {confirmingDelete ? (
                  <>
                    <Button
                      label={tx('Ya, hapus', 'Confirm delete')}
                      tone="danger"
                      onPress={() => {
                        setConfirmRemoveId(null);
                        removeGateway(gateway.id).catch(() => {});
                      }}
                      compact
                    />
                    <Button
                      label={tx('Batal', 'Cancel')}
                      tone="ghost"
                      onPress={() => setConfirmRemoveId(null)}
                      compact
                    />
                  </>
                ) : (
                  <Pressable
                    onPress={() => setConfirmRemoveId(gateway.id)}
                    style={styles.trash}
                    accessibilityRole="button"
                    accessibilityLabel={tx(`Hapus ${gateway.name}`, `Remove ${gateway.name}`)}
                  >
                    <Ionicons name="trash-outline" size={18} color={theme.danger} />
                  </Pressable>
                )}
              </View>
            </Card>
          );
        })}
        {renderUpdateFooter()}
      </ScrollView>

      <Modal visible={modal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setModal(false)}>
        <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
          <KeyboardShiftView>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle} accessibilityRole="header">
                {tx('Tambah komputer', 'Add computer')}
              </Text>
              <Pressable
                onPress={() => {
                  setModal(false);
                  reset();
                }}
                accessibilityRole="button"
                accessibilityLabel={tx('Tutup', 'Close')}
                hitSlop={8}
              >
                <Ionicons name="close" size={22} color={theme.muted} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalContent} keyboardShouldPersistTaps="handled">
              {renderPairingControls()}
            </ScrollView>
          </KeyboardShiftView>
        </SafeAreaView>
      </Modal>
    </>
  );

  return embedded ? (
    <View style={styles.screen}>{listContent}</View>
  ) : (
    <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>{listContent}</SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  pressed: { opacity: 0.78 },
  onboardingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 8,
  },
  brandGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brandIcon: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    backgroundColor: '#0F141C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandLogoImg: {
    width: 22,
    height: 22,
  },
  brandName: { color: theme.text, fontSize: 16, fontWeight: '700' },
  onboardingScroll: {
    flexGrow: 1,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 32,
  },
  onboardingInner: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    gap: 14,
  },
  heroTitle: { color: theme.text, fontSize: 22, fontWeight: '600', letterSpacing: -0.2 },
  heroSubtitle: { color: theme.muted, fontSize: 13, lineHeight: 19, marginTop: -6 },
  pairCard: {
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: theme.radius,
    padding: 16,
    gap: 12,
  },
  qrButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: theme.accent,
    borderRadius: 10,
    minHeight: 46,
    paddingHorizontal: 16,
  },
  qrButtonText: { color: theme.bg, fontSize: 14, fontWeight: '700' },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dividerLine: { flex: 1, height: 1, backgroundColor: theme.border },
  dividerLabel: { color: theme.dim, fontSize: 12 },
  input: {
    backgroundColor: theme.panel,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    color: theme.text,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
  },
  codeInput: {
    fontFamily: theme.mono,
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 1,
  },
  connectButton: {
    backgroundColor: theme.accent,
    borderRadius: 10,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  buttonDisabled: { opacity: 0.42 },
  connectButtonText: { color: theme.bg, fontSize: 14, fontWeight: '700' },
  hint: { color: theme.dim, fontSize: 12, lineHeight: 17 },
  info: { color: theme.accent, fontSize: 12, lineHeight: 17 },
  error: { color: theme.danger, fontSize: 12, lineHeight: 17 },
  setupBox: {
    backgroundColor: theme.panel,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  setupTitle: { color: theme.muted, fontSize: 12, fontWeight: '500' },
  codeBlock: {
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  codeText: { color: theme.accent, fontSize: 13, fontFamily: theme.mono },
  setupNote: { color: theme.dim, fontSize: 11, lineHeight: 16 },
  manualToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
  },
  manualToggleText: { color: theme.muted, fontSize: 13, fontWeight: '500' },
  manualBox: {
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: theme.radius,
    backgroundColor: theme.surface,
    padding: 14,
    gap: 8,
  },
  fieldLabel: { color: theme.muted, fontSize: 12, fontWeight: '600', marginTop: 4 },
  multiline: { minHeight: 82, textAlignVertical: 'top', fontFamily: theme.mono, fontSize: 12 },
  warn: { color: theme.warn, fontSize: 12, lineHeight: 17 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' },
  mode: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.panel,
  },
  modeActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  modeText: { color: theme.muted, fontSize: 12, fontWeight: '600' },
  modeTextActive: { color: theme.accent },
  listToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
  },
  listTitleGroup: { flex: 1, minWidth: 0 },
  listHeading: { color: theme.text, fontSize: 18, fontWeight: '600' },
  listSummary: { color: theme.dim, fontSize: 12, marginTop: 2 },
  toolbarActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconActionBtn: {
    width: 44,
    height: 44,
    borderRadius: theme.radiusSmall,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addHostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: theme.accent,
    borderRadius: theme.radiusSmall,
    paddingHorizontal: 14,
    minHeight: 44,
  },
  addHostText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  gatewayName: { color: theme.text, fontSize: 15, fontWeight: '600' },
  url: { color: theme.muted, fontSize: 12, marginTop: 3 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  trash: { padding: 8 },
  errorCard: { borderColor: theme.danger },
  dismiss: { color: theme.muted, fontSize: 12, marginTop: 8, fontWeight: '600' },
  emptyBlock: { alignItems: 'center', paddingVertical: 36, gap: 6 },
  emptyTitle: { color: theme.text, fontSize: 14, fontWeight: '600' },
  emptySub: { color: theme.muted, fontSize: 12, textAlign: 'center', maxWidth: 260 },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  modalTitle: { color: theme.text, fontSize: 17, fontWeight: '600' },
  modalContent: { padding: 18, gap: 14, paddingBottom: 36 },
  updateFooter: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: theme.border,
    gap: 10,
  },
  updateFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  notifLabelGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  notifLabelText: {
    color: theme.muted,
    fontSize: 12,
    flexShrink: 1,
  },
  updateVersionText: {
    color: theme.dim,
    fontSize: 12,
    fontFamily: theme.mono,
  },
  updateCheckBtn: {
    minHeight: 38,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notifActiveBtn: {
    borderColor: '#325640',
    backgroundColor: theme.okSoft,
  },
  notifActiveText: {
    color: theme.ok,
  },
  updateCheckBtnActive: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
  },
  updateCheckText: {
    color: theme.muted,
    fontSize: 12,
    fontWeight: '600',
  },
  updateCheckTextActive: {
    color: theme.accent,
  },
  updateStatusText: {
    color: theme.muted,
    fontSize: 11,
  },
});
