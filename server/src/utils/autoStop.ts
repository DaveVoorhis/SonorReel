export interface AutoStopOptions {
  idleTimeoutMs: number;
  startupTimeoutMs?: number;
  jobCheckIntervalMs?: number;
  hasActiveJobs: () => boolean;
  onShutdown: (reason: string) => void;
  log?: (msg: string) => void;
}

export interface AutoStopController {
  onClientCountChange: (count: number) => void;
  stop: () => void;
}

export function createAutoStopController(opts: AutoStopOptions): AutoStopController {
  const idleTimeoutMs = Math.max(100, opts.idleTimeoutMs);
  const startupTimeoutMs = Math.max(100, opts.startupTimeoutMs ?? Math.max(45_000, idleTimeoutMs * 3));
  const jobCheckIntervalMs = Math.max(100, opts.jobCheckIntervalMs ?? 5_000);
  const log = opts.log ?? ((msg: string) => console.log(msg));

  let stopped = false;
  let hasEverConnected = false;
  let currentCount = 0;
  let loggedJobDefer = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let jobTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimers = () => {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (jobTimer) {
      clearTimeout(jobTimer);
      jobTimer = null;
    }
    loggedJobDefer = false;
  };

  const triggerOrDefer = (reason: 'idle' | 'startup-timeout') => {
    if (stopped || currentCount > 0) return;
    if (opts.hasActiveJobs()) {
      if (!loggedJobDefer) {
        log('No browser session connected, but background jobs are still running; deferring auto-stop...');
        loggedJobDefer = true;
      }
      jobTimer = setTimeout(() => {
        jobTimer = null;
        triggerOrDefer(reason);
      }, jobCheckIntervalMs);
      jobTimer.unref?.();
      return;
    }
    stopped = true;
    clearTimers();
    opts.onShutdown(reason);
  };

  startupTimer = setTimeout(() => {
    startupTimer = null;
    if (!hasEverConnected && currentCount === 0) {
      triggerOrDefer('startup-timeout');
    }
  }, startupTimeoutMs);
  startupTimer.unref?.();

  return {
    onClientCountChange(count: number) {
      if (stopped) return;
      currentCount = Math.max(0, count);
      if (currentCount > 0) {
        hasEverConnected = true;
        clearTimers();
        return;
      }
      if (!hasEverConnected) {
        return;
      }
      if (!idleTimer && !jobTimer) {
        idleTimer = setTimeout(() => {
          idleTimer = null;
          triggerOrDefer('idle');
        }, idleTimeoutMs);
        idleTimer.unref?.();
      }
    },
    stop() {
      stopped = true;
      clearTimers();
    },
  };
}
