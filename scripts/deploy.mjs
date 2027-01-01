#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIN_NODE_MAJOR,
  checkNodeVersion,
  expandHomeDir,
  getDefaultDataDir,
  getRequiredBuildOutputs,
  isDirectExecution,
  parseDeployArgs,
  resolveNpmCommand,
  validateDeployTarget,
} from './lib/launchUtils.mjs';
import { installApp as runInstallApp } from './install-app.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

function printUsage() {
  console.log(`Usage: node scripts/deploy.mjs [options] [destination-dir]

Build and stage a standalone local SonorReel deployment bundle.

Options:
  -d, --dir <path>             Destination directory (default: ./deploy)
      --copy-env               Copy repo .env if destination has no .env yet
      --skip-build             Reuse existing dist/ outputs without running npm run build
      --skip-install           Do not run production npm ci inside the destination directory
      --install-app            Install a desktop shortcut / app bundle pointing at the deploy dir
      --desktop                Also create a Desktop shortcut when used with --install-app
      --launch                 Launch the deployed bundle immediately after staging
  -p, --port <port>            Port forwarded when using --launch or --install-app
      --data-dir <path>        SONORREEL_DATA_DIR forwarded when using --launch or --install-app
      --app                    Open in chromeless browser --app mode (default)
      --browser, --tab         Open as a normal tab in the default browser
      --auto-stop              Stop backend 8s after last browser window closes
      --auto-stop-seconds <s>  Custom auto-stop idle timeout in seconds
      --detach                 Run backend detached when using --launch
      --no-open                Skip opening the browser when using --launch
  -h, --help                   Show this help message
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

function replaceDir(srcDir, dstDir) {
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dstDir), { recursive: true });
  fs.cpSync(srcDir, dstDir, { recursive: true });
}

function copyFile(srcPath, dstPath) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  fs.copyFileSync(srcPath, dstPath);
}

function makeExecutable(filePath) {
  if (process.platform === 'win32') return;
  if (fs.existsSync(filePath)) {
    fs.chmodSync(filePath, 0o755);
  }
}

/** @returns {Promise<number>} */
export async function deployApp(argv = process.argv.slice(2), options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
  const parsed = parseDeployArgs(argv, repoRoot);
  if (parsed.help) {
    printUsage();
    return 0;
  }

  const destDirRaw = options.destDir ?? parsed.destDir;
  const skipBuild = options.skipBuild ?? parsed.skipBuild;
  const skipInstall = options.skipInstall ?? parsed.skipInstall;
  const copyEnv = options.copyEnv ?? parsed.copyEnv;
  const launch = options.launch ?? parsed.launch;
  const shouldInstallApp = options.installApp ?? parsed.installApp;
  const desktop = options.desktop ?? parsed.desktop;
  const port = options.port ?? parsed.port;
  const dataDir = options.dataDir ?? parsed.dataDir;
  const openBrowser = options.openBrowser ?? parsed.openBrowser;
  const appMode = options.appMode ?? parsed.appMode;
  const autoStopSec = options.autoStopSec !== undefined ? options.autoStopSec : parsed.autoStopSec;
  const detach = options.detach ?? parsed.detach;

  const nodeCheck = checkNodeVersion();
  if (!nodeCheck.ok) {
    throw new Error(
      `Node.js v${MIN_NODE_MAJOR}+ is required (found v${nodeCheck.version}). Please install Node.js ${MIN_NODE_MAJOR} or newer from https://nodejs.org/`,
    );
  }

  const destDir = validateDeployTarget(repoRoot, destDirRaw);

  if (!skipBuild) {
    if (!fs.existsSync(path.join(repoRoot, 'node_modules'))) {
      console.log('Installing workspace dependencies in source repository...');
      await runNpm(['install'], repoRoot);
    }
    console.log('Building shared, server, and client workspaces...');
    await runNpm(['run', 'build'], repoRoot);
  }

  for (const outputPath of getRequiredBuildOutputs(repoRoot)) {
    if (!fs.existsSync(outputPath)) {
      throw new Error(
        `Required build output is missing: ${outputPath}. Run without --skip-build or execute "npm run build" first.`,
      );
    }
  }

  fs.mkdirSync(destDir, { recursive: true });
  const hadDataDir = fs.existsSync(path.join(destDir, 'data'));
  const hadEnvFile = fs.existsSync(path.join(destDir, '.env'));

  // Replace managed build outputs and launcher scripts without touching data/ or .env.
  replaceDir(path.join(repoRoot, 'shared', 'dist'), path.join(destDir, 'shared', 'dist'));
  replaceDir(path.join(repoRoot, 'server', 'dist'), path.join(destDir, 'server', 'dist'));
  replaceDir(path.join(repoRoot, 'client', 'dist'), path.join(destDir, 'client', 'dist'));

  const destScriptsDir = path.join(destDir, 'scripts');
  fs.rmSync(destScriptsDir, { recursive: true, force: true });
  copyFile(path.join(repoRoot, 'scripts', 'launch.mjs'), path.join(destScriptsDir, 'launch.mjs'));
  copyFile(
    path.join(repoRoot, 'scripts', 'install-app.mjs'),
    path.join(destScriptsDir, 'install-app.mjs'),
  );
  copyFile(
    path.join(repoRoot, 'scripts', 'lib', 'launchUtils.mjs'),
    path.join(destScriptsDir, 'lib', 'launchUtils.mjs'),
  );

  for (const relPath of [
    'package.json',
    'package-lock.json',
    '.env.example',
    'LICENSE',
    path.join('shared', 'package.json'),
    path.join('server', 'package.json'),
    path.join('client', 'package.json'),
    'start.sh',
    'start.command',
    'start.bat',
  ]) {
    const src = path.join(repoRoot, relPath);
    if (fs.existsSync(src)) {
      copyFile(src, path.join(destDir, relPath));
    }
  }

  makeExecutable(path.join(destDir, 'start.sh'));
  makeExecutable(path.join(destDir, 'start.command'));
  makeExecutable(path.join(destDir, 'scripts', 'launch.mjs'));
  makeExecutable(path.join(destDir, 'scripts', 'install-app.mjs'));

  let envCopied = false;
  const repoEnv = path.join(repoRoot, '.env');
  const destEnv = path.join(destDir, '.env');
  if (copyEnv && fs.existsSync(repoEnv) && !hadEnvFile) {
    copyFile(repoEnv, destEnv);
    envCopied = true;
  }

  if (!skipInstall) {
    console.log(`Installing production runtime dependencies in ${destDir}...`);
    await runNpm(
      ['ci', '--omit=dev', '--no-audit', '--no-fund', '-w', 'shared', '-w', 'server'],
      destDir,
    );
    const sharedLink = path.join(destDir, 'node_modules', '@sonorreel', 'shared');
    const expressPkg = path.join(destDir, 'node_modules', 'express');
    if (!fs.existsSync(sharedLink)) {
      throw new Error(`Deployment verification failed: missing workspace link at ${sharedLink}`);
    }
    if (!fs.existsSync(expressPkg)) {
      throw new Error(`Deployment verification failed: missing express dependency at ${expressPkg}`);
    }
  }

  const effectiveDataDir = dataDir ? path.resolve(expandHomeDir(dataDir)) : getDefaultDataDir();
  console.log(`\nSonorReel deployed to: ${destDir}`);
  console.log(`  data dir: ${effectiveDataDir}`);
  if (hadDataDir) {
    console.log(`  data/:    preserved legacy directory untouched (${path.join(destDir, 'data')})`);
  }
  console.log(
    `  .env:  ${hadEnvFile ? 'preserved existing file' : envCopied ? 'copied from source repository' : 'not copied (use --copy-env or copy .env.example)'}`,
  );
  console.log('\nLaunch commands:');
  console.log(`  CLI:         node "${path.join(destDir, 'scripts', 'launch.mjs')}"`);
  console.log(`  macOS:       double-click "${path.join(destDir, 'start.command')}" or run "${path.join(destDir, 'start.sh')}"`);
  console.log(`  Linux:       "${path.join(destDir, 'start.sh')}"`);
  console.log(`  Windows:     "${path.join(destDir, 'start.bat')}"`);
  console.log(`  App icon:    node "${path.join(destDir, 'scripts', 'install-app.mjs')}"`);

  if (shouldInstallApp) {
    const installArgs = [appMode ? '--app' : '--browser'];
    if (desktop) installArgs.push('--desktop');
    if (port !== null) installArgs.push('--port', String(port));
    if (dataDir) installArgs.push('--data-dir', dataDir);
    if (autoStopSec !== null) installArgs.push('--auto-stop-seconds', String(autoStopSec));
    await runInstallApp(installArgs, { appRoot: destDir });
  }

  if (launch) {
    const forwarded = [appMode ? '--app' : '--browser'];
    if (port !== null) forwarded.push('--port', String(port));
    if (dataDir) forwarded.push('--data-dir', dataDir);
    if (autoStopSec !== null) forwarded.push('--auto-stop-seconds', String(autoStopSec));
    if (detach) forwarded.push('--detach');
    if (!openBrowser) forwarded.push('--no-open');

    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(destDir, 'scripts', 'launch.mjs'), ...forwarded], {
        cwd: destDir,
        stdio: 'inherit',
      });
      const onSigInt = () => child.kill('SIGINT');
      const onSigTerm = () => child.kill('SIGTERM');
      process.on('SIGINT', onSigInt);
      process.on('SIGTERM', onSigTerm);
      child.once('error', (err) => {
        process.off('SIGINT', onSigInt);
        process.off('SIGTERM', onSigTerm);
        reject(new Error(`Failed to launch deployed app: ${err.message}`));
      });
      child.once('exit', (code) => {
        process.off('SIGINT', onSigInt);
        process.off('SIGTERM', onSigTerm);
        resolve(code ?? 0);
      });
    });
  }

  return 0;
}

const isDirectRun = isDirectExecution(import.meta.url);

if (isDirectRun) {
  deployApp()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
