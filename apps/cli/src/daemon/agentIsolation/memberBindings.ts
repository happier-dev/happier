import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createMachineSetupNativeBackend, type MachineSetupBackend } from '@happier-dev/cli-common/machineSetup';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { MACHINE_MEMBER_WORKSPACES_ROOT_V1, readMachineMemberHomeRelativePathV1, readMachineMemberWorkspaceRelativePathV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { deriveAgentIsolationMemberIdentity, type AgentIsolationMemberIdentity } from './provisioning';
import type { HostRequesterExecutionIdentity } from './agentIsolationLaunchPolicy';
import { observeAgentIsolationMemberNativeIdentity, readAgentIsolationNativeIdentity,
  type AgentIsolationMemberNativeIdentity, type AgentIsolationMemberNativeIdentityInput } from './agentIsolationNativeIdentity';

const bindingSchema = z.object({
  homeServerIdentityId: z.string().min(1), accountId: z.string().min(1), machineId: z.string().min(1), installationId: z.string().min(1),
  username: z.string().regex(/^hpm-[a-f0-9]{24}$/u), uid: z.number().int().positive(), home: z.string().min(1),
}).strict();
export type AgentIsolationMemberBinding = z.infer<typeof bindingSchema>;
export type AgentIsolationMemberBindingScope = Readonly<{
  activeServerDir: string; homeServerIdentityId: string; machineId: string; installationId: string;
}>;
const unavailable = (cause?: unknown) => new PluginError({ code: 'agent_isolation_unavailable',
  message: 'The requester identity binding is unavailable', retryable: false,
  details: { reason: 'requester_authority_unavailable', phase: 'native_identity_binding' } }, { cause });

/** Persisted reverse association is a host projection, never a Machine access grant. */
export function projectAgentIsolationMemberBinding(value: AgentIsolationMemberBinding): AgentIsolationMemberIdentity {
  return deriveAgentIsolationMemberIdentity({ homeServerIdentityId: value.homeServerIdentityId,
    requester: { serverId: value.homeServerIdentityId, accountId: value.accountId, machineId: value.machineId, installationId: value.installationId } });
}

function requireMatch(value: AgentIsolationMemberBinding, observed: AgentIsolationMemberNativeIdentity): void {
  const expected = projectAgentIsolationMemberBinding(value);
  if (expected.digest !== observed.digest || expected.username !== value.username || expected.home !== value.home
    || value.username !== observed.username || value.uid !== observed.agentUid || value.home !== observed.home) throw unavailable();
}

async function privateRoot(activeServerDir: string, create: boolean): Promise<string> {
  if (await realpath(activeServerDir) !== activeServerDir) throw unavailable();
  let current = activeServerDir;
  for (const name of ['agent-isolation', 'members']) {
    current = join(current, name);
    if (create) await mkdir(current, { mode: 0o700 }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    });
    const state = await lstat(current);
    if (!state.isDirectory() || state.isSymbolicLink() || state.uid !== process.getuid?.() || (state.mode & 0o7777) !== 0o700) throw unavailable();
  }
  return current;
}

async function readBinding(root: string, name: string): Promise<AgentIsolationMemberBinding> {
  const file = await open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const state = await file.stat();
    if (!state.isFile() || state.uid !== process.getuid?.() || (state.mode & 0o7777) !== 0o600) throw unavailable();
    const value = bindingSchema.parse(JSON.parse(await file.readFile('utf8')));
    const expected = projectAgentIsolationMemberBinding(value);
    if (name !== `${expected.digest}.json` || expected.username !== value.username || expected.home !== value.home) throw unavailable();
    return value;
  } finally { await file.close(); }
}

/** Provisioning commits only after native validation. An exact retry writes nothing. */
export async function writeAgentIsolationMemberBinding(activeServerDir: string, observed: AgentIsolationMemberNativeIdentity): Promise<void> {
  try {
    const value = bindingSchema.parse({ homeServerIdentityId: observed.homeServerIdentityId, accountId: observed.requester.accountId,
      machineId: observed.requester.machineId, installationId: observed.requester.installationId,
      username: observed.username, uid: observed.agentUid, home: observed.home });
    requireMatch(value, observed);
    const root = await privateRoot(activeServerDir, true), name = `${observed.digest}.json`;
    // Existing setup-operation admission serializes this commit. Retained
    // private files reserve UIDs even when their OS account is absent. Ordinary
    // launch readers use the exact binding and never perform this cold scan.
    const bindingNames: string[] = [];
    for (const existingName of await readdir(root)) {
      // writeJsonAtomic's uncommitted staging files can survive process loss.
      // They are not retained binding authority; preserve them for recovery.
      if (/^\.tmp-[1-9]\d*--?\d+-[a-f0-9]*\.json$/u.test(existingName)) continue;
      if (!/^[a-f0-9]{64}\.json$/u.test(existingName)) throw unavailable();
      bindingNames.push(existingName);
    }
    const existingBindings = await Promise.all(bindingNames.map(async (existingName) => ({
      existingName,
      existing: await readBinding(root, existingName),
    })));
    let ownBinding = false;
    for (const { existingName, existing } of existingBindings) {
      if (existingName === name) { requireMatch(existing, observed); ownBinding = true; }
      else if (existing.uid === value.uid) throw unavailable();
    }
    if (ownBinding) return;
    await writeJsonAtomic(join(root, name), value);
  } catch (cause) { throw unavailable(cause); }
}

/** Reuse the launch's single native observation instead of performing another lookup. */
export async function readAgentIsolationMemberBinding(activeServerDir: string, observed: AgentIsolationMemberNativeIdentity): Promise<AgentIsolationMemberBinding | null> {
  try {
    const root = await privateRoot(activeServerDir, false), value = await readBinding(root, `${observed.digest}.json`);
    requireMatch(value, observed);
    return value;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw unavailable(cause);
  }
}

/** Launch/material/readiness demand consumes the committed host projection.
 * Native setup itself observes before committing, so it uses the native reader
 * directly. Reuse this observation for UID/home/socket/material preparation.
 */
export async function readAgentIsolationMemberLaunchIdentity(input: AgentIsolationMemberNativeIdentityInput & Readonly<{ activeServerDir: string }>,
  backend?: Pick<MachineSetupBackend, 'observe'>,
): Promise<AgentIsolationMemberNativeIdentity> {
  const requester = input.requesterIdentity.requester;
  const binding = await readAgentIsolationMemberBindingForAccount({ activeServerDir: input.activeServerDir,
    homeServerIdentityId: input.requesterIdentity.homeServerIdentityId,
    machineId: requester.machineId, installationId: requester.installationId }, requester.accountId);
  if (!binding) throw new PluginError({ code: 'member_not_prepared',
    message: 'Private execution will be prepared when you install or start an Agent', retryable: false });
  const observed = await readAgentIsolationNativeIdentity({ ...input, expectedUid: binding.uid }, backend);
  requireMatch(binding, observed);
  return observed;
}

/** Exact reverse association for access-loss recovery, with no launch authority. */
export async function readAgentIsolationMemberBindingForAccount(scope: AgentIsolationMemberBindingScope, accountId: string): Promise<AgentIsolationMemberBinding | null> {
  try {
    const expected = deriveAgentIsolationMemberIdentity({ homeServerIdentityId: scope.homeServerIdentityId,
      requester: { serverId: scope.homeServerIdentityId, accountId, machineId: scope.machineId, installationId: scope.installationId } });
    const root = await privateRoot(scope.activeServerDir, false);
    return await readBinding(root, `${expected.digest}.json`);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw unavailable(cause);
  }
}

/** The committed member placement for this lexical path. The calling owner can also
 * ask for the admitted Account's own private home. */
export async function readAgentIsolationMemberRequesterForWorkspacePath(scope: AgentIsolationMemberBindingScope,
  path: string, ownHomeAccountId?: string): Promise<Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }> | null> {
  let digest: string;
  if (readMachineMemberWorkspaceRelativePathV1(path) !== null) {
    digest = path.slice(MACHINE_MEMBER_WORKSPACES_ROOT_V1.length + 1).split('/')[0];
  } else {
    if (!ownHomeAccountId || readMachineMemberHomeRelativePathV1(path) === null) return null;
    const owner = deriveAgentIsolationMemberIdentity({ homeServerIdentityId: scope.homeServerIdentityId,
      requester: { serverId: scope.homeServerIdentityId, accountId: ownHomeAccountId,
        machineId: scope.machineId, installationId: scope.installationId } });
    if (!isCanonicalAbsolutePathInsideRoot(owner.home, path)) return null;
    digest = owner.digest;
  }
  try {
    const value = await readBinding(await privateRoot(scope.activeServerDir, false), `${digest}.json`);
    if (value.homeServerIdentityId !== scope.homeServerIdentityId || value.machineId !== scope.machineId
      || value.installationId !== scope.installationId) throw unavailable();
    return { kind: 'isolated', requester: projectAgentIsolationMemberBinding(value).requester, separationRequired: true };
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw unavailable(cause);
  }
}

/** Cold inventory of existing private projections, never an Account/Team roster. */
export async function readAgentIsolationMemberBindings(scope: AgentIsolationMemberBindingScope
): Promise<Readonly<{ bindings: readonly AgentIsolationMemberBinding[]; coverage: 'complete' | 'unknown' }>> {
  const bindings: AgentIsolationMemberBinding[] = [];
  let coverage: 'complete' | 'unknown' = 'complete';
  let root: string, names: string[];
  try { root = await privateRoot(scope.activeServerDir, false); names = await readdir(root); }
  catch (error) { return { bindings, coverage: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'complete' : 'unknown' }; }
  const results = await Promise.all(names.map(async (name) => {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) return null;
    try {
      const value = await readBinding(root, name);
      if (value.homeServerIdentityId !== scope.homeServerIdentityId || value.machineId !== scope.machineId
        || value.installationId !== scope.installationId) return null;
      return value;
    } catch { return null; }
  }));
  for (const value of results) {
    if (value) bindings.push(value);
    else coverage = 'unknown';
  }
  return { bindings, coverage };
}

/** Reconnect qualifies inventory for launch; retirement only withdraws exact files. */
export async function readProvisionedRequesterAccounts(scope: AgentIsolationMemberBindingScope,
  backend: Pick<MachineSetupBackend, 'observe'> = createMachineSetupNativeBackend(),
): Promise<Readonly<{ accountIds: readonly string[]; coverage: 'complete' | 'unknown' }>> {
  const inventory = await readAgentIsolationMemberBindings(scope);
  let coverage = inventory.coverage;
  const matched = await Promise.all(inventory.bindings.map(async (value) => {
    try {
      const observed = await observeAgentIsolationMemberNativeIdentity(projectAgentIsolationMemberBinding(value), { expectedUid: value.uid }, backend);
      requireMatch(value, observed);
      return true;
    } catch { return false; }
  }));
  if (matched.some(ok => !ok)) coverage = 'unknown';
  return { accountIds: [...new Set(inventory.bindings.map(value => value.accountId))].sort(), coverage };
}
