const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withMainApplication,
  withDangerousMod,
} = require('expo/config-plugins');

const PERMISSION_NAME = 'android.permission.REQUEST_INSTALL_PACKAGES';
const PROVIDER_AUTHORITY = '${applicationId}.apkprovider';
const PROVIDER_XML = `<?xml version="1.0" encoding="utf-8"?>
<paths>
  <cache-path name="apk_updates" path="apk-updates/" />
</paths>
`;
const RELEASE_SIGNING_BLOCK = `        release {
            def winLocalApp = System.getenv("LOCALAPPDATA")
            def homeHermesKey = new File(System.getProperty("user.home"), ".hermes/hermes-remote-signing.keystore")
            def winHermesKey = winLocalApp ? new File(winLocalApp, "hermes/hermes-remote-signing.keystore") : null
            def envKey = System.getenv("HERMES_RELEASE_STORE_FILE") ? file(System.getenv("HERMES_RELEASE_STORE_FILE")) : null
            def resolvedKey = (envKey && envKey.exists()) ? envKey
                : (winHermesKey && winHermesKey.exists()) ? winHermesKey
                : homeHermesKey.exists() ? homeHermesKey
                : file('debug.keystore')
            storeFile resolvedKey
            storePassword System.getenv("HERMES_RELEASE_STORE_PASSWORD") ?: 'android'
            keyAlias System.getenv("HERMES_RELEASE_KEY_ALIAS") ?: 'androiddebugkey'
            keyPassword System.getenv("HERMES_RELEASE_KEY_PASSWORD") ?: 'android'
        }`;

/**
 * Ensures in-app GitHub Release APK downloads can be served through Android FileProvider
 * and installed even if `expo prebuild --clean` regenerates `apps/mobile/android`.
 */
module.exports = function withApkInstaller(config) {
  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    manifest['uses-permission'] = manifest['uses-permission'] || [];
    const hasPerm = manifest['uses-permission'].some(
      (entry) => entry.$ && entry.$['android:name'] === PERMISSION_NAME,
    );
    if (!hasPerm) {
      manifest['uses-permission'].push({ $: { 'android:name': PERMISSION_NAME } });
    }

    const app = manifest.application && manifest.application[0];
    if (app) {
      app.provider = app.provider || [];
      const hasProvider = app.provider.some(
        (p) => p.$ && p.$['android:authorities'] === PROVIDER_AUTHORITY,
      );
      if (!hasProvider) {
        app.provider.push({
          $: {
            'android:name': 'androidx.core.content.FileProvider',
            'android:authorities': PROVIDER_AUTHORITY,
            'android:exported': 'false',
            'android:grantUriPermissions': 'true',
          },
          'meta-data': [
            {
              $: {
                'android:name': 'android.support.FILE_PROVIDER_PATHS',
                'android:resource': '@xml/apk_provider_paths',
              },
            },
          ],
        });
      }
    }
    return mod;
  });

  config = withMainApplication(config, (mod) => {
    const contents = mod.modResults.contents;
    if (!contents.includes('ApkInstallerPackage()')) {
      mod.modResults.contents = contents.replace(
        /(\/\/ add\(MyReactNativePackage\(\)\)\s*\r?\n)/,
        '$1          add(ApkInstallerPackage())\n',
      );
    }
    return mod;
  });

  config = withAppBuildGradle(config, (mod) => {
    let contents = mod.modResults.contents;
    if (!contents.includes('HERMES_RELEASE_STORE_FILE')) {
      contents = contents.replace(
        /(signingConfigs\s*\{\s*\r?\n\s*debug\s*\{[\s\S]*?\r?\n\s*\})/,
        `$1\n${RELEASE_SIGNING_BLOCK}`,
      );
      contents = contents.replace(
        /(release\s*\{(?:\s*\/\/[^\r\n]*\r?\n)*\s*)signingConfig\s+signingConfigs\.debug/,
        '$1signingConfig signingConfigs.release',
      );
      mod.modResults.contents = contents;
    }
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const root = mod.modRequest.platformProjectRoot;
      const resXmlDir = path.join(root, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(resXmlDir, { recursive: true });
      fs.writeFileSync(path.join(resXmlDir, 'apk_provider_paths.xml'), PROVIDER_XML, 'utf8');

      const pkgDir = path.join(root, 'app', 'src', 'main', 'java', 'dev', 'hermes', 'remote');
      fs.mkdirSync(pkgDir, { recursive: true });
      const tplDir = path.join(__dirname, 'apk-installer');
      for (const file of ['ApkInstallerModule.kt', 'ApkInstallerPackage.kt']) {
        fs.copyFileSync(path.join(tplDir, file), path.join(pkgDir, file));
      }
      return mod;
    },
  ]);

  return config;
};
