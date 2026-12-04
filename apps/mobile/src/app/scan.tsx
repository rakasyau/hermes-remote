import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Network from 'expo-network';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card } from '../components/ui';
import {
  discoverAndRedeemLanCode,
  parsePairingLink,
  redeemPairCode,
  testPairingConnection,
} from '../lib/hermes/connect';
import { useGateways } from '../lib/hermes/context';
import { decodePairInput } from '../lib/hermes/pairing';
import type { AuthMode, GatewayConfig } from '../lib/hermes/types';
import { useI18n } from '../lib/i18n';
import { theme } from '../theme';

const newId = () => `gw-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export default function ScanScreen() {
  const { tx } = useI18n();
  const { addGateway, connect, selectGateway } = useGateways();
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const handledRef = useRef(false);

  const defaultHint = tx(
    'Arahkan kamera ke Kode QR di terminal atau browser komputer Hermes.',
    'Point your camera at the QR Code in your Hermes terminal or browser.',
  );

  const resetScanner = () => {
    handledRef.current = false;
    setError(null);
    setBusy(false);
    setStatusText('');
  };

  const processScannedData = async (raw: string) => {
    const parsedLink = parsePairingLink(raw);
    if (parsedLink) {
      const authMode: AuthMode = parsedLink.auth || (parsedLink.token ? 'bearer' : 'none');
      const probeConfig: GatewayConfig = {
        id: 'probe',
        name: parsedLink.name || parsedLink.url,
        kind: 'remote',
        baseUrl: parsedLink.url,
        urls: parsedLink.urls,
        hostId: parsedLink.hostId,
        relayUrl: parsedLink.relayUrl,
        authMode,
      };
      setStatusText(tx(`Menguji koneksi ke ${parsedLink.name || parsedLink.url}…`, `Testing connection to ${parsedLink.name || parsedLink.url}…`));
      const { activeUrl, syncedUrls } = await testPairingConnection(probeConfig, parsedLink.token || null);

      const mergedUrls = syncedUrls?.length ? syncedUrls : parsedLink.urls;
      const id = await addGateway(
        {
          id: newId(),
          name: parsedLink.name || activeUrl,
          kind: 'remote',
          baseUrl: activeUrl,
          urls: mergedUrls,
          hostId: parsedLink.hostId,
          relayUrl: parsedLink.relayUrl,
          authMode,
        },
        parsedLink.token,
      );
      await connect(id);
      selectGateway(id);
      router.replace('/workspace');
      return;
    }

    const decoded = decodePairInput(raw);
    setStatusText(tx('Menukar kode pairing…', 'Redeeming pairing code…'));
    const redeemed = decoded.kind === 'direct'
      ? await redeemPairCode(decoded.url, decoded.code)
      : await discoverAndRedeemLanCode(decoded.code, await Network.getIpAddressAsync().catch(() => null));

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
    selectGateway(id);
    router.replace('/workspace');
  };

  const handleBarcodeScanned = async ({ data }: { data: string }) => {
    if (handledRef.current || !data) return;
    handledRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await processScannedData(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  if (Platform.OS === 'web') {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
        <View style={styles.centered}>
          <Card>
            <Text style={styles.title}>{tx('Pindai QR tersedia di aplikasi HP', 'QR scanning is available on mobile')}</Text>
            <Text style={styles.body}>
              {tx(
                'Di pratinjau web, masukkan kode pairing atau tempel link pairing di halaman komputer.',
                'In web preview, enter the pairing code or paste the pairing link directly.',
              )}
            </Text>
            <View style={{ marginTop: 14 }}>
              <Button label={tx('Kembali', 'Back')} onPress={() => router.back()} />
            </View>
          </Card>
        </View>
      </SafeAreaView>
    );
  }

  if (!permission) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
        <View style={styles.centered}>
          <ActivityIndicator color={theme.accent} size="large" />
        </View>
      </SafeAreaView>
    );
  }

  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
        <View style={styles.centered}>
          <Card>
            <Text style={styles.title}>{tx('Izin kamera diperlukan', 'Camera permission required')}</Text>
            <Text style={styles.body}>
              {tx(
                'Hermes Remote membutuhkan izin kamera hanya untuk memindai QR code pairing dari komputer Anda.',
                'Hermes Remote needs camera access solely to scan the pairing QR code from your computer.',
              )}
            </Text>
            <View style={{ marginTop: 14, gap: 8 }}>
              <Button label={tx('Izinkan Kamera', 'Allow Camera')} onPress={requestPermission} />
              <Button label={tx('Batal', 'Cancel')} tone="ghost" onPress={() => router.back()} />
            </View>
          </Card>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
      <View style={styles.cameraWrap}>
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={busy || error ? undefined : handleBarcodeScanned}
        />

        <View style={styles.reticleWrap} pointerEvents="none">
          <View style={styles.reticle} />
        </View>

        <View style={styles.footer}>
          <Card style={styles.statusCard}>
            {busy ? <ActivityIndicator color={theme.accent} style={{ marginBottom: 8 }} /> : null}
            <Text style={styles.statusText}>{statusText || defaultHint}</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <View style={styles.actions}>
              {error ? <Button label={tx('Pindai ulang', 'Scan again')} onPress={resetScanner} compact /> : null}
              <Button label={tx('Batal', 'Cancel')} tone="ghost" onPress={() => router.back()} compact />
            </View>
          </Card>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  centered: { flex: 1, justifyContent: 'center', padding: 20 },
  cameraWrap: { flex: 1, position: 'relative' },
  reticleWrap: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', paddingBottom: 110 },
  reticle: {
    width: 230,
    height: 230,
    borderRadius: 22,
    borderWidth: 3,
    borderColor: theme.accent,
    backgroundColor: 'transparent',
  },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 20 },
  statusCard: { backgroundColor: 'rgba(21, 24, 33, 0.94)', marginBottom: 0 },
  title: { color: theme.text, fontSize: 18, fontWeight: '700', marginBottom: 8 },
  body: { color: theme.muted, fontSize: 13, lineHeight: 19 },
  statusText: { color: theme.text, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  error: { color: theme.danger, fontSize: 12, marginTop: 8, textAlign: 'center' },
  actions: { flexDirection: 'row', justifyContent: 'center', gap: 10, marginTop: 12 },
});
