import type { SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';

import type { LentProgramFrame, LentProgram } from './frames';

/**
 * A program running in a terminal that belongs to the command a person typed. That command starts it,
 * so the program keeps the person's terminal, sign-ins and job control; this process follows it by its
 * process id, as it follows its own children.
 */
export class LentTerminalProgram extends EventEmitter {
  pid?: number;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin = null;
  readonly stdout = null;
  readonly stderr = null;
  /** Settles once the program has its process id, or could not be started. */
  readonly started = Promise.withResolvers<void>();

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (this.pid === undefined || this.exitCode !== null || this.signalCode !== null) return false;
    try { return process.kill(this.pid, signal); } catch { return false; }
  }
}

type StartProgram = (id: number, program: LentProgram) => void;
let startProgram: StartProgram | null = null;
let nextId = 1;
const programs = new Map<number, LentTerminalProgram>();

/** From now on this process has no terminal of its own: the typed command starts what belongs in it. */
export function useLentTerminal(start: StartProgram): void {
  startProgram = start;
}

export function receiveLentProgram(frame: LentProgramFrame): void {
  const program = programs.get(frame.id);
  if (!program) return;
  if (frame.type === 'program_started') {
    program.pid = frame.pid;
    program.started.resolve();
    return;
  }
  programs.delete(frame.id);
  program.started.resolve();
  // Whoever awaits the start attaches its listeners first, as after an ordinary spawn.
  setImmediate(() => {
    if (frame.type === 'program_failed') {
      program.emit('error', Object.assign(new Error(frame.message), frame.code ? { code: frame.code } : {}));
      return;
    }
    program.exitCode = frame.exitCode;
    program.signalCode = frame.signal;
    program.emit('exit', frame.exitCode, frame.signal);
    program.emit('close', frame.exitCode, frame.signal);
  });
}

/** Starts a program that shares the terminal; null when this process owns its terminal itself. */
export async function startLentTerminalProgram(command: string, args: readonly string[], options: SpawnOptions): Promise<LentTerminalProgram | null> {
  if (!startProgram || options.stdio !== 'inherit') return null;
  const id = nextId++;
  const program = new LentTerminalProgram();
  programs.set(id, program);
  const env = options.env ?? process.env;
  startProgram(id, {
    command, args, windowsHide: options.windowsHide, windowsVerbatimArguments: options.windowsVerbatimArguments,
    cwd: options.cwd === undefined ? process.cwd() : String(options.cwd),
    env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
  });
  await program.started.promise;
  return program;
}
