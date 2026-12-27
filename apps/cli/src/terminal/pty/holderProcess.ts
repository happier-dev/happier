import type { Readable } from 'node:stream';

import {
  adoptSessionHolderChild,
  resolveAgentSessionHolderLaunch,
  spawnSessionHolderChild,
  type SessionHolderChild,
} from '@/subprocess/supervision/sessionHolder';
import { PROCESS_TERMINATION_GRACE_MS } from '@/subprocess/supervision/terminationPolicy';
import { terminateProcessTree, waitForGracefulRootExitBeforeTreeStop } from '@/processes/terminate/terminateProcessTree';
import { createUtf8StreamDecoder } from './decode';
import { readPtyExitSignalNumber } from './exitSignalName';
import type { PtyExitEvent, PtyProcess } from './provider';

/** One holder-carried terminal (a workspace stream or the held Agent) as a `PtyProcess`. */
function holderTerminalProcess(terminal: Readonly<{
  pid: number;
  output: Readable;
  /** Subscribes to the terminal's end (the process exit). */
  onEnd(listener: (event: PtyExitEvent) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  terminateTree(): Promise<void>;
}>): PtyProcess {
  const output = new Set<(bytes: Buffer) => void>();
  const pending: Buffer[] = [];
  const exits = new Set<(event: PtyExitEvent) => void>();
  let exit: PtyExitEvent | undefined;
  let subscribed = false;
  terminal.output.on('data', (bytes: Buffer) => {
    if (!subscribed) pending.push(bytes);
    else for (const listener of output) listener(bytes);
  });
  terminal.onEnd((event) => {
    exit = event;
    for (const listener of exits) listener(event);
  });
  const onDataBytes = (listener: (bytes: Buffer | string) => void) => {
    output.add(listener);
    subscribed = true;
    for (const bytes of pending.splice(0)) listener(bytes);
    return { dispose: () => { output.delete(listener); } };
  };
  return {
    pid: terminal.pid,
    write: terminal.write,
    resize: terminal.resize,
    kill: terminal.kill,
    terminateTree: terminal.terminateTree,
    onDataBytes,
    onData: listener => {
      const decoder = createUtf8StreamDecoder();
      const subscription = onDataBytes(bytes => { const text = decoder.decode(bytes); if (text) listener(text); });
      const flush = () => { const text = decoder.flush(); if (text) listener(text); };
      if (terminal.output.readableEnded) flush();
      else terminal.output.once('end', flush);
      return { dispose: () => { subscription.dispose(); terminal.output.off('end', flush); } };
    },
    onExit: listener => {
      exits.add(listener);
      if (exit) { const observed = exit; queueMicrotask(() => { if (exits.has(listener)) listener(observed); }); }
      return { dispose: () => { exits.delete(listener); } };
    },
  };
}

function exitEvent(code: number | null, signal: NodeJS.Signals | null): PtyExitEvent {
  return { exitCode: code, ...(signal ? { signal: readPtyExitSignalNumber(signal) } : {}) };
}

/** Adapts the holder's existing PTY stream; target pids never enter host process tracking. */
export async function spawnHolderPtyProcess(holder: SessionHolderChild, request: Readonly<{
  argv: readonly string[]; cwd?: string; env?: Readonly<Record<string, string>>; cols: number; rows: number;
}>, releaseHolder?: () => void): Promise<PtyProcess> {
  const release = () => {
    const dispose = releaseHolder;
    releaseHolder = undefined;
    dispose?.();
  };
  let stream: ReturnType<SessionHolderChild['spawnStream']>;
  try { stream = holder.spawnStream({ op: 'pty', ...request }); }
  catch (error) { release(); throw error; }
  stream.once('close', release);
  stream.stderr.resume();
  // A channel failure must settle startup and never become an unhandled stream error.
  stream.stdin.on('error', () => {});
  const pty = holderTerminalProcess({
    pid: 0,
    output: stream.stdout,
    onEnd: listener => stream.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      listener(exitEvent(code, signal));
      release();
    }),
    write: data => { stream.stdin.write(data); },
    resize: (cols, rows) => { stream.resize(cols, rows); },
    kill: signal => { stream.kill(signal as NodeJS.Signals | undefined); },
    terminateTree: () => stream.terminateTree(),
  });
  try {
    await new Promise<void>((resolve, reject) => { stream.once('spawn', resolve); stream.on('error', reject); });
  } catch (error) {
    release();
    throw error;
  }
  return pty;
}

/** The adopt state a terminal-mode primary Agent stores: the daemon spares only adoptable primaries. */
const HELD_TERMINAL_AGENT_META = Object.freeze({ role: 'primary', terminal: 'pty' });

export type HeldAgentPtyProcess = Readonly<{
  pty: PtyProcess;
  /** The Agent was already running in its holder (a previous runner started it). */
  adopted: boolean;
  /**
   * Starts output delivery once the caller's listeners are wired. An adopted Agent's
   * screen is then restored: its terminal is nudged one row smaller and back once it
   * redraws, so the TUI repaints in full (a same-size resize sends it nothing).
   */
  start(): void;
}>;

/**
 * The Session's terminal-mode Agent as the holder's held primary Agent in a pseudo-terminal:
 * it survives this runner, the daemon spares it on a runner crash, and the respawned runner
 * adopts it here through the one launch decision (`resolveAgentSessionHolderLaunch`).
 */
export type HeldAgentPtyRequest = Readonly<{
  command: string;
  args: readonly string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  requiredFiles?: readonly string[];
  windowsVerbatimArguments?: boolean;
  gracefulRootExitGraceMs?: number;
  cols: number;
  rows: number;
}>;

export function startHeldAgentPtyProcess(request: HeldAgentPtyRequest): Promise<HeldAgentPtyProcess> {
  return startAgentPtyProcess(request, 'primary');
}

export function startAuxiliaryAgentPtyProcess(request: HeldAgentPtyRequest): Promise<HeldAgentPtyProcess> {
  return startAgentPtyProcess(request, 'auxiliary');
}

async function startAgentPtyProcess(request: HeldAgentPtyRequest, role: 'primary' | 'auxiliary'): Promise<HeldAgentPtyProcess> {
  const launch = resolveAgentSessionHolderLaunch({ role });
  const holder = launch.kind === 'adopt'
    ? adoptSessionHolderChild(launch)
    : spawnSessionHolderChild({
      executablePath: launch.executablePath,
      socketPath: launch.socketPath,
      role: launch.role,
      ...(launch.target ? { target: launch.target } : {}),
      command: request.command,
      args: request.args,
      ...(request.cwd ? { cwd: request.cwd } : {}),
      env: request.env,
      ...(request.requiredFiles ? { requiredFiles: request.requiredFiles } : {}),
      ...(request.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      terminal: { cols: request.cols, rows: request.rows },
    });
  holder.stderr.resume();
  holder.stdin.on('error', () => {});
  await new Promise<void>((resolve, reject) => {
    holder.once('spawn', resolve);
    holder.once('error', reject);
  });
  if (launch.kind === 'spawn' && role === 'primary') holder.publishAdoptState(HELD_TERMINAL_AGENT_META);
  const stop = async () => {
    const graceMs = request.gracefulRootExitGraceMs;
    if (graceMs === undefined || holder.target || !holder.pid) {
      // Target pids can be signaled only by the holder on that Machine.
      await holder.terminateGroup({ graceMs: graceMs ?? PROCESS_TERMINATION_GRACE_MS });
      return;
    }
    if (holder.exitCode !== null || holder.signalCode !== null) return;
    const exited = new Promise<void>(resolve => holder.once('exit', () => resolve()));
    const { requested, graceElapsed } = await waitForGracefulRootExitBeforeTreeStop({
      target: { pid: holder.pid }, exited, graceMs,
    });
    if (requested.status === 'unavailable' || requested.outcomes.some(row => row.outcome === 'refused')) {
      throw new Error('Held Agent root termination could not be verified');
    }
    const remainder = await terminateProcessTree({
      targets: requested.capturedTargets ?? [], tree: graceElapsed, graceMs: PROCESS_TERMINATION_GRACE_MS,
      ...(graceElapsed ? { firstSignal: 'SIGKILL' } : {}),
    });
    if (remainder.status !== 'complete') throw new Error('Held Agent tree termination could not be verified');
    await exited;
  };
  const pty = holderTerminalProcess({
    // A target's pids are not this Machine's.
    pid: holder.target ? 0 : holder.pid ?? 0,
    output: holder.stdout,
    onEnd: listener => holder.once('exit', (code: number | null, signal: NodeJS.Signals | null) => listener(exitEvent(code, signal))),
    write: data => { holder.stdin.write(data); },
    resize: (cols, rows) => { void holder.resizeTerminal(cols, rows); },
    kill: signal => { holder.kill(signal as NodeJS.Signals | undefined); },
    terminateTree: stop,
  });
  return {
    pty,
    adopted: launch.kind === 'adopt',
    start: () => {
      if (launch.kind !== 'adopt') return;
      holder.resumeDelivery();
      const nudged = Math.max(1, request.rows - 1);
      if (nudged === request.rows) return;
      // Restored on the TUI's first output after the nudge; a TUI that never redraws keeps one row less.
      // That output can beat the nudge's reply (a Windows pseudoconsole repaints while the resize is in
      // flight), so it is awaited from before the nudge; the replay was already delivered above.
      const redrawn = new Promise<void>(resolve => holder.stdout.once('data', () => resolve()));
      void holder.resizeTerminal(request.cols, nudged).then(async (resized) => {
        if (!resized) return;
        await redrawn;
        void holder.resizeTerminal(request.cols, request.rows);
      });
    },
  };
}
