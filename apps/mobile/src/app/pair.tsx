import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card } from '../components/ui';
import { mergeGatewayEndpoints, testPairingConnection, uniqueUrls } from '../lib/hermes/connect';
import { useGateways } from '../lib/hermes/context';
import { normalizeRelayUrl } from '../lib/hermes/relayClient';
import type { AuthMode, GatewayConfig } from '../lib/hermes/types';
import { useI18n } from '../lib/i18n';
import { theme } from '../theme';

/** Deep link target: `hermesremote://pair?urls=...&url=...&token=...&name=...&hostId=...`. */
export default function PairScreen() {
  const { tx } = useI18n();
  const params = useLocalSearchParams<{
    urls?: string;
    url?: string;
    relay?: string;
    token?: string;
    name?: string;
    hostId?: string;
    auth?: string;
  }>();
  const { addGateway, connect, selectGateway } = useGateways();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(() => {
    try {
      const multi = String(params.urls || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const urls = uniqueUrls([...multi, params.url ? String(params.url) : undefined]);
      const relayUrl = params.relay ? normalizeRelayUrl(String(params.relay)) : undefined;
      if (urls.length === 0 && !relayUrl) throw new Error(tx('URL pairing tidak ditemukan', 'Pairing URL not found'));
      const token = String(params.token || '').trim();
      const auth: AuthMode = params.auth === 'session' || params.auth === 'none' ? params.auth : token ? 'bearer' : 'none';
      const hostId = String(params.hostId || '').trim() || undefined;
      if (urls.length === 0 && (!hostId || !token)) {
        throw new Error(tx('Relay E2EE memerlukan Host ID dan token pairing.', 'E2EE Relay requires a Host ID and pairing token.'));
      }
      const primaryUrl = urls[0] || relayUrl!;
      return { url: primaryUrl, urls, relayUrl, token, auth, hostId, name: String(params.name || '') || primaryUrl };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [params.urls, params.url, params.relay, params.token, params.name, params.hostId, params.auth, tx]);

  const pair = async () => {
    if ('error' in parsed) return;
    setBusy(true);
    setError(null);
    try {
      const config: GatewayConfig = {
        id: `gw-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name: parsed.name,
        kind: 'remote',
        baseUrl: parsed.url,
        urls: parsed.urls,
        hostId: parsed.hostId,
        ...(parsed.relayUrl ? { relayUrl: parsed.relayUrl } : {}),
        authMode: parsed.auth,
      };
      const verified = await testPairingConnection(config, parsed.token || null);
      const paired = mergeGatewayEndpoints(
        { ...config, hostId: verified.syncedHostId ?? config.hostId },
        verified.via === 'relay' ? undefined : verified.activeUrl,
        verified.syncedUrls,
        verified.syncedRelayUrl,
      );
      if (verified.syncedRelayUrl === null) paired.relayUrl = undefined;
      const id = await addGateway(paired, parsed.token);
      await connect(id);
      selectGateway(id);
      router.replace('/workspace');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>{tx('Pairing komputer', 'Pair computer')}</Text>
        {'error' in parsed ? (
          <Text style={styles.error}>{parsed.error}</Text>
        ) : (
          <Card>
            <Text style={styles.label}>{tx('Nama', 'Name')}</Text>
            <Text style={styles.value}>{parsed.name}</Text>
            <Text style={styles.label}>{tx(`Jalur (${parsed.urls.length + (parsed.relayUrl ? 1 : 0)})`, `Routes (${parsed.urls.length + (parsed.relayUrl ? 1 : 0)})`)}</Text>
            {parsed.urls.map((u) => (
              <Text key={u} style={styles.value}>{u}</Text>
            ))}
            {parsed.relayUrl ? (
              <Text style={styles.value}>{`Relay E2EE: ${parsed.relayUrl}`}</Text>
            ) : null}
            <Text style={styles.label}>{tx('Autentikasi', 'Auth')}</Text>
            <Text style={styles.value}>
              {parsed.auth}{parsed.token ? tx(' (token tersedia)', ' (token present)') : ''}
            </Text>
          </Card>
        )}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button
          label={tx('Hubungkan & simpan permanen', 'Connect & save permanently')}
          onPress={pair}
          loading={busy}
          disabled={'error' in parsed}
        />
        <Button label={tx('Batal', 'Cancel')} tone="ghost" onPress={() => router.replace('/')} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  content: { padding: 18, gap: 10 },
  title: { color: theme.text, fontSize: 22, fontWeight: '700', marginBottom: 6 },
  label: { color: theme.muted, fontSize: 12, fontWeight: '600', marginTop: 8 },
  value: { color: theme.text, fontSize: 14, marginTop: 2 },
  error: { color: theme.danger, fontSize: 13 },
});
