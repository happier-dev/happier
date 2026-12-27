import { describe, expect, it } from 'vitest';
import { OpenProjectInputV1Schema, OpenProjectResultV1Schema, ProjectOpenSyncMaterializationResultV1Schema, WorkspaceActivationRequestV1Schema, projectOpenProjectRefusalV1, readProjectOpenUnsentRefusalV1 } from './openProjectV1.js';
import { RPC_ERROR_CODES, RpcError } from '../rpc/errors.js';
import { computeWorkspaceSyncPolicyDigest } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { INSTALLATION_KEY_REFUSAL_CODES_V1, installationKeyRefusedMessage } from '../sessions/creation/sessionMachineEncryptionAdmission.js';

describe('OpenProject V1 wire admission', () => {
  it.each(INSTALLATION_KEY_REFUSAL_CODES_V1)('retains the unsent installation refusal in the Open action (%s)', code => {
    const message = installationKeyRefusedMessage('that computer');
    const refusal = readProjectOpenUnsentRefusalV1(new RpcError(message, code));
    expect(projectOpenProjectRefusalV1(refusal)).toMatchObject({ errorCode: code, error: message, effectAttempted: false });
  });
  it('explains how to retry a refused Git files selection', () => {
    const refusal = OpenProjectResultV1Schema.parse({ kind: 'refused', code: 'git_selection_unavailable', effectAttempted: false });
    if (refusal.kind !== 'refused') throw new Error('Expected an Open refusal');
    expect(projectOpenProjectRefusalV1(refusal)).toMatchObject({
      errorCode: 'git_selection_unavailable',
      error: expect.stringMatching(/Git checkout.*Choose All files/),
      effectAttempted: false,
    });
  });
  it('preserves the Machine owner availability reason through the Open surface result', () => {
    for (const reason of ['machine_stopped', 'machine_suspended', 'machine_offline'] as const) {
      const error = Object.assign(new RpcError('Unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE), {
        details: { reason, requiredFact: 'machine_online', remedy: 'reconnect_machine' },
      });
      expect(OpenProjectResultV1Schema.parse(readProjectOpenUnsentRefusalV1(error))).toMatchObject({
        kind: 'refused', code: reason, effectAttempted: false,
      });
    }
    const unknown = Object.assign(new RpcError('Unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE), {
      details: { reason: 'unknown' },
    });
    expect(readProjectOpenUnsentRefusalV1(unknown).code).toBe('machine_unreachable');
    const forbidden = Object.assign(new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN), {
      details: { reason: 'machine_stopped', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
    });
    expect(readProjectOpenUnsentRefusalV1(forbidden).code).toBe(RPC_ERROR_CODES.FORBIDDEN);
  });

  it('admits a managed folder attach only through the chosen controller', () => {
    const input = { serverId: 'home', machineId: 'controller', source: { kind: 'folder', path: '/guest/project ' },
      materialization: { kind: 'attach',
        targetManaged: { managedId: 'row', controller: { machineId: 'controller', installationId: 'installation' } } } };
    expect(OpenProjectInputV1Schema.parse(input)).toEqual(input);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, machineId: 'another-controller' }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source: { kind: 'workspace', workspaceId: 'unrelated' } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, cloneSource: true }).success).toBe(false);
  });

  it('binds a native sync destination to its actual installed controller', () => {
    const input = { serverId: 'home', machineId: 'controller',
      source: { kind: 'workspace', workspaceId: 'original', checkout: {
        serverId: 'home', workspaceId: 'original', machineId: 'source', rootPath: '/source' } },
      materialization: { kind: 'sync', targetPath: '/guest/repo',
        targetManaged: { managedId: 'guest', controller: { machineId: 'controller', installationId: 'installed-controller' } },
        workspaceAction: { kind: 'copy_once', contentPolicy: { v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [],
          policyDigest: computeWorkspaceSyncPolicyDigest({ v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] }) } } } };
    expect(OpenProjectInputV1Schema.parse(input)).toEqual(input);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, machineId: 'another-controller' }).success).toBe(false);
  });
  it('returns the native accepted destination without fabricating a guest Machine address', () => {
    const opened = { kind: 'opened', workspace: { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'native-ref',
      managedId: 'guest', controller: { machineId: 'controller', installationId: 'installed-controller' }, rootPath: '/guest/repo ' },
      directory: '/guest/repo ', setup: 'notRequired' };
    expect(OpenProjectResultV1Schema.parse(opened)).toEqual(opened);
    expect(OpenProjectResultV1Schema.safeParse({ ...opened, workspace: { ...opened.workspace, machineId: 'guest-machine' } }).success).toBe(false);
  });
  it('admits connected clone authentication without accepting credential material', () => {
    const materialization = { kind: 'clone', destinationParentPath: '/workspaces', destinationDirectoryName: 'project',
      initialCheckout: { branch: 'feature/files' }, authentication: 'connected_account',
      gitAccount: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'work' } };
    expect(WorkspaceActivationRequestV1Schema.parse(materialization)).toEqual(materialization);
    expect(WorkspaceActivationRequestV1Schema.safeParse({ ...materialization, token: 'private' }).success).toBe(false);
    expect(WorkspaceActivationRequestV1Schema.safeParse({ ...materialization,
      gitAccount: { ...materialization.gitAccount, token: 'private' } }).success).toBe(false);
    expect(WorkspaceActivationRequestV1Schema.safeParse({ ...materialization, authentication: undefined }).success).toBe(false);
  });
  it('admits an exact GitHub App clone selection without a connected account', () => {
    const clone = { kind: 'clone', destinationParentPath: '/workspaces', destinationDirectoryName: 'project',
      authentication: 'connected_account', gitHubApp: { installationId: 'installation', repositoryId: 99 } };
    expect(WorkspaceActivationRequestV1Schema.parse(clone)).toEqual(clone);
    expect(WorkspaceActivationRequestV1Schema.safeParse({ ...clone, gitAccount: {
      service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'work' } }).success).toBe(false);
    expect(WorkspaceActivationRequestV1Schema.safeParse({ ...clone,
      gitHubApp: { ...clone.gitHubApp, token: 'private' } }).success).toBe(false);
    expect(WorkspaceActivationRequestV1Schema.safeParse({ ...clone, authentication: undefined }).success).toBe(false);
  });
  it('carries only the own destination review fact without granting checkout authority', () => {
    const destinationReview = { accountId: 'member', serverId: 'canonical-home', machineId: 'machine',
      destinationParentPath: '/srv/happier/members/own', destinationDirectoryName: 'existing-workspace-id' };
    const refused = { kind: 'refused', code: 'workspace_private_checkout_review_required', destinationReview };
    expect(OpenProjectResultV1Schema.safeParse(refused).success).toBe(true);
    expect(OpenProjectResultV1Schema.safeParse({ ...refused, destinationReview: { ...destinationReview,
      admitted: true } }).success).toBe(false);
    expect(OpenProjectResultV1Schema.safeParse({ ...refused, destinationReview: { ...destinationReview,
      destinationDirectoryName: '../other-member' } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ serverId: 'canonical-home', machineId: 'machine',
      source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' }, destinationReview }).success).toBe(false);
  });

  it('admits the selected folder and existing checkout choices while rejecting caller-minted authority', () => {
    const input = {
      serverId: 'home', machineId: 'machine',
      source: { kind: 'folder', path: '/repo' }, materialization: { kind: 'attach' },
    };
    expect(OpenProjectInputV1Schema.parse(input)).toEqual(input);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, actorAccountId: 'other' }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source: { ...input.source, admitted: true } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, materialization: { kind: 'attach', runSetup: true } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, subdir: '../outside' }).success).toBe(false);
    const source = { kind: 'source', id: 'source', revision: 1,
      selector: { provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'owner/repo', cloneUrl: 'https://github.com/owner/repo.git', visibility: 'private' }, protocol: 'https' },
    };
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source }).success).toBe(true);
    const checkout = { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' };
    expect(OpenProjectInputV1Schema.parse({ ...input, source: { ...source, checkout } }).source).toEqual({ ...source, checkout });
    const adopted = { ...input, source: { ...source, checkoutPath: '/repo' } };
    expect(OpenProjectInputV1Schema.parse(adopted)).toEqual(adopted);
    expect(OpenProjectInputV1Schema.safeParse({ ...adopted, source: { ...adopted.source, checkout } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...adopted, materialization: {
      kind: 'clone', destinationParentPath: '/repos', destinationDirectoryName: 'another',
    } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source: { ...source, checkout: { ...checkout, admitted: true } } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.parse({ ...input, source: { kind: 'workspace', workspaceId: 'workspace', checkout } }).source)
      .toEqual({ kind: 'workspace', workspaceId: 'workspace', checkout });
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source: { kind: 'workspace', workspaceId: 'other', checkout } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source: { ...source, checkout: { ...checkout, serverId: 'other' } } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source: { ...source, subdir: '../outside' } }).success).toBe(false);
    expect(OpenProjectInputV1Schema.safeParse({ ...input, source: { ...source, selector: { ...source.selector, provider: { ...source.selector.provider, actorAccountId: 'other' } } } }).success).toBe(false);
  });

  it('retains browse acceptance independently of setup approval and omits a fabricated unknown-operation handle', () => {
    const opened = {
      kind: 'opened', workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' },
      directory: '/repo/packages/app', setup: 'approvalRequired',
      facts: { source: { sourceId: 'source', revision: 4 } },
    };
    expect(OpenProjectResultV1Schema.parse(opened)).toEqual(opened);
    expect(OpenProjectResultV1Schema.parse({ kind: 'outcomeUnknown' })).toEqual({ kind: 'outcomeUnknown' });
    expect(OpenProjectResultV1Schema.safeParse({ ...opened, sessionId: 'synthetic' }).success).toBe(false);
    expect(OpenProjectResultV1Schema.safeParse({ ...opened, workspace: { ...opened.workspace, admitted: true } }).success).toBe(false);
  });

  it('keeps source-host acknowledgement distinct from accepted browse identity or setup authority', () => {
    expect(ProjectOpenSyncMaterializationResultV1Schema.parse({ kind: 'materialized' })).toEqual({ kind: 'materialized' });
    expect(ProjectOpenSyncMaterializationResultV1Schema.safeParse({ kind: 'materialized', setup: 'prepared' }).success).toBe(false);
    expect(ProjectOpenSyncMaterializationResultV1Schema.safeParse({ kind: 'outcomeUnknown', operationId: 'invented' }).success).toBe(false);
  });

  it('preserves typed unsent RPC refusal codes and failureCause instead of collapsing them to machine_unreachable', () => {
    const admissionCause = { phase: 'rpc.admission.external_action', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.FORBIDDEN,
      httpStatus: null, nativeErrorReason: 'cross_machine_child_unadmitted' } as const;
    const forbiddenWithCause = new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN, admissionCause);
    expect(readProjectOpenUnsentRefusalV1(forbiddenWithCause)).toEqual({
      kind: 'refused', code: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false, failureCause: admissionCause,
    });
    expect(readProjectOpenUnsentRefusalV1(new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN))).toMatchObject({
      kind: 'refused', code: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false,
      failureCause: { phase: 'projects.open.transport', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.FORBIDDEN },
    });
    expect(readProjectOpenUnsentRefusalV1(new RpcError('Inactive role', RPC_ERROR_CODES.MACHINE_ROLE_INACTIVE))).toMatchObject({
      kind: 'refused', code: RPC_ERROR_CODES.MACHINE_ROLE_INACTIVE, effectAttempted: false,
    });
    expect(readProjectOpenUnsentRefusalV1(new RpcError('Team auth', RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED))).toMatchObject({
      kind: 'refused', code: RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED, effectAttempted: false,
    });
    expect(readProjectOpenUnsentRefusalV1(new RpcError('Not found', RPC_ERROR_CODES.METHOD_NOT_FOUND))).toMatchObject({
      kind: 'refused', code: RPC_ERROR_CODES.UPDATE_REQUIRED, effectAttempted: false,
      failureCause: { phase: 'projects.open.transport', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND },
    });
    expect(readProjectOpenUnsentRefusalV1(new RpcError('Offline', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE))).toMatchObject({
      kind: 'refused', code: 'machine_unreachable', effectAttempted: false,
      failureCause: { phase: 'projects.open.transport', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE },
    });
  });
});
