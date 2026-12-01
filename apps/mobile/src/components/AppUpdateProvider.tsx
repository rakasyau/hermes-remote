import { Ionicons } from '@expo/vector-icons';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Image,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  canInstallPackages,
  checkLatestAppRelease,
  downloadUpdateApk,
  formatBytes,
  getCurrentAppVersion,
  hasNativeApkInstaller,
  triggerInstallApk,
  type ApkDownloadProgress,
  type AppReleaseCheckResult,
} from '../lib/appUpdate';
import { useI18n } from '../lib/i18n';
import { theme } from '../theme';

export type AppUpdateContextValue = {
  installedVersion: string;
  checking: boolean;
  downloading: boolean;
  progress: ApkDownloadProgress | null;
  release: AppReleaseCheckResult | null;
  statusMessage: string | null;
  error: string | null;
  checkNow: (manual?: boolean) => Promise<void>;
  openPrompt: () => void;
  startUpdate: () => Promise<void>;
};

const AppUpdateContext = createContext<AppUpdateContextValue | null>(null);

export function AppUpdateProvider({ children }: { children: React.ReactNode }) {
  const { tx, lang } = useI18n();
  const [installedVersion, setInstalledVersion] = useState('0.2.0');
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<ApkDownloadProgress | null>(null);
  const [release, setRelease] = useState<AppReleaseCheckResult | null>(null);
  const [dismissedTag, setDismissedTag] = useState<string | null>(null);
  const [awaitingPermission, setAwaitingPermission] = useState(false);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const checkingRef = useRef(false);
  const downloadingRef = useRef(false);
  const awaitingPermissionRef = useRef(false);
  const downloadedPathRef = useRef<string | null>(null);
  const langRef = useRef(lang);

  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  useEffect(() => {
    let alive = true;
    getCurrentAppVersion()
      .then((ver) => {
        if (alive && ver) setInstalledVersion(ver);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const checkNow = useCallback(async (manual = false) => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    if (manual) {
      setError(null);
      setStatusMessage(null);
    }
    const en = langRef.current === 'en';
    try {
      const currentVer = await getCurrentAppVersion();
      setInstalledVersion(currentVer);
      const result = await checkLatestAppRelease(currentVer);
      setRelease(result);
      if (!result) {
        if (manual) {
          setStatusMessage(en ? 'No GitHub release published yet.' : 'Belum ada rilis resmi di GitHub.');
        }
        return;
      }
      if (result.hasUpdate) {
        if (manual) {
          setDismissedTag(null);
          setStatusMessage(en ? `New version v${result.latestVersion} available` : `Versi baru v${result.latestVersion} tersedia`);
        }
      } else if (manual) {
        setStatusMessage(en ? `Up to date (v${result.currentVersion})` : `Sudah versi terbaru (v${result.currentVersion})`);
      }
    } catch (e) {
      if (manual) {
        const msg = e instanceof Error ? e.message : String(e);
        setStatusMessage(en ? `Update check failed: ${msg}` : `Gagal mengecek pembaruan: ${msg}`);
      }
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      checkNow(false).catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [checkNow]);

  const launchInstall = useCallback(async (apkPath: string) => {
    const en = langRef.current === 'en';
    const outcome = await triggerInstallApk(apkPath);
    if (outcome === 'needs_permission') {
      awaitingPermissionRef.current = true;
      setAwaitingPermission(true);
      setStatusMessage(
        en
          ? 'Enable "Install unknown apps", then return to finish installing.'
          : 'Aktifkan izin "Pasang aplikasi tak dikenal", lalu kembali ke aplikasi.',
      );
      return;
    }
    awaitingPermissionRef.current = false;
    setAwaitingPermission(false);
    setStatusMessage(en ? 'Installer opened.' : 'Pemasang sistem dibuka.');
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (!awaitingPermissionRef.current || !downloadedPathRef.current) return;
      const pendingPath = downloadedPathRef.current;
      canInstallPackages()
        .then((allowed) => {
          if (!allowed) return;
          return launchInstall(pendingPath);
        })
        .catch((e) => {
          setError(e instanceof Error ? e.message : String(e));
        });
    });
    return () => sub.remove();
  }, [launchInstall]);

  const openPrompt = useCallback(() => {
    setDismissedTag(null);
    setError(null);
  }, []);

  const startUpdate = useCallback(async () => {
    if (!release || downloadingRef.current) return;
    const en = langRef.current === 'en';
    setError(null);

    if (!hasNativeApkInstaller() || !release.apkAsset) {
      await Linking.openURL(release.releaseUrl).catch(() => {});
      return;
    }

    if (downloadedPathRef.current) {
      try {
        await launchInstall(downloadedPathRef.current);
        return;
      } catch {
        downloadedPathRef.current = null;
        setDownloadedPath(null);
      }
    }

    downloadingRef.current = true;
    setDownloading(true);
    setAwaitingPermission(false);
    awaitingPermissionRef.current = false;
    setProgress({
      receivedBytes: 0,
      totalBytes: release.apkAsset.size || 0,
      percent: 0,
    });

    try {
      const apkPath = await downloadUpdateApk(
        release.apkAsset.url,
        release.apkAsset.name,
        (nextProgress) => {
          setProgress(nextProgress);
        },
      );
      downloadedPathRef.current = apkPath;
      setDownloadedPath(apkPath);
      await launchInstall(apkPath);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(en ? `Update failed: ${msg}` : `Gagal memperbarui: ${msg}`);
    } finally {
      downloadingRef.current = false;
      setDownloading(false);
    }
  }, [release, launchInstall]);

  const promptVisible = Boolean(
    release &&
      release.hasUpdate &&
      dismissedTag !== release.tagName,
  );

  const value = useMemo<AppUpdateContextValue>(
    () => ({
      installedVersion,
      checking,
      downloading,
      progress,
      release,
      statusMessage,
      error,
      checkNow,
      openPrompt,
      startUpdate,
    }),
    [installedVersion, checking, downloading, progress, release, statusMessage, error, checkNow, openPrompt, startUpdate],
  );

  const pct = progress && progress.percent >= 0 ? Math.min(100, Math.max(0, progress.percent)) : null;
  const totalBytes = progress?.totalBytes || release?.apkAsset?.size || 0;

  return (
    <AppUpdateContext.Provider value={value}>
      {children}
      <Modal
        visible={promptVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!downloading && release) setDismissedTag(release.tagName);
        }}
      >
        <View style={styles.backdrop}>
          <View style={styles.card} accessibilityViewIsModal>
            <View style={styles.headerRow}>
              <View style={styles.iconWrap}>
                <Image
                  source={require('../../assets/splash-icon.png')}
                  style={styles.iconImg}
                  resizeMode="contain"
                />
              </View>
              <View style={styles.titleWrap}>
                <Text style={styles.eyebrow}>{tx('Pembaruan Aplikasi Tersedia', 'App Update Available')}</Text>
                <Text style={styles.title}>
                  {release ? `Hermes Remote v${release.latestVersion}` : 'Hermes Remote'}
                </Text>
              </View>
              {!downloading ? (
                <Pressable
                  onPress={() => {
                    if (release) setDismissedTag(release.tagName);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={tx('Tutup pemberitahuan update', 'Dismiss update notice')}
                  hitSlop={8}
                  style={styles.closeBtn}
                >
                  <Ionicons name="close" size={18} color={theme.muted} />
                </Pressable>
              ) : null}
            </View>

            <View style={styles.versionRow}>
              <View style={styles.versionPill}>
                <Text style={styles.versionText}>{`v${installedVersion} → v${release?.latestVersion ?? ''}`}</Text>
              </View>
              {release?.apkAsset ? (
                <Text style={styles.sizeText}>
                  {`${release.apkAsset.name}${release.apkAsset.size > 0 ? ` · ${formatBytes(release.apkAsset.size)}` : ''}`}
                </Text>
              ) : null}
            </View>

            <Text style={styles.notes} numberOfLines={5}>
              {release?.notes || tx(
                'Rilis terbaru membawa peningkatan fitur, stabilitas, dan perbaikan antarmuka.',
                'The latest release includes new features, stability improvements, and UI polish.',
              )}
            </Text>

            {downloading ? (
              <View style={styles.progressBox}>
                <View style={styles.progressHeader}>
                  <ActivityIndicator size="small" color={theme.accent} />
                  <Text style={styles.progressText}>
                    {pct !== null
                      ? tx(
                          `Mengunduh ${pct}% (${formatBytes(progress?.receivedBytes || 0)}${totalBytes > 0 ? ` / ${formatBytes(totalBytes)}` : ''})`,
                          `Downloading ${pct}% (${formatBytes(progress?.receivedBytes || 0)}${totalBytes > 0 ? ` / ${formatBytes(totalBytes)}` : ''})`,
                        )
                      : tx('Mengunduh pembaruan…', 'Downloading update…')}
                  </Text>
                </View>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${pct ?? 18}%` }]} />
                </View>
              </View>
            ) : null}

            {awaitingPermission ? (
              <Text style={styles.hint}>
                {tx(
                  'Aktifkan izin pemasangan aplikasi tak dikenal pada Setelan Android, lalu kembali atau tekan Pasang.',
                  'Allow unknown app installs in Android Settings, then return or tap Install.',
                )}
              </Text>
            ) : null}

            {error ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            <View style={styles.actions}>
              {!downloading && release ? (
                <Pressable
                  onPress={() => setDismissedTag(release.tagName)}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.laterBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.laterText}>{tx('Nanti', 'Later')}</Text>
                </Pressable>
              ) : null}

              <Pressable
                onPress={() => {
                  startUpdate().catch(() => {});
                }}
                disabled={downloading}
                accessibilityRole="button"
                accessibilityLabel={tx('Update sekarang', 'Update now')}
                testID="app-update-now-button"
                style={({ pressed }) => [
                  styles.updateBtn,
                  downloading && styles.btnDisabled,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name={downloadedPath ? 'download-outline' : 'arrow-down-circle-outline'} size={17} color={theme.bg} />
                <Text style={styles.updateText}>
                  {downloading
                    ? tx('Mengunduh…', 'Downloading…')
                    : downloadedPath
                      ? tx('Pasang sekarang', 'Install now')
                      : tx('Update sekarang', 'Update now')}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </AppUpdateContext.Provider>
  );
}

export function useAppUpdate(): AppUpdateContextValue {
  const ctx = useContext(AppUpdateContext);
  if (!ctx) {
    throw new Error('useAppUpdate must be used inside AppUpdateProvider');
  }
  return ctx;
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 9, 14, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    backgroundColor: theme.panel,
    padding: 18,
    gap: 12,
    elevation: 10,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconWrap: {
    width: 38,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    backgroundColor: '#0F141C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconImg: { width: 28, height: 28 },
  titleWrap: { flex: 1, minWidth: 0 },
  eyebrow: { color: theme.accent, fontSize: 11, fontWeight: '700', letterSpacing: 0.3 },
  title: { color: theme.text, fontSize: 16, fontWeight: '700', marginTop: 1 },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  versionRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  versionPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.accentDim,
    backgroundColor: theme.accentSoft,
  },
  versionText: { color: theme.accent, fontSize: 11, fontWeight: '700', fontFamily: theme.mono },
  sizeText: { color: theme.dim, fontSize: 11, flexShrink: 1 },
  notes: { color: theme.muted, fontSize: 13, lineHeight: 19 },
  progressBox: { gap: 7, paddingTop: 2 },
  progressHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  progressText: { color: theme.text, fontSize: 12, fontWeight: '600' },
  progressTrack: {
    height: 7,
    borderRadius: 999,
    backgroundColor: theme.surfaceAlt,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: theme.border,
  },
  progressFill: { height: '100%', backgroundColor: theme.accent },
  hint: { color: theme.accent, fontSize: 12, lineHeight: 17 },
  errorBox: {
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.danger,
    backgroundColor: 'rgba(248, 81, 73, 0.1)',
  },
  errorText: { color: theme.danger, fontSize: 12, lineHeight: 17 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 2 },
  laterBtn: {
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  laterText: { color: theme.muted, fontSize: 13, fontWeight: '600' },
  updateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: theme.accent,
  },
  updateText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
  btnDisabled: { opacity: 0.5 },
  pressed: { opacity: 0.8 },
});
