import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkNodeVersion,
  expandHomeDir,
  findChromiumBrowser,
  getAppModeBrowserCommand,
  getBrowserOpenCommand,
  getDefaultDataDir,
  getRequiredBuildOutputs,
  isBuildStale,
  isDirectExecution,
  isSonorReelHealth,
  parseDeployArgs,
  parseEnvFile,
  parseInstallAppArgs,
  parseLaunchArgs,
  validateDeployTarget,
} from '../../../scripts/lib/launchUtils.mjs';
import { deployApp } from '../../../scripts/deploy.mjs';
import {
  buildLinuxDesktopEntry,
  buildMacInfoPlist,
  buildMacLauncherScript,
  buildWindowsShortcutPsScript,
  buildWindowsVbsScript,
  installApp,
  uninstallApp,
} from '../../../scripts/install-app.mjs';
import {
  expandHomeDir as serverExpandHomeDir,
  getDataDir,
  getDefaultDataDir as serverGetDefaultDataDir,
} from '../config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const tempDirs: string[] = [];
const spawnedProcs: ChildProcess[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        return reject(new Error('Could not determine ephemeral port'));
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function waitForExit(proc: ChildProcess, timeoutMs = 5_000): Promise<number | null> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve(proc.exitCode);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Process ${proc.pid} did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function waitForHealth(url: string, timeoutMs = 20_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
    } catch {
      // retry until timeout
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for health endpoint: ${url}`);
}

afterEach(async () => {
  for (const proc of spawnedProcs.splice(0)) {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGKILL');
      try {
        await waitForExit(proc, 2_000);
      } catch {
        // ignore cleanup timeout
      }
    }
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('launchUtils', () => {
  it('parses .env files with comments, export prefix, quotes, and CRLF', () => {
    const parsed = parseEnvFile(
      [
        '# Comment line',
        '',
        'PORT=4010',
        'export DEFAULT_PROVIDER="veo-vertex"',
        "GEMINI_API_KEY='abc-123'",
        'QUOTED_ESCAPES="line1\\nline2"',
        'INLINE=value # trailing comment',
        'EMPTY=',
      ].join('\r\n'),
    );

    expect(parsed).toEqual({
      PORT: '4010',
      DEFAULT_PROVIDER: 'veo-vertex',
      GEMINI_API_KEY: 'abc-123',
      QUOTED_ESCAPES: 'line1\nline2',
      INLINE: 'value',
      EMPTY: '',
    });
  });

  it('parses launch CLI arguments and rejects invalid flags/values', () => {
    expect(parseLaunchArgs([])).toEqual({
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
    });

    expect(
      parseLaunchArgs([
        '-p',
        '4123',
        '--data-dir=/tmp/data',
        '--no-open',
        '--browser',
        '--auto-stop',
        '--detach',
        '--log-file',
        '/tmp/server.log',
        '--rebuild',
      ]),
    ).toEqual({
      port: 4123,
      dataDir: '/tmp/data',
      openBrowser: false,
      appMode: false,
      autoStopSec: 8,
      detach: true,
      logFile: '/tmp/server.log',
      forceBuild: true,
      skipBuild: false,
      help: false,
    });

    expect(
      parseLaunchArgs([
        '--port=3005',
        '--tab',
        '--app',
        '--auto-stop-seconds',
        '5',
        '--skip-build',
        '--help',
      ]),
    ).toMatchObject({
      port: 3005,
      appMode: true,
      autoStopSec: 5,
      skipBuild: true,
      help: true,
    });

    expect(parseLaunchArgs(['--auto-stop=12'])).toMatchObject({ autoStopSec: 12 });
    expect(parseLaunchArgs(['--auto-stop=12', '--no-auto-stop'])).toMatchObject({
      autoStopSec: null,
    });

    expect(() => parseLaunchArgs(['--port', '70000'])).toThrow(/Invalid port/);
    expect(() => parseLaunchArgs(['--port', '3001abc'])).toThrow(/Invalid port/);
    expect(() => parseLaunchArgs(['--auto-stop=0'])).toThrow(/Invalid value/);
    expect(() => parseLaunchArgs(['--auto-stop-seconds', 'abc'])).toThrow(/Invalid value/);
    expect(() => parseLaunchArgs(['--data-dir'])).toThrow(/Missing value/);
    expect(() => parseLaunchArgs(['--unknown'])).toThrow(/Unknown option/);
  });

  it('parses deploy CLI arguments', () => {
    const repo = '/example/repo';
    expect(parseDeployArgs([], repo)).toEqual({
      destDir: path.join(repo, 'deploy'),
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
    });

    expect(
      parseDeployArgs(
        [
          '--dir',
          '/tmp/out',
          '--skip-build',
          '--skip-install',
          '--copy-env',
          '--install-app',
          '--desktop',
          '--launch',
          '--browser',
          '--auto-stop=15',
          '--detach',
          '-p',
          '3333',
          '--data-dir',
          '/tmp/shared',
          '--no-open',
        ],
        repo,
      ),
    ).toMatchObject({
      destDir: path.resolve('/tmp/out'),
      skipBuild: true,
      skipInstall: true,
      copyEnv: true,
      installApp: true,
      desktop: true,
      launch: true,
      appMode: false,
      autoStopSec: 15,
      detach: true,
      port: 3333,
      dataDir: '/tmp/shared',
      openBrowser: false,
    });

    expect(parseDeployArgs(['/tmp/pos-out'], repo).destDir).toBe(path.resolve('/tmp/pos-out'));
    expect(() => parseDeployArgs(['/tmp/a', '/tmp/b'], repo)).toThrow(/Unexpected positional/);
    expect(() => parseDeployArgs(['--nope'], repo)).toThrow(/Unknown option/);
  });

  it('parses install-app CLI arguments', () => {
    expect(parseInstallAppArgs([])).toEqual({
      uninstall: false,
      destPath: null,
      desktop: false,
      port: null,
      dataDir: null,
      appMode: true,
      autoStopSec: 8,
      help: false,
    });

    expect(
      parseInstallAppArgs([
        '--uninstall',
        '--dest',
        '/tmp/SonorReel.app',
        '--desktop',
        '--port=3456',
        '--data-dir',
        '/tmp/data',
        '--browser',
        '--no-auto-stop',
      ]),
    ).toEqual({
      uninstall: true,
      destPath: path.resolve('/tmp/SonorReel.app'),
      desktop: true,
      port: 3456,
      dataDir: '/tmp/data',
      appMode: false,
      autoStopSec: null,
      help: false,
    });
  });

  it('finds Chromium browsers and builds app-mode commands with fallback', () => {
    const url = 'http://127.0.0.1:3001';

    expect(
      findChromiumBrowser('darwin', { SONORREEL_BROWSER: '/custom/chrome' }, (p: string) => p === '/custom/chrome'),
    ).toBe('/custom/chrome');

    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    expect(
      getAppModeBrowserCommand(url, 'darwin', { HOME: '/Users/test' }, '', (p: string) => p === macChrome),
    ).toEqual({
      command: macChrome,
      args: [`--app=${url}`, '--window-size=1440,920'],
      mode: 'app',
    });

    const winEdge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    expect(
      getAppModeBrowserCommand(
        url,
        'win32',
        { 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' },
        '',
        (p: string) => p === winEdge,
      ),
    ).toEqual({
      command: winEdge,
      args: [`--app=${url}`, '--window-size=1440,920'],
      mode: 'app',
    });

    expect(
      getAppModeBrowserCommand(
        url,
        'linux',
        {},
        'Linux 6.8',
        () => false,
        (bin: string) => (bin === 'chromium' ? '/usr/bin/chromium' : null),
      ),
    ).toEqual({
      command: '/usr/bin/chromium',
      args: [`--app=${url}`, '--window-size=1440,920'],
      mode: 'app',
    });

    expect(
      getAppModeBrowserCommand(url, 'darwin', { HOME: '/Users/test' }, '', () => false),
    ).toEqual({
      command: 'open',
      args: [url],
      mode: 'browser',
    });
  });

  it('generates valid platform shortcut templates', () => {
    const plist = buildMacInfoPlist({ version: '0.1.0' });
    expect(plist).toContain('<key>LSUIElement</key>');
    expect(plist).toContain('<true/>');
    expect(plist).toContain('<string>com.sonorreel.studio.launcher</string>');

    const macScript = buildMacLauncherScript({
      appRoot: "/Users/test/My App's Dir",
      nodeBin: '/opt/homebrew/bin/node',
      launchArgs: ['--app', '--detach', '--auto-stop-seconds', '8'],
      logFile: '/Users/test/data/server.log',
    });
    expect(macScript).toContain("APP_ROOT='/Users/test/My App'\\''s Dir'");
    expect(macScript).toContain('osascript');
    expect(macScript).toContain("'--app' '--detach' '--auto-stop-seconds' '8'");

    const desktop = buildLinuxDesktopEntry({
      appRoot: '/opt/Sonor Reel',
      nodeBin: '/usr/bin/node',
      launchArgs: ['--app', '--detach'],
      iconName: 'sonorreel',
    });
    expect(desktop).toContain('Type=Application');
    expect(desktop).toContain('Terminal=false');
    expect(desktop).toContain('"/opt/Sonor Reel/scripts/launch.mjs"');

    const vbs = buildWindowsVbsScript({
      appRoot: 'C:\\Sonor Reel',
      nodeBin: 'C:\\Program Files\\nodejs\\node.exe',
      launchArgs: ['--app', '--detach'],
    });
    expect(vbs).toContain('CreateObject("WScript.Shell")');
    expect(vbs).toContain(', 0, False');

    const ps = buildWindowsShortcutPsScript({
      shortcutPath: "C:\\Users\\O'Brien\\Desktop\\SonorReel.lnk",
      targetPath: 'C:\\Sonor Reel\\scripts\\launch-app.vbs',
      workingDir: 'C:\\Sonor Reel',
      iconPath: 'C:\\Sonor Reel\\client\\dist\\icon.ico',
    });
    expect(ps).toContain("O''Brien");
    expect(ps).toContain('$sc.IconLocation =');
    expect(ps).toContain('$sc.Save()');
  });

  it('selects platform-appropriate browser open commands', () => {
    const url = 'http://127.0.0.1:3001';
    expect(getBrowserOpenCommand(url, 'darwin', {})).toEqual({
      command: 'open',
      args: [url],
    });
    expect(getBrowserOpenCommand(url, 'win32', {})).toEqual({
      command: 'cmd',
      args: ['/c', 'start', '', url],
    });
    expect(getBrowserOpenCommand(url, 'linux', {}, 'Linux version 6.8')).toEqual({
      command: 'xdg-open',
      args: [url],
    });
    expect(
      getBrowserOpenCommand(url, 'linux', { WSL_DISTRO_NAME: 'Ubuntu' }, 'Linux version 5.15'),
    ).toEqual({
      command: 'cmd.exe',
      args: ['/c', 'start', '', url],
    });
    expect(
      getBrowserOpenCommand(url, 'linux', {}, 'Linux version 5.15.0-microsoft-standard-WSL2'),
    ).toEqual({
      command: 'cmd.exe',
      args: ['/c', 'start', '', url],
    });
  });

  it('detects missing, fresh, and stale builds while ignoring __tests__', () => {
    const root = makeTempDir('sonorreel-build-check-');
    expect(isBuildStale(root).needsBuild).toBe(true);

    const srcFile = path.join(root, 'server', 'src', 'index.ts');
    const testFile = path.join(root, 'server', 'src', '__tests__', 'x.test.ts');
    writeFile(srcFile, 'export const a = 1;');
    writeFile(testFile, 'export const t = 1;');
    for (const out of getRequiredBuildOutputs(root)) {
      writeFile(out, 'built');
    }

    const tOld = new Date(Date.now() - 20_000);
    const tMid = new Date(Date.now() - 10_000);
    const tNew = new Date(Date.now() - 1_000);

    fs.utimesSync(srcFile, tOld, tOld);
    for (const out of getRequiredBuildOutputs(root)) {
      fs.utimesSync(out, tMid, tMid);
    }
    fs.utimesSync(testFile, tNew, tNew);

    expect(isBuildStale(root).needsBuild).toBe(false);

    fs.utimesSync(srcFile, tNew, tNew);
    expect(isBuildStale(root).needsBuild).toBe(true);
  });

  it('validates deploy targets and checks Node version and health payloads', () => {
    const repo = path.resolve('/tmp/sonorreel-repo');
    expect(validateDeployTarget(repo, path.join(repo, 'deploy'))).toBe(path.join(repo, 'deploy'));
    expect(validateDeployTarget(repo, path.resolve('/tmp/other'))).toBe(path.resolve('/tmp/other'));
    expect(() => validateDeployTarget(repo, repo)).toThrow(/repository root/);
    expect(() => validateDeployTarget(repo, path.resolve('/tmp'))).toThrow(/ancestor/);

    expect(checkNodeVersion('v20.11.0').ok).toBe(true);
    expect(checkNodeVersion('18.19.0').ok).toBe(false);

    expect(isSonorReelHealth({ ok: true, app: 'sonorreel' })).toBe(true);
    expect(isSonorReelHealth({ ok: true, ffmpegVersion: 'ffmpeg 7.1' })).toBe(true);
    expect(isSonorReelHealth({ ok: true, app: 'other' })).toBe(false);
    expect(isSonorReelHealth({ ok: false, app: 'sonorreel' })).toBe(false);
  });

  it('resolves direct execution across symlinks', () => {
    const dir = makeTempDir('sonorreel-symlink-');
    const realFile = path.join(dir, 'real.mjs');
    const linkFile = path.join(dir, 'link.mjs');
    const otherFile = path.join(dir, 'other.mjs');
    writeFile(realFile, 'export {};\n');
    writeFile(otherFile, 'export {};\n');
    fs.symlinkSync(realFile, linkFile);

    const realUrl = new URL(`file://${realFile}`).href;
    expect(isDirectExecution(realUrl, realFile)).toBe(true);
    expect(isDirectExecution(realUrl, linkFile)).toBe(true);
    expect(isDirectExecution(realUrl, otherFile)).toBe(false);
    expect(isDirectExecution(realUrl, undefined)).toBe(false);
  });

  it('resolves centralized default data directories consistently across scripts and server', () => {
    expect(expandHomeDir('~', '/Users/alice', 'darwin')).toBe('/Users/alice');
    expect(serverExpandHomeDir('~', '/Users/alice', 'darwin')).toBe('/Users/alice');
    expect(expandHomeDir('~/SonorReelData', '/Users/alice', 'darwin')).toBe(
      '/Users/alice/SonorReelData',
    );
    expect(serverExpandHomeDir('~/SonorReelData', '/Users/alice', 'darwin')).toBe(
      '/Users/alice/SonorReelData',
    );
    expect(expandHomeDir('/abs/path', '/Users/alice', 'darwin')).toBe('/abs/path');
    expect(expandHomeDir('relative/path', '/Users/alice', 'darwin')).toBe('relative/path');
    expect(expandHomeDir('~\\AppData\\SonorReel', 'C:\\Users\\alice', 'win32')).toBe(
      'C:\\Users\\alice\\AppData\\SonorReel',
    );
    expect(serverExpandHomeDir('~\\AppData\\SonorReel', 'C:\\Users\\alice', 'win32')).toBe(
      'C:\\Users\\alice\\AppData\\SonorReel',
    );

    expect(getDefaultDataDir('darwin', {}, '/Users/alice')).toBe(
      '/Users/alice/Library/Application Support/SonorReel',
    );
    expect(serverGetDefaultDataDir('darwin', {}, '/Users/alice')).toBe(
      '/Users/alice/Library/Application Support/SonorReel',
    );

    expect(
      getDefaultDataDir('win32', { LOCALAPPDATA: 'C:\\Users\\dave\\AppData\\Local' }, 'C:\\Users\\dave'),
    ).toBe('C:\\Users\\dave\\AppData\\Local\\SonorReel');
    expect(
      serverGetDefaultDataDir('win32', { LOCALAPPDATA: 'C:\\Users\\dave\\AppData\\Local' }, 'C:\\Users\\dave'),
    ).toBe('C:\\Users\\dave\\AppData\\Local\\SonorReel');
    expect(getDefaultDataDir('win32', {}, 'C:\\Users\\dave')).toBe(
      'C:\\Users\\dave\\AppData\\Local\\SonorReel',
    );
    expect(serverGetDefaultDataDir('win32', {}, 'C:\\Users\\dave')).toBe(
      'C:\\Users\\dave\\AppData\\Local\\SonorReel',
    );

    expect(getDefaultDataDir('linux', {}, '/home/alice')).toBe(
      '/home/alice/.local/share/sonorreel',
    );
    expect(serverGetDefaultDataDir('linux', {}, '/home/alice')).toBe(
      '/home/alice/.local/share/sonorreel',
    );
    expect(getDefaultDataDir('linux', { XDG_DATA_HOME: '/srv/xdg' }, '/home/alice')).toBe(
      '/srv/xdg/sonorreel',
    );
    expect(serverGetDefaultDataDir('linux', { XDG_DATA_HOME: '/srv/xdg' }, '/home/alice')).toBe(
      '/srv/xdg/sonorreel',
    );
    expect(getDefaultDataDir('linux', { XDG_DATA_HOME: '~/custom-share' }, '/home/alice')).toBe(
      '/home/alice/custom-share/sonorreel',
    );
    expect(serverGetDefaultDataDir('linux', { XDG_DATA_HOME: '~/custom-share' }, '/home/alice')).toBe(
      '/home/alice/custom-share/sonorreel',
    );

    const prevDataDir = process.env.SONORREEL_DATA_DIR;
    try {
      delete process.env.SONORREEL_DATA_DIR;
      expect(getDataDir()).toBe(serverGetDefaultDataDir());

      process.env.SONORREEL_DATA_DIR = '   ';
      expect(getDataDir()).toBe(serverGetDefaultDataDir());

      process.env.SONORREEL_DATA_DIR = '/tmp/sonorreel-explicit';
      expect(getDataDir()).toBe(path.resolve('/tmp/sonorreel-explicit'));

      process.env.SONORREEL_DATA_DIR = '~/sonorreel-tilde-test';
      expect(getDataDir()).toBe(path.resolve(path.join(os.homedir(), 'sonorreel-tilde-test')));
    } finally {
      if (prevDataDir === undefined) {
        delete process.env.SONORREEL_DATA_DIR;
      } else {
        process.env.SONORREEL_DATA_DIR = prevDataDir;
      }
    }
  });
});

describe('deployApp', () => {
  it('stages runtime files, preserves existing data/ and .env, and honors --copy-env', async () => {
    const fakeRepo = makeTempDir('sonorreel-fake-repo-');
    const dest = makeTempDir('sonorreel-fake-dest-');

    writeFile(path.join(fakeRepo, 'package.json'), '{"name":"sonorreel"}\n');
    writeFile(path.join(fakeRepo, 'package-lock.json'), '{"lockfileVersion":3}\n');
    writeFile(path.join(fakeRepo, '.env.example'), 'PORT=3001\n');
    writeFile(path.join(fakeRepo, '.env'), 'PORT=4999\n');
    writeFile(path.join(fakeRepo, 'LICENSE'), 'Apache-2.0\n');
    writeFile(path.join(fakeRepo, 'shared', 'package.json'), '{"name":"@sonorreel/shared"}\n');
    writeFile(path.join(fakeRepo, 'shared', 'dist', 'index.js'), 'export const x = 1;\n');
    writeFile(path.join(fakeRepo, 'server', 'package.json'), '{"name":"@sonorreel/server"}\n');
    writeFile(path.join(fakeRepo, 'server', 'dist', 'index.js'), 'console.log("hi");\n');
    writeFile(path.join(fakeRepo, 'client', 'package.json'), '{"name":"@sonorreel/client"}\n');
    writeFile(
      path.join(fakeRepo, 'client', 'dist', 'index.html'),
      '<!doctype html><html lang="en"><head><title>SonorReel</title></head><body></body></html>\n',
    );
    writeFile(path.join(fakeRepo, 'scripts', 'launch.mjs'), '#!/usr/bin/env node\n');
    writeFile(path.join(fakeRepo, 'scripts', 'install-app.mjs'), '#!/usr/bin/env node\n');
    writeFile(path.join(fakeRepo, 'scripts', 'lib', 'launchUtils.mjs'), 'export const y = 2;\n');
    writeFile(path.join(fakeRepo, 'start.sh'), '#!/usr/bin/env bash\n');
    writeFile(path.join(fakeRepo, 'start.command'), '#!/usr/bin/env bash\n');
    writeFile(path.join(fakeRepo, 'start.bat'), '@echo off\r\n');

    // First deploy with --copy-env
    await deployApp([], {
      repoRoot: fakeRepo,
      destDir: dest,
      skipBuild: true,
      skipInstall: true,
      copyEnv: true,
    });

    expect(fs.readFileSync(path.join(dest, '.env'), 'utf8')).toBe('PORT=4999\n');
    expect(fs.existsSync(path.join(dest, 'server', 'dist', 'index.js'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'client', 'dist', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'shared', 'dist', 'index.js'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'scripts', 'launch.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'scripts', 'install-app.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'scripts', 'lib', 'launchUtils.mjs'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'start.sh'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'start.command'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'start.bat'))).toBe(true);

    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(dest, 'start.sh')).mode & 0o111).toBeTruthy();
      expect(fs.statSync(path.join(dest, 'start.command')).mode & 0o111).toBeTruthy();
      expect(fs.statSync(path.join(dest, 'scripts', 'launch.mjs')).mode & 0o111).toBeTruthy();
      expect(fs.statSync(path.join(dest, 'scripts', 'install-app.mjs')).mode & 0o111).toBeTruthy();
    }

    // Mutate destination data/ and .env, update source dist/, and re-deploy
    writeFile(path.join(dest, 'data', 'settings.json'), '{"displayCurrency":"EUR"}\n');
    writeFile(path.join(dest, '.env'), 'PORT=4111\n');
    writeFile(path.join(fakeRepo, '.env'), 'PORT=5222\n');
    writeFile(path.join(fakeRepo, 'server', 'dist', 'index.js'), 'console.log("updated");\n');
    writeFile(path.join(dest, 'server', 'dist', 'stale.js'), 'old');

    await deployApp([], {
      repoRoot: fakeRepo,
      destDir: dest,
      skipBuild: true,
      skipInstall: true,
      copyEnv: true,
    });

    expect(fs.readFileSync(path.join(dest, 'data', 'settings.json'), 'utf8')).toBe(
      '{"displayCurrency":"EUR"}\n',
    );
    expect(fs.readFileSync(path.join(dest, '.env'), 'utf8')).toBe('PORT=4111\n');
    expect(fs.readFileSync(path.join(dest, 'server', 'dist', 'index.js'), 'utf8')).toBe(
      'console.log("updated");\n',
    );
    expect(fs.existsSync(path.join(dest, 'server', 'dist', 'stale.js'))).toBe(false);

    // Reject deploying into repo root or ancestor
    await expect(
      deployApp([], {
        repoRoot: fakeRepo,
        destDir: fakeRepo,
        skipBuild: true,
        skipInstall: true,
      }),
    ).rejects.toThrow(/repository root/);

    await expect(
      deployApp([], {
        repoRoot: fakeRepo,
        destDir: path.dirname(fakeRepo),
        skipBuild: true,
        skipInstall: true,
      }),
    ).rejects.toThrow(/ancestor/);
  });
});

describe('launch.mjs end-to-end', () => {
  it('starts server, serves built SPA, detects already-running instance, and exits cleanly on SIGTERM', async () => {
    const port = await getFreePort();
    const dataDir = makeTempDir('sonorreel-launch-data-');
    const launchScript = path.join(REPO_ROOT, 'scripts', 'launch.mjs');
    const hasDist = getRequiredBuildOutputs(REPO_ROOT).every((p: string) => fs.existsSync(p));

    const firstArgs = [launchScript, '--no-open', '--port', String(port), '--data-dir', dataDir];
    if (hasDist) firstArgs.push('--skip-build');

    const first = spawn(process.execPath, firstArgs, {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    spawnedProcs.push(first);

    let firstStderr = '';
    first.stderr?.on('data', (chunk: Buffer) => {
      firstStderr += chunk.toString('utf8');
    });

    const health = await waitForHealth(`http://127.0.0.1:${port}/api/health`, hasDist ? 20_000 : 60_000);
    expect(health.ok).toBe(true);
    expect(health.app).toBe('sonorreel');

    const indexRes = await fetch(`http://127.0.0.1:${port}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('content-type') ?? '').toMatch(/html/i);
    const html = await indexRes.text();
    expect(html).toContain('id="root"');
    expect(html).toContain('SonorReel');

    // Second launcher should detect the running instance and exit 0 promptly
    const second = spawn(
      process.execPath,
      [launchScript, '--no-open', '--skip-build', '--port', String(port)],
      {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    spawnedProcs.push(second);

    let secondStdout = '';
    second.stdout?.on('data', (chunk: Buffer) => {
      secondStdout += chunk.toString('utf8');
    });
    const secondCode = await waitForExit(second, 5_000);
    expect(secondCode).toBe(0);
    expect(secondStdout.toLowerCase()).toContain('already running');

    first.kill('SIGTERM');
    const firstCode = await waitForExit(first, 5_000);
    expect(firstCode, `stderr: ${firstStderr}`).toBe(0);
  }, 75_000);

  it('launches detached with --auto-stop-seconds and exits automatically after session disconnects', async () => {
    const port = await getFreePort();
    const dataDir = makeTempDir('sonorreel-detach-data-');
    const logFile = path.join(dataDir, 'server.log');
    const launchScript = path.join(REPO_ROOT, 'scripts', 'launch.mjs');
    const hasDist = getRequiredBuildOutputs(REPO_ROOT).every((p: string) => fs.existsSync(p));

    const args = [
      launchScript,
      '--no-open',
      '--detach',
      '--auto-stop-seconds',
      '1',
      '--port',
      String(port),
      '--data-dir',
      dataDir,
      '--log-file',
      logFile,
    ];
    if (hasDist) args.push('--skip-build');

    const launcher = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, SONORREEL_AUTO_STOP_STARTUP_SEC: '5' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    spawnedProcs.push(launcher);

    const exitCode = await waitForExit(launcher, hasDist ? 15_000 : 60_000);
    expect(exitCode).toBe(0);

    // Server should still be running after launcher exits
    const health = await waitForHealth(`http://127.0.0.1:${port}/api/health`, 5_000);
    expect(health.ok).toBe(true);
    expect(health.app).toBe('sonorreel');

    // Open session SSE stream, confirm connected, then close it
    const controller = new AbortController();
    const streamRes = await fetch(`http://127.0.0.1:${port}/api/session/stream`, {
      signal: controller.signal,
    });
    expect(streamRes.ok).toBe(true);
    const reader = streamRes.body?.getReader();
    expect(reader).toBeDefined();
    const chunk = await reader!.read();
    const text = new TextDecoder().decode(chunk.value);
    expect(text).toContain('event: connected');
    controller.abort();
    await reader?.cancel().catch(() => {});

    // Server should shut itself down shortly after the 1s idle timeout
    const deadline = Date.now() + 8_000;
    let stopped = false;
    while (Date.now() < deadline) {
      try {
        await fetch(`http://127.0.0.1:${port}/api/health`, {
          signal: AbortSignal.timeout(500),
        });
      } catch {
        stopped = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    expect(stopped).toBe(true);
    expect(fs.existsSync(logFile)).toBe(true);
  }, 75_000);
});

describe('installApp / uninstallApp', () => {
  it('installs and removes a platform shortcut bundle at a custom destination', async () => {
    const tmp = makeTempDir('sonorreel-install-app-');
    if (process.platform === 'darwin') {
      const appPath = path.join(tmp, 'SonorReel.app');
      await installApp(['--dest', appPath, '--port', '3210'], { appRoot: REPO_ROOT });

      const plistPath = path.join(appPath, 'Contents', 'Info.plist');
      const execPath = path.join(appPath, 'Contents', 'MacOS', 'SonorReel');
      const icnsPath = path.join(appPath, 'Contents', 'Resources', 'SonorReel.icns');

      expect(fs.existsSync(plistPath)).toBe(true);
      expect(fs.existsSync(execPath)).toBe(true);
      expect(fs.statSync(execPath).mode & 0o111).toBeTruthy();
      expect(fs.readFileSync(execPath, 'utf8')).toContain("'--app' '--detach'");
      expect(fs.readFileSync(execPath, 'utf8')).toContain(
        `LOG_FILE='${path.join(getDefaultDataDir('darwin'), 'server.log')}'`,
      );
      expect(fs.existsSync(icnsPath)).toBe(true);

      await uninstallApp(['--dest', appPath], { appRoot: REPO_ROOT });
      expect(fs.existsSync(appPath)).toBe(false);

      const customDataDir = path.join(tmp, 'custom-data');
      await installApp(['--dest', appPath, '--port', '3210', '--data-dir', customDataDir], {
        appRoot: REPO_ROOT,
      });
      expect(fs.readFileSync(execPath, 'utf8')).toContain(
        `LOG_FILE='${path.join(customDataDir, 'server.log')}'`,
      );
      await uninstallApp(['--dest', appPath], { appRoot: REPO_ROOT });
      expect(fs.existsSync(appPath)).toBe(false);
    } else if (process.platform === 'linux') {
      const entryPath = path.join(tmp, 'sonorreel.desktop');
      await installApp(['--dest', entryPath, '--port', '3210'], { appRoot: REPO_ROOT });
      expect(fs.existsSync(entryPath)).toBe(true);
      expect(fs.readFileSync(entryPath, 'utf8')).toContain('--app --detach');
      await uninstallApp(['--dest', entryPath], { appRoot: REPO_ROOT });
      expect(fs.existsSync(entryPath)).toBe(false);
    }
  });
});
