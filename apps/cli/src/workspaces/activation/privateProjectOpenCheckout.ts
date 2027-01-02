import type { WorkspaceSyncRequestRowsV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { isDeepStrictEqual } from 'node:util';
import { basename } from 'node:path';
import { lstat } from 'node:fs/promises';
import { realpathWithAbsentSuffix } from '@/utils/path/physicalAncestorPath';
import { randomUUID } from 'node:crypto';
import type { OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol';
import type { HostAgentIsolationLaunchContext, HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { createAgentIsolationOperationContext } from '@/daemon/agentIsolation/agentIsolationSessionContext';
import { readAgentIsolationMemberWorkspaceRoot } from '@/daemon/agentIsolation/agentIsolationNativeIdentity';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { logger } from '@/ui/logger';
import { preparePrivateProjectCheckout, prepareProjectCheckoutWithinRoot, admitPrivateProjectCheckoutDestination, privateProjectCheckoutRefusal } from './privateProjectCheckout';
import { prepareWorkspaceCheckoutEffect } from './workspaceEffect';
import { readProjectAsMember } from './memberProjectInspection';
import { deriveScmHostingProviderConnectedAccountPurposeAuthorization } from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import { materializePrivateProjectCheckoutProcess, startPrivateProjectSyncProcess, startDaemonProjectCopySync } from './privateProjectCheckoutProcess';
import type { DaemonProjectCopyFiles, PrivateProjectNativeSync, PrivateProjectSyncEffectConfiguration, PrivateProjectSyncNetwork } from './privateProjectSyncEffect';
import type { PrepareWorkspaceSyncHandoffInput, WorkspaceSyncHandoffAdapter, WorkspaceSyncPrivateExecution } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import type { ActiveProjectAccountRowsSnapshot, ProjectAccountSessionCustody } from '@/workspaces/projectAccountRows';
import type { StoredCredentials } from '@/persistence';
import { createWorkspaceSyncRelationshipCredentialCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';

type OperationMaterial = ReturnType<Parameters<typeof createAgentIsolationOperationContext>[0]['readMaterial']>;
export type PrivateProjectCheckoutOpenRuntime = Readonly<{
  /** Parent-owned common native producer, also consumed by filesystem effects.
   * It returns the common owner's already-prepared context, never a snapshot
   * assembled by Workspace and never an Account bootstrap. */
  prepareNativeOperation(input: Readonly<{
    requesterIdentity: HostRequesterExecutionIdentity;
    requesterAccount?: RequesterAccountActionContext;
    retainedRequesterCustody?: ReturnType<NonNullable<RequesterAccountActionContext['retainCustody']>>;
    ingress?: RpcHandlerContext;
    readMaterial(): OperationMaterial;
    signal: AbortSignal;
  }>): Promise<Readonly<{
    agentIsolation: HostAgentIsolationLaunchContext;
    dispose(): Promise<void>;
    /** Existing exact-requester port captured by the same parent invocation.
     * Absence remains missing auth, never the daemon owner as a fallback. */
    connectedAccounts?: Pick<StablePluginConnectedAccountsOwner, 'getBinding' | 'listAccounts' | 'materialize'>;
    /** Host-only finite projection for an explicit Project-files Git Account. */
    prepareConnectedAccountOperationSelection?: ConnectedAccountPurposeBindingOwner['prepareOperationSelection'];
  }>>;
}>;

async function reportPrivateCheckoutCleanupFailure(cleanup: () => Promise<void>) {
  try { await cleanup(); }
  catch {
    logger.warnLocalFile('[Project Open] Cleanup failed', {
      code: 'workspace_private_checkout_cleanup_failed', phase: 'native_execution_cleanup',
    });
  }
}

/** Open's existing native invocation lifetime owns all captures here. The
 * accepted WorkspaceRef remains data, never native directory authority. */
export async function preparePrivateProjectOpenCheckout(input: Readonly<{
  runtime: PrivateProjectCheckoutOpenRuntime;
  /** Already placed by the Machine owner for a sealed Restricted Copy once. */
  daemonCopy?: Readonly<{ workspaceRoot: string; serverId: string }>;
  requesterAccount?: RequesterAccountActionContext;
  retainedRequesterCustody?: ReturnType<NonNullable<RequesterAccountActionContext['retainCustody']>>;
  ingress?: RpcHandlerContext;
  request: OpenProjectInputV1;
  /** Original decrypted Action input, before Project Open normalized its source. */
  admittedActionInput?: unknown;
  requesterIdentity: HostRequesterExecutionIdentity;
  workspaceRefs: readonly WorkspaceRefV1[];
  existingWorkspaceRefId?: string;
  stagedWorkspaceRefId?: string;
  /** Actual existing Action/native invocation key; no new identity is minted. */
  materializationKey: string;
  /** The folder reserved for an Agent's clone. Its place is the person's own folder, wherever it was reserved. */
  agentCheckoutName?: string;
  /** The person this computer is signed in for: their clone uses the Git sign-in their Agent uses here. */
  installedGitSignIn?: true;
  signal: AbortSignal;
  onEffectsIssued(): void;
}>) {
  const refuse = (): never => { throw privateProjectCheckoutRefusal(); };
  if (input.requesterIdentity.kind !== 'isolated' || !input.materializationKey) return refuse();
  const selected = input.requesterIdentity;
  const sync = input.request.materialization.kind === 'sync';
  const lifetime = new AbortController();
  let retained = false;
  const cancelOpen = () => { if (!retained) lifetime.abort(input.signal.reason); };
  input.signal.addEventListener('abort', cancelOpen, { once: true });
  if (input.signal.aborted) cancelOpen();
  const signal = sync ? lifetime.signal : input.signal;
  const releaseAccount = sync ? input.requesterAccount?.retain() : undefined;
  let live = true;
  const material = Object.freeze({ materializationKey: input.materializationKey,
    environment: Object.freeze({}), selectedMaterials: Object.freeze([]) });
  const daemonCopy = input.daemonCopy;
  const native = daemonCopy ? undefined : await input.runtime.prepareNativeOperation({ requesterIdentity: selected, requesterAccount: input.requesterAccount,
    ...(input.retainedRequesterCustody ? { retainedRequesterCustody: input.retainedRequesterCustody } : {}),
    ingress: input.ingress ? { ...input.ingress, signal } : undefined,
    readMaterial: () => live && !signal.aborted ? material : undefined, signal }).catch(async error => {
      input.signal.removeEventListener('abort', cancelOpen);
      await reportPrivateCheckoutCleanupFailure(async () => { await releaseAccount?.(); });
      throw error;
    });
  let retainedRegistry: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>> | undefined;
  let nativeSync: PrivateProjectNativeSync | undefined;
  try {
  const agentIsolation = native?.agentIsolation;
  const snapshot = agentIsolation?.read();
  const member = snapshot?.memberIdentity && snapshot.launch && native
    && isDeepStrictEqual(snapshot.memberIdentity.requester, selected.requester)
    ? { native, launch: snapshot.launch, root: await readAgentIsolationMemberWorkspaceRoot(snapshot.memberIdentity, undefined,
      { signal, daemonObservation: snapshot.daemonObservation }) } : undefined;
  const workspaceRoot = daemonCopy?.workspaceRoot ?? member?.root.workspaceRoot ?? refuse();
  const serverId = daemonCopy?.serverId ?? member?.root.identity.homeServerIdentityId ?? refuse();
  const prepareCheckout = (choice: Omit<Parameters<typeof preparePrivateProjectCheckout>[0], 'requesterIdentity' | 'memberRoot'>) =>
    member ? preparePrivateProjectCheckout({ ...choice, requesterIdentity: selected, memberRoot: member.root })
      : prepareProjectCheckoutWithinRoot({ ...choice, workspaceRoot, serverId, machineId: selected.requester.machineId });
  let request: OpenProjectInputV1 = input.agentCheckoutName !== undefined && input.request.materialization.kind === 'clone'
    ? { ...input.request, materialization: { ...input.request.materialization,
      destinationParentPath: workspaceRoot, destinationDirectoryName: input.agentCheckoutName } } : input.request;
  const materialization = request.materialization;
  if (daemonCopy && (materialization.kind !== 'sync' || materialization.workspaceAction.kind !== 'copy_once')) return refuse();
  const attach = materialization.kind === 'attach' && (input.request.source.kind === 'workspace' && !!input.existingWorkspaceRefId
    || input.request.source.kind === 'folder');
  const existing = (attach || sync) && !!input.existingWorkspaceRefId;
  const source = materialization.kind === 'worktree'
    ? prepareCheckout({ workspaceRefs: input.workspaceRefs,
      workspaceRefId: input.existingWorkspaceRefId ?? refuse(), createId: refuse }) : undefined;
  const prepared = prepareCheckout({
    workspaceRefs: input.workspaceRefs, ...(existing ? { workspaceRefId: input.existingWorkspaceRefId } : {}),
    ...(materialization.kind === 'sync' ? { destinationDirectoryName: basename(materialization.targetPath) } : {}),
    createId: () => materialization.kind === 'sync' ? (input.stagedWorkspaceRefId ?? randomUUID())
      : materialization.kind === 'clone' ? materialization.destinationDirectoryName
        : materialization.kind === 'worktree' ? (materialization.targetPath === undefined ? randomUUID() : basename(materialization.targetPath))
        : attach && input.request.source.kind === 'folder' ? basename(input.request.source.path) : refuse() });
  if (materialization.kind === 'worktree' && materialization.targetPath === undefined)
    request = { ...request, materialization: { ...materialization, targetPath: prepared.rootPath } };
  if (!attach) admitPrivateProjectCheckoutDestination({ prepared, materialization: request.materialization,
    reviewIdentity: { accountId: selected.requester.accountId, serverId,
      machineId: selected.requester.machineId } });
  if (daemonCopy) {
    // A requester-authored Project row does not confer access to an existing daemon folder.
    const exists = await lstat(prepared.rootPath).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (exists || await realpathWithAbsentSuffix(prepared.rootPath) !== prepared.rootPath) return refuse();
  }
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  retainedRegistry = lease;
  let assertPluginCurrent = () => {};
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (!live) throw privateProjectCheckoutRefusal('workspace_private_checkout_retired');
    assertPluginCurrent();
    // Common owner checks the captured material and held Machine policy.
    agentIsolation?.read();
  };
  const verifyCurrent = async () => {
    assertCurrent();
  };
  const installedAccounts = input.installedGitSignIn ? lease.registry.resolveConnectedAccountPurposeBindingOwner?.() ?? undefined : undefined;
  const connectedAccounts = input.installedGitSignIn ? installedAccounts : native?.connectedAccounts;
  const prepareOperationSelection = input.installedGitSignIn
    ? installedAccounts?.prepareOperationSelection?.bind(installedAccounts) : native?.prepareConnectedAccountOperationSelection;
  const prepareGitAccountSelection = async (effect: Awaited<ReturnType<typeof prepareWorkspaceCheckoutEffect>>['effect']) => {
    const gitAccount = input.request.materialization.kind === 'clone'
      ? input.request.materialization.gitAccount : undefined;
    if (!gitAccount) return undefined;
    const authorization = (effect.contributions.scmHostingProviders ?? [])
      .map(deriveScmHostingProviderConnectedAccountPurposeAuthorization)
      .filter(value => value !== null);
    const [scmAuthorization] = authorization;
    if (authorization.length !== 1 || !scmAuthorization || !prepareOperationSelection) return refuse();
    return await prepareOperationSelection({ ...scmAuthorization, account: gitAccount,
      operationId: prepared.workspaceRefId, signal: input.signal });
  };
  let disposal: Promise<void> | undefined;
  const release = () => disposal ??= (async () => {
    live = false;
    input.signal.removeEventListener('abort', cancelOpen);
    try { await nativeSync?.dispose(); }
    finally {
      lifetime.abort();
      try { await lease.release(); }
      finally { try { await native?.dispose(); } finally { await releaseAccount?.(); } }
    }
  })();
  return {
    prepared,
    /** The existing relationship owner takes the admitted native lifetime. */
    retainForRelationship() { assertCurrent(); retained = true; input.signal.removeEventListener('abort', cancelOpen); },
    release,
    async startSync(configuration: PrivateProjectSyncEffectConfiguration, network: PrivateProjectSyncNetwork, daemonFiles?: DaemonProjectCopyFiles) {
      if (!sync || nativeSync) return refuse();
      await verifyCurrent();
      const child = await prepareWorkspaceCheckoutEffect({ request: input.request, workspaceRefId: prepared.workspaceRefId,
        workspaceRoot, registry: lease.registry });
      assertPluginCurrent = child.assertCurrent;
      if (daemonCopy && daemonFiles) {
        await verifyCurrent();
        nativeSync = await startDaemonProjectCopySync({ effect: child.effect, daemonFiles, activeRegistry: lease.registry, signal,
          onEffectsIssued: input.onEffectsIssued, configuration, network });
      } else {
        if (!member || !agentIsolation) return refuse();
        nativeSync = await startPrivateProjectSyncProcess({ prepared, memberRoot: member.root, effect: child.effect,
          launch: { agentIsolation, requesterIdentity: selected, signal, assertCurrent },
          managedHappierBinaryPath: member.launch.managedHappierBinaryPath,
          connectedAccounts: member.native.connectedAccounts, verifyCurrent, onEffectsIssued: input.onEffectsIssued,
          configuration, network });
      }
      return nativeSync;
    },
    validateCurrentRows(workspaceRefs: readonly WorkspaceRefV1[]) {
      prepareCheckout({ workspaceRefs,
        destinationDirectoryName: prepared.destinationDirectoryName,
        ...(existing ? { workspaceRefId: prepared.workspaceRefId } : {}), createId: () => prepared.workspaceRefId });
    },
    async readProject<T>(read: () => Promise<T>): Promise<T> {
      if (!member || !agentIsolation) return refuse();
      return await readProjectAsMember({ agentIsolation, requesterIdentity: selected, workspaceRoot,
        root: prepared.rootPath, signal: input.signal, read });
    },
    async materialize() {
      await verifyCurrent();
      if (sync) {
        if (!nativeSync) return refuse();
        return nativeSync.inspectCheckout(input.request.subdir);
      }
      if (!member || !agentIsolation) return refuse();
      const child = await prepareWorkspaceCheckoutEffect({ request: attach
        ? { ...request, source: { kind: 'workspace', workspaceId: prepared.workspaceRefId } } : request,
        workspaceRefId: prepared.workspaceRefId,
        workspaceRoot,
        ...(attach ? { existingRootPath: prepared.rootPath } : source ? { existingRootPath: source.rootPath } : {}), registry: lease.registry });
      assertPluginCurrent = child.assertCurrent;
      const selection = await prepareGitAccountSelection(child.effect);
      const actionAuthorization = input.ingress?.callerInputAuthorization
        ?? input.ingress?.localActionContext?.externalActionExecutionAuthorization;
      try {
        return await materializePrivateProjectCheckoutProcess({ prepared, memberRoot: member.root, effect: child.effect,
          launch: { agentIsolation, requesterIdentity: selected, signal: input.signal, assertCurrent },
          managedHappierBinaryPath: member.launch.managedHappierBinaryPath,
          connectedAccounts: selection?.owner ?? connectedAccounts,
          ...(input.admittedActionInput && actionAuthorization ? { admittedAction: {
            authorization: actionAuthorization, input: input.admittedActionInput,
          } } : {}),
          verifyCurrent, onEffectsIssued: input.onEffectsIssued });
      } finally { selection?.dispose(); }
    },
    async dispose() { if (!retained) await release(); },
  };
  } catch (error) {
    live = false;
    input.signal.removeEventListener('abort', cancelOpen);
    lifetime.abort();
    await reportPrivateCheckoutCleanupFailure(async () => {
      try { await retainedRegistry?.release(); }
      finally { try { await native?.dispose(); } finally { await releaseAccount?.(); } }
    });
    throw error;
  }
}

/** Reconnect consumes the relationship owner's captured native requester. The
 * ordinary preparation owner still proves the persisted target's private root;
 * no new Open, Action admission or requester selection is manufactured. */
export async function recoverPrivateProjectSyncCheckout(input: Readonly<{
  runtime: PrivateProjectCheckoutOpenRuntime;
  requesterIdentity: HostRequesterExecutionIdentity;
  requesterAccount?: RequesterAccountActionContext;
  retainedRequesterCustody?: ReturnType<NonNullable<RequesterAccountActionContext['retainCustody']>>;
  ingress?: RpcHandlerContext;
  target: WorkspaceRefV1;
  relationship: WorkspaceSyncRelationshipV1;
  configuration: PrivateProjectSyncEffectConfiguration;
  network: PrivateProjectSyncNetwork;
  signal: AbortSignal;
  onEffectsIssued?(): void;
}>): Promise<Readonly<{ native: PrivateProjectNativeSync; release(): Promise<void> }>> {
  const { relationship, target } = input;
  const sourceWorkspaceRefId = target.id === relationship.betaWorkspaceRefId ? relationship.alphaWorkspaceRefId
    : target.id === relationship.alphaWorkspaceRefId ? relationship.betaWorkspaceRefId : null;
  if (!sourceWorkspaceRefId || input.requesterIdentity.kind !== 'isolated') throw privateProjectCheckoutRefusal();
  const selected = input.requesterIdentity;
  const prepared = await preparePrivateProjectOpenCheckout({ runtime: input.runtime,
    requesterIdentity: selected, requesterAccount: input.requesterAccount,
    ...(input.retainedRequesterCustody ? { retainedRequesterCustody: input.retainedRequesterCustody } : {}),
    ingress: input.ingress, workspaceRefs: input.configuration.snapshot.workspaceRefs, existingWorkspaceRefId: target.id,
    request: { serverId: input.configuration.serverId, machineId: input.configuration.machineId,
      source: { kind: 'workspace', workspaceId: sourceWorkspaceRefId },
      materialization: { kind: 'sync', targetPath: target.rootPath,
        workspaceAction: { kind: 'relationship', relationshipId: relationship.relationshipId, flushBeforeCommit: false } } },
    materializationKey: relationship.relationshipId, signal: input.signal,
    onEffectsIssued: input.onEffectsIssued ?? (() => {}),
  });
  try {
    const native = await prepared.startSync(input.configuration, input.network);
    return { native, release: prepared.release };
  } catch (error) {
    await reportPrivateCheckoutCleanupFailure(prepared.release);
    throw error;
  }
}

type PrivateProjectOpenCheckout = Awaited<ReturnType<typeof preparePrivateProjectOpenCheckout>>;

/** The one requester private Sync capture. The admitted member checkout runs
 * this operation's native Sync under the adapter's retained execution, keyed by
 * the operation. A relationship the operation creates takes the checkout's
 * native lifetime with the requester's relationship credentials. Project Open,
 * requester relationship create and the handoff TARGET capture use it. */
export async function retainPrivateSyncCapture(input: Readonly<{
  adapter: Pick<WorkspaceSyncHandoffAdapter, 'preparePrivateExecution'>;
  checkout: PrivateProjectOpenCheckout;
  syncInput: PrepareWorkspaceSyncHandoffInput;
  context?: RpcHandlerContext;
  snapshot: ActiveProjectAccountRowsSnapshot;
  credentials: StoredCredentials;
  executionIdentity: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }>;
  accountRowsCustody: ProjectAccountSessionCustody;
  relationshipCustody: Readonly<{ happyHomeDir: string; homeServerIdentityId: string;
    machineAdmission: Parameters<typeof createWorkspaceSyncRelationshipCredentialCustody>[0]['machineAdmission'];
    /** The permit for the link's other computer, which runs it again after a restart. */
    sourceAdmission?: Parameters<typeof createWorkspaceSyncRelationshipCredentialCustody>[0]['sourceAdmission'];
    readDeviceRows?(relationshipId: string): WorkspaceSyncRequestRowsV1 | null }>;
  /** Caller-owned continuations of the same execution (targets, snapshots, recovery). */
  execution?: Partial<Pick<WorkspaceSyncPrivateExecution, 'getSnapshot' | 'replaceSnapshot' | 'callTargetPhase'
    | 'recoverConflictResolutionAtTarget' | 'deviceRows'>>;
  assertTransferCurrent(): Promise<void>;
  onRelationshipRetained?(relationshipId: string, cleanupCredentialCustody: () => Promise<void>): void;
  release(): Promise<void>;
}>): Promise<WorkspaceSyncPrivateExecution> {
  const { adapter, checkout, executionIdentity, credentials, relationshipCustody } = input;
  if (!adapter.preparePrivateExecution) throw privateProjectCheckoutRefusal();
  return adapter.preparePrivateExecution({ ...input.execution, input: input.syncInput,
    ...(input.context ? { context: input.context } : {}), snapshot: input.snapshot, credentials, executionIdentity,
    accountRowsCustody: input.accountRowsCustody, assertTransferCurrent: input.assertTransferCurrent,
    createNativeSync: ({ configuration, network }) => checkout.startSync(configuration, network),
    retainRelationship: async relationshipId => {
      const workspaceSyncRows = relationshipCustody.readDeviceRows?.(relationshipId);
      const credentialCustody = await createWorkspaceSyncRelationshipCredentialCustody({ happyHomeDir: relationshipCustody.happyHomeDir,
        relationshipId, attribution: executionIdentity.requester, credentials, executionIdentity,
        homeServerIdentityId: relationshipCustody.homeServerIdentityId, machineAdmission: relationshipCustody.machineAdmission,
        ...(relationshipCustody.sourceAdmission ? { sourceAdmission: relationshipCustody.sourceAdmission } : {}),
        ...(workspaceSyncRows ? { workspaceSyncRows } : {}) });
      // The bound capture owns its member even when graph publication
      // succeeds but its acknowledgement is lost.
      checkout.retainForRelationship();
      input.onRelationshipRetained?.(relationshipId, credentialCustody.cleanup);
    },
    release: input.release,
  });
}
