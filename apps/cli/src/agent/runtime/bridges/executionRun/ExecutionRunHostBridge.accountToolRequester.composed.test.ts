import { randomUUID } from 'node:crypto';
import axios from 'axios';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime, type AgentExecutionRunRuntimeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readRequesterAccountActionContext, rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { writeCredentialsTokenOnly, writeStoredCredentialsForServerId } from '@/persistence';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

// The daemon's control route is another process; it prepares the home of a Run another Account asked for.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: async (input: { activationId?: string; connectedServices: unknown }) => ({ ok: true,
    result: { activationId: input.activationId ?? 'activation', env: {}, connectedServicesBindings: input.connectedServices } }),
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));
afterAll(() => pluginReloadController.shutdown());

const anchor = 'session.composer.inactiveResume';
const calls: readonly (readonly [ActionId, unknown])[] = [
  ['settings.get', { anchor }],
  ['settings.set', { anchor, value: 'online_only' }],
  ['machines.list', {}],
  ['secrets.list', {}],
  ['session.list', {}],
  ['artifact.get', { artifactId: 'document' }],
  ['session.message.send', { sessionId: 'another-session', message: 'Hello', idempotencyKey: 'message' }],
  ['workflow.run.start', { runId: 'e2a3c0c8-31a5-4b0e-9d0f-0d8a3a1c5b11', executionTarget: { kind: 'session' }, source: { kind: 'inline',
    definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'pause', document: { v: 1, blocks: [] } }] } } }],
];
/** Tools of this computer that would still reach something of the owner's. */
const ownerReaching: readonly (readonly [ActionId, unknown])[] = [
  ['deployments.cancel', { serverId: 'home', environmentId: 'environment', deploymentId: 'deployment', expectedReceiptRevision: 1 }],
  ['session.messages.recent.get', { sessionId: 'another-session' }],
  ['skills.found.list', { machineId: 'another-machine' }],
];
const commit = ['scm.commit.create', { cwd: '/work', message: 'Change' }] as const;
/** The computer itself answers this one, after asking its owner's settings what an Agent may do here. */
const ownAnswer = ['agents.backends.list', {}] as const;
/** Names no Session; the computer keeps everybody's background Runs. */
const runs = ['execution.run.list', {}] as const;
const settingValue = { owner: 'manual', guest: 'when_available' };
const signIn = (accountId: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: accountId,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null });
const accountOf = (headers: unknown) => {
  const authorization = readRecord(headers).Authorization;
  return typeof authorization === 'string' ? readAccountIdFromToken(authorization.replace(/^Bearer /u, '')) : null;
};

/** Whose sign-in Home sees when a background Agent uses Happier's own tools on the owner's computer. */
it.each([
  { name: "a guest's Workflow step", actor: 'guest', carries: 'signIn' },
  { name: "a guest's Workflow step whose requester is not named", actor: 'guest', carries: 'signInUnnamed' },
  { name: "a guest's own background Run", actor: 'guest', carries: 'signedRoot' },
  { name: 'a guest whose sign-in is not on this computer', actor: 'guest', carries: 'signedRootOnly' },
  { name: 'a guest admitted without anything of theirs', actor: 'guest', carries: 'nothing' },
  { name: 'an encrypted guest whose settings stay locked here', actor: 'guest', carries: 'settingsLocked' },
  { name: 'an encrypted guest whose signed start is here and whose settings stay locked', actor: 'guest', carries: 'signedSettingsLocked' },
  { name: "a guest's own Session on this computer", actor: 'guest', carries: 'ownRuntime' },
  { name: "the owner's Workflow step", actor: 'owner', carries: 'signIn' },
  { name: "the owner's own background Run", actor: 'owner', carries: 'nothing' },
  { name: 'work without an admitted caller', actor: 'owner', carries: 'noAdmission' },
] as const)('uses the sign-in of the person who asked: $name', async ({ actor, carries }) => {
  const runtimeAccountId = carries === 'ownRuntime' ? 'guest' : 'owner';
  const refusesAccount = carries === 'signedRootOnly' || carries === 'settingsLocked' || carries === 'signedSettingsLocked' || (actor === 'guest' && carries === 'nothing');
  const used = [...calls, ...(actor !== runtimeAccountId ? [runs] : []), ...(refusesAccount ? ownerReaching : []), ...(refusesAccount ? [ownAnswer] : []), ...(actor !== runtimeAccountId ? [commit] : [])];
  const runReaders: unknown[] = [];
  const homeRequests: { action: string | null; method: string; path: string; account: string | null }[] = [];
  let action: ActionId | null = null;
  const settings: Record<string, Record<string, unknown>> = Object.fromEntries((['owner', 'guest'] as const).map(accountId => [accountId, {
    sessionInactiveResumePolicy: settingValue[accountId],
    actionsSettingsV1: setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined), actionId: 'settings.set',
      surface: 'agent', approvalRequired: false }) }]));
  const f = await createProjectSessionRuntimeFixture({ serverId: 'home', serverUrl: `https://${randomUUID()}.home.test`,
    homeServerIdentityId: 'srv_home', accountId: actor, credentials: signIn(actor),
    machineAccess: { custodianAccountId: 'owner', role: 'manage', admitted: true },
    readAdditionalHttpResponse: async (url, request) => {
      const path = new URL(url).pathname;
      const account = accountOf(request?.headers);
      if (action) homeRequests.push({ action, method: 'GET', path, account });
      if (path === '/v2/account/settings' && account) return { status: 200, data: { content: { t: 'plain', v: settings[account] }, version: 0 } };
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
      if (path === '/v1/machines') return { status: 200, data: [] };
      if (path === '/v1/account/profile') return { status: 200, data: { id: account } };
      return undefined;
    } });
  await writeCredentialsTokenOnly(signIn(runtimeAccountId));
  await writeStoredCredentialsForServerId('home', signIn(runtimeAccountId));
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, request) => {
    const path = new URL(String(url)).pathname;
    const account = accountOf(request?.headers);
    if (action) homeRequests.push({ action, method: 'POST', path, account });
    const availability = absentAccountPluginAvailabilityHttpResponse(String(url), body);
    if (availability) return availability;
    if (path === '/v2/account/settings') {
      if (account) settings[account] = readRecord(readRecord(readRecord(body).content).v); return { status: 200, data: { success: true, version: 1 } }; }
    throw new Error(`Unexpected Home write: ${path}`);
  });
  onTestFinished(() => { vi.restoreAllMocks(); });

  const answers = new Map<ActionId, unknown>();
  const plugin = definePlugin({ id: 'test.account-tools', version: '0.0.0', displayName: 'Account tools',
    entrypoints: { daemon: './daemon.mjs' }, agents: { worker: {
      declaration: { title: 'Account tools', runtime: { kind: 'custom' }, primary: 'executionRuns',
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } },
      factory: () => ({ executionRuns: { open: (request, context: AgentExecutionRunRuntimeContextV1) => {
        if (request.kind !== 'create') throw new Error('Expected a new finite Run');
        return createFiniteExecutionRunHostRuntime({ request, signal: context.signal,
          unsupportedSendDiagnostic: { code: 'fixture_single_shot', severity: 'error' },
          mapFailure: error => ({ code: 'fixture_execution_failed', severity: 'error', message: String(error) }),
          async execute({ signal }) {
            for (const [actionId, input] of used) {
              action = actionId;
              answers.set(actionId, await context.services.actions.execute(actionId, input, { signal }).catch((error: unknown) => error));
            }
            action = null;
            return { status: 'complete' };
          } });
      } } }),
    } } });
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: f.directory,
    runtimeOptions: { resolveCurrentMachineId: () => 'machine',
      externalActionHomeBinding: { serverId: 'home', serverIdentityId: 'srv_home', externalActionMachineInstallationId: f.installation.installationId },
      // The daemon's receiver in the same process: it lists only the Runs of the person its caller names.
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async (method, _request, context) => {
        if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return { ok: false, errorCode: 'method_not_found', error: 'method_not_found' };
        runReaders.push(context?.localActionContext?.externalActionExecutionAuthorization?.binding.accountId ?? null);
        return { runs: [] };
      } }, agentIsolation: {
      requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'srv_home', hostAccountAgent: {
        accountId: runtimeAccountId, custodianAccountId: 'owner', machineId: 'machine', installationId: f.installation.installationId } }),
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } },
    plugins: [{ manifest: plugin.manifest, replaceExisting: true, files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate: plugin.activate }) }] });
  onTestFinished(() => fixture.dispose());
  const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
  const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog();
  const installationId = f.installation.installationId;
  const machineAdmission = { actorAccountId: actor, custodianAccountId: 'owner', machineId: 'machine', installationId,
    role: 'manage' as const, encryptionMode: 'plain' as const };
  const signedRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root', binding: {
      accountId: actor, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
      serverIdentityId: 'srv_home', machineId: 'machine', installationId, actionId: 'execution.run.start', requestId: randomUUID(),
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' } } });
  // The daemon admits a signed start together with the sign-in its person left on this computer.
  // Another person's computer never holds the key to an encrypted Account's settings.
  const locked = createInvocationSavedSecretOperationContextV1({ credentials: signIn(actor), settingsWithheld: true,
    snapshot: f.bootstrap.savedSecretOperationContext.readSnapshot(), serverHttpBaseUrl: f.bootstrap.serverHttpBaseUrl, isCurrent: async () => true });
  const signed = carries === 'signedRoot' || carries === 'signedSettingsLocked' ? await admitRequesterAccountActionContext({ authorization: signedRoot, credentials: signIn(actor),
    serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: f.bootstrap.serverHttpBaseUrl,
    isCurrent: async () => true, isCustodyCurrent: async () => true }) : null;
  if ((carries === 'signedRoot' || carries === 'signedSettingsLocked') && !signed) throw new Error('The signed start was not admitted');
  if (signed) onTestFinished(() => signed.dispose());
  const authorization = signed && carries === 'signedSettingsLocked' ? rebindRequesterAccountActionContext(signed.authorization, signed.authorization,
    { ...readRequesterAccountActionContext(signed.authorization)!, savedSecretOperationContext: locked }) : signed?.authorization ?? signedRoot;
  const root = retainVerifiedExternalActionRequester({ isCurrent: async () => true, authorization });
  const ingress: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'account_automation',
    verifyMachineAdmissionCurrent: async () => true,
    ...(carries === 'noAdmission' ? {} : { machineAdmission }),
    ...(carries === 'settingsLocked' ? { requesterSessionBootstrap: { ...f.bootstrap, savedSecretOperationContext: locked } } : {}),
    ...(carries === 'signIn' || carries === 'signInUnnamed' ? { requesterSessionBootstrap: f.bootstrap } : {}),
    ...(carries === 'signedRoot' || carries === 'signedRootOnly' || carries === 'signedSettingsLocked' || carries === 'ownRuntime' ? { callerInputAuthorization: root,
      localActionContext: { authority: 'account_automation', externalActionExecutionAuthorization: root } } : {}) };
  const bridge = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: f.directory, machineId: 'machine', happyHomeDir: f.directory,
    runtimeAccountId, resolveAccountSettings: async () => ({}), sendAcp: async () => {},
    resolveExecutionRunProfileCatalog: () => ({ profileCatalog, engineRegistry }) });
  onTestFinished(() => bridge.dispose());
  const attribution = actor === 'guest' && carries !== 'signInUnnamed' ? { actionRequestAttributionV1: { requestRef: 'request',
    requester: { serverId: 'home', accountId: 'guest' }, persona: { serverId: 'home', sessionId: 'parent-session' }, origin: null } } : {};
  const started = await bridge.start({ sessionId: null, intent: 'agent', ...attribution,
    backendTarget: { kind: 'agent', identity: { pluginId: plugin.manifest.id, localId: 'worker' } },
    instructions: 'Use the Account tools', permissionMode: 'yolo', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    requesterWorkAttributionV1: { serverId: 'home', accountId: actor, machineId: 'machine', installationId },
    projectLaunchContext: { ingress, isCurrent: () => true, resolveRuntime: async () => null } });
  await bridge.waitForTerminal(started.runId);
  const run = JSON.stringify(bridge.getPublic(started.runId));
  const seen = JSON.stringify({ run, homeRequests, answers: [...answers].map(([id, answer]) => [id, answer instanceof Error ? String(answer) : answer]) });
  expect([...answers.keys()], seen).toEqual(used.map(([id]) => id));
  if (actor !== runtimeAccountId) {
    // No commit in the owner's name: the Action's own rule says so where the person is named.
    expect(readRecord(answers.get('scm.commit.create')).code, seen).toBe(carries === 'signIn' || carries === 'nothing' || carries === 'settingsLocked' ? 'permission_denied' : 'requester_account_material_unavailable');
    answers.delete('scm.commit.create');
    // Everybody sees their own background Runs: the receiver gets the signed person, or nothing is asked.
    const signedHere = carries === 'signedRoot' || carries === 'signedSettingsLocked';
    expect(runReaders, seen).toEqual(signedHere ? [actor] : []);
    if (signedHere) expect(answers.get(runs[0]), seen).toEqual({ runs: [] });
    else if (refusesAccount) expect(readRecord(answers.get(runs[0])).code, seen).toBe('requester_account_material_unavailable');
    answers.delete(runs[0]);
  }
  if (refusesAccount) {
    expect(answers.get(ownAnswer[0]), seen).not.toBeInstanceOf(Error);
    answers.delete(ownAnswer[0]);
    expect([...answers.values()].map(answer => readRecord(answer).code), seen)
      .toEqual([...calls, ...ownerReaching].map(() => 'requester_account_material_unavailable'));
    expect(homeRequests.filter(request => request.action !== ownAnswer[0])).toEqual([]);
    return;
  }
  expect([...new Set(homeRequests.map(request => request.account).filter(account => account !== null))], seen).toEqual([actor]);
  for (const id of ['settings.get', 'settings.set', 'secrets.list'] as const) {
    expect(homeRequests.some(request => request.action === id), seen).toBe(true);
    expect(answers.get(id), seen).not.toBeInstanceOf(Error);
  }
  expect(answers.get('settings.get')).toMatchObject({ value: settingValue[actor] });
  expect(Object.values(settings).map(saved => saved.sessionInactiveResumePolicy)).toEqual((['owner', 'guest'] as const)
    .map(accountId => accountId === actor ? 'online_only' : settingValue[accountId]));
});
