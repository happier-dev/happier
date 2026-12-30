import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { AgentIsolationEffectPlanV1, MachineAgentIsolationStatusV1 } from '@happier-dev/protocol';
import type { MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { MACHINE_MEMBER_WORKSPACES_ROOT_V1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { inspectWorkspaceLocationWithScmWorkspace } from '@/scm/workspace/workspaceLocationInspection';
import { buildAgentIsolationProvisioningSteps, type AgentIsolationMemberRequester } from './provisioning';
import { readAgentIsolationMemberBindings } from './memberBindings';
import { buildAgentIsolationBootstrapRetirementObservations, buildUnobservedAgentIsolationBootstrapRetirement } from './bootstrapRetirement';
import type { AgentIsolationEffectDependencies } from './agentIsolationProvisioner';
import { buildAgentIsolationMemberCliRuntimeSteps } from './memberCliRuntime';

type UnavailableStatus = Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>;
type RequiredFactPrerequisite = Extract<NonNullable<UnavailableStatus['prerequisite']>, { reason: 'required_fact_unavailable' }>;
type WorkspaceFailure = NonNullable<Extract<import('@happier-dev/protocol').MachineAgentIsolationPreviewResultV1,
  { kind: 'unavailable' }>['workspaceFailure']>;
class WorkspaceAccessError extends Error {
  constructor(readonly failure: WorkspaceFailure) { super(failure.code); }
}
function workspaceAccessError(root: Readonly<{ rootId: string; path: string }>, error: unknown) {
  if (error instanceof WorkspaceAccessError) return error;
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : 'action_failed';
  return new WorkspaceAccessError({ workspaceId: root.rootId, path: root.path, code });
}
function unavailable(requiredFact: RequiredFactPrerequisite['requiredFact'], remedy: string): Extract<import('@happier-dev/protocol').MachineAgentIsolationPreviewResultV1, { kind: 'unavailable' }> {
  return { kind: 'unavailable' as const, status: { kind: 'unavailable', code: 'provisioning_unavailable',
    prerequisite: { reason: 'required_fact_unavailable', requiredFact, remedy } } satisfies UnavailableStatus };
}

/** The folders the shared Agent user works in. A folder in a member's own workspace is that member's:
 * the shared user gets no access to it, and a member launch checks it as that member. */
export function readSharedAgentWorkspaceRoots(effects: Pick<AgentIsolationEffectDependencies, 'readRoots'>) {
  return effects.readRoots()?.filter(root => !isCanonicalAbsolutePathInsideRoot(MACHINE_MEMBER_WORKSPACES_ROOT_V1, root.path)) ?? null;
}

/** Preparation decides its own missing facts before native CHECK can run. */
export async function resolveAgentIsolationEffectIntentResult(enabled: boolean, effects: AgentIsolationEffectDependencies,
  requesterIdentity?: AgentIsolationMemberRequester, retainedMemberUid?: number, memberProvisioning?: 'linuxUsersV1') {
  const sessionsToReplace = effects.readSessionsToReplace();
  if (!Number.isSafeInteger(sessionsToReplace) || sessionsToReplace < 0) return unavailable('session_inventory',
    'Restore the daemon Session inventory before reviewing isolation.');
  const bindingScope = !enabled ? effects.readMemberBindingScope?.() : null;
  const [memberInventory, daemon] = await Promise.all([
    bindingScope ? readAgentIsolationMemberBindings(bindingScope) : Promise.resolve(null),
    effects.elevation.observe().catch(() => null),
  ]);
  const memberBindings = memberInventory?.bindings ?? [];
  const retirementWarnings: NonNullable<AgentIsolationEffectPlanV1['retirement']> = !enabled && memberInventory?.coverage !== 'complete'
    ? [{ stepId: 'member-runas-inventory', kind: 'file', target: 'Managed member RunAs rules',
      observation: 'unknown', action: 'retain', reasonCode: 'native_check_unavailable',
      remedy: 'Restore the private member binding inventory and retry, or have an administrator inspect retained managed member RunAs rules.' }] : [];
  const memberBinaryPath = effects.memberCliRuntime?.executable;
  const sharedBinaryPath = effects.sharedCliRuntime?.executable;
  if (!daemon || daemon.daemonIdentity !== 'nonRoot' || daemon.daemonUid === null || daemon.daemonUid <= 0 || !daemon.daemonUsername || !daemon.daemonPrimaryGroup) {
    if (!enabled) return { kind: 'ready' as const, intent: { roots: [], ancestorAcls: [], sessionsToReplace, steps: [],
      retirement: [...buildUnobservedAgentIsolationBootstrapRetirement(effects.installedCli, memberBindings, memberBinaryPath), ...retirementWarnings] } };
    return unavailable('daemon_identity', 'Run the daemon as a named non-root OS user with a primary group, then review isolation.');
  }
  if (!enabled) {
    const retirementObservations = buildAgentIsolationBootstrapRetirementObservations({ daemonUsername: daemon.daemonUsername,
      daemonPrimaryGroup: daemon.daemonPrimaryGroup, binaryPath: effects.installedCli, sharedBinaryPath, memberBinaryPath, memberBindings });
    return { kind: 'ready' as const, intent: { roots: [], ancestorAcls: [], sessionsToReplace, daemonObservation: daemon,
      steps: retirementObservations.filter(step => step.kind === 'file' && step.state === 'absent'), retirementObservations, retirementWarnings } };
  }
  let runtimeSteps: MachineRecipeStepV1[] = [];
  const cliRuntime = requesterIdentity || memberProvisioning === 'linuxUsersV1' ? effects.memberCliRuntime : effects.sharedCliRuntime;
  if (cliRuntime) {
    await effects.prepareSyncEngine?.();
    try { runtimeSteps = await buildAgentIsolationMemberCliRuntimeSteps(cliRuntime); }
    catch { return { kind: 'unavailable' as const, status: { kind: 'unavailable', code: 'payload_not_accessible' } satisfies UnavailableStatus }; }
  }
  if (requesterIdentity) return { kind: 'ready' as const, intent: { roots: [], ancestorAcls: [], sessionsToReplace: 0, daemonObservation: daemon,
    steps: [...runtimeSteps, ...buildAgentIsolationProvisioningSteps({ daemonUsername: daemon.daemonUsername,
      daemonPrimaryGroup: daemon.daemonPrimaryGroup, binaryPath: effects.installedCli, memberBinaryPath,
      legacyPluginCodeRoot: effects.legacyPluginCodeRoot, requesterIdentity, retainedMemberUid })] } };
  const admitted = readSharedAgentWorkspaceRoots(effects);
  // A newly created server may have no Workspace yet. Only an unavailable
  // census is unknown; a known empty census still needs account/RunAs setup.
  if (!admitted) return unavailable('workspace_census',
    'Restore the Machine project/workspace subscription on its Home, then review isolation.');
  let workspace: Awaited<ReturnType<typeof readWorkspaceAccess>>;
  try { workspace = await readWorkspaceAccess(effects, admitted); }
  catch (error) {
    const result = unavailable('workspace_paths',
      'Restore access to the admitted Workspace, or forget its reference if it is no longer needed, then review isolation again.');
    return error instanceof WorkspaceAccessError ? { ...result, workspaceFailure: error.failure } : result;
  }
  const { roots, ancestorAcls } = workspace;
  const provisioningSteps = buildAgentIsolationProvisioningSteps({ daemonUsername: daemon.daemonUsername,
    daemonPrimaryGroup: daemon.daemonPrimaryGroup, binaryPath: effects.installedCli, sharedBinaryPath,
    legacyPluginCodeRoot: effects.legacyPluginCodeRoot });
  // An explicitly admitted shared Workspace still owns its required ancestry.
  // Do not give one native plan contradictory present/absent effects.
  const workspaceTraversalPaths = new Set(ancestorAcls.map(acl => acl.path));
  const steps = [
    ...runtimeSteps,
    ...provisioningSteps.filter(step => step.kind !== 'pathTraversal' || step.state !== 'absent' || !workspaceTraversalPaths.has(step.path)),
    ...ancestorAcls.map((acl, index) => ({ id: `ancestor-${index}`, kind: 'pathTraversal' as const, path: acl.path, agentUsername: 'happier-agent' })),
    ...roots.map(root => ({ id: `workspace-${root.rootId}`, kind: 'workspaceAccess' as const, path: root.path,
      group: 'happier-workspace', agentUsername: 'happier-agent' })),
  ];
  return { kind: 'ready' as const, intent: { roots, ancestorAcls, sessionsToReplace, steps, daemonObservation: daemon } };
}

async function readWorkspaceAccess(effects: AgentIsolationEffectDependencies,
  admitted: NonNullable<ReturnType<AgentIsolationEffectDependencies['readRoots']>>) {
  const protectedRoots = await Promise.all((effects.protectedRoots ?? []).map(async path => {
    try { return await realpath(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path; throw error; }
  }));
  const roots = (await Promise.all(admitted.map(async root => {
    if (!root.rootId || !root.path) throw new Error('workspace_path_invalid');
    try {
      if (!isAbsolute(root.path)) throw new WorkspaceAccessError({
        workspaceId: root.rootId, path: root.path, code: 'workspace_path_invalid' });
      const path = await realpath(root.path);
      if (path === dirname(path) || protectedRoots.some(protectedRoot => isCanonicalAbsolutePathInsideRoot(protectedRoot, path)
        || isCanonicalAbsolutePathInsideRoot(path, protectedRoot))) throw new WorkspaceAccessError({
          workspaceId: root.rootId, path: root.path, code: 'workspace_path_protected' });
      if (!(await lstat(path)).isDirectory()) throw new WorkspaceAccessError({
        workspaceId: root.rootId, path: root.path, code: 'workspace_not_directory' });
      const gitMetadata = await lstat(join(path, '.git')).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (gitMetadata?.isFile()) {
        const location = await inspectWorkspaceLocationWithScmWorkspace({ candidatePath: path, registry: effects.scmRegistry });
        const commonDir = location?.checkoutDiscovery.find(entry => entry.kind === 'git_worktree')?.repositoryIdentityPath;
        if (!commonDir || !await realpath(commonDir).catch(() => null)) {
          throw new WorkspaceAccessError({ workspaceId: root.rootId, path, code: 'workspace_git_metadata_unavailable' });
        }
      }
      return { rootId: root.rootId, path };
    } catch (error) {
      // One deleted folder doesn't stop Agents in the others. A launch in it is still refused.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw workspaceAccessError(root, error);
    }
  }))).filter(root => root !== null);
  roots.sort((left, right) => left.rootId.localeCompare(right.rootId) || left.path.localeCompare(right.path));
  const uniqueAncestors = new Map<string, (typeof roots)[number]>();
  for (const root of roots) {
    for (let path = dirname(root.path); path !== dirname(path); path = dirname(path)) {
      if (!uniqueAncestors.has(path)) uniqueAncestors.set(path, root);
    }
  }
  const ancestorEntries = [...uniqueAncestors.entries()];
  const ancestorStats = await Promise.allSettled(ancestorEntries.map(([path]) => lstat(path)));
  const ancestors = new Set<string>();
  for (let index = 0; index < ancestorEntries.length; index += 1) {
    const [path, root] = ancestorEntries[index]!;
    const outcome = ancestorStats[index]!;
    if (outcome.status === 'rejected') throw workspaceAccessError(root, outcome.reason);
    const stat = outcome.value;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw workspaceAccessError(root, new WorkspaceAccessError({
        workspaceId: root.rootId, path: root.path, code: 'workspace_ancestor_invalid' }));
    }
    if (!(stat.mode & 0o001)) ancestors.add(path);
  }
  const ancestorAcls = [...ancestors].sort().map(path => ({ path, add: 'x' as const }));
  return { roots, ancestorAcls };
}
