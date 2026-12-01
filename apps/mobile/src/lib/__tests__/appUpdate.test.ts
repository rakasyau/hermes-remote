import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBytes,
  isNewerVersion,
  isTrustedReleaseDownloadUrl,
  normalizeVersion,
  parseGitHubRelease,
  pickReleaseApkAsset,
} from '../appUpdate.ts';

test('normalizeVersion strips leading v and build metadata', () => {
  assert.equal(normalizeVersion('v0.2.0'), '0.2.0');
  assert.equal(normalizeVersion(' V1.2.3+45 '), '1.2.3');
});

test('isNewerVersion handles semver ordering and prereleases', () => {
  assert.equal(isNewerVersion('v0.2.0', '0.1.9'), true);
  assert.equal(isNewerVersion('0.2.1', '0.2.0'), true);
  assert.equal(isNewerVersion('1.0.0', '0.99.99'), true);
  assert.equal(isNewerVersion('0.2.0', '0.2.0'), false);
  assert.equal(isNewerVersion('0.1.9', '0.2.0'), false);
  assert.equal(isNewerVersion('0.2.0', '0.2.0-beta.1'), true);
  assert.equal(isNewerVersion('0.2.0-beta.1', '0.2.0'), false);
});

test('isTrustedReleaseDownloadUrl permits official HTTPS GitHub domains only', () => {
  assert.equal(isTrustedReleaseDownloadUrl('https://github.com/rakasyau/hermes-remote/releases/download/v0.2.0/Hermes-Remote-v0.2.0.apk'), true);
  assert.equal(isTrustedReleaseDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/foo.apk'), true);
  assert.equal(isTrustedReleaseDownloadUrl('http://github.com/rakasyau/hermes-remote/releases/download/v0.2.0/app.apk'), false);
  assert.equal(isTrustedReleaseDownloadUrl('https://evil.example.com/Hermes-Remote.apk'), false);
});

test('pickReleaseApkAsset prefers signed non-debug hermes-remote apk from trusted hosts', () => {
  const picked = pickReleaseApkAsset([
    {
      name: 'source-code.zip',
      browser_download_url: 'https://github.com/rakasyau/hermes-remote/archive/v0.2.0.zip',
      size: 1000,
    },
    {
      name: 'Hermes-Remote-debug.apk',
      browser_download_url: 'https://github.com/rakasyau/hermes-remote/releases/download/v0.2.0/Hermes-Remote-debug.apk',
      size: 65000000,
    },
    {
      name: 'rogue.apk',
      browser_download_url: 'https://evil.example.com/rogue.apk',
      size: 70000000,
    },
    {
      name: 'Hermes-Remote-v0.2.0.apk',
      browser_download_url: 'https://github.com/rakasyau/hermes-remote/releases/download/v0.2.0/Hermes-Remote-v0.2.0.apk',
      size: 69750000,
    },
  ]);

  assert.deepEqual(picked, {
    name: 'Hermes-Remote-v0.2.0.apk',
    url: 'https://github.com/rakasyau/hermes-remote/releases/download/v0.2.0/Hermes-Remote-v0.2.0.apk',
    size: 69750000,
  });
});

test('parseGitHubRelease detects update, ignores drafts/prereleases, and formats bytes', () => {
  const draft = parseGitHubRelease({ tag_name: 'v9.9.9', draft: true }, '0.1.9');
  assert.equal(draft, null);

  const parsed = parseGitHubRelease(
    {
      tag_name: 'v0.2.0',
      html_url: 'https://github.com/rakasyau/hermes-remote/releases/tag/v0.2.0',
      body: 'Custom logo & standalone plugin',
      published_at: '2026-12-01T05:00:00Z',
      assets: [
        {
          name: 'Hermes-Remote-v0.2.0.apk',
          browser_download_url: 'https://github.com/rakasyau/hermes-remote/releases/download/v0.2.0/Hermes-Remote-v0.2.0.apk',
          size: 69 * 1024 * 1024,
        },
      ],
    },
    '0.1.9',
  );

  assert.ok(parsed);
  assert.equal(parsed.hasUpdate, true);
  assert.equal(parsed.latestVersion, '0.2.0');
  assert.equal(parsed.apkAsset?.name, 'Hermes-Remote-v0.2.0.apk');
  assert.equal(formatBytes(69 * 1024 * 1024), '69.0 MB');
});
