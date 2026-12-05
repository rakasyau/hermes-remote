import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export const GITHUB_REPO = 'rakasyau/hermes-remote';
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;

// Fallback when running on web or in unit tests without native PackageManager.
const FALLBACK_APP_VERSION = '0.5.1';

export type ApkDownloadProgress = {
  receivedBytes: number;
  totalBytes: number;
  percent: number;
};

export type ReleaseAssetInfo = {
  name: string;
  url: string;
  size: number;
};

export type AppReleaseCheckResult = {
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  releaseUrl: string;
  notes: string;
  publishedAt: string;
  hasUpdate: boolean;
  apkAsset: ReleaseAssetInfo | null;
};

export type ApkInstallResult = 'launched' | 'needs_permission';

type NativeInstallerModule = {
  getInstalledVersion(): Promise<{ versionName?: string; versionCode?: number }>;
  canRequestPackageInstalls(): Promise<boolean>;
  openInstallPermissionSettings(): Promise<boolean>;
  downloadApk(url: string, fileName: string): Promise<string>;
  installApk(filePath: string): Promise<ApkInstallResult>;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
};

function installerModule(): NativeInstallerModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules?.HermesApkInstaller as NativeInstallerModule | undefined;
  return mod && typeof mod.downloadApk === 'function' ? mod : null;
}

export function normalizeVersion(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^v/i, '')
    .split('+', 1)[0]
    .trim();
}

export function parseSemver(raw: string): { major: number; minor: number; patch: number; pre: string } | null {
  const clean = normalizeVersion(raw);
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(clean);
  if (!match) return null;
  return {
    major: Number(match[1] || 0),
    minor: Number(match[2] || 0),
    patch: Number(match[3] || 0),
    pre: match[4] || '',
  };
}

/** Return true only when `candidate` is strictly newer than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) return false;
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  // A stable release (no prerelease suffix) beats a matching-number prerelease.
  if (a.pre !== b.pre) {
    if (!a.pre && b.pre) return true;
    if (a.pre && !b.pre) return false;
    return a.pre > b.pre;
  }
  return false;
}

export function isTrustedReleaseDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host === 'api.github.com' ||
      host.endsWith('.github.com') ||
      host.endsWith('.githubusercontent.com') ||
      host.endsWith('.githubassets.com')
    );
  } catch {
    return false;
  }
}

export function pickReleaseApkAsset(rawAssets: unknown): ReleaseAssetInfo | null {
  if (!Array.isArray(rawAssets)) return null;
  const apks: ReleaseAssetInfo[] = [];
  for (const entry of rawAssets) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const url = typeof rec.browser_download_url === 'string' ? rec.browser_download_url.trim() : '';
    const size = typeof rec.size === 'number' && Number.isFinite(rec.size) ? rec.size : 0;
    if (!name.toLowerCase().endsWith('.apk')) continue;
    if (!isTrustedReleaseDownloadUrl(url)) continue;
    apks.push({ name, url, size });
  }
  if (apks.length === 0) return null;
  return (
    apks.find((a) => /hermes-remote/i.test(a.name) && !/debug/i.test(a.name)) ||
    apks.find((a) => !/debug/i.test(a.name)) ||
    apks[0]
  );
}

export function parseGitHubRelease(rawPayload: unknown, currentVersion: string): AppReleaseCheckResult | null {
  if (!rawPayload || typeof rawPayload !== 'object') return null;
  const payload = rawPayload as Record<string, unknown>;
  if (payload.draft === true || payload.prerelease === true) return null;

  const tagName = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
  const releaseName = typeof payload.name === 'string' ? payload.name.trim() : '';
  const latestVersion = normalizeVersion(tagName || releaseName);
  if (!parseSemver(latestVersion)) return null;

  const cleanCurrent = normalizeVersion(currentVersion) || FALLBACK_APP_VERSION;
  const releaseUrl =
    typeof payload.html_url === 'string' && isTrustedReleaseDownloadUrl(payload.html_url)
      ? payload.html_url
      : GITHUB_RELEASES_PAGE;
  const notes = typeof payload.body === 'string' ? payload.body.trim() : '';
  const publishedAt = typeof payload.published_at === 'string' ? payload.published_at : '';
  const apkAsset = pickReleaseApkAsset(payload.assets);

  return {
    currentVersion: cleanCurrent,
    latestVersion,
    tagName: tagName || `v${latestVersion}`,
    releaseUrl,
    notes,
    publishedAt,
    hasUpdate: isNewerVersion(latestVersion, cleanCurrent),
    apkAsset,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function getCurrentAppVersion(): Promise<string> {
  const mod = installerModule();
  if (mod && typeof mod.getInstalledVersion === 'function') {
    try {
      const info = await mod.getInstalledVersion();
      const v = normalizeVersion(info?.versionName || '');
      if (parseSemver(v)) return v;
    } catch {
      // fall through to JS fallback version
    }
  }
  return FALLBACK_APP_VERSION;
}

export async function checkLatestAppRelease(
  currentVersionOverride?: string,
  timeoutMs = 10000,
): Promise<AppReleaseCheckResult | null> {
  const currentVersion = currentVersionOverride || (await getCurrentAppVersion());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: controller.signal,
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`GitHub HTTP ${res.status}`);
    }
    const json = await res.json();
    return parseGitHubRelease(json, currentVersion);
  } finally {
    clearTimeout(timer);
  }
}

export function hasNativeApkInstaller(): boolean {
  return installerModule() !== null;
}

export async function canInstallPackages(): Promise<boolean> {
  const mod = installerModule();
  if (!mod || typeof mod.canRequestPackageInstalls !== 'function') return false;
  return mod.canRequestPackageInstalls();
}

export async function downloadUpdateApk(
  url: string,
  fileName: string,
  onProgress?: (progress: ApkDownloadProgress) => void,
): Promise<string> {
  const mod = installerModule();
  if (!mod) {
    throw new Error('Pemasangan APK otomatis hanya didukung di aplikasi Android.');
  }
  if (!isTrustedReleaseDownloadUrl(url)) {
    throw new Error('Tautan unduhan harus berasal dari HTTPS github.com.');
  }

  let sub: { remove: () => void } | null = null;
  if (onProgress) {
    const emitter = new NativeEventEmitter(mod as never);
    sub = emitter.addListener('HermesApkDownloadProgress', (rawEvent: unknown) => {
      const event = (rawEvent && typeof rawEvent === 'object' ? rawEvent : {}) as Partial<ApkDownloadProgress>;
      onProgress({
        receivedBytes: Number(event.receivedBytes || 0),
        totalBytes: Number(event.totalBytes || 0),
        percent: Number(event.percent ?? -1),
      });
    });
  }
  try {
    return await mod.downloadApk(url, fileName);
  } finally {
    sub?.remove();
  }
}

export async function triggerInstallApk(filePath: string): Promise<ApkInstallResult> {
  const mod = installerModule();
  if (!mod) {
    throw new Error('Pemasangan APK otomatis hanya didukung di aplikasi Android.');
  }
  return mod.installApk(filePath);
}
