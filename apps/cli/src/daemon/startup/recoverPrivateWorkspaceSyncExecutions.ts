import { resolveWorkspaceSyncRelationshipEndpointRoles, resolveWorkspaceSyncExecutionMachineIdV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { isManagedWorkspaceRefV2, type ManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkspaceRefV1, WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol';
import type { ActiveProjectAccountRowsSnapshot, ProjectAccountSessionCustody } from '@/workspaces/projectAccountRows';
import type { WorkspaceSyncHandoffAdapter, WorkspaceSyncPrivateExecution } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import type { StoredCredentials } from '@/persistence';
import type { HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { resolveWorkspaceRefById } from '@/workspaces/workspaceRefsV1';
import { resolveWorkspaceRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { recoverPrivateProjectSyncCheckout, type PrivateProjectCheckoutOpenRuntime } from '@/workspaces/activation/privateProjectOpenCheckout';
import { listRequesterSessionCredentialBindings, resolveWorkspaceSyncRelationshipCredentialCustody,
  resolveWorkspaceSyncSourceCredentialCustody, resolveWorkspaceSyncManagedTargetCredentialCustody, retireRequesterSessionCredentialCustody,
  verifyWorkspaceSyncSourceMachineAdmissionCurrent, type RequesterSessionMachineAdmissionBoundary } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { ProductionDaemonWorkspaceSyncFactories } from './createProductionDaemonWorkspaceSyncRuntime';
import type { WorkspaceSyncSourceStandingAdmission } from '@/daemon/sessionEncryption/requesterSessionCustody';

/** Recovery feeds the existing operation/relationship owner, never a parallel registry. */
export async function recoverPrivateWorkspaceSyncExecutions(input: Readonly<{
  happyHomeDir: string;
  localProfileId: string;
  serverId: string;
  serverHttpBaseUrl: string;
  boundary: RequesterSessionMachineAdmissionBoundary;
  privateCheckout?: PrivateProjectCheckoutOpenRuntime;
  adapter: WorkspaceSyncHandoffAdapter;
  readProjectRows: ProductionDaemonWorkspaceSyncFactories['refreshProjectRows'];
  relationshipId?: string;
  recoverManagedExecution?(request: Readonly<{ source: WorkspaceRefV1; target: ManagedWorkspaceRefV2;
    relationship: WorkspaceSyncRelationshipV1; snapshot: ActiveProjectAccountRowsSnapshot;
    credentials: StoredCredentials; custody: ProjectAccountSessionCustody;
    sourceExecutionIdentity?: HostRequesterExecutionIdentity; assertTransferCurrent(): Promise<void> }>): Promise<WorkspaceSyncPrivateExecution>;
  /** The SOURCE's TARGET caller over creation's standing admission; absent, a recovered SOURCE cannot prepare its TARGET. */
  createSourceTargetPhaseCaller?(standing: Readonly<{ admission: WorkspaceSyncSourceStandingAdmission;
    verifyMachineAdmissionCurrent(): Promise<boolean> }>): NonNullable<WorkspaceSyncPrivateExecution['callTargetPhase']>;
}>): Promise<boolean> {
  const installation = input.boundary.readInstallation();
  if (!installation || !input.boundary.isHomeCurrent()) return false;
  let matched = false;
  const accountSnapshots = new Map<string, Awaited<ReturnType<typeof input.readProjectRows>>>();
  const endpointRoles = ['managed_target', undefined, 'source'] as const;
  const listedSettleds = await Promise.allSettled(
    endpointRoles.map(async (endpointRole) => await listRequesterSessionCredentialBindings({
      happyHomeDir: input.happyHomeDir,
      serverId: endpointRole ? input.localProfileId : input.serverId,
      machineId: input.boundary.machineId,
      installationId: installation.installationId,
      ...(input.relationshipId ? { sessionId: input.relationshipId } : {}),
      scope: 'workspace_sync_relationship',
      ...(endpointRole ? { endpointRole } : {}),
    })),
  );
  for (const settled of listedSettleds) {
    if (settled.status === 'rejected') throw settled.reason;
  }
  for (let roleIndex = 0; roleIndex < endpointRoles.length; roleIndex += 1) {
    const endpointRole = endpointRoles[roleIndex];
    const listed = (listedSettleds[roleIndex] as PromiseFulfilledResult<Awaited<ReturnType<typeof listRequesterSessionCredentialBindings>>>).value;
    if (listed.status !== 'ready') throw Object.assign(new Error(listed.reason), { code: listed.reason });
    const pendingBindings = listed.bindings.filter((binding) => {
      matched = true;
      return !input.adapter.resolvePrivateExecution?.({ relationshipId: binding.sessionId });
    });
    const custodySettleds = await Promise.allSettled(
      pendingBindings.map(async (binding) => {
        const relationshipId = binding.sessionId;
        const scope = {
          happyHomeDir: input.happyHomeDir,
          relationshipId,
          attribution: binding.attribution,
          serverHttpBaseUrl: input.serverHttpBaseUrl,
          machineAdmissionBoundary: input.boundary,
          ...(input.boundary.signal ? { signal: input.boundary.signal } : {}),
        };
        let recovered: Readonly<{
          credentials: StoredCredentials;
          executionIdentity?: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }>;
          managedWorkspace?: ManagedWorkspaceRefV2;
        }> | null;
        let sourceAdmission: WorkspaceSyncSourceStandingAdmission | undefined;
        if (binding.endpointRole === 'managed_target') {
          const native = await resolveWorkspaceSyncManagedTargetCredentialCustody({ ...scope, workspace: binding.workspace });
          recovered = native
            ? {
                credentials: native.credentials,
                managedWorkspace: native.workspace,
                ...(native.sourceExecutionIdentity ? { executionIdentity: native.sourceExecutionIdentity } : {}),
              }
            : null;
        } else if (endpointRole === 'source') {
          const source = await resolveWorkspaceSyncSourceCredentialCustody(scope);
          recovered = source ? { credentials: source.credentials } : null;
          sourceAdmission = source?.sourceAdmission;
        } else {
          recovered = await resolveWorkspaceSyncRelationshipCredentialCustody(scope);
        }
        return { binding, recovered, sourceAdmission };
      }),
    );
    for (const settled of custodySettleds) {
      if (settled.status === 'rejected') throw settled.reason;
    }
    const preparedEntries = custodySettleds.map((settled) => {
      const { binding, recovered, sourceAdmission } = (settled as PromiseFulfilledResult<{
        binding: (typeof pendingBindings)[number];
        recovered: Readonly<{
          credentials: StoredCredentials;
          executionIdentity?: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }>;
          managedWorkspace?: ManagedWorkspaceRefV2;
        }> | null;
        sourceAdmission: WorkspaceSyncSourceStandingAdmission | undefined;
      }>).value;
      const state = { active: true };
      const custody: ProjectAccountSessionCustody = {
        serverId: input.serverId,
        accountId: binding.attribution.accountId,
        serverHttpBaseUrl: input.serverHttpBaseUrl,
        isCurrent: async () => state.active && input.boundary.isHomeCurrent(),
      };
      return { binding, recovered, sourceAdmission, state, custody };
    });
    const accountsToFetch: Array<Readonly<{
      accountId: string;
      credentials: StoredCredentials;
      custody: ProjectAccountSessionCustody;
    }>> = [];
    const queuedAccountIds = new Set<string>();
    for (const entry of preparedEntries) {
      if (!entry.recovered) continue;
      const { accountId } = entry.binding.attribution;
      if (accountSnapshots.has(accountId) || queuedAccountIds.has(accountId)) continue;
      queuedAccountIds.add(accountId);
      accountsToFetch.push({ accountId, credentials: entry.recovered.credentials, custody: entry.custody });
    }
    if (accountsToFetch.length > 0) {
      const snapshotSettleds = await Promise.allSettled(
        accountsToFetch.map(async ({ credentials, custody }) => await input.readProjectRows({
          credentials,
          sessionCustody: custody,
          serverId: input.serverId,
          selection: { kinds: ['workspace-ref', 'relationship-graph'] },
        })),
      );
      for (const settled of snapshotSettleds) {
        if (settled.status === 'rejected') throw settled.reason;
      }
      for (let i = 0; i < accountsToFetch.length; i += 1) {
        accountSnapshots.set(
          accountsToFetch[i]!.accountId,
          (snapshotSettleds[i] as PromiseFulfilledResult<Awaited<ReturnType<typeof input.readProjectRows>>>).value,
        );
      }
    }
    for (const { binding, recovered, sourceAdmission, state, custody } of preparedEntries) {
      const relationshipId = binding.sessionId;
      if (input.adapter.resolvePrivateExecution?.({ relationshipId })) continue;
      if (!recovered) continue;
      const { credentials } = recovered;
      let snapshot = accountSnapshots.get(binding.attribution.accountId)!;
      const relationship = snapshot.relationships.find(value => value.relationshipId === relationshipId);
      if (!relationship) {
        await retireRequesterSessionCredentialCustody({ happyHomeDir: input.happyHomeDir, ...binding });
        continue;
      }
      const alpha = resolveWorkspaceRefById(snapshot.workspaceRefs, relationship.alphaWorkspaceRefId, input.serverId);
      const beta = resolveWorkspaceRefById(snapshot.workspaceRefs, relationship.betaWorkspaceRefId, input.serverId);
      const roles = alpha && beta ? resolveWorkspaceSyncRelationshipEndpointRoles({ mode: relationship.mode,
        controllerMachineId: relationship.controllerMachineId, alphaMachineId: resolveWorkspaceSyncExecutionMachineIdV1(alpha), betaMachineId: resolveWorkspaceSyncExecutionMachineIdV1(beta) }) : null;
      if (!alpha || !beta || !roles) continue;
      const target = roles.targetEndpointRole === 'alpha' ? alpha : beta;
      const source = roles.targetEndpointRole === 'alpha' ? beta : alpha;
      if (recovered.managedWorkspace) {
        const exact = resolveWorkspaceRefV1(snapshot.workspaceRefs, workspaceAddressFromRefV2(recovered.managedWorkspace));
        if (exact.kind !== 'resolved' || exact.ref !== target) continue;
      }
      const localWorkspace = endpointRole === 'source'
        || (!recovered.managedWorkspace && resolveWorkspaceSyncExecutionMachineIdV1(target) !== input.boundary.machineId) ? source : target;
      if (resolveWorkspaceSyncExecutionMachineIdV1(localWorkspace) !== input.boundary.machineId) continue;
      const executionInput = { operationId: relationshipId, accountServerId: input.serverId,
        action: { kind: 'relationship' as const, relationshipId, flushBeforeCommit: false },
        sourceMachineId: resolveWorkspaceSyncExecutionMachineIdV1(source), targetMachineId: resolveWorkspaceSyncExecutionMachineIdV1(target),
        sourceWorkspaceRefId: source.id, targetWorkspaceRefId: target.id,
        sourceRootPath: source.rootPath, targetRootPath: target.rootPath };
      const verifySourceAdmissionCurrent = () => verifyWorkspaceSyncSourceMachineAdmissionCurrent({
        credentials, sessionId: relationshipId, attribution: binding.attribution, sourceAdmission,
        serverHttpBaseUrl: input.serverHttpBaseUrl, boundary: input.boundary });
      const assertTransferCurrent = async () => {
        if (!await custody.isCurrent() || endpointRole === 'source' && !await verifySourceAdmissionCurrent()) {
          throw Object.assign(new Error('Requester Sync custody is unavailable'), { code: 'project_requester_authority_unavailable' });
        }
      };
      let execution: WorkspaceSyncPrivateExecution;
      if (isManagedWorkspaceRefV2(target)) {
        if (!input.recoverManagedExecution) continue;
        execution = await input.recoverManagedExecution({ source, target, relationship, snapshot, credentials, custody, assertTransferCurrent,
          ...(recovered.executionIdentity && resolveWorkspaceSyncExecutionMachineIdV1(source) === input.boundary.machineId
            ? { sourceExecutionIdentity: recovered.executionIdentity } : {}) });
      } else if (endpointRole === 'source') {
        execution = { credentials, accountRowsCustody: custody, assertTransferCurrent,
          getSnapshot: () => snapshot, replaceSnapshot: async next => { snapshot = next; },
          ...(sourceAdmission && input.createSourceTargetPhaseCaller ? { callTargetPhase: input.createSourceTargetPhaseCaller({
            admission: sourceAdmission, verifyMachineAdmissionCurrent: verifySourceAdmissionCurrent }) } : {}),
          release: async () => { state.active = false; } };
      } else {
        const executionIdentity = recovered.executionIdentity;
        const privateCheckout = input.privateCheckout;
        if (!privateCheckout || !input.adapter.preparePrivateExecution || !executionIdentity) continue;
        let releaseNative: (() => Promise<void>) | undefined;
        execution = await input.adapter.preparePrivateExecution({ input: executionInput, credentials,
          accountRowsCustody: custody, executionIdentity, snapshot, assertTransferCurrent,
          createNativeSync: async ({ configuration, network }) => {
            const native = await recoverPrivateProjectSyncCheckout({ runtime: privateCheckout,
              requesterIdentity: executionIdentity, target: localWorkspace, relationship, configuration, network,
              signal: input.boundary.signal ?? new AbortController().signal });
            releaseNative = native.release;
            return native.native;
          },
          release: async () => { state.active = false; await releaseNative?.(); } });
      }
      input.adapter.retainPrivateExecution?.({ input: executionInput, execution, phase: 'relationship' });
      await input.adapter.bindPrivateExecutionRelationship?.(relationshipId, relationshipId);
    }
  }
  return matched;
}
