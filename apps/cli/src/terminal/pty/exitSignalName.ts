import { constants } from 'node:os';

/** A PTY reports the ending signal by number; people and failure details read its name. */
export function readPtyExitSignalName(signal: number): string {
  return Object.entries(constants.signals).find(([, value]) => value === signal)?.[0] ?? String(signal);
}

export function readPtyExitSignalNumber(signal: NodeJS.Signals): number {
  return constants.signals[signal];
}
