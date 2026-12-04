const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withDangerousMod, withMainApplication } = require('expo/config-plugins');

const PERMISSION = 'android.permission.POST_NOTIFICATIONS';
const ICON = `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M2,5H9V11H15V5H22L20,8H18V19H15V14H9V19H6V8H4Z"/>
</vector>
`;

module.exports = function withNotifications(config) {
  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const permissions = manifest['uses-permission'] ?? (manifest['uses-permission'] = []);
    if (!permissions.some((permission) => permission.$?.['android:name'] === PERMISSION)) {
      permissions.push({ $: { 'android:name': PERMISSION } });
    }
    return mod;
  });

  config = withMainApplication(config, (mod) => {
    const contents = mod.modResults.contents;
    if (!contents.includes('add(HermesNotificationPackage())')) {
      mod.modResults.contents = contents.replace(
        /^([ \t]*)(\/\/ add\(MyReactNativePackage\(\)\)|add\(ApkInstallerPackage\(\)\))\r?$/m,
        '$&\n$1add(HermesNotificationPackage())',
      );
    }
    return mod;
  });

  return withDangerousMod(config, ['android', async (mod) => {
    const main = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main');
    const drawable = path.join(main, 'res', 'drawable');
    const pkg = path.join(main, 'java', 'dev', 'hermes', 'remote');
    fs.mkdirSync(drawable, { recursive: true });
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(drawable, 'ic_stat_hermes.xml'), ICON, 'utf8');
    for (const file of ['HermesNotificationModule.kt', 'HermesNotificationPackage.kt']) {
      fs.copyFileSync(path.join(__dirname, 'notifications', file), path.join(pkg, file));
    }
    return mod;
  }]);
};
