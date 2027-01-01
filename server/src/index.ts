import { createApp } from './app.js';
import { getDataDir } from './config.js';
import { jobManager } from './services/jobManager.js';
import { createAutoStopController, type AutoStopController } from './utils/autoStop.js';

const parsedPort = Number.parseInt(process.env.PORT ?? '3001', 10);
const PORT =
  Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 3001;

const parsedAutoStopSec = Number.parseFloat(process.env.SONORREEL_AUTO_STOP_SEC ?? '');
const autoStopSec =
  Number.isFinite(parsedAutoStopSec) && parsedAutoStopSec > 0 ? parsedAutoStopSec : null;
const parsedStartupSec = Number.parseFloat(process.env.SONORREEL_AUTO_STOP_STARTUP_SEC ?? '');
const autoStopStartupSec =
  Number.isFinite(parsedStartupSec) && parsedStartupSec > 0 ? parsedStartupSec : null;

let shuttingDown = false;
let autoStop: AutoStopController | null = null;

const app = createApp({
  onSessionClientCountChange: (count) => {
    autoStop?.onClientCountChange(count);
  },
});

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`SonorReel server running at http://127.0.0.1:${PORT}`);
  console.log(`Data directory: ${getDataDir()}`);
  if (autoStopSec !== null) {
    console.log(`Auto-stop enabled: shuts down ${autoStopSec}s after the last browser window closes.`);
  }
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${PORT} is already in use on 127.0.0.1. Stop the existing process or start with a different PORT (for example: --port ${PORT + 1}).`,
    );
  } else {
    console.error(`Failed to start SonorReel server: ${err.message}`);
  }
  process.exit(1);
});

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  autoStop?.stop();
  console.log(`\nReceived ${signal}; shutting down SonorReel server...`);
  const forceExit = setTimeout(() => {
    process.exit(0);
  }, 3_000);
  forceExit.unref();

  server.close(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
  server.closeAllConnections?.();
}

if (autoStopSec !== null) {
  autoStop = createAutoStopController({
    idleTimeoutMs: Math.round(autoStopSec * 1_000),
    ...(autoStopStartupSec !== null
      ? { startupTimeoutMs: Math.round(autoStopStartupSec * 1_000) }
      : {}),
    hasActiveJobs: () => jobManager.hasActiveJobs(),
    onShutdown: (reason) => {
      console.log(`Auto-stop triggered (${reason}).`);
      shutdown('AUTO_STOP');
    },
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
