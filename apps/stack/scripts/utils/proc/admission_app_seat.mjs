import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sourceRuntimeProducerBuildLockPath } from '../../runtime/shared/runtime_paths.mjs';

const appSeatUnit = /^app-seat-([a-z0-9]+(?:-[a-z0-9]+)*)-(?:server|metro)\.service$/u;

export function isAppSeatAdmissionUnit(unit) {
  const label = typeof unit === 'string' ? appSeatUnit.exec(unit)?.[1] : undefined;
  return label !== undefined && label.length <= 40;
}

export const APP_SEAT_BINDING_SUFFIX = '.app-seat';
export const appSeatAdmissionBinding = address => address + APP_SEAT_BINDING_SUFFIX;

// app-seat-admission.mjs uses <target>/app-seats as repoDir. Home and paired
// launches build their server under the matching <target>/stack-state stack.
export function appSeatProducerLock({ appSeatUnit, repoDir }) {
  const suffix = '-server.service';
  if (!appSeatUnit?.endsWith(suffix)) return;
  const stack = join(dirname(repoDir), 'stack-state', appSeatUnit.slice(0, -suffix.length));
  return { kind: 'workspace', path: sourceRuntimeProducerBuildLockPath(stack) };
}

export function readAppSeatAdmissionUnit(pid) {
  const uid = process.getuid();
  const prefix = `/user.slice/user-${uid}.slice/user@${uid}.service/happier.slice/happier-qa.slice/`;
  try {
    const path = readFileSync(`/proc/${pid}/cgroup`, 'utf8').match(/^0::(.*)$/mu)?.[1];
    if (path?.startsWith(prefix)) {
      const unit = path.slice(prefix.length).split('/', 1)[0];
      if (isAppSeatAdmissionUnit(unit)) return unit;
    }
  } catch {}
}

// These controller-streamed launchers are still active or queued on workers.
// The retained process argv preserves its exact launcher and owned seat.
// Remove this adapter once the 7aa8e3084bea and 82b1c6dee448 cohorts drain.
const retainedLaunchers = new Set([
  '12ab5d27c663dac350cc5651b6cbed696c166b148183e1d33f96987e7422ee7e',
  '4725780ef66300f77a324348cd615919addfde27d5b4308bf95c2abb524c358a',
]);

export function readRetainedAppSeatAdmissionUnit(pid) {
  try {
    const [, type, flag, source, ...argv] = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    if (type !== '--input-type=module' || flag !== '-e' || !retainedLaunchers.has(createHash('sha256').update(source).digest('hex'))) return;
    const [, , , , , mode, label] = argv[0] === '--' ? argv.slice(1) : argv;
    if (!['home', 'app', 'both'].includes(mode) || typeof label !== 'string') return;
    const unit = `app-seat-${label}-${mode === 'app' ? 'metro' : 'server'}.service`;
    if (isAppSeatAdmissionUnit(unit)) return unit;
  } catch {}
}
