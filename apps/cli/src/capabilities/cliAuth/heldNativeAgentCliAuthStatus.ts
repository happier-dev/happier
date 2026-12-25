import { stat } from 'node:fs/promises';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { resolveConfiguredNativeHomePath, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';

import { detectNativeAgentCliAuthStatus } from './detectNativeAgentCliAuthStatus';
import { resolveNativeAgentCliAuthPaths } from './resolveNativeAgentCliAuthPaths';
import type { CliAuthStatus } from './types';

type Probe = Parameters<typeof detectNativeAgentCliAuthStatus>[0];
type HeldStatus = Pick<CliAuthStatus, 'state' | 'reason' | 'signInRequired' | 'cloudSupport' | 'cloudPayerScope' | 'checkedAt'>;

/**
 * The daemon's held "Agent signed in" fact (P03 S4).
 *
 * A native auth probe spawns the Agent CLI (72–132 ms for `claude auth status`), so a
 * signed-in observation is held in memory for the next spawn with the same identity:
 * Agent, resolved CLI path, the binary's stat identity (a replaced or updated CLI is
 * observed again), the credential-bearing config dir, and which declared auth variables
 * are present (names only). No secret value or anything derived from one is part of the
 * key, and nothing here is persisted or logged.
 *
 * Answers are held until the Agent's sign-in state changes on disk, where its cliAuth hook declares
 * that state observable (`signInState`: home-relative paths, and the platforms where sign-in really
 * writes them): the stat metadata (never contents) of those paths, re-rooted under the resolved
 * native home when an override (e.g. CLAUDE_CONFIG_DIR) moves it. A terminal sign-in or sign-out
 * writes there, so the next read checks again at once (P03 ORCH decision). Signed-out and unknown
 * (a CLI that does not answer its status probe, a timeout) are held only there. Where nothing is
 * declared for this platform (e.g. a macOS Keychain or other OS credential store sign-in), signed-in
 * is held per binary and signed-out/unknown are checked on every read.
 */
/** State and when it was observed: no account label, email or other identifying probe output. */
const heldAuthBySlot = new Map<string, Readonly<{
  binary: string;
  signInState: string | null;
  status: HeldStatus;
}>>();

const activeAuthBySlot = new Map<string, Set<Readonly<{
  binary: string | null;
  signInState: string | null;
  probe: Probe;
  status: Promise<HeldStatus | null>;
}>>>();

function projectHeldStatus(status: CliAuthStatus): HeldStatus {
  return { state: status.state, checkedAt: status.checkedAt,
    ...(status.reason ? { reason: status.reason } : {}),
    ...(status.signInRequired === false ? { signInRequired: false } : {}),
    ...(status.cloudSupport ? { cloudSupport: status.cloudSupport } : {}),
    ...(status.cloudPayerScope ? { cloudPayerScope: status.cloudPayerScope } : {}) };
}

function sameProbe(left: Probe, right: Probe): boolean {
  if (!left.authSpec || left.authSpec !== right.authSpec || left.cwd !== right.cwd || left.timeoutMs !== right.timeoutMs) return false;
  const leftEnv = left.processEnv;
  const rightEnv = right.processEnv;
  if (!leftEnv || !rightEnv) return false;
  if (leftEnv === rightEnv) return true;
  const names = Object.keys(leftEnv);
  return names.length === Object.keys(rightEnv).length
    && names.every(name => Object.hasOwn(rightEnv, name) && leftEnv[name] === rightEnv[name]);
}

export async function readHeldNativeAgentCliAuthStatus(params: Probe & Readonly<{
  /** The Agent's declared native home; the credential-bearing config dir defaults to HOME. */
  nativeHome?: Parameters<typeof resolveConfiguredNativeHomePath>[0];
  /** Declared auth environment variable names; only their presence joins the key. */
  authEnvironmentVariables: readonly string[];
  /** An explicit refresh probes even a held signed-in fact, and records what it observes. */
  fresh?: boolean;
  /** Launch admission needs a probe that can decide for the effective child. */
  forLaunch?: true;
}>): Promise<CliAuthStatus | null> {
  if (params.forLaunch && params.authSpec === undefined) {
    return await readCurrentCatalogHook(params.agentId, async (entry) =>
      readHeldNativeAgentCliAuthStatus({ ...params, authSpec: await entry.getCliAuthSpec?.() ?? null })
    ).catch(() => null);
  }
  if (params.authSpec?.observesLocalCredentials) {
    return params.forLaunch ? null : await detectNativeAgentCliAuthStatus(params);
  }
  if (params.nativeExecution) return await detectNativeAgentCliAuthStatus(params);
  const env = params.processEnv ?? {};
  const presentAuthVariables = params.authEnvironmentVariables.filter((name) => Boolean(env[name]?.trim())).sort();
  const slot = JSON.stringify([params.agentId, params.resolvedPath, readConfigDir(params.nativeHome, env), presentAuthVariables, ...(params.sessionSource ? [params.sessionSource] : [])]);
  const binary = await stat(params.resolvedPath)
    .then((file) => `${file.size}:${file.mtimeMs}:${file.ino}`)
    .catch(() => null);
  const readState = () => readSignInState(params.authSpec?.signInState, params.nativeHome, env);
  const signInState = await readState();
  const held = heldAuthBySlot.get(slot);
  if (!params.fresh && binary !== null && held?.binary === binary && held.signInState === signInState) {
    return { ...held.status };
  }
  const { nativeHome: _nativeHome, authEnvironmentVariables: _authEnvironmentVariables, fresh: _fresh,
    forLaunch: _forLaunch, ...probeInput } = params;
  const probe = { ...probeInput, cwd: probeInput.cwd ?? sessionWorkingDirectory() };
  const active = activeAuthBySlot.get(slot) ?? new Set();
  for (const pending of active) {
    if (pending.binary === binary && pending.signInState === signInState && sameProbe(pending.probe, probe)) {
      const status = await pending.status;
      return status ? { ...status } : null;
    }
  }
  const result = detectNativeAgentCliAuthStatus(probe);
  const pending = { binary, signInState, probe, status: result.then(status => status && projectHeldStatus(status)) };
  active.add(pending);
  activeAuthBySlot.set(slot, active);
  try {
    const status = await result;
    // Hold only an answer bracketed by the same sign-in state, and signed-out/unknown only when that state is knowable.
    const holdable = status?.state === 'logged_in'
      || ((status?.state === 'logged_out' || status?.state === 'unknown') && signInState !== null);
    if (binary !== null && holdable && await readState() === signInState) {
      heldAuthBySlot.set(slot, { binary, signInState, status: projectHeldStatus(status) });
    } else heldAuthBySlot.delete(slot);
    return status;
  } finally {
    active.delete(pending);
    if (active.size === 0) activeAuthBySlot.delete(slot);
  }
}

function statMetadata(info: Readonly<{ ino: number; size: number; mtimeMs: number }> | null): unknown {
  return info ? [info.ino, info.size, info.mtimeMs] : null;
}

/**
 * Stat metadata of the Agent's declared sign-in state; null when nothing is declared observable on
 * this platform. Paths under the default native home are re-rooted under the resolved one.
 */
async function readSignInState(
  declared: Readonly<{ paths: readonly string[]; platforms: readonly NodeJS.Platform[] }> | undefined,
  nativeHome: Parameters<typeof resolveConfiguredNativeHomePath>[0] | undefined,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  if (!declared || declared.paths.length === 0 || !declared.platforms.includes(platform)) return null;
  let locations: readonly string[];
  try { locations = resolveNativeAgentCliAuthPaths(declared.paths, nativeHome, env); }
  catch { return null; }
  const facts = await Promise.all([...new Set(locations)].sort().map(async (location) => [location,
    statMetadata(await stat(location).catch(() => null))]));
  return JSON.stringify(facts);
}

function readConfigDir(
  nativeHome: Parameters<typeof resolveConfiguredNativeHomePath>[0] | undefined,
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (!nativeHome) return resolveHomeDirFromEnvironment(env);
  try {
    return resolveConfiguredNativeHomePath(nativeHome, env);
  } catch {
    // A malformed override is the Agent's own launch problem; it still names a distinct dir.
    return JSON.stringify([nativeHome.sourceEnvironmentKey, nativeHome.environmentKey, ...(nativeHome.fallbackEnvironmentKeys ?? [])]
      .map((key) => (key ? env[key] ?? null : null)));
  }
}
