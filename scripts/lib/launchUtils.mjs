import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIN_NODE_MAJOR = 20;

export function expandHomeDir(rawPath, homeDir = os.homedir(), platform = process.platform) {
  const trimmed = String(rawPath ?? '').trim();
  if (trimmed === '~') {
    return homeDir;
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const p = platform === 'win32' ? path.win32 : path.posix;
    return p.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export function getDefaultDataDir(
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
) {
  if (platform === 'darwin') {
    return path.posix.join(homeDir, 'Library', 'Application Support', 'SonorReel');
  }
  if (platform === 'win32') {
    const localAppData = env?.LOCALAPPDATA?.trim() || path.win32.join(homeDir, 'AppData', 'Local');
    return path.win32.join(localAppData, 'SonorReel');
  }
  const xdgDataHome = env?.XDG_DATA_HOME?.trim();
  if (xdgDataHome) {
    return path.posix.join(expandHomeDir(xdgDataHome, homeDir, platform), 'sonorreel');
  }
  return path.posix.join(homeDir, '.local', 'share', 'sonorreel');
}

export function isDirectExecution(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  const resolveCanonical = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return resolveCanonical(argv1) === resolveCanonical(fileURLToPath(metaUrl));
}

export function checkNodeVersion(versionString = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const cleaned = String(versionString ?? '').replace(/^v/i, '');
  const major = Number.parseInt(cleaned.split('.')[0] ?? '', 10);
  return {
    ok: Number.isInteger(major) && major >= minMajor,
    major: Number.isInteger(major) ? major : 0,
    version: cleaned || 'unknown',
  };
}

export function parseEnvFile(content) {
  const result = {};
  if (typeof content !== 'string' || content.length === 0) return result;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = withoutExport.slice(eqIdx + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\(["\\nr])/g, (_, ch) => {
        if (ch === 'n') return '\n';
        if (ch === 'r') return '\r';
        return ch;
      });
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    } else {
      const hashIdx = value.indexOf(' #');
      if (hashIdx >= 0) value = value.slice(0, hashIdx).trim();
    }
    result[key] = value;
  }
  return result;
}

export function loadEnvDefaults(appRoot) {
  const envPath = path.join(appRoot, '.env');
  if (!fs.existsSync(envPath)) return {};
  try {
    return parseEnvFile(fs.readFileSync(envPath, 'utf8'));
  } catch {
    return {};
  }
}

export function parsePort(raw, fallback = 3001) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`Invalid port "${text}". Expected an integer between 1 and 65535.`);
  }
  const port = Number.parseInt(text, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${text}". Expected an integer between 1 and 65535.`);
  }
  return port;
}

function readOptionValue(argv, index, flag) {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return next;
}

export function parsePositiveNumber(raw, flagName) {
  const text = String(raw ?? '').trim();
  if (!text) {
    throw new Error(`Missing value for ${flagName}.`);
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid value "${text}" for ${flagName}. Expected a positive number.`);
  }
  return value;
}

export function parseLaunchArgs(argv) {
  const parsed = {
    port: null,
    dataDir: null,
    openBrowser: true,
    appMode: true,
    autoStopSec: null,
    detach: false,
    logFile: null,
    forceBuild: false,
    skipBuild: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (arg === '--no-open') {
      parsed.openBrowser = false;
    } else if (arg === '--app') {
      parsed.appMode = true;
    } else if (arg === '--browser' || arg === '--tab') {
      parsed.appMode = false;
    } else if (arg === '--auto-stop') {
      parsed.autoStopSec = 8;
    } else if (arg.startsWith('--auto-stop=')) {
      parsed.autoStopSec = parsePositiveNumber(arg.slice('--auto-stop='.length), '--auto-stop');
    } else if (arg === '--auto-stop-seconds') {
      parsed.autoStopSec = parsePositiveNumber(readOptionValue(argv, i, arg), arg);
      i += 1;
    } else if (arg.startsWith('--auto-stop-seconds=')) {
      parsed.autoStopSec = parsePositiveNumber(
        arg.slice('--auto-stop-seconds='.length),
        '--auto-stop-seconds',
      );
    } else if (arg === '--no-auto-stop') {
      parsed.autoStopSec = null;
    } else if (arg === '--detach') {
      parsed.detach = true;
    } else if (arg === '--log-file') {
      parsed.logFile = readOptionValue(argv, i, arg);
      i += 1;
    } else if (arg.startsWith('--log-file=')) {
      const val = arg.slice('--log-file='.length).trim();
      if (!val) throw new Error('Missing value for --log-file.');
      parsed.logFile = val;
    } else if (arg === '--build' || arg === '--rebuild') {
      parsed.forceBuild = true;
    } else if (arg === '--skip-build') {
      parsed.skipBuild = true;
    } else if (arg === '--port' || arg === '-p') {
      parsed.port = parsePort(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg.startsWith('--port=')) {
      parsed.port = parsePort(arg.slice('--port='.length));
    } else if (arg === '--data-dir') {
      parsed.dataDir = readOptionValue(argv, i, arg);
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (!val) throw new Error('Missing value for --data-dir.');
      parsed.dataDir = val;
    } else {
      throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
    }
  }

  return parsed;
}

export function parseDeployArgs(argv, repoRoot) {
  const parsed = {
    destDir: path.join(repoRoot, 'deploy'),
    skipBuild: false,
    skipInstall: false,
    copyEnv: false,
    launch: false,
    installApp: false,
    desktop: false,
    port: null,
    dataDir: null,
    openBrowser: true,
    appMode: true,
    autoStopSec: null,
    detach: false,
    help: false,
  };

  let sawDir = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (arg === '--dir' || arg === '-d') {
      parsed.destDir = path.resolve(readOptionValue(argv, i, arg));
      sawDir = true;
      i += 1;
    } else if (arg.startsWith('--dir=')) {
      const val = arg.slice('--dir='.length).trim();
      if (!val) throw new Error('Missing value for --dir.');
      parsed.destDir = path.resolve(val);
      sawDir = true;
    } else if (arg === '--skip-build') {
      parsed.skipBuild = true;
    } else if (arg === '--skip-install') {
      parsed.skipInstall = true;
    } else if (arg === '--copy-env') {
      parsed.copyEnv = true;
    } else if (arg === '--launch') {
      parsed.launch = true;
    } else if (arg === '--install-app') {
      parsed.installApp = true;
    } else if (arg === '--desktop') {
      parsed.desktop = true;
    } else if (arg === '--no-open') {
      parsed.openBrowser = false;
    } else if (arg === '--app') {
      parsed.appMode = true;
    } else if (arg === '--browser' || arg === '--tab') {
      parsed.appMode = false;
    } else if (arg === '--auto-stop') {
      parsed.autoStopSec = 8;
    } else if (arg.startsWith('--auto-stop=')) {
      parsed.autoStopSec = parsePositiveNumber(arg.slice('--auto-stop='.length), '--auto-stop');
    } else if (arg === '--auto-stop-seconds') {
      parsed.autoStopSec = parsePositiveNumber(readOptionValue(argv, i, arg), arg);
      i += 1;
    } else if (arg.startsWith('--auto-stop-seconds=')) {
      parsed.autoStopSec = parsePositiveNumber(
        arg.slice('--auto-stop-seconds='.length),
        '--auto-stop-seconds',
      );
    } else if (arg === '--no-auto-stop') {
      parsed.autoStopSec = null;
    } else if (arg === '--detach') {
      parsed.detach = true;
    } else if (arg === '--port' || arg === '-p') {
      parsed.port = parsePort(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg.startsWith('--port=')) {
      parsed.port = parsePort(arg.slice('--port='.length));
    } else if (arg === '--data-dir') {
      parsed.dataDir = readOptionValue(argv, i, arg);
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (!val) throw new Error('Missing value for --data-dir.');
      parsed.dataDir = val;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
    } else if (!sawDir) {
      parsed.destDir = path.resolve(arg);
      sawDir = true;
    } else {
      throw new Error(`Unexpected positional argument "${arg}". Run with --help for usage.`);
    }
  }

  return parsed;
}

export function parseInstallAppArgs(argv) {
  const parsed = {
    uninstall: false,
    destPath: null,
    desktop: false,
    port: null,
    dataDir: null,
    appMode: true,
    autoStopSec: 8,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (arg === '--uninstall') {
      parsed.uninstall = true;
    } else if (arg === '--desktop') {
      parsed.desktop = true;
    } else if (arg === '--app') {
      parsed.appMode = true;
    } else if (arg === '--browser' || arg === '--tab') {
      parsed.appMode = false;
    } else if (arg === '--auto-stop') {
      parsed.autoStopSec = 8;
    } else if (arg.startsWith('--auto-stop=')) {
      parsed.autoStopSec = parsePositiveNumber(arg.slice('--auto-stop='.length), '--auto-stop');
    } else if (arg === '--auto-stop-seconds') {
      parsed.autoStopSec = parsePositiveNumber(readOptionValue(argv, i, arg), arg);
      i += 1;
    } else if (arg.startsWith('--auto-stop-seconds=')) {
      parsed.autoStopSec = parsePositiveNumber(
        arg.slice('--auto-stop-seconds='.length),
        '--auto-stop-seconds',
      );
    } else if (arg === '--no-auto-stop') {
      parsed.autoStopSec = null;
    } else if (arg === '--dest' || arg === '-d') {
      parsed.destPath = path.resolve(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg.startsWith('--dest=')) {
      const val = arg.slice('--dest='.length).trim();
      if (!val) throw new Error('Missing value for --dest.');
      parsed.destPath = path.resolve(val);
    } else if (arg === '--port' || arg === '-p') {
      parsed.port = parsePort(readOptionValue(argv, i, arg));
      i += 1;
    } else if (arg.startsWith('--port=')) {
      parsed.port = parsePort(arg.slice('--port='.length));
    } else if (arg === '--data-dir') {
      parsed.dataDir = readOptionValue(argv, i, arg);
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (!val) throw new Error('Missing value for --data-dir.');
      parsed.dataDir = val;
    } else {
      throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
    }
  }

  return parsed;
}

export function isSourceRepo(rootDir) {
  return (
    fs.existsSync(path.join(rootDir, 'server', 'src', 'index.ts')) &&
    fs.existsSync(path.join(rootDir, 'client', 'src', 'main.tsx'))
  );
}

export function getRequiredBuildOutputs(rootDir) {
  return [
    path.join(rootDir, 'shared', 'dist', 'index.js'),
    path.join(rootDir, 'server', 'dist', 'index.js'),
    path.join(rootDir, 'client', 'dist', 'index.html'),
  ];
}

function getLatestMtimeInTree(targetPath) {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let latest = 0;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist') {
      continue;
    }
    const childMtime = getLatestMtimeInTree(path.join(targetPath, entry.name));
    if (childMtime > latest) latest = childMtime;
  }
  return latest;
}

export function isBuildStale(rootDir) {
  const outputs = getRequiredBuildOutputs(rootDir);
  let oldestOutputMtime = Number.POSITIVE_INFINITY;

  for (const outputPath of outputs) {
    if (!fs.existsSync(outputPath)) {
      return {
        needsBuild: true,
        reason: `Missing build output: ${path.relative(rootDir, outputPath)}`,
      };
    }
    const mtime = fs.statSync(outputPath).mtimeMs;
    if (mtime < oldestOutputMtime) oldestOutputMtime = mtime;
  }

  const sources = [
    path.join(rootDir, 'shared', 'src'),
    path.join(rootDir, 'server', 'src'),
    path.join(rootDir, 'client', 'src'),
    path.join(rootDir, 'client', 'index.html'),
    path.join(rootDir, 'client', 'vite.config.ts'),
    path.join(rootDir, 'shared', 'package.json'),
    path.join(rootDir, 'server', 'package.json'),
    path.join(rootDir, 'client', 'package.json'),
  ];

  let latestSourceMtime = 0;
  for (const sourcePath of sources) {
    const mtime = getLatestMtimeInTree(sourcePath);
    if (mtime > latestSourceMtime) latestSourceMtime = mtime;
  }

  if (latestSourceMtime > oldestOutputMtime) {
    return {
      needsBuild: true,
      reason: 'Source files are newer than build output',
    };
  }

  return { needsBuild: false, reason: 'Build output is up to date' };
}

export function validateDeployTarget(repoRoot, destDir) {
  const resolvedRepo = path.resolve(repoRoot);
  const resolvedDest = path.resolve(destDir);
  if (resolvedDest === resolvedRepo) {
    throw new Error(`Refusing to deploy into the repository root (${resolvedRepo}). Choose a different directory.`);
  }
  const rel = path.relative(resolvedDest, resolvedRepo);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(
      `Refusing to deploy into an ancestor of the repository root (${resolvedDest}). Choose a different directory.`,
    );
  }
  return resolvedDest;
}

export function resolveNpmCommand(platform = process.platform) {
  if (platform === 'win32') {
    return { command: 'npm.cmd', shell: true };
  }
  return { command: 'npm', shell: false };
}

export function getBrowserOpenCommand(
  url,
  platform = process.platform,
  env = process.env,
  procVersion = '',
) {
  if (platform === 'darwin') {
    return { command: 'open', args: [url] };
  }
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/c', 'start', '', url] };
  }
  if (platform === 'linux' && (Boolean(env?.WSL_DISTRO_NAME) || /microsoft/i.test(procVersion))) {
    return { command: 'cmd.exe', args: ['/c', 'start', '', url] };
  }
  return { command: 'xdg-open', args: [url] };
}

function defaultWhich(binaryName) {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const res = spawnSync(cmd, [binaryName], { encoding: 'utf8' });
    if (res.status === 0 && res.stdout) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const candidate = line.trim();
        if (candidate && fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {
    // ignore lookup failure
  }
  return null;
}

export function findChromiumBrowser(
  platform = process.platform,
  env = process.env,
  existsFn = fs.existsSync,
  whichFn = defaultWhich,
  procVersion = '',
) {
  const override = env?.SONORREEL_BROWSER?.trim();
  if (override && existsFn(override)) {
    return override;
  }

  if (platform === 'darwin') {
    const roots = ['/Applications', path.join(env?.HOME || '', 'Applications')].filter(Boolean);
    const bundles = [
      ['Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'],
      ['Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'],
      ['Brave Browser.app', 'Contents', 'MacOS', 'Brave Browser'],
      ['Chromium.app', 'Contents', 'MacOS', 'Chromium'],
      ['Vivaldi.app', 'Contents', 'MacOS', 'Vivaldi'],
    ];
    for (const root of roots) {
      for (const parts of bundles) {
        const candidate = path.join(root, ...parts);
        if (existsFn(candidate)) return candidate;
      }
    }
    return null;
  }

  if (platform === 'win32') {
    const roots = [env?.PROGRAMFILES, env?.['PROGRAMFILES(X86)'], env?.LOCALAPPDATA].filter(Boolean);
    const rels = [
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
      ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'],
      ['Chromium', 'Application', 'chrome.exe'],
      ['Vivaldi', 'Application', 'vivaldi.exe'],
    ];
    for (const root of roots) {
      for (const parts of rels) {
        const candidate = path.win32.join(root, ...parts);
        if (existsFn(candidate)) return candidate;
      }
    }
    return null;
  }

  if (platform === 'linux' && !(Boolean(env?.WSL_DISTRO_NAME) || /microsoft/i.test(procVersion))) {
    for (const bin of [
      'google-chrome',
      'google-chrome-stable',
      'chromium',
      'chromium-browser',
      'microsoft-edge',
      'microsoft-edge-stable',
      'brave-browser',
      'vivaldi',
      'vivaldi-stable',
    ]) {
      const found = whichFn(bin);
      if (found) return found;
    }
  }

  return null;
}

export function getAppModeBrowserCommand(
  url,
  platform = process.platform,
  env = process.env,
  procVersion = '',
  existsFn = fs.existsSync,
  whichFn = defaultWhich,
) {
  const bin = findChromiumBrowser(platform, env, existsFn, whichFn, procVersion);
  if (bin) {
    return {
      command: bin,
      args: [`--app=${url}`, '--window-size=1440,920'],
      mode: 'app',
    };
  }
  return {
    ...getBrowserOpenCommand(url, platform, env, procVersion),
    mode: 'browser',
  };
}

export function isSonorReelHealth(payload) {
  return Boolean(
    payload &&
      typeof payload === 'object' &&
      payload.ok === true &&
      (payload.app === 'sonorreel' || typeof payload.ffmpegVersion === 'string'),
  );
}

export function detectFfmpeg(platform = process.platform) {
  if (platform !== 'win32') {
    for (const candidate of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']) {
      if (fs.existsSync(candidate)) {
        return { found: true, path: candidate };
      }
    }
  }
  try {
    const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    if (res.status === 0) {
      return { found: true, path: 'ffmpeg' };
    }
  } catch {
    // ignore lookup failure
  }
  return { found: false, path: null };
}
