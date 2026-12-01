import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function hermesHome(): string {
  const fromEnv = process.env.HERMES_HOME?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform === 'win32') {
    const winLocal = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'hermes');
    if (fs.existsSync(winLocal)) return winLocal;
  }
  return path.join(os.homedir(), '.hermes');
}

function copyDirClean(srcDir: string, dstDir: string) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name === '.project-path' || entry.name.endsWith('.pyc')) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

const mobileDir = path.resolve(path.dirname(import.meta.filename), '..');
const repoPluginDir = path.resolve(mobileDir, '..', '..', 'plugins', 'hermes-remote');
const home = hermesHome();
const targetPluginDir = path.join(home, 'plugins', 'hermes-remote');
const targetDesktopDir = path.join(home, 'desktop-plugins', 'hermes-remote');
const uninstall = process.argv.includes('--uninstall');

if (uninstall) {
  for (const dir of [targetPluginDir, targetDesktopDir]) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      console.log(`Removed: ${dir}`);
    } else {
      console.log(`Not installed: ${dir}`);
    }
  }
  console.log('Restart Hermes Desktop if open to unload the sidebar entry.');
  process.exit(0);
}

if (!fs.existsSync(repoPluginDir)) {
  console.error(`Plugin source not found: ${repoPluginDir}`);
  process.exit(1);
}

copyDirClean(repoPluginDir, targetPluginDir);
fs.writeFileSync(path.join(targetPluginDir, '.project-path'), `${mobileDir}\n`, 'utf8');

const desktopSrc = path.join(repoPluginDir, 'desktop', 'plugin.js');
if (fs.existsSync(desktopSrc)) {
  fs.mkdirSync(targetDesktopDir, { recursive: true });
  fs.copyFileSync(desktopSrc, path.join(targetDesktopDir, 'plugin.js'));
}

console.log(`Installed plugin -> ${targetPluginDir}`);
console.log(`Installed desktop UI -> ${targetDesktopDir}`);
console.log(`Linked project path -> ${mobileDir}`);
