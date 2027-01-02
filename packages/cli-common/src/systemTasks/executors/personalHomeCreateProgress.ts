import { SYSTEM_TASK_PROTOCOL_VERSION } from '@happier-dev/protocol/system/tasks/spec';
import type { SystemTaskEvent } from '@happier-dev/protocol';

import { DATABASE_UPGRADE_STEP_ID } from '../../firstPartyRuntime/databaseUpgradeProgress.js';

// Older guest binaries ignore this private opt-in and still return the create JSON envelope.
export const PERSONAL_HOME_CREATE_SYSTEM_TASK_STREAM_ENV = 'HAPPIER_HOME_CREATE_SYSTEM_TASK_STREAM';

const stepMessages = new Map([
  ['personal_home.acquire', 'Getting the Home program'],
  ['personal_home.verify_payload', 'Checking the Home program'],
  ['personal_home.unpack_payload', 'Unpacking the Home program'],
  ['relay.install', 'Installing the Home'],
  [DATABASE_UPGRADE_STEP_ID, 'Preparing the Home database'],
  ['relay.start', 'Starting the Home'],
  ['personal_home.close_signup', 'Closing sign-up'],
  ['personal_home.register_computer', 'Setting up this computer for the Home'],
  ['daemon_install', 'Setting up background service'],
]);

export type PersonalHomeCreateProgress = Readonly<{ type: 'progress'; stepId: string; tsMs: number; message: string }>;
export type PersonalHomeCreateProgressReporter = (event: Pick<SystemTaskEvent, 'type' | 'stepId' | 'tsMs'>) => void;

function projectCreateProgress(event: Pick<SystemTaskEvent, 'type' | 'stepId' | 'tsMs'>): PersonalHomeCreateProgress | null {
  if (event.type !== 'progress' || !event.stepId || !Number.isSafeInteger(event.tsMs) || event.tsMs < 0) return null;
  const message = stepMessages.get(event.stepId);
  return message ? { type: 'progress', stepId: event.stepId, tsMs: event.tsMs, message } : null;
}

export function buildPersonalHomeCreateProgressEvent(event: Parameters<PersonalHomeCreateProgressReporter>[0]): SystemTaskEvent | null {
  const progress = projectCreateProgress(event);
  return progress ? { protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, taskId: 'personal-home-create', ...progress } : null;
}

function readEventFrame(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const frame = value as Record<string, unknown>;
    return frame.type === 'progress' || ('protocolVersion' in frame && 'taskId' in frame && 'type' in frame) ? frame : null;
  } catch {
    return null;
  }
}

/** Progress is out of band from the existing result and failure parsers. */
export function filterPersonalHomeCreateStdout(stdout: string): string {
  return stdout.split('\n').filter(line => !readEventFrame(line)).join('\n');
}

export function createPersonalHomeCreateProgressReader(onProgress: (progress: PersonalHomeCreateProgress) => void) {
  let partialLine = '';
  const consumeLine = (line: string) => {
    const frame = readEventFrame(line);
    // Project before validation so no guest-controlled message, data or task ID can cross.
    if (!frame || frame.protocolVersion !== SYSTEM_TASK_PROTOCOL_VERSION || frame.type !== 'progress'
      || typeof frame.stepId !== 'string' || typeof frame.tsMs !== 'number') return;
    const progress = projectCreateProgress({ type: frame.type, stepId: frame.stepId, tsMs: frame.tsMs });
    if (progress) onProgress(progress);
  };
  return {
    onChunk(text: string) {
      const lines = (partialLine + text).split('\n');
      partialLine = lines.pop() ?? '';
      for (const line of lines) consumeLine(line);
    },
    finish() { consumeLine(partialLine); },
  };
}
