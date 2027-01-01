#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expandHomeDir,
  getDefaultDataDir,
  isDirectExecution,
  parseInstallAppArgs,
} from './lib/launchUtils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_APP_ROOT = path.resolve(__dirname, '..');

function printUsage() {
  console.log(`Usage: node scripts/install-app.mjs [options]

Install or remove a local desktop shortcut / app bundle that launches SonorReel
in a chromeless browser --app window with no terminal window.

Options:
      --uninstall              Remove the installed shortcut / app bundle
  -d, --dest <path>            Override destination path (.app, .desktop, or .lnk)
      --desktop                Also place a shortcut on the Desktop (Linux/Windows)
  -p, --port <port>            Local port passed to the launcher
      --data-dir <path>        Override SONORREEL_DATA_DIR for launched sessions
      --app                    Use chromeless browser --app mode (default)
      --browser, --tab         Open as a normal tab in the default browser
      --auto-stop-seconds <s>  Stop backend this many seconds after window close (default: 8)
      --no-auto-stop           Keep backend running after closing the window
  -h, --help                   Show this help message
`);
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function shQuote(text) {
  return `'${String(text ?? '').replace(/'/g, "'\\''")}'`;
}

function desktopExecQuote(arg) {
  const str = String(arg ?? '');
  if (!/[\s"'\\`$]/.test(str)) return str;
  const escaped = str.replace(/(["\\`$])/g, '\\$1');
  return `"${escaped}"`;
}

function vbsQuote(text) {
  return `"${String(text ?? '').replace(/"/g, '""')}"`;
}

function psSingleQuote(text) {
  return `'${String(text ?? '').replace(/'/g, "''")}'`;
}

function readAppVersion(appRoot) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    // ignore read error
  }
  return '0.1.0';
}

function resolveIconAsset(appRoot, filename) {
  const candidates = [
    path.join(appRoot, 'client', 'dist', filename),
    path.join(appRoot, 'client', 'public', filename),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function buildLaunchArgs({ port, dataDir, appMode, autoStopSec }) {
  const args = [appMode ? '--app' : '--browser', '--detach'];
  if (autoStopSec !== null) {
    args.push('--auto-stop-seconds', String(autoStopSec));
  } else {
    args.push('--no-auto-stop');
  }
  if (port !== null) {
    args.push('--port', String(port));
  }
  if (dataDir) {
    args.push('--data-dir', path.resolve(expandHomeDir(dataDir)));
  }
  return args;
}

export function buildMacInfoPlist({ version = '0.1.0' } = {}) {
  const safeVersion = escapeXml(version);
  // noinspection HttpUrlsUsage
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>SonorReel</string>
  <key>CFBundleDisplayName</key>
  <string>SonorReel</string>
  <key>CFBundleIdentifier</key>
  <string>com.sonorreel.studio.launcher</string>
  <key>CFBundleVersion</key>
  <string>${safeVersion}</string>
  <key>CFBundleShortVersionString</key>
  <string>${safeVersion}</string>
  <key>CFBundleExecutable</key>
  <string>SonorReel</string>
  <key>CFBundleIconFile</key>
  <string>SonorReel</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
}

export function buildMacLauncherScript({ appRoot, nodeBin, launchArgs, logFile }) {
  const argsStr = launchArgs.map(shQuote).join(' ');
  const safeAppRoot = shQuote(appRoot);
  const safeNodeBin = shQuote(nodeBin);
  const safeLogFile = shQuote(logFile);
  return `#!/usr/bin/env bash
set -u

APP_ROOT=${safeAppRoot}
FALLBACK_NODE=${safeNodeBin}
LOG_FILE=${safeLogFile}

for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.volta/bin" "$HOME/.fnm/current/bin"; do
  if [ -d "$dir" ] && [[ ":$PATH:" != *":$dir:"* ]]; then
    PATH="$dir:$PATH"
  fi
done
export PATH

if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1090
  source "$HOME/.nvm/nvm.sh"
fi

if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif [ -x "$FALLBACK_NODE" ]; then
  NODE_BIN="$FALLBACK_NODE"
else
  osascript -e 'display alert "SonorReel Could Not Start" message "Node.js (v20+) was not found. Install Node.js from https://nodejs.org/ and try again." as critical' >/dev/null 2>&1 || true
  exit 1
fi

mkdir -p "$(dirname "$LOG_FILE")"
"$NODE_BIN" "$APP_ROOT/scripts/launch.mjs" ${argsStr} --log-file "$LOG_FILE" >>"$LOG_FILE" 2>&1
EXIT_CODE=$?

if [ "$EXIT_CODE" -ne 0 ]; then
  osascript -e "display alert \\"SonorReel Could Not Start\\" message \\"Failed to launch SonorReel (exit $EXIT_CODE). See log: $LOG_FILE\\" as critical" >/dev/null 2>&1 || true
fi

exit "$EXIT_CODE"
`;
}

export function buildLinuxDesktopEntry({ appRoot, nodeBin, launchArgs, iconName = 'sonorreel' }) {
  const launchScript = path.join(appRoot, 'scripts', 'launch.mjs');
  const execParts = [nodeBin, launchScript, ...launchArgs].map(desktopExecQuote).join(' ');
  return `[Desktop Entry]
Type=Application
Name=SonorReel
Comment=AI Music Video Studio
Exec=${execParts}
Icon=${iconName}
Terminal=false
Categories=AudioVideo;Video;
StartupNotify=false
`;
}

export function buildWindowsVbsScript({ appRoot, nodeBin, launchArgs }) {
  const launchScript = path.join(appRoot, 'scripts', 'launch.mjs');
  const cmdParts = [nodeBin, launchScript, ...launchArgs]
    .map((part) => `"${String(part).replace(/"/g, '""')}"`)
    .join(' ');
  return [
    'Set shell = CreateObject("WScript.Shell")',
    `shell.CurrentDirectory = ${vbsQuote(appRoot)}`,
    `shell.Run ${vbsQuote(cmdParts)}, 0, False`,
    '',
  ].join('\r\n');
}

export function buildWindowsShortcutPsScript({
  shortcutPath,
  targetPath,
  workingDir,
  iconPath,
  description = 'SonorReel — AI Music Video Studio',
}) {
  const lines = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$sc = $ws.CreateShortcut(${psSingleQuote(shortcutPath)})`,
    `$sc.TargetPath = ${psSingleQuote(targetPath)}`,
    `$sc.WorkingDirectory = ${psSingleQuote(workingDir)}`,
    `$sc.Description = ${psSingleQuote(description)}`,
  ];
  if (iconPath) {
    lines.push(`$sc.IconLocation = ${psSingleQuote(`${iconPath},0`)}`);
  }
  lines.push('$sc.Save()');
  return lines.join('; ');
}

function generateMacIcns(png512Path, outIcnsPath) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorreel-icon-'));
  const iconsetDir = path.join(tmpBase, 'SonorReel.iconset');
  fs.mkdirSync(iconsetDir, { recursive: true });
  try {
    const sizes = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024],
    ];
    for (const [filename, size] of sizes) {
      const outPath = path.join(iconsetDir, filename);
      const res = spawnSync('sips', ['-z', String(size), String(size), png512Path, '--out', outPath], {
        stdio: 'ignore',
      });
      if (res.status !== 0) {
        return false;
      }
    }
    fs.mkdirSync(path.dirname(outIcnsPath), { recursive: true });
    const icnsRes = spawnSync('iconutil', ['-c', 'icns', iconsetDir, '-o', outIcnsPath], {
      stdio: 'ignore',
    });
    return icnsRes.status === 0 && fs.existsSync(outIcnsPath);
  } catch {
    return false;
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

export async function installApp(argv = process.argv.slice(2), options = {}) {
  const parsed = parseInstallAppArgs(argv);
  if (parsed.help) {
    printUsage();
    return 0;
  }
  if (parsed.uninstall) {
    return uninstallApp(argv, options);
  }

  const appRoot = path.resolve(options.appRoot ?? DEFAULT_APP_ROOT);
  const platform = options.platform ?? process.platform;
  const nodeBin = options.nodeBin ?? process.execPath;
  const destPath = options.destPath ?? parsed.destPath;
  const desktop = options.desktop ?? parsed.desktop;
  const port = options.port ?? parsed.port;
  const dataDir = options.dataDir ?? parsed.dataDir;
  const appMode = options.appMode ?? parsed.appMode;
  const autoStopSec = options.autoStopSec !== undefined ? options.autoStopSec : parsed.autoStopSec;
  const launchArgs = buildLaunchArgs({ port, dataDir, appMode, autoStopSec });
  const version = readAppVersion(appRoot);

  const effectiveDataDir = dataDir ? path.resolve(expandHomeDir(dataDir)) : getDefaultDataDir(platform);

  if (platform === 'darwin') {
    const bundlePath = destPath ?? path.join(os.homedir(), 'Applications', 'SonorReel.app');
    const macOsDir = path.join(bundlePath, 'Contents', 'MacOS');
    const resourcesDir = path.join(bundlePath, 'Contents', 'Resources');
    const logFile = path.join(effectiveDataDir, 'server.log');

    fs.rmSync(bundlePath, { recursive: true, force: true });
    fs.mkdirSync(macOsDir, { recursive: true });
    fs.mkdirSync(resourcesDir, { recursive: true });

    const plistPath = path.join(bundlePath, 'Contents', 'Info.plist');
    const execPath = path.join(macOsDir, 'SonorReel');
    fs.writeFileSync(plistPath, buildMacInfoPlist({ version }), 'utf8');
    fs.writeFileSync(
      execPath,
      buildMacLauncherScript({ appRoot, nodeBin, launchArgs, logFile }),
      'utf8',
    );
    fs.chmodSync(execPath, 0o755);

    const png512 = resolveIconAsset(appRoot, 'icon-512.png');
    const icnsPath = path.join(resourcesDir, 'SonorReel.icns');
    const hasIcns = png512 ? generateMacIcns(png512, icnsPath) : false;

    console.log(`Installed SonorReel app launcher at: ${bundlePath}`);
    console.log(`  App icon:  ${hasIcns ? icnsPath : 'default (icon generation skipped)'}`);
    console.log(`  Data dir:  ${effectiveDataDir}`);
    console.log(`  Auto-stop: ${autoStopSec !== null ? `${autoStopSec}s after window closes` : 'disabled'}`);
    console.log(`  Logs:      ${logFile}`);
    return 0;
  }

  if (platform === 'linux') {
    const applicationsDir = path.join(os.homedir(), '.local', 'share', 'applications');
    const entryPath = destPath ?? path.join(applicationsDir, 'sonorreel.desktop');
    const svgIcon = resolveIconAsset(appRoot, 'icon.svg');
    const png512 = resolveIconAsset(appRoot, 'icon-512.png');

    let iconName = 'sonorreel';
    const scalableDir = path.join(os.homedir(), '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps');
    const pngDir = path.join(os.homedir(), '.local', 'share', 'icons', 'hicolor', '512x512', 'apps');
    if (svgIcon) {
      fs.mkdirSync(scalableDir, { recursive: true });
      fs.copyFileSync(svgIcon, path.join(scalableDir, 'sonorreel.svg'));
    }
    if (png512) {
      fs.mkdirSync(pngDir, { recursive: true });
      fs.copyFileSync(png512, path.join(pngDir, 'sonorreel.png'));
    }
    if (!svgIcon && !png512) {
      iconName = 'applications-multimedia';
    }

    fs.mkdirSync(path.dirname(entryPath), { recursive: true });
    fs.writeFileSync(entryPath, buildLinuxDesktopEntry({ appRoot, nodeBin, launchArgs, iconName }), 'utf8');
    fs.chmodSync(entryPath, 0o755);

    if (desktop) {
      const desktopEntry = path.join(os.homedir(), 'Desktop', 'sonorreel.desktop');
      fs.mkdirSync(path.dirname(desktopEntry), { recursive: true });
      fs.copyFileSync(entryPath, desktopEntry);
      fs.chmodSync(desktopEntry, 0o755);
      console.log(`Created Desktop shortcut at: ${desktopEntry}`);
    }

    try {
      spawnSync('update-desktop-database', [applicationsDir], { stdio: 'ignore' });
    } catch {
      // optional utility
    }

    console.log(`Installed SonorReel desktop entry at: ${entryPath}`);
    console.log(`  Auto-stop: ${autoStopSec !== null ? `${autoStopSec}s after window closes` : 'disabled'}`);
    return 0;
  }

  if (platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
    const startMenuPath = path.join(
      appData,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      'SonorReel.lnk',
    );
    const shortcutPath = destPath ?? startMenuPath;
    const vbsPath = path.join(appRoot, 'scripts', 'launch-app.vbs');
    const iconPath = resolveIconAsset(appRoot, 'icon.ico');

    fs.mkdirSync(path.dirname(vbsPath), { recursive: true });
    fs.writeFileSync(vbsPath, buildWindowsVbsScript({ appRoot, nodeBin, launchArgs }), 'utf8');
    fs.mkdirSync(path.dirname(shortcutPath), { recursive: true });

    const createShortcut = (targetShortcut) => {
      const psScript = buildWindowsShortcutPsScript({
        shortcutPath: targetShortcut,
        targetPath: vbsPath,
        workingDir: appRoot,
        iconPath,
      });
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { stdio: 'inherit' },
      );
      if (res.status !== 0) {
        throw new Error(`Failed to create Windows shortcut at ${targetShortcut}`);
      }
    };

    createShortcut(shortcutPath);
    if (desktop) {
      const desktopShortcut = path.join(os.homedir(), 'Desktop', 'SonorReel.lnk');
      fs.mkdirSync(path.dirname(desktopShortcut), { recursive: true });
      createShortcut(desktopShortcut);
      console.log(`Created Desktop shortcut at: ${desktopShortcut}`);
    }

    console.log(`Installed SonorReel shortcut at: ${shortcutPath}`);
    console.log(`  Auto-stop: ${autoStopSec !== null ? `${autoStopSec}s after window closes` : 'disabled'}`);
    return 0;
  }

  throw new Error(`Unsupported platform for desktop shortcut installation: ${platform}`);
}

export async function uninstallApp(argv = process.argv.slice(2), options = {}) {
  const parsed = parseInstallAppArgs(argv);
  const appRoot = path.resolve(options.appRoot ?? DEFAULT_APP_ROOT);
  const platform = options.platform ?? process.platform;
  const destPath = options.destPath ?? parsed.destPath;

  const removePath = (target) => {
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      console.log(`Removed: ${target}`);
      return true;
    }
    return false;
  };

  if (platform === 'darwin') {
    const bundlePath = destPath ?? path.join(os.homedir(), 'Applications', 'SonorReel.app');
    if (!removePath(bundlePath)) {
      console.log(`No app bundle found at: ${bundlePath}`);
    }
    return 0;
  }

  if (platform === 'linux') {
    const entryPath =
      destPath ?? path.join(os.homedir(), '.local', 'share', 'applications', 'sonorreel.desktop');
    removePath(entryPath);
    removePath(path.join(os.homedir(), 'Desktop', 'sonorreel.desktop'));
    removePath(
      path.join(os.homedir(), '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps', 'sonorreel.svg'),
    );
    removePath(
      path.join(os.homedir(), '.local', 'share', 'icons', 'hicolor', '512x512', 'apps', 'sonorreel.png'),
    );
    return 0;
  }

  if (platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
    const shortcutPath =
      destPath ??
      path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'SonorReel.lnk');
    removePath(shortcutPath);
    removePath(path.join(os.homedir(), 'Desktop', 'SonorReel.lnk'));
    removePath(path.join(appRoot, 'scripts', 'launch-app.vbs'));
    return 0;
  }

  throw new Error(`Unsupported platform for desktop shortcut removal: ${platform}`);
}

const isDirectRun = isDirectExecution(import.meta.url);

if (isDirectRun) {
  installApp()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
