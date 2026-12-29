import { readFile, rm } from 'node:fs/promises';

import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';

import { probeProcessLiveness } from '../../process/processLiveness.js';
import { resolveLocalRelayRuntimeDefaults } from '../relayRuntime.js';
import { readConfiguredPersonalHomeRuntimeLayout, resolvePersonalHomeRuntimeArtifactPaths } from './layout.js';

export type PersonalHomeAuthenticatedReadiness = Readonly<{
  authenticated: true;
  homeServerIdentityId: string;
  accountCount: number;
  sessionCount: number;
  /**
   * The server-owned H6 bootstrap outcome. Older startup receipts omit this
   * additive field; current Personal Home servers always publish it.
   */
  teamsBootstrapStatus?: 'ready' | 'setup_required' | 'teams_unavailable';
}>;

const DEFAULT_READINESS_WAIT_MS = 10_000;
const READINESS_POLL_MS = 100;

export function parsePersonalHomeAuthenticatedReadiness(value: unknown): PersonalHomeAuthenticatedReadiness | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Readonly<Record<string, unknown>>;
  if (Object.keys(record).some((key) => ![
    'authenticated',
    'homeServerIdentityId',
    'accountCount',
    'sessionCount',
    'teamsBootstrapStatus',
  ].includes(key))) return null;
  if (record.authenticated !== true) return null;
  const homeServerIdentityId = typeof record.homeServerIdentityId === 'string'
    ? record.homeServerIdentityId.trim()
    : '';
  const accountCount = record.accountCount;
  const sessionCount = record.sessionCount;
  const teamsBootstrapStatus = record.teamsBootstrapStatus;
  if (
    !homeServerIdentityId
    || !Number.isSafeInteger(accountCount)
    || Number(accountCount) < 1
    || !Number.isSafeInteger(sessionCount)
    || Number(sessionCount) < 0
    || (teamsBootstrapStatus !== undefined
      && teamsBootstrapStatus !== 'ready'
      && teamsBootstrapStatus !== 'setup_required'
      && teamsBootstrapStatus !== 'teams_unavailable')
  ) return null;
  return {
    authenticated: true,
    homeServerIdentityId,
    accountCount: Number(accountCount),
    sessionCount: Number(sessionCount),
    ...(teamsBootstrapStatus ? { teamsBootstrapStatus } : {}),
  };
}

function parseStartupReceipt(text: string): Readonly<{
  readiness: PersonalHomeAuthenticatedReadiness | null;
  homeServerIdentityId: string | null;
}> | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Readonly<Record<string, unknown>>;
  const pid = record.pid;
  if (!Number.isSafeInteger(pid) || Number(pid) < 1) return null;
  const liveness = probeProcessLiveness(Number(pid));
  if (liveness === 'absent') return null;
  const readiness = parsePersonalHomeAuthenticatedReadiness(record.personalHomeReadiness);
  return {
    readiness,
    homeServerIdentityId: liveness === 'alive'
      ? normalizeServerIdentityIdCapability(record.homeServerIdentityId ?? readiness?.homeServerIdentityId) ?? null
      : null,
  };
}

function readStartupReceiptOnce(path: string) {
  return readFile(path, 'utf8').then(parseStartupReceipt).catch(() => null);
}

/** Match a bound Home against the live startup receipts of the managed installations on this computer. */
export async function localRelayRuntimeHostsHome(homeDir: string, homeServerIdentityId: string): Promise<boolean> {
  const platform = process.platform;
  const layouts = await Promise.all((['user', 'system'] as const).flatMap(mode => PUBLIC_RELEASE_RING_IDS.map(async channel => {
    const defaults = await resolveLocalRelayRuntimeDefaults({ homeDir, platform, mode, channel });
    return readConfiguredPersonalHomeRuntimeLayout({ homeDir, platform, defaults }).catch(() => null);
  })));
  const paths = new Set(layouts.flatMap(layout => layout ? [resolvePersonalHomeRuntimeArtifactPaths(layout).startupReceiptPath] : []));
  const receipts = await Promise.all(Array.from(paths, readStartupReceiptOnce));
  return receipts.some(receipt => receipt?.homeServerIdentityId === homeServerIdentityId);
}

/** Reads the server-owned token-free readiness receipt. The caller removes the
 * previous receipt before activation, so only the newly started live process
 * can satisfy this attestation. */
export async function readPersonalHomeStartupReadiness(params: Readonly<{
  path: string;
  timeoutMs?: number;
}>): Promise<PersonalHomeAuthenticatedReadiness> {
  const deadline = Date.now() + (params.timeoutMs ?? DEFAULT_READINESS_WAIT_MS);
  while (Date.now() <= deadline) {
    const receipt = await readStartupReceiptOnce(params.path);
    if (receipt?.readiness) return receipt.readiness;
    await new Promise<void>((resolve) => setTimeout(resolve, READINESS_POLL_MS));
  }
  throw new Error('Personal Home authenticated readiness attestation did not arrive');
}

export async function removePersonalHomeStartupReadiness(path: string): Promise<void> {
  await rm(path, { force: true });
}
