import { processGenerationMatches } from '@happier-dev/cli-common/processInstance';
import type { findHappyProcessByPid } from './doctor';
import type { readProcessIdentityByPid } from './processIdentity';

type DoctorModule = typeof import('./doctor');
type ProcessIdentityModule = typeof import('./processIdentity');
type SessionRegistryModule = typeof import('./sessionRegistry');

let doctorPromise: Promise<DoctorModule> | undefined;
function loadDoctor(): Promise<DoctorModule> {
  return (doctorPromise ??= import('./doctor').catch((error) => {
    doctorPromise = undefined;
    throw error;
  }));
}

let processIdentityPromise: Promise<ProcessIdentityModule> | undefined;
function loadProcessIdentity(): Promise<ProcessIdentityModule> {
  return (processIdentityPromise ??= import('./processIdentity').catch((error) => {
    processIdentityPromise = undefined;
    throw error;
  }));
}

let sessionRegistryPromise: Promise<SessionRegistryModule> | undefined;
function loadSessionRegistry(): Promise<SessionRegistryModule> {
  return (sessionRegistryPromise ??= import('./sessionRegistry').catch((error) => {
    sessionRegistryPromise = undefined;
    throw error;
  }));
}

// IMPORTANT: keep this strict. A false positive here could cause us to adopt/kill an unrelated process.
export const ALLOWED_HAPPY_SESSION_PROCESS_TYPES = new Set([
  'daemon-spawned-session',
  'user-session',
  'dev-daemon-spawned',
  'dev-session',
]);

export async function isPidSafeHappySessionProcess(params: {
  pid: number;
  expectedProcessCommandHash?: string;
  expectedProcessStartTimeMs?: number;
}, dependencies: Readonly<{
  findHappyProcessByPidFn?: typeof findHappyProcessByPid;
  readProcessIdentityByPidFn?: typeof readProcessIdentityByPid;
}> = {}): Promise<boolean> {
  const expectedProcessCommandHash =
    params.expectedProcessCommandHash?.trim() ?? '';
  const expectedProcessStartTimeMs = params.expectedProcessStartTimeMs;
  if (!Number.isInteger(params.pid) || params.pid <= 0) {
    return false;
  }

  if (Number.isInteger(expectedProcessStartTimeMs) && (expectedProcessStartTimeMs ?? -1) >= 0) {
    const readIdentity = dependencies.readProcessIdentityByPidFn
      ?? (await loadProcessIdentity()).readProcessIdentityByPid;
    const processIdentity = await readIdentity(params.pid);
    return processGenerationMatches(
      expectedProcessStartTimeMs,
      processIdentity?.processStartTimeMs,
    );
  }

  if (!/^[a-f0-9]{64}$/.test(expectedProcessCommandHash)) return false;

  const readIdentity = dependencies.readProcessIdentityByPidFn
    ?? (await loadProcessIdentity()).readProcessIdentityByPid;
  const identity = await readIdentity(params.pid);
  const proc = dependencies.findHappyProcessByPidFn
    ? await dependencies.findHappyProcessByPidFn(params.pid)
    : identity && (await loadDoctor()).classifyHappyProcess({
      pid: identity.pid,
      name: identity.censusRow?.name,
      cmd: identity.command,
    });
  if (!proc
    || !ALLOWED_HAPPY_SESSION_PROCESS_TYPES.has(proc.type)
    || identity?.pid !== params.pid
    || !identity.command) {
    return false;
  }
  const { hashProcessCommand } = await loadSessionRegistry();
  return hashProcessCommand(identity.command) === expectedProcessCommandHash;
}
