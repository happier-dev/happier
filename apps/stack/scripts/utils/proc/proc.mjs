import { fork, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

import { createChildErrorLineReader } from './childErrorLine.mjs';
import { terminateProcessGroup } from './terminate.mjs';
import { spawnChildWithLauncherLifeline } from '../execution_host/foreground_child.mjs';
import { resolveReleasedSpawn } from './released_spawn.mjs';
import { resolveCommandInvocation } from '../process/resolveCommandInvocation.mjs';
import {
  createBoundedLogWriteStream,
  DEFAULT_BOUNDED_LOG_MAX_BYTES,
} from './boundedLog.mjs';

const plannedExitMarker = Symbol('happier.stack.plannedExit');
const foregroundCommandResult = Symbol('happier.stack.foregroundCommandResult');
const DEFAULT_TEE_MAX_BYTES = DEFAULT_BOUNDED_LOG_MAX_BYTES;

// Suppress optional Git writes such as the status stat refresh.
export function gitProcessArgs(args) {
  return ['--no-optional-locks', ...args];
}

function resolveProcSpawnInvocation(cmd, args, env, shellOverride) {
  if (shellOverride === true) {
    return {
      command: cmd,
      args,
      spawnOptions: { windowsHide: true, shell: true },
    };
  }
  const invocation = resolveCommandInvocation({
    command: cmd,
    args: basename(String(cmd ?? '').trim()).toLowerCase().replace(/\.exe$/, '') === 'git' ? gitProcessArgs(args) : args,
    env,
  });
  return {
    command: invocation.command,
    args: invocation.args,
    spawnOptions: {
      windowsHide: true,
      shell: false,
      ...(invocation.windowsVerbatimArguments !== undefined
        ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments }
        : {}),
    },
  };
}

function normalizePlannedExitReason(reason) {
  const cleaned = String(reason ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'planned';
}

export function markSpawnedProcessPlannedExit(child, reason = 'planned') {
  if (!child || (typeof child !== 'object' && typeof child !== 'function')) {
    return () => {};
  }

  const marker = { reason: normalizePlannedExitReason(reason) };
  try {
    Object.defineProperty(child, plannedExitMarker, {
      value: marker,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  } catch {
    try {
      child[plannedExitMarker] = marker;
    } catch {
      return () => {};
    }
  }

  return () => {
    try {
      if (child[plannedExitMarker] === marker) {
        delete child[plannedExitMarker];
      }
    } catch {
      // ignore cleanup failures; the marker only affects best-effort log wording
    }
  };
}

export function getSpawnedProcessPlannedExitReason(child) {
  const reason = child?.[plannedExitMarker]?.reason;
  return typeof reason === 'string' && reason ? reason : null;
}

function formatSpawnedProcessExitLine(prefix, code, sig, child) {
  const plannedReason = getSpawnedProcessPlannedExitReason(child);
  const trimmedPrefix = String(prefix ?? '').trimEnd();
  if (plannedReason) {
    return `${trimmedPrefix} planned ${plannedReason} exit (code=${code}, sig=${sig})\n`;
  }
  return `${trimmedPrefix} exited (code=${code}, sig=${sig})\n`;
}

function nextLineBreakIndex(s) {
  const n = s.indexOf('\n');
  const r = s.indexOf('\r');
  if (n < 0) return r;
  if (r < 0) return n;
  return Math.min(n, r);
}

function consumeLineBreak(buf) {
  if (buf.startsWith('\r\n')) return buf.slice(2);
  if (buf.startsWith('\n') || buf.startsWith('\r')) return buf.slice(1);
  return buf;
}

function consumeLineChunk(bufState, chunk) {
  const s = chunk.toString();
  bufState.buf += s;
  const lines = [];
  while (true) {
    const idx = nextLineBreakIndex(bufState.buf);
    if (idx < 0) break;
    const line = bufState.buf.slice(0, idx);
    bufState.buf = consumeLineBreak(bufState.buf.slice(idx));
    lines.push(line);
  }
  return lines;
}

function writePrefixedLines(stream, prefix, lines) {
  let writable = true;
  for (const line of lines) {
    if (!stream.write(`${prefix}${line}\n`)) writable = false;
  }
  return writable;
}

function writePersistedLogLines(stream, prefix, lines, { timestamps = false } = {}) {
  let writable = true;
  for (const line of lines) {
    const timestamp = timestamps ? `[${new Date().toISOString()}] ` : '';
    if (!stream.write(`${prefix}${timestamp}${line}\n`)) writable = false;
  }
  return writable;
}

function writeWithPrefix(stream, prefix, bufState, chunk) {
  return writePrefixedLines(stream, prefix, consumeLineChunk(bufState, chunk));
}

export function createOutputBackpressure(source) {
  const pending = new Map();
  source?.once('close', () => {
    for (const dispose of pending.values()) dispose();
    pending.clear();
  });
  return (destination, writable) => {
    if (writable || !source || destination.destroyed || pending.has(destination)) return;
    // Rotation bounds files, but only pausing the producer bounds Writable's
    // in-memory queue. A pipe can have both terminal and tee destinations.
    source.pause();
    const dispose = () => {
      destination.off('drain', resume);
      destination.off('close', resume);
      destination.off('error', resume);
    };
    const resume = () => {
      dispose();
      pending.delete(destination);
      if (pending.size === 0) source.resume();
    };
    pending.set(destination, dispose);
    destination.once('drain', resume);
    destination.once('close', resume);
    destination.once('error', resume);
  };
}

function flushLineBuffer(bufState) {
  if (!bufState.buf) return [];
  const line = bufState.buf;
  bufState.buf = '';
  return [line];
}

function flushPrefixed(stream, prefix, bufState) {
  writePrefixedLines(stream, prefix, flushLineBuffer(bufState));
}

function sanitizeLogFileToken(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  const cleaned = s.replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'proc';
}

export function resolveProcessTeeLogPath({ label, env } = {}) {
  const teeDir = String(env?.HAPPIER_STACK_LOG_TEE_DIR ?? '').trim();
  return teeDir ? join(teeDir, `${sanitizeLogFileToken(label)}.log`) : '';
}

function createWritableFinishController(stream) {
  if (!stream) {
    return { endAndWait: async () => {} };
  }
  let settle;
  const completion = new Promise((resolve) => {
    settle = resolve;
  });
  stream.once('finish', settle);
  stream.once('close', settle);
  stream.on('error', settle);
  let endRequested = false;
  return {
    async endAndWait() {
      if (!endRequested) {
        endRequested = true;
        try {
          stream.end();
        } catch {
          settle();
        }
      }
      await completion;
    },
  };
}

function writeChildStdinBestEffort(child, input) {
  const stdin = child?.stdin;
  if (!stdin) return;
  // Pipe errors are emitted asynchronously, so a try/catch around write/end is insufficient.
  // The child exit code remains the command outcome when it intentionally closes stdin early.
  stdin.on('error', () => {});
  try {
    stdin.end(String(input));
  } catch {
    // The child may exit synchronously before its stdin stream is writable.
  }
}

const DEFAULT_FAILURE_DIAGNOSTIC_MAX_CHARS = 16_000;
const SECRET_ENV_KEY_PATTERN = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)/i;

export function appendBoundedTail(current, chunk, maxChars = DEFAULT_FAILURE_DIAGNOSTIC_MAX_CHARS) {
  const next = `${current}${chunk.toString()}`;
  return next.length > maxChars ? next.slice(-maxChars) : next;
}

export function redactFailureDiagnostic(output, env = {}) {
  let redacted = String(output ?? '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(
      /^(\s*[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)[A-Z0-9_]*\s*[=:]\s*).+$/gim,
      '$1<redacted>',
    )
    .replace(/\b(Bearer\s+)\S+/gi, '$1<redacted>')
    .replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+\b/g, '<redacted signed token>')
    .replace(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^\s"']+/gi, '<redacted database URL>')
    .replace(/\b(?:ssh-(?:ed25519|rsa|dss)|ecdsa-sha2-[\w-]+|sk-[\w@.-]+)\s+[A-Za-z0-9+/=]+/g, '<redacted SSH public key>')
    .replace(/((?:[\w-]*(?:token|password|secret|credential|access[_-]?key|api[_-]?key)[\w-]*)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi, '$1<redacted>')
    .replace(/https?:\/\/[^\s"']+/gi, raw => {
      try {
        const url = new URL(raw);
        url.username = ''; url.password = ''; url.search = ''; url.hash = '';
        return url.toString();
      } catch { return '<redacted URL>'; }
    });
  const secretValues = Object.entries(env ?? {})
    .filter(([key, value]) => (SECRET_ENV_KEY_PATTERN.test(key) || key === 'K') && String(value ?? '').length >= 4)
    .map(([, value]) => String(value))
    .sort((left, right) => right.length - left.length);
  for (const value of secretValues) {
    redacted = redacted.replaceAll(value, '<redacted>');
  }
  return redacted.trim();
}

export function formatFailureDiagnostic({ out, err, truncated, env }) {
  const sections = [];
  const sanitizedOut = redactFailureDiagnostic(out, env);
  const sanitizedErr = redactFailureDiagnostic(err, env);
  if (sanitizedOut) sections.push(`[stdout]\n${sanitizedOut}`);
  if (sanitizedErr) sections.push(`[stderr]\n${sanitizedErr}`);
  if (sections.length === 0) return '';
  return `\n\nChild output${truncated ? ' (tail; earlier output omitted)' : ''}:\n${sections.join('\n')}`;
}

export function spawnProc(label, cmd, args, env, options = {}) {
  const {
    silent = false,
    persistOutput = true,
    teeFile,
    teeLabel,
    teeMaxBytes = DEFAULT_TEE_MAX_BYTES,
    lineFilter,
    onLine,
    releaseFromLauncher = false,
    ...spawnOptions
  } = options ?? {};

  const { shell: shellOverride, ownedProcessGroup = false, ...spawnOptionsRest } = spawnOptions ?? {};
  const invocation = resolveProcSpawnInvocation(cmd, args, env, shellOverride);

  const outState = { buf: '' };
  const errState = { buf: '' };
  const outPrefix = `[${label}] `;
  const errPrefix = `[${label}] `;

  let teePath = persistOutput && typeof teeFile === 'string' && teeFile.trim() ? teeFile.trim() : '';
  if (persistOutput && !teePath) {
    teePath = resolveProcessTeeLogPath({ label, env });
    if (teePath) {
      try {
        mkdirSync(dirname(teePath), { recursive: true });
      } catch {
        // ignore
      }
    }
  }
  const teeStream = teePath ? createBoundedLogWriteStream(teePath, teeMaxBytes) : null;
  const teeFinish = createWritableFinishController(teeStream);
  const teePrefix = (() => {
    const t = typeof teeLabel === 'string' ? teeLabel.trim() : '';
    if (t) return `[${t}] `;
    return outPrefix;
  })();
  const teeTimestamps = String(env?.HAPPIER_STACK_LOG_TEE_TIMESTAMPS ?? '') === '1';

  const errorLine = createChildErrorLineReader(text => redactFailureDiagnostic(text, env));
  const emitLines = (stream, lines) => {
    if (stream === 'stderr') errorLine.add(lines);
    if (typeof onLine !== 'function') return;
    for (const line of lines) {
      try {
        onLine({ stream, line });
      } catch {
        // ignore observer failures; child process logging should stay best-effort
      }
    }
  };

  const filterLines = (stream, lines) => {
    if (typeof lineFilter !== 'function') return lines;
    return lines.filter((line) => {
      try {
        return lineFilter({ stream, line }) !== false;
      } catch {
        // A display optimization must never hide child output after its filter fails.
        return true;
      }
    });
  };

  const spawnImplementation = releaseFromLauncher ? resolveReleasedSpawn()
    : ownedProcessGroup ? spawnForegroundCommand : spawn;
  const child = spawnImplementation(invocation.command, invocation.args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...invocation.spawnOptions,
    // Create a new process group so we can kill the whole tree reliably on shutdown.
    detached: process.platform !== 'win32',
    ...spawnOptionsRest,
    ...(ownedProcessGroup ? { ownedProcessGroup: true } : {}),
  });
  child.readErrorLine = errorLine.read;
  let spawnError = null;
  child.on('error', (error) => {
    spawnError ??= error;
  });
  const outBackpressure = createOutputBackpressure(child.stdout);
  const errBackpressure = createOutputBackpressure(child.stderr);

  child.stdout?.on('data', (d) => {
    const lines = filterLines('stdout', consumeLineChunk(outState, d));
    emitLines('stdout', lines);
    if (!silent) outBackpressure(process.stdout, writePrefixedLines(process.stdout, outPrefix, lines));
    if (teeStream) outBackpressure(teeStream, writePersistedLogLines(teeStream, teePrefix, lines, { timestamps: teeTimestamps }));
  });
  child.stderr?.on('data', (d) => {
    const lines = filterLines('stderr', consumeLineChunk(errState, d));
    emitLines('stderr', lines);
    if (!silent) errBackpressure(process.stderr, writePrefixedLines(process.stderr, errPrefix, lines));
    if (teeStream) errBackpressure(teeStream, writePersistedLogLines(teeStream, teePrefix, lines, { timestamps: teeTimestamps }));
  });
  child.completion = new Promise((resolve) => child.on('close', async (nativeCode, nativeSignal) => {
    const { status: code, signal } = getForegroundCommandResult(child, nativeCode, nativeSignal);
    child.__happierClosed = true;
    const outLines = filterLines('stdout', flushLineBuffer(outState));
    const errLines = filterLines('stderr', flushLineBuffer(errState));
    emitLines('stdout', outLines);
    emitLines('stderr', errLines);
    if (!silent) {
      writePrefixedLines(process.stdout, outPrefix, outLines);
      writePrefixedLines(process.stderr, errPrefix, errLines);
    }
    if (teeStream) {
      writePersistedLogLines(teeStream, teePrefix, outLines, { timestamps: teeTimestamps });
      writePersistedLogLines(teeStream, teePrefix, errLines, { timestamps: teeTimestamps });
    }
    if (spawnError) {
      if (!silent) process.stderr.write(`[${label}] did not start: ${spawnError.message}\n`);
    } else if (code !== 0) {
      const streamLine = formatSpawnedProcessExitLine(`[${label}]`, code, signal, child);
      if (!silent) {
        process.stderr.write(streamLine);
      }
      if (teeStream) {
        try {
          const persistedExitPrefix = teeTimestamps
            ? `${teePrefix}[${new Date().toISOString()}] `
            : teePrefix;
          teeStream.write(formatSpawnedProcessExitLine(persistedExitPrefix, code, signal, child));
        } catch {
          // ignore
        }
      }
    }
    await teeFinish.endAndWait();
    resolve({
      code: spawnError ? null : code,
      signal: signal ?? null,
      ...(spawnError ? { error: spawnError } : {}),
    });
  }));

  return child;
}

export async function killProcessTree(child, signal, { graceMs = 800, boundary } = {}) {
  if (!child) {
    return { ok: true, alreadyExited: true };
  }
  const platform = boundary?.platform ?? process.platform;
  if (
    platform === 'win32'
    && (child.exitCode != null || child.signalCode != null || child.__happierClosed === true)
  ) {
    return { ok: false, reason: 'leader_absent_without_tree_proof' };
  }

  if (!child.pid) {
    try {
      return { ok: child.kill?.(signal) !== false, signal };
    } catch {
      return { ok: false, reason: 'missing_pid_kill_failed' };
    }
  }

  return await terminateProcessGroup(child.pid, { graceMs, signal, boundary });
}

const FOREGROUND_CUSTODY_ARG = '--happier-foreground-custody';

// A detached compiler cannot observe its wrapper's SIGKILL. The IPC-connected
// group leader stays alive through command completion; parent loss kills its own group,
// including native workers. This is the same owner, with no polling/deadline.
function runForegroundCustody(invocation) {
  const stopOwnGroup = () => process.kill(-process.pid, 'SIGKILL');
  process.once('disconnect', stopOwnGroup);
  if (!process.connected) return stopOwnGroup();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const forwarded = new Set();
  let cancelling = false;
  const handlers = new Map(signals.map((signal) => [signal, () => {
    // Consume our own group broadcast, then allow a later user cancellation.
    if (forwarded.delete(signal)) return;
    cancelling = true;
    forwarded.add(signal);
    process.kill(-process.pid, signal);
  }]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  const child = spawn(invocation.command, invocation.args, {
    ...invocation.spawnOptions,
    stdio: invocation.custodyStdio ?? 'inherit',
    detached: false,
  });
  child.once('error', (error) => {
    process.send({ error: { message: error.message, code: error.code, errno: error.errno, syscall: error.syscall, path: error.path, spawnargs: error.spawnargs } });
  });
  const settle = (status, signal) => {
    child.removeListener('close', settle);
    // A command can exit before a signal-ignoring worker. Keep its group
    // identity alive so the parent's existing tree terminator can finish.
    if (cancelling) {
      process.send({ commandResult: { status, signal } });
      return;
    }
    if (invocation.terminateGroupOnExit) {
      // A worker can retain its leader's pipes. Send the leader's result before
      // retiring the group. The caller still drains the wrapper's output.
      process.send({ commandResult: { status, signal } }, stopOwnGroup);
      return;
    }
    for (const [name, handler] of handlers) process.off(name, handler);
    process.off('disconnect', stopOwnGroup);
    process.disconnect();
    exitWithCommandResult({ status, signal });
  };
  if (invocation.terminateGroupOnExit) child.once('exit', settle);
  // Spawn errors have a close event without an exit event.
  child.once('close', settle);
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === FOREGROUND_CUSTODY_ARG) {
  runForegroundCustody(JSON.parse(process.argv[3]));
}

// A loader-scoped module can come from Git while its unqualified file path
// contains unpublished edits. Keep the same fork, IPC and arguments, but run
// the already-loaded custody functions with only their built-in imports.
const custodyExecArgv = new URL(import.meta.url).search ? ['--input-type=module', '--eval', `
  import { spawn } from 'node:child_process';
  import { constants } from 'node:os';
  ${exitWithCommandResult}
  (${runForegroundCustody})(JSON.parse(process.argv[3]));
`] : [];

// Generic foreground calls retain their terminal session. Noninteractive
// callers explicitly opt into owned groups; Windows retains taskkill custody.
export function spawnForegroundCommand(cmd, args, options = {}) {
  const { shell: shellOverride, ownedProcessGroup = false, followLauncher = false, terminateGroupOnExit,
    forwardParentSignals = true, signal: abortSignal, ...spawnOptions } = options;
  const invocation = resolveProcSpawnInvocation(cmd, args, spawnOptions.env ?? process.env, shellOverride);
  const detached = process.platform !== 'win32' && (ownedProcessGroup || terminateGroupOnExit || spawnOptions.detached === true);
  const ownsTree = detached || ownedProcessGroup;
  const stdio = spawnOptions.stdio ?? 'pipe';
  // Only an explicitly inherited extra descriptor can cross foreground custody.
  const custodyStdio = detached && Array.isArray(stdio) && stdio.indexOf('inherit', 3) !== -1
    ? ['inherit', 'inherit', 'inherit', ...stdio.slice(3).map((stream, index) => stream === 'inherit' ? index + 3 : 'ignore')]
    : undefined;
  const spawnDirect = followLauncher ? spawnChildWithLauncherLifeline : spawn;
  const child = detached
    ? fork(fileURLToPath(import.meta.url), [FOREGROUND_CUSTODY_ARG, JSON.stringify({ ...invocation, custodyStdio, terminateGroupOnExit })], {
        ...spawnOptions,
        shell: false,
        detached: true,
        execArgv: custodyExecArgv,
        stdio: [...(Array.isArray(stdio) ? stdio : [stdio, stdio, stdio]), 'ipc'],
      })
    : spawnDirect(invocation.command, invocation.args, {
        ...invocation.spawnOptions,
        ...spawnOptions,
        detached: spawnOptions.detached ?? false,
        ...(!ownsTree && abortSignal ? { signal: abortSignal } : {}),
      });
  if (detached) child.on('message', (message) => {
    if (message.error) child.emit('error', Object.assign(new Error(message.error.message), message.error));
    if (message.commandResult) child[foregroundCommandResult] = message.commandResult;
  });
  const killChild = child.kill.bind(child);
  let cancellation;
  let abortError;
  const cancel = signal => {
    if (!child.pid || child.exitCode != null || child.signalCode != null) return;
    if (!ownsTree) {
      killChild(signal);
      return;
    }
    // Custody broadcasts graceful signals once. Keep group observation and
    // forced termination with the existing tree owner, without broadcasting a
    // second copy through both the parent and custody.
    if (cancellation) {
      if (process.platform !== 'win32') {
        if (signal === 'SIGKILL') {
          try { process.kill(-child.pid, signal); } catch (error) {
            if (error.code !== 'ESRCH') throw error;
          }
        } else killChild(signal);
      }
      return;
    }
    cancellation = killProcessTree(child, signal, {
      ...(detached ? { boundary: { kill: (pid, terminalSignal) => {
        if (terminalSignal !== 0 && terminalSignal !== 'SIGKILL') return killChild(terminalSignal);
        return process.kill(pid, terminalSignal);
      } } } : {}),
    });
    void cancellation.then(result => {
      if (!result.ok && child.exitCode == null && child.signalCode == null) {
        process.stderr.write(`Child cancellation failed: ${result.reason}\n`);
      }
    }, error => process.stderr.write(`Child cancellation failed: ${error}\n`));
  };
  if (ownsTree) child.kill = (signal = 'SIGTERM') => {
    const name = typeof signal === 'number'
      ? Object.keys(constants.signals).find(key => constants.signals[key] === signal)
      : typeof signal === 'string' ? signal.toUpperCase() : signal;
    if (!['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL'].includes(name)) return killChild(signal);
    // Preserve the native boolean/probe contract while routing requested tree
    // cancellation through the same owner as parent signals and AbortSignal.
    if (!killChild(0)) return false;
    cancel(name);
    return true;
  };
  const handlers = new Map();
  if (forwardParentSignals) {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      const handler = () => cancel(signal);
      handlers.set(signal, handler);
      process.on(signal, handler);
    }
  }
  const onAbort = () => {
    abortError = Object.assign(new Error('The operation was aborted', { cause: abortSignal.reason }), {
      name: 'AbortError', code: 'ABORT_ERR',
    });
    cancel('SIGTERM');
  };
  const dispose = () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
    handlers.clear();
    if (ownsTree) abortSignal?.removeEventListener('abort', onAbort);
  };
  child.once('error', dispose);
  child.once('close', () => {
    dispose();
    // Native spawn abort settles immediately after signalling only its leader.
    // Owned callers settle cancellation after the actual owned child closes.
    if (abortError) child.emit('error', abortError);
  });
  if (ownsTree && abortSignal) {
    if (abortSignal.aborted) queueMicrotask(onAbort);
    else abortSignal.addEventListener('abort', onAbort, { once: true });
  }
  return child;
}

// Read at close: custody may have needed forced termination after the actual
// command exited. Project that command's result only after its tree is stopped.
export function getForegroundCommandResult(child, status, signal) {
  return child[foregroundCommandResult] ?? { status, signal };
}

export async function runCommand(cmd, args, options = {}) {
  const child = spawnForegroundCommand(cmd, args, options);
  return await new Promise((resolveResult) => {
    child.once('error', (error) => resolveResult({ status: null, signal: null, error }));
    child.once('close', (status, signal) => resolveResult(getForegroundCommandResult(child, status, signal)));
  });
}

export function exitWithCommandResult(result) {
  if (result.error) throw result.error;
  if (result.signal) {
    process.exitCode = 128 + (constants.signals[result.signal] ?? 0);
    if (process.platform !== 'win32') process.kill(process.pid, result.signal);
    return;
  }
  process.exitCode = result.status ?? 1;
}

export async function run(cmd, args, options = {}) {
  const {
    timeoutMs,
    input,
    shell: shellOverride,
    stdio: stdioOverride,
    captureFailureDiagnostic = false,
    ...spawnOptions
  } = options ?? {};
  await new Promise((resolvePromise, rejectPromise) => {
    const timeoutEnabled = Number.isFinite(timeoutMs) && timeoutMs > 0;
    const baseStdio = stdioOverride ?? 'inherit';
    const captureOptions = captureFailureDiagnostic && typeof captureFailureDiagnostic === 'object'
      ? captureFailureDiagnostic
      : {};
    const shouldCaptureFailure = Boolean(captureFailureDiagnostic);
    const maxCharsRaw = Number(captureOptions.maxChars);
    const maxChars = Number.isFinite(maxCharsRaw) && maxCharsRaw > 0
      ? Math.trunc(maxCharsRaw)
      : DEFAULT_FAILURE_DIAGNOSTIC_MAX_CHARS;
    const streamMaxChars = Math.max(1, Math.floor(maxChars / 2));
    const stdio = shouldCaptureFailure
      ? [input != null ? 'pipe' : 'ignore', 'pipe', 'pipe']
      : input != null
        ? Array.isArray(baseStdio)
          ? ['pipe', baseStdio[1] ?? 'inherit', baseStdio[2] ?? 'inherit']
          : ['pipe', baseStdio, baseStdio]
        : baseStdio;

    const proc = spawnForegroundCommand(cmd, args, {
      ...spawnOptions,
      shell: shellOverride,
      stdio,
      ...(timeoutEnabled ? { ownedProcessGroup: true } : {}),
    });
    let timedOut = false;
    let settled = false;
    let timeout = null;
    const clearRunTimeout = () => {
      if (!timeout) return;
      clearTimeout(timeout);
      timeout = null;
    };
    let capturedOut = '';
    let capturedErr = '';
    let failureDiagnosticTruncated = false;
    if (shouldCaptureFailure) {
      const outBackpressure = createOutputBackpressure(proc.stdout);
      const errBackpressure = createOutputBackpressure(proc.stderr);
      proc.stdout?.on('data', (chunk) => {
        if (baseStdio === 'inherit' || (Array.isArray(baseStdio) && baseStdio[1] === 'inherit')) outBackpressure(process.stdout, process.stdout.write(chunk));
        const nextLength = capturedOut.length + chunk.length;
        failureDiagnosticTruncated ||= nextLength > streamMaxChars;
        capturedOut = appendBoundedTail(capturedOut, chunk, streamMaxChars);
      });
      proc.stderr?.on('data', (chunk) => {
        if (baseStdio === 'inherit' || (Array.isArray(baseStdio) && baseStdio[2] === 'inherit')) errBackpressure(process.stderr, process.stderr.write(chunk));
        const nextLength = capturedErr.length + chunk.length;
        failureDiagnosticTruncated ||= nextLength > streamMaxChars;
        capturedErr = appendBoundedTail(capturedErr, chunk, streamMaxChars);
      });
    }
    if (input != null && proc.stdin) {
      writeChildStdinBestEffort(proc, input);
    }
    timeout = timeoutEnabled
      ? setTimeout(() => {
          timedOut = true;
          void killProcessTree(proc, 'SIGKILL', { graceMs: 2_000 }).then((cleanup) => {
            const e = new Error(`${cmd} timed out after ${timeoutMs}ms`);
            e.code = 'ETIMEDOUT';
            if (!cleanup.ok) {
              e.cleanup = cleanup;
              e.message += `; process-tree cleanup was not confirmed (${cleanup.reason ?? 'unknown'})`;
            }
            settled = true;
            rejectPromise(e);
          }, (cleanupError) => {
            const e = new Error(`${cmd} timed out after ${timeoutMs}ms; process-tree cleanup failed`);
            e.code = 'ETIMEDOUT';
            e.cause = cleanupError;
            settled = true;
            rejectPromise(e);
          });
        }, timeoutMs)
      : null;
    proc.on('error', (error) => {
      if (timedOut || settled) return;
      clearRunTimeout();
      settled = true;
      rejectPromise(error);
    });
    proc.on('close', (nativeCode, nativeSignal) => {
      const { status: code, signal } = getForegroundCommandResult(proc, nativeCode, nativeSignal);
      clearRunTimeout();
      if (timedOut || settled) return;
      settled = true;
      if (code === 0) {
        resolvePromise();
        return;
      }
      const sig = signal ?? 'null';
      const resolvedCode = code ?? 'null';
      const failureDiagnostic = shouldCaptureFailure
        ? formatFailureDiagnostic({
            out: capturedOut,
            err: capturedErr,
            truncated: failureDiagnosticTruncated,
            env: captureOptions.env ?? spawnOptions.env ?? process.env,
          })
        : '';
      const e = new Error(`${cmd} failed (code=${resolvedCode}, sig=${sig})${failureDiagnostic}`);
      e.code = 'EEXIT';
      e.exitCode = code;
      e.signal = signal;
      rejectPromise(e);
    });
  });
}

export async function runCapture(cmd, args, options = {}) {
  const { timeoutMs, shell: shellOverride, stdio: _stdioOverride, ...spawnOptions } = options ?? {};
  return await new Promise((resolvePromise, rejectPromise) => {
    const timeoutEnabled = Number.isFinite(timeoutMs) && timeoutMs > 0;
    const proc = spawnForegroundCommand(cmd, args, {
      ...spawnOptions,
      shell: shellOverride,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(timeoutEnabled ? { ownedProcessGroup: true } : {}),
    });
    let out = '';
    let err = '';
    let settled = false;
    const rejectTimedOut = () => {
      const e = new Error(`${cmd} ${args.join(' ')} timed out after ${timeoutMs}ms`);
      e.code = 'ETIMEDOUT';
      e.out = out;
      e.err = err;
      rejectPromise(e);
    };
    const t = timeoutEnabled
      ? setTimeout(() => {
          if (settled) return;
          // A kernel-stuck child can never emit close. The deadline belongs to
          // the caller, while process-tree cleanup remains best-effort.
          void killProcessTree(proc, 'SIGKILL', { graceMs: 2_000 }).catch(() => {});
          settled = true;
          rejectTimedOut();
        }, timeoutMs)
      : null;
    proc.stdout?.on('data', (d) => (out += d.toString()));
    proc.stderr?.on('data', (d) => (err += d.toString()));
    proc.on('error', (error) => {
      if (settled) return;
      if (t) clearTimeout(t);
      settled = true;
      rejectPromise(error);
    });
    proc.on('close', (nativeCode, nativeSignal) => {
      const { status: code, signal } = getForegroundCommandResult(proc, nativeCode, nativeSignal);
      if (t) clearTimeout(t);
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolvePromise(out);
        return;
      }
      const diagnosticStreamMaxChars = Math.max(1, Math.floor(DEFAULT_FAILURE_DIAGNOSTIC_MAX_CHARS / 2));
      const diagnosticOut = appendBoundedTail('', out, diagnosticStreamMaxChars);
      const diagnosticErr = appendBoundedTail('', err, diagnosticStreamMaxChars);
      const failureDiagnostic = formatFailureDiagnostic({
        out: diagnosticOut,
        err: diagnosticErr,
        truncated: out.length > diagnosticStreamMaxChars || err.length > diagnosticStreamMaxChars,
        env: spawnOptions.env ?? process.env,
      });
      const e = new Error(
        `${cmd} ${args.join(' ')} failed (code=${code ?? 'null'}, sig=${signal ?? 'null'})${failureDiagnostic}`
      );
      e.code = 'EEXIT';
      e.exitCode = code;
      e.signal = signal;
      e.out = out;
      e.err = err;
      rejectPromise(e);
    });
  });
}

export async function runCaptureResult(cmd, args, options = {}) {
  const {
    timeoutMs,
    streamLabel,
    stdoutDiagnosticStream = process.stdout,
    stderrDiagnosticStream = process.stderr,
    teeFile,
    teeLabel,
    teeMaxBytes = DEFAULT_TEE_MAX_BYTES,
    input,
    heartbeatMs,
    shell: shellOverride,
    ...spawnOptions
  } = options ?? {};
  const startedAt = Date.now();
  return await new Promise((resolvePromise) => {
    const timeoutEnabled = Number.isFinite(timeoutMs) && timeoutMs > 0;
    const stdio = input != null ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'];
    const proc = spawnForegroundCommand(cmd, args, {
      stdio,
      ...spawnOptions,
      shell: shellOverride,
      ...(timeoutEnabled ? { ownedProcessGroup: true } : {}),
    });
    let out = '';
    let err = '';
    const label = String(streamLabel ?? '').trim();
    const shouldStream = Boolean(label);
    const outState = { buf: '' };
    const errState = { buf: '' };
    const prefix = shouldStream ? `[${label}] ` : '';

    const teePath = String(teeFile ?? '').trim();
    const shouldTee = Boolean(teePath);
    const teeOutState = { buf: '' };
    const teeErrState = { buf: '' };
    const teePrefix = (() => {
      const t = String(teeLabel ?? '').trim();
      if (t) return `[${t}] `;
      if (label) return `[${label}] `;
      return '';
    })();
    const teeStream = shouldTee ? createBoundedLogWriteStream(teePath, teeMaxBytes) : null;
    const teeFinish = createWritableFinishController(teeStream);
    const keepaliveEveryMs = Number.isFinite(heartbeatMs) && heartbeatMs > 0 ? heartbeatMs : 0;
    let terminalOverride = null;
    let timeoutCleanup = null;
    let resolved = false;

    function writeKeepaliveLine(line) {
      if (shouldStream) stdoutDiagnosticStream.write(`${prefix}${line}\n`);
      if (shouldTee && teeStream) teeStream.write(`${teePrefix}${line}\n`);
    }

    async function resolveWith(res) {
      if (resolved) return;
      resolved = true;
      if (shouldStream) {
        flushPrefixed(stdoutDiagnosticStream, prefix, outState);
        flushPrefixed(stderrDiagnosticStream, prefix, errState);
      }
      if (shouldTee && teeStream) {
        flushPrefixed(teeStream, teePrefix, teeOutState);
        flushPrefixed(teeStream, teePrefix, teeErrState);
      }
      await teeFinish.endAndWait();
      resolvePromise(res);
    }
    const hb =
      keepaliveEveryMs > 0
        ? setInterval(() => {
            const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
            writeKeepaliveLine(`still running (elapsed ${elapsedSec}s, pid=${proc.pid})`);
          }, keepaliveEveryMs)
        : null;
    const t = timeoutEnabled
      ? setTimeout(() => {
          terminalOverride = { kind: 'timeout' };
          timeoutCleanup = killProcessTree(proc, 'SIGKILL', { graceMs: 2_000 }).then(
            (cleanup) => ({ cleanup, error: null }),
            (error) => ({ cleanup: null, error }),
          );
          if (hb) clearInterval(hb);
        }, timeoutMs)
      : null;
    const outBackpressure = createOutputBackpressure(proc.stdout);
    const errBackpressure = createOutputBackpressure(proc.stderr);
    proc.stdout?.on('data', (d) => {
      out += d.toString();
      if (shouldStream) outBackpressure(stdoutDiagnosticStream, writeWithPrefix(stdoutDiagnosticStream, prefix, outState, d));
      if (shouldTee && teeStream) outBackpressure(teeStream, writeWithPrefix(teeStream, teePrefix, teeOutState, d));
    });
    proc.stderr?.on('data', (d) => {
      err += d.toString();
      if (shouldStream) errBackpressure(stderrDiagnosticStream, writeWithPrefix(stderrDiagnosticStream, prefix, errState, d));
      if (shouldTee && teeStream) errBackpressure(teeStream, writeWithPrefix(teeStream, teePrefix, teeErrState, d));
    });

    if (input != null && proc.stdin) {
      writeChildStdinBestEffort(proc, input);
    }
    proc.on('error', (e) => {
      if (t) clearTimeout(t);
      if (hb) clearInterval(hb);
      terminalOverride = { kind: 'error', error: e };
    });
    proc.on('close', async (nativeCode, nativeSignal) => {
      const { status: code, signal } = getForegroundCommandResult(proc, nativeCode, nativeSignal);
      if (t) clearTimeout(t);
      if (hb) clearInterval(hb);
      let cleanup = null;
      if (terminalOverride?.kind === 'timeout') {
        const outcome = await timeoutCleanup;
        cleanup = outcome.error
          ? { ok: false, reason: 'cleanup_failed', error: outcome.error }
          : outcome.cleanup;
      }
      const finishedAt = Date.now();
      const errorSuffix = terminalOverride?.kind === 'error'
        ? (err.endsWith('\n') || !err ? '' : '\n') + String(terminalOverride.error) + '\n'
        : '';
      resolveWith({
        ok: terminalOverride == null && code === 0,
        exitCode: terminalOverride ? null : code,
        signal: terminalOverride ? null : signal ?? null,
        out,
        err: err + errorSuffix,
        timedOut: terminalOverride?.kind === 'timeout',
        ...(terminalOverride?.kind === 'timeout' && !cleanup?.ok ? { cleanup } : {}),
        startedAt,
        finishedAt,
        durationMs: finishedAt - startedAt,
      });
    });
  });
}
