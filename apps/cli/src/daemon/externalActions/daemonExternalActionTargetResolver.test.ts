import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { isRecord } from '@/plugins/runtime/lifecycle/utils';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { z } from 'zod';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import axios from 'axios';
import { buildApprovalExecutionOriginV1, createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import nacl from 'tweetnacl';
import type { PromptLibraryStoredArtifact } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { ApprovalExecutionOriginV1Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveAvailableAccountSettings } from '@/settings/accountSettings/resolveAvailableAccountSettings';

const mocks = vi.hoisted(() => ({
  fetchSessionById: vi.fn(),
  fetchAccountMachineReplacements: vi.fn(),
}));

vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionById: mocks.fetchSessionById,
}));

vi.mock('@/api/machine/fetchAccountMachineReplacements', () => ({
  fetchAccountMachineReplacements: mocks.fetchAccountMachineReplacements,
}));

import { createDaemonExternalActionTargetResolver, createDaemonApprovalExecutionOriginCurrentness } from './daemonExternalActionTargetResolver';
import { reconcileExternalActionTarget, resolveExternalActionMachineTarget } from './reconcileExternalActionTarget';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';

const ENCRYPTION_KEY = new Uint8Array(32).fill(7);
const TOKEN_ONLY_CREDENTIALS = {
  token: 'daemon-token',
  encryption: null,
};
const ENCRYPTED_CREDENTIALS = {
  token: 'daemon-token',
  encryption: { type: 'legacy' as const, secret: ENCRYPTION_KEY },
};

function session(machineId: string) {
  return {
    id: 'c111111111111111111111111',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    active: true,
    activeAt: 1,
    encryptionMode: 'plain',
    metadata: '{}',
    share: null,
    metadataVersion: 1,
    dataEncryptionKey: null,
    machineId,
  };
}

function encryptedSessionMetadata(params: Readonly<{
  machineId: string;
  host?: string;
  homeDir?: string;
  rawMachineId?: string;
}>) {
  return {
    ...session(params.rawMachineId ?? 'legacy-row-machine-id'),
    encryptionMode: 'e2ee',
    metadata: encryptSessionPayload({
      ctx: { encryptionKey: ENCRYPTION_KEY, encryptionVariant: 'legacy' },
      payload: {
        machineId: params.machineId,
        ...(params.host ? { host: params.host } : {}),
        ...(params.homeDir ? { homeDir: params.homeDir } : {}),
      },
    }),
  };
}

describe('createDaemonExternalActionTargetResolver', () => {
  let accountMode: 'plain' | 'e2ee' = 'plain';
  beforeEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
    accountMode = 'plain';
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
      get mode() { return accountMode; }, version: 1,
      get signingKeyFingerprint() { return accountMode === 'plain' ? null : 'a'.repeat(64); },
      get contentKeyFingerprint() { return accountMode === 'plain' ? null : 'b'.repeat(64); }, updatedAt: 1,
    } });
    mocks.fetchSessionById.mockReset();
    mocks.fetchAccountMachineReplacements.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('accepts an exact explicit spawn Machine through caller selection, ingress and the real locality resolver', async () => {
    const actionId = 'session.spawn_new' as const;
    const rawInput = { directory: { kind: 'path', path: '/tmp' },
      executionTarget: { serverId: 'home', machineId: 'machine-selected' } };
    const target = { kind: 'machine', machineId: 'machine-selected' } as const;
    expect(resolveExternalActionMachineTarget({ actionId, rawInput, target, fallbackMachineId: 'machine-ambient' }))
      .toEqual({ kind: 'ready', machineId: 'machine-selected' });
    const reconciled = reconcileExternalActionTarget({ actionId, rawInput, target, currentMachineId: 'machine-selected' });
    expect(reconciled).toMatchObject({ kind: 'ready', target });
    if (reconciled.kind !== 'ready') throw new Error('Exact Machine reconciliation failed');
    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });
    await expect(resolveTarget({ actionId, actionInput: rawInput, target: reconciled.target,
      currentMachineId: 'machine-selected' })).resolves.toEqual(target);
    await expect(resolveTarget({ actionId, actionInput: rawInput, target,
      currentMachineId: 'machine-ambient' })).resolves.toBeNull();
  });

  // The native computer fill has no executor in 0.3 (4bf1812ec05); the browser fill is the same kind of private Ask.
  it('rechecks an Agent-produced private fill approval without requiring public signed-root admission', async () => {
    const currentSession = { ...session('machine-local'), metadata: JSON.stringify({ machineId: 'machine-local' }) };
    mocks.fetchSessionById.mockResolvedValue(currentSession);
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(TOKEN_ONLY_CREDENTIALS) });
    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });
    const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
      accountId: 'owner', machineId: 'machine-local', serverId: 'home', resolveTarget,
      // Authenticated Home identity and Account token-list reads are remote boundaries.
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'identity', machineId: 'machine-local' }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }),
      resolveCurrentSessionAgentSpawnPolicyV1: async () => (
        await resolveAvailableAccountSettings({ credentials: TOKEN_ONLY_CREDENTIALS })
      )?.sessionAgentSpawnPolicyV1 ?? null,
    });
    let approval: ApprovalRequest | null = null;
    const readApproval = (): ApprovalRequest | null => approval;
    const filled = await createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"browser.automation.secret.fill": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }),
      ...createUnavailableActionTransportDeps(),
      approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'approval' }; },

    }).execute('browser.automation.secret.fill', {
      serverId: 'home', sessionId: currentSession.id, machineId: 'machine-local', purpose: 'Sign in',
      browserSessionId: 'browser', viewId: 'view', tabId: 'tab', frameId: 'frame', documentId: 'document',
      navigationGeneration: 1, origin: 'https://example.test',
      field: { fieldId: 'password', focusId: 'focus', locator: '#password' },
    }, { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      actionRequestId: 'private-fill', runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'identity',
      defaultSessionId: currentSession.id, defaultSessionMachineId: 'machine-local' });
    const captured = readApproval();
    if (!captured || captured.v !== 2) throw new Error(`Expected a produced private approval: ${JSON.stringify(filled)}`);
    expect(captured.executionOriginV1).toMatchObject({ actionId: 'browser.automation.secret.fill', surface: 'agent' });
    expect(await resolveTarget({ actionId: 'browser.automation.secret.fill', target: captured.executionOriginV1.target,
      currentMachineId: 'machine-local' })).not.toBeNull();
    expect(await isCurrent({ origin: ApprovalExecutionOriginV1Schema.parse(captured.executionOriginV1), request: captured }),
      JSON.stringify(captured.executionOriginV1)).toBe(true);
    // The Ask names the Machine it was admitted on, not wherever its Session is now (aee85cd4133); another Machine refuses it.
    expect(captured.executionOriginV1.target).toEqual({ kind: 'machine', machineId: 'machine-local' });
    expect(await isCurrent({ origin: ApprovalExecutionOriginV1Schema.parse({ ...captured.executionOriginV1, machineId: 'machine-elsewhere',
      target: { kind: 'machine', machineId: 'machine-elsewhere' } }), request: captured })).toBe(false);
  });

  it.each(['automatic', 'explicit', 'unchanged'] as const)('keeps the reviewed shared Session memory target and revision through %s approval replay', async mode => {
    const sessionMetadata = { work: { memoryEnabled: true, promptStack: [] } };
    const currentSession = { ...session('machine-local'), metadataVersion: 3, metadata: JSON.stringify(sessionMetadata) };
    mocks.fetchSessionById.mockResolvedValue(currentSession);
    setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(TOKEN_ONLY_CREDENTIALS),
    });
    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });
    const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
      accountId: 'owner', machineId: 'machine-local', serverId: 'home', resolveTarget,
      // Raw Home/Machine identity and authenticated token-list transport leaves, never the currentness predicate.
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'identity', machineId: 'machine-local' }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }),
      // Use the credential-bound current Account settings owner, as the production composition does.
      resolveCurrentSessionAgentSpawnPolicyV1: async () => (
        await resolveAvailableAccountSettings({ credentials: TOKEN_ONLY_CREDENTIALS })
      )?.sessionAgentSpawnPolicyV1 ?? null,
    });
    const artifacts = new Map<string, PromptLibraryStoredArtifact>(['project-a', 'project-b'].map(id => [id, {
      id, revision: { headerVersion: 1, bodyVersion: 1 }, header: { v: 1, kind: 'memory_doc.v1', title: id },
      body: JSON.stringify({ v: 1, index: [{ id: `fact-${id}`, text: `Original ${id}`, createdAtMs: 1, sourceSessionRef: null }], topics: [] }),
    }]));
    let projectId = 'project-a';
    let approval: ApprovalRequest | null = null;
    const readApproval = (): ApprovalRequest | null => approval;
    let writes = 0;
    const executor = createActionExecutor({
      // Unused RPC/network ports required by the shared executor; all policy and approval logic stays real.
      executionRunStart: async () => ({}), executionRunList: async () => ({}), executionRunGet: async () => ({}),
      detachedExecutionRunSend: async () => ({}), executionRunStop: async () => ({}), executionRunAction: async () => ({}), executionRunWait: async () => ({}),
      sessionOpen: async () => ({}), sessionFork: async () => ({}), sessionRollback: async () => ({}), sessionSpawnNew: async () => ({}),
      pathsListRecent: async () => ({ items: [] }), machinesList: async () => ({ items: [] }), serversList: async () => ({ items: [] }),
      reviewEnginesList: async () => ({ items: [] }), agentsBackendsList: async () => ({ items: [] }), agentsModelsList: async () => ({ items: [] }),
      sessionSendMessage: async () => ({}), sessionPermissionRespond: async () => ({}), sessionUserActionAnswer: async () => ({}),
      sessionModeSet: async () => ({}), sessionModesList: async () => ({}), sessionTargetPrimarySet: async () => ({}),
      sessionList: async () => ({}), sessionActivityGet: async () => ({}), sessionRecentMessagesGet: async () => ({}),
      daemonMemorySearch: async () => ({ v: 1, ok: true as const, hits: [] }), daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
      daemonMemoryEnsureUpToDate: async () => ({}), resetGlobalVoiceAgent: async () => {},
      isApprovalExecutionOriginCurrent: isCurrent,
      memoryLibrary: { serverId: 'home', randomId: () => 'remembered', nowMs: () => 10,
        store: { read: async id => artifacts.get(id) ?? null, update: async input => {
          const prior = artifacts.get(input.artifactId);
          if (!prior) throw new Error('Missing Artifact');
          if (prior.revision.headerVersion !== input.expectedRevision.headerVersion || prior.revision.bodyVersion !== input.expectedRevision.bodyVersion) {
            throw Object.assign(new Error('conflict'), { code: 'version_mismatch' });
          }
          writes += 1;
          artifacts.set(input.artifactId, { ...prior, body: input.body,
            revision: { headerVersion: prior.revision.headerVersion + 1, bodyVersion: prior.revision.bodyVersion + 1 } });
        } },
        readSession: async () => ({ metadata: sessionMetadata, revision: currentSession.metadataVersion }),
        readArtifactHeaders: async refs => refs.map(ref => artifacts.get(ref.artifactId)?.header ?? null),
        readInheritedContext: async () => ({ projectEntries: [{ id: 'project.memory', enabled: true, placement: 'system_append',
          ref: { kind: 'doc', artifactId: projectId, serverId: 'home' } }],
          readAccountContext: async () => ({ accountEntries: [], attachAccountMemory: async () => false }),
        }),
        readExposure: async artifactId => ({ grants: { artifactId, ownerAccountId: 'owner', access: 'owner', grants: [
          { principal: { kind: 'account', accountId: 'other' }, accessLevel: 'edit', createdByAccountId: 'owner', createdAt: 1, display: { name: null } },
        ] }, publicShares: { publicShares: [] } }),
      },
      // Artifact persistence is external; schema, transition, custody and replay remain canonical.
      approvalsCreate: async ({ request }) => { approval = request; return { artifactId: 'approval' }; },
      approvalsGet: async () => readApproval(),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!approval) throw new Error('Missing approval');
        // One write approves and claims an Ask that no check guards, from the status it expects (5f4c542b732).
        const transition = decideApprovalRequestTransition(approval, request, expectedStatus ? { expectedStatus } : undefined);
        if (!transition.ok) return transition;
        approval = request;
        return { ok: true };
      },
    });
    const context = { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      actionRequestId: 'reviewed-memory', defaultSessionId: currentSession.id, serverId: 'home' } as const;
    const input = { sessionRef: { serverId: 'home', sessionId: currentSession.id }, expectedMetadataRevision: 3, text: 'Reviewed preference' };
    const requested = mode === 'explicit'
      ? await executor.execute('approval.request.create', { actionId: 'memory.remember', actionArgs: input,
        summary: 'Remember', createdBy: { surface: 'agent' } }, context)
      : await executor.execute('memory.remember', input, context);
    expect(requested).toMatchObject({ ok: true });
    expect(approval).toMatchObject({ status: 'open', actionId: 'memory.remember' });
    if (mode === 'automatic') {
      const current = artifacts.get('project-a')!;
      artifacts.set('project-a', { ...current, revision: { headerVersion: 2, bodyVersion: 2 },
        body: JSON.stringify({ v: 1, index: [{ id: 'newer', text: 'Concurrent truth', createdAtMs: 2, sourceSessionRef: null }], topics: [] }) });
    } else if (mode === 'explicit') projectId = 'project-b';
    const before = new Map(artifacts);
    const captured = readApproval();
    if (!captured || captured.v !== 2) throw new Error('Expected a durable approval with execution origin');
    // This unsigned Agent proposal must not be reclassified as a UI host
    // proposal when a human later decides it (FX35 custody neighbor).
    expect(captured.executionOriginV1).toMatchObject({ surface: 'agent', caller: { kind: 'host' } });
    expect(await isCurrent({ origin: ApprovalExecutionOriginV1Schema.parse(captured.executionOriginV1), request: captured }),
      JSON.stringify(captured.executionOriginV1)).toBe(true);
    const decided = await executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' },
    });
    expect(decided, JSON.stringify({ decided, approval })).toMatchObject({ ok: true });
    if (mode === 'unchanged') {
      const settled = readApproval();
      expect({ status: settled?.status, execution: settled?.execution }).toEqual({
        status: 'executed', execution: expect.objectContaining({ ok: true }),
      });
      expect(writes).toBe(1);
      expect(JSON.parse(artifacts.get('project-a')!.body!).index).toMatchObject([
        { id: 'fact-project-a' }, { id: 'remembered', text: 'Reviewed preference' },
      ]);
      expect(artifacts.get('project-b')).toEqual(before.get('project-b'));
    } else {
      expect(approval).toMatchObject({ status: 'failed', execution: { ok: false,
        errorCode: expect.stringMatching(/^(version_mismatch|approval_stale)$/) } });
      expect(writes).toBe(0);
      expect(artifacts).toEqual(before);
    }
  });

  it('requires daemon locality for a Companion client read while retaining remote Account reads', async () => {
    const target = { kind: 'session' as const, sessionId: session('machine-elsewhere').id };
    mocks.fetchSessionById.mockResolvedValue(session('machine-elsewhere'));
    const resolver = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });
    const surface = { serverId: 'home', accountId: 'account-1', owner: { kind: 'companion' as const, sessionId: target.sessionId } };
    await expect(resolver({ actionId: 'widgets.item.inputs.get', target, currentMachineId: 'machine-local',
      actionInput: { ref: { surface, instanceId: 'checks' } } })).resolves.toBeNull();
    await expect(resolver({ actionId: 'widgets.item.inputs.get', target, currentMachineId: 'machine-local',
      actionInput: { ref: { surface: { ...surface, owner: { kind: 'home' } }, instanceId: 'checks' } } })).resolves.toEqual(target);
  });

  it('keeps a local Session caller approval current for an Account effect on a led remote Session', async () => {
    mocks.fetchSessionById.mockResolvedValue({ ...session('machine-elsewhere'), id: 'led-remote' });
    mocks.fetchAccountMachineReplacements.mockResolvedValue([]);
    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });
    const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
      accountId: 'account-1', machineId: 'machine-local', serverId: 'home-1', resolveTarget,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home-1', machineId: 'machine-local' }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }),
      isSessionCallerCurrent: async ({ caller }) => caller.sessionId === 'local-caller',
      resolveCurrentPermissionMode: async () => 'default',
    });
    const executionOrigin = { v: 1 as const, authority: 'account_automation' as const, surface: 'agent' as const,
      caller: { kind: 'session' as const, sessionId: 'local-caller', starterDepth: 0, turnDepth: 0 }, serverId: 'home-1', accountId: 'account-1',
      machineId: 'machine-local', sessionId: 'led-remote', target: { kind: 'session' as const, sessionId: 'led-remote' },
      callerPermissionMode: 'default' as const, actionId: 'session.tags.set' as const, requestId: 'approved-request' };
    await expect(isCurrent({ origin: executionOrigin })).resolves.toBe(true);
    expect(mocks.fetchSessionById).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'led-remote' }));
    // Explicit Machine restrictions still constrain the execution host.
    await expect(isCurrent({ origin: { ...executionOrigin, target: { kind: 'machine', machineId: 'machine-elsewhere' } } }))
      .resolves.toBe(false);
    mocks.fetchSessionById.mockResolvedValue(null);
    await expect(isCurrent({ origin: executionOrigin })).resolves.toBe(false);
  });

  it.each<Readonly<{ name: string; actionId: ActionId; input?: Record<string, unknown>; children?: ActionId[]; current: boolean }>>([
    { name: 'opens a plain terminal', actionId: 'machines.terminal.open', current: true },
    { name: 'changes a file', actionId: 'files.save', current: true },
    { name: 'opens the screen of an Agent', actionId: 'machines.terminal.open', input: { launch: { kind: 'happier_cli', args: ['claude'] } }, current: false },
    { name: 'opens a terminal with a typed command', actionId: 'machines.terminal.open', input: { launch: { kind: 'shell_command', command: 'claude' } }, current: false },
    { name: 'starts a Session', actionId: 'session.spawn_new', current: false },
    { name: 'starts a Run', actionId: 'execution.run.start', current: false },
    { name: 'starts a Workflow', actionId: 'workflow.run.start', current: false },
    { name: 'writes a Workflow', actionId: 'workflow.definition.update', current: false },
    { name: 'adds a Workflow trigger', actionId: 'workflow.trigger.add', current: false },
    { name: 'gets a Machine that starts a Session', actionId: 'machines.managed.acquire', children: ['session.spawn_new'], current: false },
    { name: 'calls an Action of a plugin', actionId: 'action.invoke', current: false },
  ])('needs the current Agent start rules only where the approved request may start one: $name', async ({ actionId, input, children, current }) => {
    const staleReasons: string[] = [];
    const policy = accountSettingsParse({}).sessionAgentSpawnPolicyV1;
    const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
      accountId: 'account-1', machineId: 'machine-local', serverId: 'home-1',
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS }),
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home-1', machineId: 'machine-local' }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }),
      isSessionCallerCurrent: async () => true,
      resolveCurrentPermissionMode: async () => 'default',
      // This Machine cannot open the settings of an encrypted requester.
      resolveCurrentSessionAgentSpawnPolicyV1: async () => null,
    });
    const actionInput = { serverId: 'home-1', machineId: 'machine-local', ...input };
    const origin = { v: 1 as const, authority: 'account_automation' as const, surface: 'agent' as const,
      caller: { kind: 'session' as const, sessionId: 'local-caller', starterDepth: 0, turnDepth: 0 }, serverId: 'home-1', accountId: 'account-1',
      machineId: 'machine-local', target: { kind: 'machine' as const, machineId: 'machine-local' },
      callerPermissionMode: 'default' as const, sessionAgentSpawnPolicyV1: policy, actionId, requestId: 'approved-request' };
    await expect(isCurrent({ origin, actionInput,
      ...(children ? { request: { v: 2, actionId, actionArgs: actionInput,
        preview: { hostReviewedChildren: { children: children.map(action => ({ action, role: action })) } } } as unknown as ApprovalRequest } : {}),
      reportStale: (reason: string) => { staleReasons.push(reason); } })).resolves.toBe(current);
    expect(staleReasons).toEqual(current ? [] : ['spawn_policy_unavailable']);
  });

  it('uses the requester’s settings for this carried Ask and refuses to reuse them for another Ask', async () => {
    const policy = accountSettingsParse({}).sessionAgentSpawnPolicyV1;
    const actionId = 'action.invoke' as const;
    const actionInput = { action: { pluginId: 'happier.telemetry', localId: 'capture/configure' }, input: { enabled: true } };
    const origin = { v: 1 as const, authority: 'account_automation' as const, surface: 'agent' as const,
      caller: { kind: 'session' as const, sessionId: 'local-caller', starterDepth: 0, turnDepth: 0 }, serverId: 'home-1',
      accountId: 'guest-account', machineId: 'machine-local', target: { kind: 'machine' as const, machineId: 'machine-local' },
      callerPermissionMode: 'default' as const, sessionAgentSpawnPolicyV1: policy, actionId, requestId: 'original-request' };
    const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
      accountId: 'guest-account', machineId: 'machine-local', serverId: 'home-1',
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS }),
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home-1', machineId: 'machine-local' }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }),
      isSessionCallerCurrent: async () => true,
      resolveCurrentPermissionMode: async () => 'default',
      resolveCurrentSessionAgentSpawnPolicyV1: async (_origin, _signal, replayArtifactId) => replayArtifactId === 'carried-ask' ? policy : null,
    });
    const request: ApprovalRequest = { v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'agent', sessionId: origin.caller.sessionId }, requestedSurface: 'agent', actionId, actionArgs: actionInput, executionOriginV1: origin,
      summary: 'Configure Capture' };
    await expect(isCurrent({ origin, request, replayArtifactId: 'carried-ask' })).resolves.toBe(true);
    await expect(isCurrent({ origin, request, replayArtifactId: 'another-ask' })).resolves.toBe(false);
  });

  it('keeps a signed host child Ask current under its own request ID and the retained root', async () => {
    const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(23));
    const target = { kind: 'machine' as const, machineId: 'controller' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-undo-proof', binding: {
      serverIdentityId: 'srv_home', accountId: 'account-1', custodianAccountId: 'account-1',
      machineId: 'controller', installationId: 'controller-installation', actionId: 'machines.guard.activity.undo',
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      requestId: 'guard-undo', requestEnvelopeDigest: 'c'.repeat(43), target,
    } });
    const childInput = { serverId: 'srv_home', machineId: 'controller', terminalKey: 'closed-terminal' };
    const childOrigin = (actionId: 'machines.terminal.open' | 'machines.guard.activity.undo', actionRequestId: string) =>
      buildApprovalExecutionOriginV1({ actionId, input: childInput, targetSessionId: null, context: {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home-profile',
        serverIdentityId: 'srv_home', runtimeAccountId: 'account-1', actionRequestId,
        externalActionTarget: target, externalActionExecutionAuthorization: authorization,
        signExternalActionApprovalInput: ({ actionId: signedActionId, input, target: signedTarget }) => signExternalActionApprovalInputV1({
          authorizationToken: authorization.token, actionId: signedActionId, input, target: signedTarget, privateKey: keys.secretKey }),
      } });
    const origin = childOrigin('machines.terminal.open', 'guard-undo-child');
    expect(origin).not.toBeNull();
    if (!origin) throw new Error('Signed host child approval origin was unavailable');
    let homeCurrent = true;
    // Only Home HTTP is substituted; schema, signature and root binding stay real.
    const verify = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://home.example/v1/actions/machines.guard.activity.undo/execution-authorization/verify');
      const admitted = homeCurrent && isRecord(body) && sameStrictJsonValue(body.binding, authorization.binding);
      return { status: admitted ? 200 : 403, data: admitted ? { ok: true }
        : { error: 'credential_scope_denied', authorizationRefusal: 'effect_family' } };
    });
    const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
      accountId: 'account-1', machineId: 'controller', serverId: 'home-profile',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', machineId: 'controller' }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: keys.publicKey,
      verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
        privateKey: keys.secretKey, installationId: 'controller-installation', serverHttpBaseUrl: 'https://home.example' }),
    });
    await expect(isCurrent({ origin, actionInput: childInput })).resolves.toBe(true);
    // The child signature binds its exact operands; another terminal is not approved.
    await expect(isCurrent({ origin, actionInput: { ...childInput, terminalKey: 'other' } })).resolves.toBe(false);
    // The root Action itself still needs its exact admitted request ID.
    expect(childOrigin('machines.guard.activity.undo', 'guard-undo-child')).toBeNull();
    homeCurrent = false;
    verify.mockClear();
    const reportStale = vi.fn();
    await expect(isCurrent({ origin, actionInput: childInput, reportStale })).resolves.toBe(false);
    // A refused scope is a stale credential that keeps Home's cause (88e59469e85).
    expect(reportStale).toHaveBeenCalledWith('credential_changed',
      expect.objectContaining({ phase: 'home.authorization.effect_family', httpStatus: 403 }));
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('rechecks a managed guest Session approval through Home source custody without inventing a guest-local source runner (cause=%s)', async hasCause => {
    const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(19));
    const caller = { kind: 'session' as const, sessionId: 'source-session', starterDepth: 1, turnDepth: 2 };
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const };
    const cause = hasCause ? { requestRef: 'authenticated-input', requester: { serverId: 'srv_home', accountId: 'account-1' },
      persona: { serverId: 'srv_home', sessionId: caller.sessionId }, origin: null } : undefined;
    const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, caller, sourceTurnId: 'accepted-turn',
      callerPermissionMode: 'yolo', causalPermissionAuthority, requestId: 'managed-creation',
      ...(cause ? { actionRequestAttributionV1: cause } : {}) });
    const target = { kind: 'machine' as const, machineId: 'guest' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-child-proof', binding: {
      serverIdentityId: 'srv_home', accountId: 'account-1', custodianAccountId: 'account-1',
      machineId: 'guest', installationId: 'guest-installation', actionId: 'session.spawn_new',
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      requestId: sessionActionOrigin.requestId, requestEnvelopeDigest: 'c'.repeat(43), target,
      sessionActionOrigin, sessionActionSource: { machineId: 'controller', installationId: 'controller-installation' },
      managedContinuation: { managedId: 'managed', creationRequestId: sessionActionOrigin.requestId,
        expectedIntentRevision: 0, controller: { machineId: 'controller', installationId: 'controller-installation' },
        acquireRequestEnvelopeDigest: 'a'.repeat(43) },
    } });
    const spawnInput = SessionSpawnNewInputV2Schema.parse({ executionTarget: { serverId: 'srv_home', machineId: 'guest' },
      directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'acme.agent', localId: 'coding' } } });
    const spawnPolicy = accountSettingsParse({}).sessionAgentSpawnPolicyV1;
    const origin = buildApprovalExecutionOriginV1({ actionId: 'session.spawn_new', input: spawnInput, targetSessionId: null, context: {
      surface: 'agent', authority: 'account_automation', actionCaller: caller, serverId: 'home-profile',
      serverIdentityId: 'srv_home', runtimeAccountId: 'account-1', actionRequestId: sessionActionOrigin.requestId,
      externalActionTarget: target, externalActionExecutionAuthorization: authorization,
      callerPermissionMode: 'yolo', causalPermissionAuthority, sessionAgentSpawnPolicyV1: spawnPolicy,
      ...(sessionActionOrigin.actionRequestAttributionV1 ? { actionRequestAttributionV1: sessionActionOrigin.actionRequestAttributionV1 } : {}),
      sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: sessionActionOrigin.sourceTurnId, via: 'action' },
      signExternalActionApprovalInput: ({ actionId, input, target: signedTarget }) => signExternalActionApprovalInputV1({
        authorizationToken: authorization.token, actionId, input, target: signedTarget, privateKey: keys.secretKey }),
    } });
    expect(origin).not.toBeNull();
    if (!origin) throw new Error('Canonical signed Session approval origin was unavailable');
    let homeCurrent = true;
    let permission = 'yolo';
    let currentPolicy = spawnPolicy;
    // Only Home HTTP and the current identity/permission/settings reads are
    // substituted. Signature verification, source selection and policy stay real.
    const verify = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://home.example/v1/actions/session.spawn_new/execution-authorization/verify');
      const admitted = homeCurrent && sameStrictJsonValue(z.looseObject({ binding: z.unknown() }).parse(body).binding, authorization.binding);
      return { status: admitted ? 200 : 401, data: admitted ? { ok: true }
        : { error: 'invalid_token', authorizationRefusal: 'source_after_principal' } };
    });
    const isCurrent = createDaemonApprovalExecutionOriginCurrentness({
      accountId: 'account-1', machineId: 'guest', serverId: 'home-profile',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_home', machineId: 'guest' }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS }),
      isAccountCurrent: async () => true,
      listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: keys.publicKey,
      verifyExternalExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
        privateKey: keys.secretKey, installationId: 'guest-installation', serverHttpBaseUrl: 'https://home.example' }),
      // The controller's source Session has no runner on this guest.
      isSessionCallerCurrent: async () => false,
      resolveCurrentPermissionMode: async () => permission,
      resolveCurrentSessionAgentSpawnPolicyV1: async () => currentPolicy,
    });
    const staleReasons: string[] = [];
    const check = () => isCurrent({ origin, actionInput: spawnInput, reportStale: (reason: string) => { staleReasons.push(reason); } });
    await expect(check()).resolves.toBe(true);
    // Editable Artifact content cannot replace the original Home-bound cause.
    await expect(isCurrent({ origin: { ...origin, actionRequestAttributionV1: {
      requestRef: 'forged-input', requester: { serverId: 'srv_home', accountId: 'other-person' },
      persona: { serverId: 'srv_home', sessionId: caller.sessionId }, origin: null,
    } }, actionInput: spawnInput })).resolves.toBe(false);
    homeCurrent = false;
    verify.mockClear();
    const reportStale = vi.fn();
    await expect(isCurrent({ origin, actionInput: spawnInput, reportStale })).resolves.toBe(false);
    // Home's typed cause travels with the stale reason (88e59469e85).
    expect(reportStale).toHaveBeenCalledWith('session_changed',
      expect.objectContaining({ phase: 'home.authorization.source_after_principal', httpStatus: 401 }));
    expect(verify).toHaveBeenCalledTimes(1);
    homeCurrent = true;
    permission = 'default';
    await expect(check()).resolves.toBe(false);
    permission = 'yolo';
    // Machine reach is Home's own rule (a406e279f0e); the daemon rechecks the rest of the policy.
    currentPolicy = { ...spawnPolicy, allowEnvironmentVariables: false };
    await expect(check()).resolves.toBe(false);
    expect(staleReasons.at(-1)).toBe('spawn_policy_changed');
    currentPolicy = spawnPolicy;
    // Home refuses a supplied binding that drops the signed managed-child tuple.
    await expect(isCurrent({ origin: { ...origin, externalActionExecutionAuthorization: {
      ...authorization, binding: { ...authorization.binding, managedContinuation: undefined },
    } }, actionInput: spawnInput })).resolves.toBe(false);
  });

  it('defaults an omitted target to this daemon machine without an Account lookup', async () => {
    const resolver = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });

    await expect(resolver({
      actionId: 'session.spawn_new',
      target: undefined,
      currentMachineId: 'machine-local',
    })).resolves.toEqual({ kind: 'machine', machineId: 'machine-local' });

    expect(mocks.fetchSessionById).not.toHaveBeenCalled();
  });

  it('refuses an explicitly different machine without looking up a Session', async () => {
    const resolver = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });

    await expect(resolver({
      actionId: 'session.spawn_new',
      target: { kind: 'machine', machineId: 'machine-elsewhere' },
      currentMachineId: 'machine-local',
    })).resolves.toBeNull();

    expect(mocks.fetchSessionById).not.toHaveBeenCalled();
  });

  it('re-resolves an explicit Session against the canonical session owner immediately before execution', async () => {
    const signal = new AbortController().signal;
    mocks.fetchSessionById.mockResolvedValue(session('machine-local'));
    const resolver = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });

    const admittedMachines: string[] = [];
    await expect(resolver({
      actionId: 'session.open',
      target: { kind: 'session', sessionId: 'c111111111111111111111111' },
      currentMachineId: 'machine-local',
      onAdmittedSessionMachine: machineId => admittedMachines.push(machineId),
      signal,
    })).resolves.toEqual({ kind: 'session', sessionId: 'c111111111111111111111111' });
    expect(admittedMachines).toEqual(['machine-local']);

    expect(mocks.fetchSessionById).toHaveBeenCalledWith({
      reason: 'session-action',
      token: 'daemon-token',
      sessionId: 'c111111111111111111111111',
      signal,
    });
    expect(mocks.fetchAccountMachineReplacements).not.toHaveBeenCalled();
  });

  it('uses the daemon exact-Home snapshot for collective Session target resolution', async () => {
    const serverFeaturesSnapshot = {
      status: 'unsupported' as const,
      reason: 'endpoint_missing' as const,
    };
    const resolveServerFeaturesSnapshot = vi.fn(async () => serverFeaturesSnapshot);
    mocks.fetchSessionById.mockResolvedValue(session('machine-local'));
    const resolver = createDaemonExternalActionTargetResolver({
      credentials: TOKEN_ONLY_CREDENTIALS,
      serverApiUrl: 'https://home.example.test',
      resolveServerFeaturesSnapshot,
    });

    await expect(resolver({
      actionId: 'session.open',
      target: { kind: 'session', sessionId: 'c111111111111111111111111' },
      currentMachineId: 'machine-local',
    })).resolves.toEqual({ kind: 'session', sessionId: 'c111111111111111111111111' });

    expect(resolveServerFeaturesSnapshot).toHaveBeenCalledOnce();
    expect(mocks.fetchSessionById).toHaveBeenCalledWith({
      reason: 'session-action',
      token: 'daemon-token',
      sessionId: 'c111111111111111111111111',
      serverFeaturesSnapshot,
    });
  });

  it('uses the encrypted Session metadata machine identity instead of a stale raw row projection', async () => {
    accountMode = 'e2ee';
    mocks.fetchSessionById.mockResolvedValue(encryptedSessionMetadata({
      machineId: 'machine-local',
      host: 'host-local',
      homeDir: '/home/local',
      rawMachineId: 'machine-elsewhere',
    }));
    const resolver = createDaemonExternalActionTargetResolver({
      credentials: ENCRYPTED_CREDENTIALS,
      currentMachineHost: 'host-local',
      currentMachineHomeDir: '/home/local',
    });

    await expect(resolver({
      actionId: 'session.open',
      target: { kind: 'session', sessionId: 'c111111111111111111111111' },
      currentMachineId: 'machine-local',
    })).resolves.toEqual({ kind: 'session', sessionId: 'c111111111111111111111111' });

    expect(mocks.fetchAccountMachineReplacements).not.toHaveBeenCalled();
  });

  it.each([{ kept: true, name: 'keeps' }, { kept: false, name: 'keeps no' }])(
    "answers for an encrypted person's own Session only where this computer $name sign-in for it, and never reads its raw row", async ({ kept }) => {
    accountMode = 'e2ee';
    mocks.fetchSessionById.mockResolvedValue({ ...encryptedSessionMetadata({ machineId: 'machine-local', rawMachineId: 'machine-local' }),
      metadataLayoutVersion: 1 });
    const asked: string[] = [];
    const resolver = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS,
      keepsRequesterSession: async sessionId => { asked.push(sessionId); return kept; } });
    const target = { kind: 'session' as const, sessionId: 'c111111111111111111111111' };

    await expect(resolver({ actionId: 'review.start', target, currentMachineId: 'machine-local' })).resolves.toEqual(kept ? target : null);
    expect(asked).toEqual([target.sessionId]);
  });

  it('refuses a Session owned by another machine when no replacement proof exists', async () => {
    mocks.fetchSessionById.mockResolvedValue(session('machine-elsewhere'));
    mocks.fetchAccountMachineReplacements.mockResolvedValue([]);
    const resolver = createDaemonExternalActionTargetResolver({ credentials: TOKEN_ONLY_CREDENTIALS });

    const admittedMachines: string[] = [];
    await expect(resolver({
      actionId: 'session.open',
      target: { kind: 'session', sessionId: 'c111111111111111111111111' },
      currentMachineId: 'machine-local',
      onAdmittedSessionMachine: machineId => admittedMachines.push(machineId),
    })).resolves.toBeNull();
    expect(admittedMachines).toEqual([]);
  });
});
