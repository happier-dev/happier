import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { Transform, type Readable, type Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

import { resolveNpmCommandInvocation, resolvePnpmCommandInvocation, type CommandInvocation } from './commands';
import { collectDescendantPidsAsync, terminateProcessTreeByPid } from './processTree';

export type SpawnedProcess = {
  child: ChildProcess;
  stdoutPath: string;
  stderrPath: string;
  stop: (signal?: NodeJS.Signals) => Promise<void>;
};

export type LoggedCommandProcessOutcome = Readonly<{
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}>;

class LoggedCommandProcessError extends Error {
  readonly process: LoggedCommandProcessOutcome;

  constructor(message: string, processOutcome: LoggedCommandProcessOutcome) {
    super(message);
    this.name = 'LoggedCommandProcessError';
    this.process = processOutcome;
  }
}

export function readLoggedCommandProcessOutcome(error: unknown): LoggedCommandProcessOutcome | null {
  if (!error || typeof error !== 'object') return null;
  const candidate = (error as { process?: unknown }).process;
  if (!candidate || typeof candidate !== 'object') return null;
  const { exitCode, signal } = candidate as { exitCode?: unknown; signal?: unknown };
  if (!(exitCode === null || (typeof exitCode === 'number' && Number.isInteger(exitCode)))) return null;
  if (!(signal === null || typeof signal === 'string')) return null;
  return Object.freeze({
    exitCode,
    signal: signal as NodeJS.Signals | null,
  });
}

function attachExitCleanup(
  child: ChildProcess,
  getAdditionalPids: () => number[] = () => [],
): () => void {
  const cleanup = () => {
    if (typeof child.pid !== 'number' || child.pid <= 0) return;
    void terminateProcessTreeByPid(child.pid, {
      graceMs: 0,
      pollMs: 25,
      skipAliveCheck: true,
      additionalPids: getAdditionalPids(),
    }).catch(() => {});
  };

  const onExit = () => {
    cleanup();
  };
  const onSignal = () => {
    cleanup();
  };

  process.once('exit', onExit);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  process.once('SIGHUP', onSignal);

  return () => {
    process.off('exit', onExit);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    process.off('SIGHUP', onSignal);
  };
}

function waitForStreamDrain(stream: NodeJS.WritableStream, timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const writable = stream as NodeJS.WritableStream & {
      writableFinished?: boolean;
      destroyed?: boolean;
    };

    if (writable.writableFinished || writable.destroyed) {
      resolve();
      return;
    }

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for log stream drain after ${timeoutMs}ms`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      stream.off('finish', onFinish);
      stream.off('close', onFinish);
      stream.off('error', onError);
    };

    const onFinish = () => {
      cleanup();
      resolve();
    };
    const onError = (error: unknown) => {
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    stream.once('finish', onFinish);
    stream.once('close', onFinish);
    stream.once('error', onError);
  });
}

function resolveSpawnCommandInvocation(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): CommandInvocation {
  const normalized = command.trim().toLowerCase();
  if (normalized === 'pnpm' || normalized === 'pnpm.cmd') {
    return resolvePnpmCommandInvocation(args, { npmExecPath: env?.npm_execpath });
  }
  if (normalized === 'npm' || normalized === 'npm.cmd') {
    return resolveNpmCommandInvocation(args, { npmExecPath: env?.npm_execpath });
  }
  return { command, args: [...args] };
}

type RunLoggedCommandParams = {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdoutPath: string;
  stderrPath: string;
  stdin?: string;
  // null lets an enclosing operation or canonical publisher own completion.
  timeoutMs?: number | null;
  abortSignal?: AbortSignal;
  // Lines the caller's console should see as they arrive (for example the
  // launcher's admission progress); every line still goes to stderrPath.
  echoStderrLine?: (line: string) => boolean;
  // The same for stdout, where the TypeScript compiler writes its errors.
  echoStdoutLine?: (line: string) => boolean;
};

function echoSelectedLines(source: NodeJS.ReadableStream, select: (line: string) => boolean): void {
  let pending = '';
  source.on('data', (chunk: Buffer | string) => {
    pending += String(chunk);
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (select(line)) process.stderr.write(`${line}\n`);
    }
  });
}

function describeCapturedCommandLogs(params: Pick<RunLoggedCommandParams, 'stdoutPath' | 'stderrPath'>): string {
  return `(stdout=${params.stdoutPath} stderr=${params.stderrPath})`;
}

export async function runLoggedCommandWithOutcome(
  params: RunLoggedCommandParams,
): Promise<LoggedCommandProcessOutcome> {
  const invocation = resolveSpawnCommandInvocation(params.command, params.args, params.env);
  const child = spawn(invocation.command, invocation.args, {
    cwd: params.cwd,
    env: params.env,
    stdio: [params.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    ...(invocation.windowsVerbatimArguments
      ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
      : {}),
  });

  const stdout = createWriteStream(params.stdoutPath, { flags: 'w' });
  const stderr = createWriteStream(params.stderrPath, { flags: 'w' });
  const detachCleanup = attachExitCleanup(child);

  child.stdout?.pipe(stdout);
  child.stderr?.pipe(stderr);
  // The process result owns failures when the child exits before reading stdin.
  child.stdin?.on('error', () => {});
  child.stdin?.end(params.stdin);
  if (params.echoStderrLine && child.stderr) echoSelectedLines(child.stderr, params.echoStderrLine);
  if (params.echoStdoutLine && child.stdout) echoSelectedLines(child.stdout, params.echoStdoutLine);

  const timeoutMs = params.timeoutMs === null ? null : params.timeoutMs ?? 120_000;
  const streamDrainTimeoutMs = Math.max(10_000, Math.min(timeoutMs ?? 120_000, 120_000));
  const closeLogStreams = () => {
    try {
      child.stdout?.unpipe(stdout);
    } catch {
      // ignore
    }
    try {
      child.stderr?.unpipe(stderr);
    } catch {
      // ignore
    }
    try {
      stdout.end();
    } catch {
      // ignore
    }
    try {
      stderr.end();
    } catch {
      // ignore
    }
  };
  const normalizeAbortError = (reason: unknown): Error => {
    if (reason instanceof Error) return reason;
    if (typeof reason === 'string' && reason.trim()) return new Error(reason);
    return new Error(`${params.command} aborted ${describeCapturedCommandLogs(params)}`);
  };

  const outcome = await new Promise<
    | { ok: true; process: LoggedCommandProcessOutcome }
    | { ok: false; error: Error }
  >((resolve) => {
    let settled = false;
    const settle = (result:
      | { ok: true; process: LoggedCommandProcessOutcome }
      | { ok: false; error: Error }) => {
      if (settled) return;
      settled = true;
      if (params.abortSignal && abortHandler) {
        params.abortSignal.removeEventListener('abort', abortHandler);
      }
      resolve(result);
    };
    const timer = timeoutMs === null ? undefined : setTimeout(() => {
      if (typeof child.pid === 'number' && child.pid > 0) {
        void terminateProcessTreeByPid(child.pid, { graceMs: 0, pollMs: 25 });
      }
      closeLogStreams();
      settle({
        ok: false,
        error: new Error(`${params.command} timed out after ${timeoutMs}ms ${describeCapturedCommandLogs(params)}`),
      });
    }, timeoutMs);

    const abortHandler = () => {
      clearTimeout(timer);
      detachCleanup();
      if (typeof child.pid === 'number' && child.pid > 0) {
        void terminateProcessTreeByPid(child.pid, { graceMs: 0, pollMs: 25 });
      }
      closeLogStreams();
      settle({ ok: false, error: normalizeAbortError(params.abortSignal?.reason) });
    };

    if (params.abortSignal?.aborted) {
      abortHandler();
      return;
    }
    params.abortSignal?.addEventListener('abort', abortHandler, { once: true });

    child.on('error', (err) => {
      clearTimeout(timer);
      detachCleanup();
      closeLogStreams();
      const cause = err instanceof Error ? err : new Error(String(err));
      settle({
        ok: false,
        error: new Error(`${cause.message} ${describeCapturedCommandLogs(params)}`, { cause }),
      });
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      detachCleanup();
      const processOutcome = Object.freeze({ exitCode: code, signal });
      if (code === 0) {
        settle({ ok: true, process: processOutcome });
        return;
      }

      const detail = signal ? `signal ${signal}` : `code ${code}`;
      settle({
        ok: false,
        error: new LoggedCommandProcessError(
          `${params.command} exited with ${detail} ${describeCapturedCommandLogs(params)}`,
          processOutcome,
        ),
      });
    });
  });

  let drainError: Error | null = null;
  try {
    await Promise.all([waitForStreamDrain(stdout, streamDrainTimeoutMs), waitForStreamDrain(stderr, streamDrainTimeoutMs)]);
  } catch (error: unknown) {
    drainError = error instanceof Error ? error : new Error(String(error));
  }

  if (drainError) {
    if (!outcome.ok) {
      const processOutcome = readLoggedCommandProcessOutcome(outcome.error);
      if (processOutcome) {
        throw new LoggedCommandProcessError(
          `${outcome.error.message}; ${drainError.message} ${describeCapturedCommandLogs(params)}`,
          processOutcome,
        );
      }
      throw new Error(`${outcome.error.message}; ${drainError.message} ${describeCapturedCommandLogs(params)}`);
    }
    throw new LoggedCommandProcessError(drainError.message, outcome.process);
  }

  if (!outcome.ok) throw outcome.error;
  return outcome.process;
}

export async function runLoggedCommand(params: RunLoggedCommandParams): Promise<void> {
  await runLoggedCommandWithOutcome(params);
}

function pipeLoggedOutput(
  source: Readable | null,
  destination: Writable,
  mapLine?: (line: string) => string,
): void {
  if (!mapLine) {
    source?.pipe(destination);
    return;
  }
  const decoder = new StringDecoder('utf8');
  let pending = '';
  const mapped = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const lines = (pending + decoder.write(chunk)).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) this.push(mapLine(line) + '\n');
      done();
    },
    flush(done) {
      const line = pending + decoder.end();
      if (line) this.push(mapLine(line));
      done();
    },
  });
  source?.pipe(mapped).pipe(destination);
}

export function spawnLoggedProcess(params: {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdoutPath: string;
  stderrPath: string;
  mapOutputLine?: (line: string, channel: 'stdout' | 'stderr') => string;
  cleanupDescendantsOnExit?: boolean;
  cleanup?: () => void | Promise<void>;
  onDescendantObserved?: (pid: number) => void;
  collectDescendants?: (rootPid: number) => number[] | Promise<number[]>;
  terminateProcessTree?: typeof terminateProcessTreeByPid;
}): SpawnedProcess & { hasExitedAndFlushedLogs: () => boolean } {
  type TimeoutHandle = ReturnType<typeof setTimeout>;
  const unrefTimeout = (handle: TimeoutHandle | null) => {
    if (!handle) return;
    if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
      const candidate = handle as unknown as { unref?: () => void };
      candidate.unref?.();
    }
  };

  const invocation = resolveSpawnCommandInvocation(params.command, params.args, params.env);
  const child = spawn(invocation.command, invocation.args, {
    cwd: params.cwd,
    env: params.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    ...(invocation.windowsVerbatimArguments
      ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
      : {}),
  });

  const stdout = createWriteStream(params.stdoutPath, { flags: 'w' });
  const stderr = createWriteStream(params.stderrPath, { flags: 'w' });
  const collectDescendants = params.collectDescendants ?? collectDescendantPidsAsync;
  const terminateProcessTree = params.terminateProcessTree ?? terminateProcessTreeByPid;
  const observedDescendantPids = new Set<number>();
  const detachCleanup = attachExitCleanup(child, () => [...observedDescendantPids]);
  let descendantObservationError: unknown = null;
  let inFlightObservation: Promise<number> | null = null;
  const observeDescendants = (): Promise<number> => {
    if (inFlightObservation) return inFlightObservation;
    const pid = child.pid;
    if (typeof pid !== 'number' || pid <= 0) return Promise.resolve(0);
    const startedAtMs = Date.now();
    const observation = (async () => {
      try {
        for (const descendantPid of await collectDescendants(pid)) {
          const firstObservation = !observedDescendantPids.has(descendantPid);
          observedDescendantPids.add(descendantPid);
          if (firstObservation) params.onDescendantObserved?.(descendantPid);
        }
        descendantObservationError = null;
      } catch (error) {
        descendantObservationError = error;
      }
      return Math.max(0, Date.now() - startedAtMs);
    })();
    inFlightObservation = observation;
    void observation.finally(() => {
      if (inFlightObservation === observation) inFlightObservation = null;
    });
    return observation;
  };
  let ownedCleanupPromise: Promise<void> | null = null;
  const cleanupOwnedResources = (): Promise<void> => {
    if (!params.cleanup) return Promise.resolve();
    if (!ownedCleanupPromise) {
      try {
        ownedCleanupPromise = Promise.resolve(params.cleanup());
      } catch (error) {
        ownedCleanupPromise = Promise.reject(error);
      }
    }
    return ownedCleanupPromise;
  };
  let descendantPoller: TimeoutHandle | null = null;
  let descendantPollerActive = process.platform !== 'win32';
  const pollStartedAtMs = Date.now();
  const fastPollWindowMs = 1_000;
  const fastPollMs = 25;
  const slowPollMs = 250;
  const slowScanBackoffMultiplier = 4;

  const scheduleNextPoll = (lastScanDurationMs: number) => {
    if (!descendantPollerActive) return;
    const baseDelay = Date.now() - pollStartedAtMs < fastPollWindowMs ? fastPollMs : slowPollMs;
    const nextDelay = Math.max(baseDelay, lastScanDurationMs * slowScanBackoffMultiplier);
    descendantPoller = setTimeout(() => {
      descendantPoller = null;
      void pollDescendants();
    }, nextDelay);
    unrefTimeout(descendantPoller);
  };

  const pollDescendants = async () => {
    if (!descendantPollerActive) return;
    const scanDurationMs = await observeDescendants();
    scheduleNextPoll(scanDurationMs);
  };

  if (descendantPollerActive) {
    void pollDescendants();
  }

  const mapOutputLine = params.mapOutputLine;
  pipeLoggedOutput(child.stdout, stdout, mapOutputLine && ((line) => mapOutputLine(line, 'stdout')));
  pipeLoggedOutput(child.stderr, stderr, mapOutputLine && ((line) => mapOutputLine(line, 'stderr')));

  const stopDescendantPolling = () => {
    descendantPollerActive = false;
    if (descendantPoller) clearTimeout(descendantPoller);
    descendantPoller = null;
  };

  const settleCleanupPhases = async (
    phases: readonly Promise<void>[],
    context: string,
  ): Promise<void> => {
    const results = await Promise.allSettled(phases);
    const collectErrors = (reason: unknown): Error[] => {
      if (reason instanceof AggregateError) {
        return reason.errors.flatMap(collectErrors);
      }
      return [reason instanceof Error ? reason : new Error(String(reason))];
    };
    const errors = results.flatMap((result) => result.status === 'rejected'
      ? collectErrors(result.reason)
      : []);
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, context);
  };

  let descendantCleanupPromise: Promise<void> | null = null;
  let explicitStopStarted = false;
  const cleanupDescendants = (
    signal: NodeJS.Signals = 'SIGTERM',
    options: Readonly<{ automaticExit?: boolean }> = {},
  ): Promise<void> => {
    if (descendantCleanupPromise) return descendantCleanupPromise;
    descendantCleanupPromise = (async () => {
      const errors: Error[] = [];
      if (inFlightObservation) {
        await inFlightObservation;
      }
      await observeDescendants();
      if (descendantObservationError) {
        errors.push(
          descendantObservationError instanceof Error
            ? descendantObservationError
            : new Error(String(descendantObservationError)),
        );
      }

      if (typeof child.pid !== 'number' || child.pid <= 0) {
        try {
          child.kill(signal);
        } catch {
          // ignore
        }
      } else {
        if (process.platform !== 'win32' && signal !== 'SIGTERM' && child.exitCode === null && !child.killed) {
          try {
            process.kill(child.pid, signal);
          } catch {
            // ignore
          }
        }

        if (options.automaticExit !== true || observedDescendantPids.size > 0 || descendantObservationError) {
          try {
            await terminateProcessTree(child.pid, {
              graceMs: options.automaticExit === true ? 0 : 10_000,
              pollMs: 25,
              skipAliveCheck: true,
              additionalPids: [...observedDescendantPids],
            });
          } catch (error) {
            errors.push(error instanceof Error ? error : new Error(String(error)));
          }
        }
      }

      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) {
        throw new AggregateError(errors, 'Test process descendant cleanup failed');
      }
    })();
    return descendantCleanupPromise;
  };

  const stop = async (signal: NodeJS.Signals = 'SIGTERM') => {
    explicitStopStarted = true;
    stopDescendantPolling();

    await settleCleanupPhases(
      [cleanupDescendants(signal), cleanupOwnedResources()],
      'Test process descendant and owned cleanup failed',
    );
  };

  child.once('exit', () => {
    stopDescendantPolling();
    detachCleanup();
    if (!explicitStopStarted && params.cleanupDescendantsOnExit !== false) {
      void settleCleanupPhases(
        [cleanupDescendants('SIGTERM', { automaticExit: true }), cleanupOwnedResources()],
        'Automatic test process descendant and owned cleanup failed',
      ).catch(() => {
        process.emitWarning(
          'Automatic test process cleanup failed (phase=automatic-exit)',
          {
            code: 'HAPPIER_TEST_PROCESS_AUTO_CLEANUP_FAILED',
            type: 'HappierTestProcessCleanupWarning',
          },
        );
      });
    }
  });

  return {
    child,
    stdoutPath: params.stdoutPath,
    stderrPath: params.stderrPath,
    stop,
    hasExitedAndFlushedLogs: () =>
      (child.exitCode !== null || child.signalCode !== null) && stdout.writableFinished && stderr.writableFinished,
  };
}
