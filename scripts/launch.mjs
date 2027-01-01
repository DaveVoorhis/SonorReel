#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIN_NODE_MAJOR,
  checkNodeVersion,
  detectFfmpeg,
  expandHomeDir,
  getAppModeBrowserCommand,
  getBrowserOpenCommand,
  getDefaultDataDir,
  isBuildStale,
  isDirectExecution,
  isSonorReelHealth,
  isSourceRepo,
  loadEnvDefaults,
  parseLaunchArgs,
  parsePort,
  resolveNpmCommand,
} from './lib/launchUtils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_APP_ROOT = path.resolve(__dirname, '..');

function printUsage() {
  console.log(`Usage: node scripts/launch.mjs [options]

Launch the SonorReel backend server and open the web studio in a dedicated browser app window.

Options:
  -p, --port <port>            Local port on 127.0.0.1 (default: PORT env/.env or 3001)
      --data-dir <path>        Override SONORREEL_DATA_DIR (default: OS user-data directory)
      --app                    Open in chromeless Chromium --app mode (default)
      --browser, --tab         Open as a normal tab in the default browser
      --no-open                Do not automatically open a browser window
      --auto-stop              Stop server 8s after last browser window closes
      --auto-stop-seconds <s>  Custom auto-stop idle timeout in seconds (also --auto-stop=<s>)
      --no-auto-stop           Keep server running after the browser window closes
      --detach                 Run server detached in the background (logs to <data-dir>/server.log)
      --log-file <path>        Log file path used with --detach
      --build, --rebuild       Force rebuild before starting (source repo only)
      --skip-build             Skip automatic staleness rebuild check (source repo only)
  -h, --help                   Show this help message

Environment:
  SONORREEL_BROWSER            Optional path to a Chromium-based browser executable for --app mode
`);
}

function runNpm(args, cwd) {
  const { command, shell } = resolveNpmCommand();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'inherit',
      shell,
    });
    child.on('error', (err) => reject(new Error(`Failed to run npm ${args.join(' ')}: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm ${args.join(' ')} exited with code ${code ?? 'unknown'}`));
    });
  });
}

export async function probeHealth(port, timeoutMs = 1_200) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const payload = await res.json();
    return isSonorReelHealth(payload) ? payload : null;
  } catch {
    return null;
  }
}

export function isPortOpen(port, timeoutMs = 1_000) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function readProcVersion() {
  if (process.platform !== 'linux') return '';
  try {
    return fs.readFileSync('/proc/version', 'utf8');
  } catch {
    return '';
  }
}

function spawnDetachedCommand(command, args, onError) {
  const proc = spawn(command, args, {
    stdio: 'ignore',
    detached: true,
  });
  let failed = false;
  proc.once('error', (err) => {
    failed = true;
    onError(err);
  });
  proc.once('spawn', () => {
    if (!failed) proc.unref();
  });
  return proc;
}

function openWithDefaultBrowser(url, procVersion) {
  const opener = getBrowserOpenCommand(url, process.platform, process.env, procVersion);
  spawnDetachedCommand(opener.command, opener.args, (err) => {
    if (opener.command === 'cmd.exe') {
      spawnDetachedCommand('xdg-open', [url], () => {
        console.log(`Could not open browser automatically (${err.message}). Visit ${url}`);
      });
      return;
    }
    console.log(`Could not open browser automatically (${err.message}). Visit ${url}`);
  });
}

export function openBrowser(url, { appMode = true } = {}) {
  const procVersion = readProcVersion();
  if (!appMode) {
    openWithDefaultBrowser(url, procVersion);
    return;
  }
  const opener = getAppModeBrowserCommand(url, process.platform, process.env, procVersion);
  if (opener.mode !== 'app') {
    openWithDefaultBrowser(url, procVersion);
    return;
  }
  spawnDetachedCommand(opener.command, opener.args, () => {
    openWithDefaultBrowser(url, procVersion);
  });
}

async function waitForHealth(port, childState, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childState.exited) {
      return { ok: false, exitedEarly: true };
    }
    const payload = await probeHealth(port, 1_000);
    if (payload) {
      return { ok: true, exitedEarly: false };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return { ok: false, exitedEarly: false };
}

/** @returns {Promise<number>} */
export async function launchApp(argv = process.argv.slice(2), options = {}) {
  const args = parseLaunchArgs(argv);
  if (args.help) {
    printUsage();
    return 0;
  }

  const nodeCheck = checkNodeVersion();
  if (!nodeCheck.ok) {
    throw new Error(
      `Node.js v${MIN_NODE_MAJOR}+ is required (found v${nodeCheck.version}). Please install Node.js ${MIN_NODE_MAJOR} or newer from https://nodejs.org/`,
    );
  }

  const appRoot = path.resolve(options.appRoot ?? DEFAULT_APP_ROOT);
  const envDefaults = loadEnvDefaults(appRoot);
  const port =
    args.port !== null
      ? args.port
      : parsePort(process.env.PORT ?? envDefaults.PORT, 3001);
  const argDataDir = args.dataDir?.trim();
  const envDataDir = process.env.SONORREEL_DATA_DIR?.trim();
  const dotenvDataDir = envDefaults.SONORREEL_DATA_DIR?.trim();
  const dataDir = argDataDir
    ? path.resolve(expandHomeDir(argDataDir))
    : envDataDir
      ? path.resolve(expandHomeDir(envDataDir))
      : dotenvDataDir
        ? path.resolve(appRoot, expandHomeDir(dotenvDataDir))
        : null;
  const url = `http://127.0.0.1:${port}`;
  const sourceRepo = isSourceRepo(appRoot);

  const ffmpeg = detectFfmpeg();
  if (!ffmpeg.found) {
    console.warn(
      [
        'Warning: FFmpeg was not detected on this system. Waveform generation, Mock Studio rendering, and video export require FFmpeg.',
        '  macOS:   brew install ffmpeg',
        '  Linux:   sudo apt install ffmpeg   (or sudo dnf install ffmpeg)',
        '  Windows: winget install Gyan.FFmpeg',
      ].join('\n'),
    );
  }

  const expressEntry = path.join(appRoot, 'node_modules', 'express');
  if (!fs.existsSync(expressEntry)) {
    if (sourceRepo) {
      console.log('Installing workspace dependencies...');
      await runNpm(['install'], appRoot);
    } else if (fs.existsSync(path.join(appRoot, 'package-lock.json'))) {
      console.log('Installing production runtime dependencies...');
      await runNpm(['ci', '--omit=dev', '--no-audit', '--no-fund', '-w', 'shared', '-w', 'server'], appRoot);
    } else {
      console.log('Installing production runtime dependencies...');
      await runNpm(['install', '--omit=dev', '--no-audit', '--no-fund'], appRoot);
    }
  }

  if (sourceRepo) {
    const stale = args.forceBuild
      ? { needsBuild: true, reason: 'Rebuild requested (--build)' }
      : args.skipBuild
        ? { needsBuild: false, reason: 'Build check skipped (--skip-build)' }
        : isBuildStale(appRoot);
    if (stale.needsBuild) {
      console.log(`Building SonorReel (${stale.reason})...`);
      await runNpm(['run', 'build'], appRoot);
    }
  }

  const serverEntry = path.join(appRoot, 'server', 'dist', 'index.js');
  const clientEntry = path.join(appRoot, 'client', 'dist', 'index.html');
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Missing server build output at ${serverEntry}. Run "npm run build" or re-run deployment.`);
  }
  if (!fs.existsSync(clientEntry)) {
    throw new Error(`Missing client build output at ${clientEntry}. Run "npm run build" or re-run deployment.`);
  }

  const existing = await probeHealth(port);
  if (existing) {
    console.log(`SonorReel is already running at ${url}`);
    if (args.openBrowser) {
      openBrowser(url, { appMode: args.appMode });
    }
    return 0;
  }

  if (await isPortOpen(port)) {
    console.error(`Port ${port} is already in use by another process. Try --port ${port + 1}.`);
    return 1;
  }

  const childEnv = {
    ...process.env,
    PORT: String(port),
    ...(dataDir ? { SONORREEL_DATA_DIR: dataDir } : {}),
    ...(args.autoStopSec !== null ? { SONORREEL_AUTO_STOP_SEC: String(args.autoStopSec) } : {}),
  };

  if (args.detach) {
    const logPath = args.logFile
      ? path.resolve(expandHomeDir(args.logFile))
      : path.join(dataDir ?? getDefaultDataDir(), 'server.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const logFd = fs.openSync(logPath, 'a');

    console.log(`Starting SonorReel in the background on ${url}...`);
    const child = spawn(process.execPath, [serverEntry], {
      cwd: appRoot,
      env: childEnv,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    });
    fs.closeSync(logFd);

    const childState = { exited: false, code: null };
    child.once('error', (err) => {
      console.error(`Failed to launch SonorReel server: ${err.message}`);
      childState.exited = true;
      childState.code = 1;
    });
    child.once('exit', (code, signal) => {
      childState.exited = true;
      childState.code = code ?? (signal ? 0 : 1);
    });

    const health = await waitForHealth(port, childState);
    if (!health.ok) {
      if (!childState.exited) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore cleanup error
        }
      }
      console.error(
        `SonorReel failed to become ready at ${url}/api/health. Check server log: ${logPath}`,
      );
      return 1;
    }

    child.removeAllListeners('error');
    child.removeAllListeners('exit');
    child.unref();

    console.log(`SonorReel is ready at ${url} (log: ${logPath})`);
    if (args.openBrowser) {
      openBrowser(url, { appMode: args.appMode });
    }
    return 0;
  }

  console.log(`Starting SonorReel on ${url}...`);
  const child = spawn(process.execPath, [serverEntry], {
    cwd: appRoot,
    stdio: 'inherit',
    env: childEnv,
  });

  const childState = { exited: false, code: null };
  let forwardingSignal = false;

  const forwardSignal = (signal) => {
    if (forwardingSignal || childState.exited) return;
    forwardingSignal = true;
    try {
      child.kill(signal);
    } catch {
      // ignore if process already exited
    }
  };

  const onSigInt = () => forwardSignal('SIGINT');
  const onSigTerm = () => forwardSignal('SIGTERM');
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);

  const exitPromise = new Promise((resolve) => {
    child.once('error', (err) => {
      console.error(`Failed to launch SonorReel server: ${err.message}`);
      childState.exited = true;
      childState.code = 1;
      resolve(1);
    });
    child.once('exit', (code, signal) => {
      childState.exited = true;
      const normalized = code ?? (signal ? 0 : 1);
      childState.code = normalized;
      resolve(normalized);
    });
  });

  const health = await waitForHealth(port, childState);
  if (health.ok) {
    console.log(`SonorReel is ready at ${url}`);
    console.log('Press Ctrl+C to stop the server.');
    if (args.openBrowser) {
      openBrowser(url, { appMode: args.appMode });
    }
  } else if (!health.exitedEarly) {
    console.error(`Timed out waiting for SonorReel health check at ${url}/api/health.`);
    forwardSignal('SIGTERM');
  }

  const exitCode = await exitPromise;
  process.off('SIGINT', onSigInt);
  process.off('SIGTERM', onSigTerm);
  if (!health.ok && !health.exitedEarly) {
    return 1;
  }
  return exitCode;
}

const isDirectRun = isDirectExecution(import.meta.url);

if (isDirectRun) {
  launchApp()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
