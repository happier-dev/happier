import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { WorkspaceSyncSourceWriterTargetRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { deriveWorkspaceSyncRelationshipId, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';

import { authorizeMachineRpcRequest, type MachineRpcAdmissionBoundary } from './machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';

describe('retained Workspace Sync SOURCE writer cleanup admission', () => {
  it('retains finite admission through callbacks, stops on disconnect, and admits the next peer request anew', async () => {
    let homeReads = 0;
    const admission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'target',
      installationId: 'target-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const boundary: MachineRpcAdmissionBoundary = { machineId: admission.machineId,
      resolveInstallationId: () => admission.installationId, resolveCustodianAccountId: async () => admission.custodianAccountId,
      resolveHomeServerIdentityId: async () => 'home', verifyMachineAdmission: async () => { homeReads++; return true; } };
    const manager = new RpcHandlerManager({ scopePrefix: admission.machineId, localMachineId: admission.machineId,
      encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source) });
    let ready!: () => void;
    const entered = new Promise<void>(resolve => { ready = resolve; });
    let resume!: () => void;
    const continuation = new Promise<void>(resolve => { resume = resolve; });
    const observed: boolean[] = [];
    manager.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE, async (_request, context) => {
      if (!context?.verifyMachineAdmissionCurrent) throw new Error('Missing admitted lifecycle');
      observed.push(await context.verifyMachineAdmissionCurrent(), await context.verifyMachineAdmissionCurrent());
      ready();
      await continuation;
      observed.push(await context.verifyMachineAdmissionCurrent());
      return { ok: true };
    });
    const request = { method: `${admission.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE}`,
      params: { v: 1, bootstrapOperationId: 'operation', targetWorkspaceRefId: 'accepted-target', reason: 'relationship_committed' },
      machineAdmission: admission, callerAuthority: 'account_automation' as const };
    const running = manager.handleRequest(request);
    try {
      await Promise.race([entered, running.then(result => { throw new Error(`Cleanup handler was not admitted: ${JSON.stringify(result)}`); })]);
      expect(homeReads).toBe(1);
      manager.onSocketDisconnect();
    } finally { resume(); }
    await running;
    expect(observed).toEqual([true, true, false]);
    expect(homeReads).toBe(1);
    manager.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE, async () => ({ ok: true }));
    await manager.handleRequest(request);
    expect(homeReads).toBe(2);
  });

  it.each(['release', 'inspect'] as const)('admits only exact %s after Home admission and retains fresh peer verification', async phase => {
    const admission = { actorAccountId: 'source-owner', custodianAccountId: 'source-owner',
      machineId: 'source-writer', installationId: 'source-installation', role: 'manage' as const,
      encryptionMode: 'plain' as const };
    const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1,
      sourceWriter: { machineId: admission.machineId, installationId: admission.installationId },
      source: { v: 1, phase: 'prepare', operationId: 'approved-action', accountServerId: 'home',
        sourceMachineId: admission.machineId, sourceRootPath: '/source', sourceContext: {
          machineAdmission: { ...admission, actorAccountId: 'borrower' }, callerAuthority: 'account_automation', workspaceWrites: 'allow' } },
      target: { v: 1, phase, operationId: 'approved-action', accountServerId: 'home',
        targetMachineId: 'target-writer', targetRootPath: '/target' } });
    const selection = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const preview = { kind: 'preview', workspace: { serverId: 'home', refId: 'source-ref' }, machineId: admission.machineId,
      targetMachineId: 'target-writer', targetWorkspaceRefId: 'accepted-target', expectedRelationship: {
        v: 1, relationshipId: deriveWorkspaceSyncRelationshipId('approved-action'), controllerMachineId: admission.machineId,
        alphaWorkspaceRefId: 'source-ref', betaWorkspaceRefId: 'accepted-target', mode: 'keep_synced', enabled: false,
        createdAtMs: 1, updatedAtMs: 2, contentPolicy: { ...selection, policyDigest: computeWorkspaceSyncPolicyDigest(selection) },
      } };
    const request = { method: `target-writer:${phase === 'inspect' ? RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT : RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE}`,
      params: phase === 'inspect' ? preview : { v: 1, bootstrapOperationId: deriveWorkspaceSyncRelationshipId('approved-action'), targetWorkspaceRefId: 'accepted-target', reason: 'relationship_committed' },
      machineAdmission: admission, callerAuthority: 'account_automation' as const, workspaceSyncSourceWriterTargetRouting: routing };
    let current = true;
    let homeReads = 0;
    const boundary: MachineRpcAdmissionBoundary = { machineId: 'target-writer', resolveInstallationId: () => 'target-installation',
      resolveCustodianAccountId: async () => 'target-owner', resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async () => { homeReads++; return current; } };
    expect(await authorizeMachineRpcRequest(request, boundary, 'authenticated_home_socket')).toEqual({ ok: true });
    expect(homeReads).toBe(0);
    const manager = new RpcHandlerManager({ scopePrefix: boundary.machineId, localMachineId: boundary.machineId,
      encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (incoming, source) => authorizeMachineRpcRequest(incoming, boundary, source) });
    manager.registerHandler(phase === 'inspect' ? RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT
      : RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE, async () => ({ admitted: true }));
    expect(await manager.handleRequest(request, undefined, 'authenticated_home_socket')).toEqual({ admitted: true });
    expect(homeReads).toBe(0);
    expect(await authorizeMachineRpcRequest(request, boundary)).toEqual({ ok: true });
    expect(homeReads).toBe(1);
    current = false;
    expect(await authorizeMachineRpcRequest(request, boundary)).toMatchObject({ ok: false, admissionPredicate: 'machine_currentness' });
    expect(homeReads).toBe(2);
    for (const machineAdmission of [
      { ...admission, machineId: 'forged-source' },
      { ...admission, installationId: 'forged-installation' },
      { ...admission, actorAccountId: 'borrower' },
    ]) expect(await authorizeMachineRpcRequest({ ...request, machineAdmission }, boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
    expect(await authorizeMachineRpcRequest({ ...request,
      method: `target-writer:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
    }, boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
    if (phase === 'inspect') {
      for (const params of [
        { ...preview, expectedRelationship: { ...preview.expectedRelationship, relationshipId: 'foreign-relationship' } },
        { ...preview, expectedRelationship: { ...preview.expectedRelationship, controllerMachineId: 'foreign-controller' } },
        { ...preview, targetMachineId: 'foreign-target' },
        { ...preview, targetWorkspaceRefId: 'foreign-ref' },
        { ...preview, workspace: { ...preview.workspace, serverId: 'foreign-home' } },
        { ...preview, workspace: { ...preview.workspace, refId: 'foreign-source' } },
        { ...preview, rootPath: '/caller-selected-root' },
        { actionReceiptId: 'receipt', actionInput: {} },
      ]) expect(await authorizeMachineRpcRequest({ ...request, params }, boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
      expect(await authorizeMachineRpcRequest({ ...request, params: {
        ...preview, expectedRelationship: { ...preview.expectedRelationship, relationshipId: 'approved-action' },
      } }, boundary, 'authenticated_home_socket')).toEqual({ ok: true });
      expect(await authorizeMachineRpcRequest({ ...request,
        method: `target-writer:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE}`,
      }, boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
      expect(await authorizeMachineRpcRequest({ ...request, workspaceSyncSourceWriterTargetRouting: undefined,
        machineAdmission: { ...admission, actorAccountId: 'borrower' },
      }, boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
      const targetAdmission = { ...admission, machineId: boundary.machineId,
        installationId: 'target-installation', actorAccountId: 'target-owner', custodianAccountId: 'target-owner' };
      const workspaceSyncTargetRouting = { ...routing.target, targetContext: {
        ...routing.source.sourceContext, machineAdmission: targetAdmission,
      } };
      expect(await authorizeMachineRpcRequest({ ...request, workspaceSyncTargetRouting }, boundary,
        'authenticated_home_socket')).toMatchObject({ ok: false });
      expect(await authorizeMachineRpcRequest({ ...request, workspaceSyncSourceWriterTargetRouting: undefined,
        workspaceSyncTargetRouting, machineAdmission: targetAdmission,
      }, boundary, 'authenticated_home_socket')).toMatchObject({ ok: false });
    }
  });

  // The person who linked the folders is admitted at the target computer as themselves, by its encrypted
  // owner's own share record, whether or not the source computer belongs to the same owner.
  it.each(['target-owner', 'source-owner'])('admits a linked copy\'s review, retirement and closing release as the person who asked (source of %s)', async sourceOwner => {
    const home = 'home', sourceRoot = '/source', targetRoot = '/target';
    const source = { actorAccountId: 'borrower', custodianAccountId: sourceOwner, machineId: 'source-writer',
      installationId: 'source-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const writer = { ...source, actorAccountId: sourceOwner };
    const target = { actorAccountId: 'borrower', custodianAccountId: 'target-owner', machineId: 'target-writer',
      installationId: 'target-installation', role: 'manage' as const, encryptionMode: 'e2ee' as const, metadataVersion: 0 };
    const selection = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const contentPolicy = { ...selection, policyDigest: computeWorkspaceSyncPolicyDigest(selection) };
    const relationshipId = deriveWorkspaceSyncRelationshipId('create-request');
    const relationship = { v: 1 as const, relationshipId, controllerMachineId: source.machineId, alphaWorkspaceRefId: 'source-ref',
      betaWorkspaceRefId: 'target-ref', mode: 'mirror_exactly' as const, enabled: true, createdAtMs: 1, updatedAtMs: 1, contentPolicy };
    const preview = { kind: 'preview' as const, workspace: { serverId: home, refId: 'source-ref' }, machineId: source.machineId,
      targetMachineId: target.machineId, targetWorkspaceRefId: 'target-ref', expectedRelationship: relationship };
    const retirement = { workspace: preview.workspace, machineId: source.machineId, expectedRelationship: relationship,
      removeTargetCopy: { workspaceRefId: 'target-ref', rootFingerprint: 'a'.repeat(64) } };
    const creation = { v: 1, sourceWorkspaceRefId: 'source-ref', targetMachineId: target.machineId, targetPath: targetRoot,
      mode: 'mirror_exactly', purpose: 'worker_clean_copy', destinationIntent: 'materialize_from_source_workspace', contentPolicy };
    const sign = (actionId: string, requestId: string, input: unknown) => {
      const selected = { kind: 'machine' as const, machineId: source.machineId };
      const envelope = { v: 1 as const, requestId, target: selected, input: StrictJsonValueSchema.parse(input) };
      return { envelope, root: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `signed-${actionId}`, binding: {
        accountId: 'borrower', authentication: { kind: 'account', tokenEpoch: 1 }, custodianAccountId: sourceOwner,
        serverIdentityId: home, machineId: source.machineId, installationId: source.installationId, admittedMachineRole: 'manage',
        actionId, requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: selected } }) };
    };
    const review = sign('projects.worker.copy.inspect', 'review-request', preview);
    const retire = sign('projects.worker.copy.retire', 'retire-request', retirement);
    const create = sign('workspace.sync.relationship.create', 'create-request', creation);
    const conflict = sign('workspace.sync.conflict.inspect', 'conflict-request',
      { controllerMachineId: source.machineId, workspaceRefId: 'source-ref', path: 'notes.txt' });
    const version = (letter: string) => ({ kind: 'file' as const, digest: letter.repeat(40), executable: false, size: 1 });
    const resolution = { controllerMachineId: source.machineId, hubWorkspaceRefId: 'source-ref', path: 'notes.txt', strategy: 'use_source' as const,
      source: { workspaceRefId: 'target-ref', expected: version('a') }, targets: [{ workspaceRefId: 'source-ref', expected: version('b') }],
      relationshipIds: [relationshipId] };
    const settle = sign('workspace.sync.conflict.resolve', 'settle-request', resolution);
    const fetched = { t: 'workspace_sync_resolution_v1', actionReceiptId: 'settle-request', actionInput: resolution, operationId: 'one-file',
      relationshipId, sourceRelationshipId: relationshipId, sourceMachineId: target.machineId, sourceWorkspaceRefId: 'target-ref',
      sourceExpected: version('a'), targetMachineId: source.machineId, targetWorkspaceRefId: 'source-ref', targetExpected: version('b'), path: 'notes.txt' };
    type Phase = 'inspect' | 'remove' | 'dependencies' | 'release';
    type Step = Phase | 'observe' | 'read' | 'fetch';
    const bodies: Record<Step, Readonly<{ method: string; params: unknown }>> = {
      inspect: { method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT, params: preview },
      observe: { method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_ENTRY_OBSERVE,
        params: { relationshipId, workspaceRefId: 'target-ref', path: 'notes.txt' } },
      read: { method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_FILE_READ,
        params: { relationshipId, workspaceRefId: 'target-ref', path: 'notes.txt', maxBytes: 1024 } },
      fetch: { method: RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE, params: fetched },
      remove: { method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE,
        params: { actionReceiptId: 'retire-request', actionInput: retirement } },
      dependencies: { method: RPC_METHODS.DAEMON_PROJECT_WORKER_DEPENDENCIES,
        params: { serverId: home, machineId: target.machineId, workspaceRefId: 'target-ref', relationshipId } },
      release: { method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE,
        params: { v: 1, bootstrapOperationId: relationshipId, targetWorkspaceRefId: 'target-ref', reason: 'relationship_committed' } },
    };
    let metadata: Record<string, unknown> = {};
    const contentRoot = new Uint8Array(32).fill(7);
    const boundary: MachineRpcAdmissionBoundary = { machineId: target.machineId, resolveInstallationId: () => target.installationId,
      resolveCustodianAccountId: async () => target.custodianAccountId, resolveHomeServerIdentityId: async () => home,
      verifyMachineAdmission: async () => true,
      readOwnerShareCustody: () => ({
        installed: { token: `header.${Buffer.from(JSON.stringify({ sub: 'target-owner' })).toString('base64url')}.signature` },
        read: async () => ({ accountId: 'target-owner', contentRoot, readHistory: async () => null,
          statement: metadata.ownerShareStatement, metadataVersion: 0 }) }) };
    const ask = (step: Step, signed: Readonly<{ envelope: { requestId: string }; root: typeof review.root }>, options: Readonly<{ admission?: Omit<typeof target, 'role'> & { role: 'use' | 'manage' } | typeof writer;
      link?: string; targetRootPath?: string; sourceMachineId?: string; params?: unknown }> = {}) => authorizeMachineRpcRequest({
      method: `${target.machineId}:${bodies[step].method}`, params: options.params ?? bodies[step].params,
      machineAdmission: options.admission ?? target, callerAuthority: 'present_user', callerInputAuthorization: signed.root,
      workspaceSyncSourceWriterTargetRouting: WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1,
        sourceWriter: { machineId: source.machineId, installationId: source.installationId },
        source: { v: 1, phase: 'prepare', operationId: signed.root.binding.requestId, accountServerId: home,
          sourceMachineId: options.sourceMachineId ?? source.machineId, sourceRootPath: sourceRoot, originalActionEnvelope: signed.envelope,
          sourceContext: { machineAdmission: { ...source, machineId: options.sourceMachineId ?? source.machineId }, callerAuthority: 'present_user' } },
        target: { v: 1, phase: step === 'observe' || step === 'read' ? 'inspect' : step === 'fetch' ? 'resolve' : step, operationId: options.link ?? relationshipId, accountServerId: home,
          targetMachineId: target.machineId, targetRootPath: options.targetRootPath ?? targetRoot } }),
    }, boundary, 'authenticated_home_socket');
    const asked = [['inspect', review], ['observe', conflict], ['read', conflict], ['fetch', settle], ['dependencies', retire], ['remove', retire], ['release', create]] as const;
    // The Home alone names this person; the owner's own record doesn't.
    for (const [phase, signed] of asked) {
      expect(await ask(phase, signed), phase).toMatchObject({ ok: false, errorCode: 'machine_owner_share_required' });
      // The source owner's name never stands in for the person who signed.
      expect(await ask(phase, signed, { admission: writer }), phase).toMatchObject({ ok: false });
    }
    await updateMachineOwnerShareStatementV1({ contentRoot, randomBytes: size => new Uint8Array(size).fill(9),
      identity: { homeId: home, accountId: 'target-owner', machineId: target.machineId, installationId: target.installationId },
      port: { read: async () => ({ status: 'ready', metadata, metadataVersion: 0 }),
        compareAndSwap: async next => { metadata = next.metadata; return { status: 'applied', metadata, metadataVersion: 0 }; } },
      change: { principal: { kind: 'account', accountId: 'borrower' }, role: 'manage' } });
    for (const [phase, signed] of asked) {
      expect(await ask(phase, signed), phase).toMatchObject({ ok: true });
      expect(await ask(phase, signed, { admission: writer }), phase).toMatchObject({ ok: false });
      expect(await ask(phase, signed, { link: 'another-link' }), phase).toMatchObject({ ok: false });
      expect(await ask(phase, signed, { sourceMachineId: 'another-computer' }), phase).toMatchObject({ ok: false });
    }
    // Ending one's own link and clearing its copy needs no more than Can use, as before.
    for (const phase of ['dependencies', 'remove'] as const) {
      expect(await ask(phase, retire, { admission: { ...target, role: 'use' } }), phase).toMatchObject({ ok: true });
    }
    // Each signed request counts for its own step only.
    for (const [phase, signed] of [['remove', review], ['dependencies', review], ['release', review], ['inspect', create],
      ['observe', create], ['remove', conflict], ['dependencies', conflict], ['release', conflict],
      ['fetch', review], ['fetch', conflict], ['fetch', create], ['fetch', retire], ['remove', settle], ['release', settle],
      ['remove', create], ['dependencies', create], ['release', retire]] as const) {
      expect(await ask(phase, signed), `${phase} ${signed.root.binding.actionId}`).toMatchObject({ ok: false });
    }
    expect(await ask('release', create, { targetRootPath: '/another/folder' })).toMatchObject({ ok: false });
    // Fetching the chosen version hands out that file of this link and nothing else.
    for (const params of [
      { ...fetched, sourceRelationshipId: 'another-link' }, { ...fetched, sourceMachineId: 'another-computer' },
      { ...fetched, actionInput: { ...resolution, path: 'private.txt' } },
      { t: 'workspace_file_download_v1', workspaceRefId: 'target-ref', path: 'notes.txt' },
    ]) expect(await ask('fetch', settle, { params }), JSON.stringify(params)).toMatchObject({ ok: false });
    expect(await ask('fetch', settle, { admission: { ...target, role: 'use' } })).toMatchObject({ ok: false });
  });

  // Owner ruling 2026-11-15: without the requester's own member capture, a Can use
  // writer-target phase is refused with the typed Manage cause before any effect.
  it('refuses a Can use non-release phase without a member capture on the same signed transport', async () => {
    const target = { actorAccountId: 'borrower', custodianAccountId: 'target-owner', machineId: 'target-writer',
      installationId: 'target-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'handoff-root', binding: {
      accountId: 'borrower', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
      custodianAccountId: 'source-owner', serverIdentityId: 'home', machineId: 'source-writer', installationId: 'source-installation',
      actionId: 'session.handoff', requestId: 'approved-action', requestEnvelopeDigest: 'A'.repeat(43),
      target: { kind: 'machine', machineId: 'source-writer' }, handoffAdmission: { sessionId: 'source-session',
        sourceMachineId: 'source-writer', sourceInstallationId: 'source-installation',
        targetMachineId: target.machineId, targetInstallationId: target.installationId } } });
    const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1,
      sourceWriter: { machineId: 'source-writer', installationId: 'source-installation' },
      source: { v: 1, phase: 'prepare', operationId: root.binding.requestId, accountServerId: 'home',
        sourceMachineId: 'source-writer', sourceRootPath: '/source', sourceSessionId: 'source-session', sourceContext: {
          machineAdmission: { ...target, custodianAccountId: 'source-owner', machineId: 'source-writer', installationId: 'source-installation' },
          callerAuthority: 'account_automation', workspaceWrites: 'allow' } },
      target: { v: 1, phase: 'prepare', operationId: root.binding.requestId, accountServerId: 'home',
        targetMachineId: target.machineId, targetRootPath: '/target' } });
    const selection = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const contentPolicy = { ...selection, policyDigest: computeWorkspaceSyncPolicyDigest(selection) };
    const relationshipId = deriveWorkspaceSyncRelationshipId(root.binding.requestId);
    const params = { v: 1, bootstrapOperationId: relationshipId, owner: { kind: 'relationship', relationshipId },
      transientRelationship: { v: 1, relationshipId, controllerMachineId: 'source-writer', alphaWorkspaceRefId: 'source-ref',
        betaWorkspaceRefId: 'target-ref', mode: 'keep_both_in_sync', contentPolicy, enabled: true, createdAtMs: 1, updatedAtMs: 1 },
      targetWorkspaceRefId: 'target-ref', endpointRole: 'beta', policyDigest: contentPolicy.policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64), targetBootstrap: 'materialize_from_source_workspace' };
    const boundary: MachineRpcAdmissionBoundary = { machineId: target.machineId, resolveInstallationId: () => target.installationId,
      resolveCustodianAccountId: async () => target.custodianAccountId, resolveHomeServerIdentityId: async () => 'home',
      verifyMachineAdmission: async () => true };
    expect(await authorizeMachineRpcRequest({ method: `${target.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      params, machineAdmission: target, callerAuthority: 'account_automation', callerInputAuthorization: root,
      workspaceSyncSourceWriterTargetRouting: routing }, boundary, 'authenticated_home_socket'))
      .toMatchObject({ ok: false, errorCode: 'machine_manage_required' });
  });
});
