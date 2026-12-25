import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime, type AgentExecutionRunRuntimeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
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
  // Outside a Session these answer with the asking Account's settings.
  ['agents.backends.list', {}],
  ['policy.templates', { format: 'mobileconfig' }],
];
const commit = ['scm.commit.create', { cwd: '/work', message: 'Change' }] as const;
/** Names no Session; the computer keeps everybody's background Runs. */
const runs = ['execution.run.list', {}] as const;
const sealedDataKey = new Uint8Array(32).fill(17);
const sealedKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sealedDataKey,
  recipientPublicKey: tweetnacl.box.keyPair().publicKey, randomBytes: tweetnacl.randomBytes })).toString('base64');
const secretContent = { v: 1 as const, name: 'Private name', kind: 'token' as const, value: 'private-value' };
/** A saved secret of an encrypted Account, as Home returns it: only that Account's own computers hold its key. */
const sealedSecret = { resourceId: 'credential', encryptionMode: 'e2ee',
  storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'credential', mode: 'e2ee', content: secretContent,
    resourceDataKey: sealedDataKey, randomBytes: tweetnacl.randomBytes }),
  recipientEnvelope: { encryptedDataKey: sealedKey, recipientContentPublicKeyFingerprint: 'recipient' },
  entry: { ref: formatSharedSavedSecretRefV1('credential'), source: 'shared_resource', relationship: 'owner', ownerAccountId: 'guest',
    name: null, kind: 'token', revision: 3, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } };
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
  { name: 'an encrypted guest whose own request came without their settings', actor: 'guest', carries: 'signedRequestLocked' },
  { name: 'a guest whose settings could not be loaded here', actor: 'guest', carries: 'settingsFailed' },
  { name: "a guest's own Session on this computer", actor: 'guest', carries: 'ownRuntime' },
  { name: "the owner's Workflow step", actor: 'owner', carries: 'signIn' },
  { name: "the owner's own background Run", actor: 'owner', carries: 'nothing' },
  { name: 'work without an admitted caller', actor: 'owner', carries: 'noAdmission' },
] as const)('uses the sign-in of the person who asked: $name', async ({ actor, carries }) => {
  const runtimeAccountId = carries === 'ownRuntime' ? 'guest' : 'owner';
  const signedLocked = carries === 'signedSettingsLocked' || carries === 'signedRequestLocked';
  const settingsLocked = carries === 'settingsLocked' || signedLocked;
  const refusesAccount = carries === 'signedRootOnly' || carries === 'settingsFailed' || (actor === 'guest' && carries === 'nothing');
  const used = [...calls, ...(actor !== runtimeAccountId ? [runs] : []), ...(refusesAccount || settingsLocked ? ownerReaching : []), ...(actor !== runtimeAccountId ? [commit] : [])];
  const runReaders: unknown[] = [];
  const fileWriters: unknown[] = [];
  const homeRequests: { action: string | null; method: string; path: string; account: string | null }[] = [];
  let action: ActionId | null = null;
  const settings: Record<string, Record<string, unknown>> = Object.fromEntries((['owner', 'guest'] as const).map(accountId => [accountId, {
    sessionInactiveResumePolicy: settingValue[accountId],
    actionsSettingsV1: (['settings.set', 'daemon.filesystem.writeFile'] as const).reduce((saved, actionId) =>
      setActionApprovalOverride({ settings: saved, actionId, surface: 'agent', approvalRequired: false }), normalizeActionsSettingsV1(undefined)) }]));
  const f = await createProjectSessionRuntimeFixture({ serverId: 'home', serverUrl: `https://${randomUUID()}.home.test`,
    homeServerIdentityId: 'srv_home', accountId: actor, credentials: signIn(actor),
    machineAccess: { custodianAccountId: 'owner', role: 'manage', admitted: true },
    readAdditionalHttpResponse: async (url, request) => {
      const path = new URL(url).pathname;
      const account = accountOf(request?.headers);
      if (action) homeRequests.push({ action, method: 'GET', path, account });
      if (settingsLocked && account === 'guest') {
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } } };
        if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'encrypted', c: 'sealed-settings' }, version: 1 } };
        if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [sealedSecret] } };
        if (path === '/v1/artifacts/document') return { status: 200, data: { id: 'document', ownerAccountId: 'guest', access: 'owner',
          encryptionMode: 'e2ee', publicAudience: 'none', dataEncryptionKey: sealedKey, header: 'sealed-header', body: 'sealed-body',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      }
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
    if (path === '/v1/artifacts/read') return artifactReadResponse(body, () => null);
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
            const file = ['daemon.filesystem.writeFile', { rootPath: f.directory, path: join(f.directory, 'step.txt'),
              content: Buffer.from('step').toString('base64'), expectedHash: null }] as const;
            for (const [actionId, input] of [...used, ...(refusesAccount || settingsLocked ? [file] : [])]) {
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
        if (method === RPC_METHODS.DAEMON_FILESYSTEM_WRITE_FILE || method === RPC_METHODS.WRITE_FILE) {
          fileWriters.push(context?.rpcContext?.machineAdmission?.actorAccountId ?? null);
          return { success: true, hash: 'a'.repeat(64) };
        }
        runReaders.push(context?.localActionContext?.externalActionExecutionAuthorization?.binding.accountId ?? null);
        return { runs: [] };
      } }, agentIsolation: {
      requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'srv_home', hostAccountAgent: {
        accountId: runtimeAccountId, custodianAccountId: 'owner', machineId: 'machine', installationId: f.installation.installationId } }),
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } },
    plugins: [{ manifest: plugin.manifest, replaceExisting: true, files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate: plugin.activate }) }] });
  onTestFinished(() => fixture.dispose());
  // This Agent signs in by itself in a home of its own, so an encrypted guest's start that names no account isn't refused.
  const acquireEntry = fixture.registry.acquireAgentCatalogEntry!;
  vi.spyOn(fixture.registry, 'acquireAgentCatalogEntry').mockImplementation(async agentId => {
    const entry = await acquireEntry(agentId);
    return entry && { ...entry,
      getCliAuthSpec: async () => ({ binaryNames: [], isSafeForBackgroundChecks: true, observesLocalCredentials: true as const }),
      getConnectedServiceStateSharingDescriptor: async () => ({ providerId: agentId, providerSupportStatus: 'supported' as const,
        nativeHome: { environmentKey: 'EXAMPLE_AGENT_HOME', defaultRelativePath: '.example', materializedDirectoryName: 'example-home' },
        config: { supported: false, modes: [], entries: [] },
        state: { supported: false, modes: [], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity' as const },
        authIsolation: { mode: 'materialized_home' as const, secretEntries: [] } }) };
  });
  const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
  const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog();
  const installationId = f.installation.installationId;
  const machineAdmission = { actorAccountId: actor, custodianAccountId: 'owner', machineId: 'machine', installationId,
    role: 'manage' as const, encryptionMode: 'plain' as const };
  const signedRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root', binding: {
      accountId: actor, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: settingsLocked ? 'e2ee' : 'plain',
      serverIdentityId: 'srv_home', machineId: 'machine', installationId, actionId: 'execution.run.start', requestId: randomUUID(),
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' } } });
  // The daemon admits a signed start together with the sign-in its person left on this computer.
  // Another person's computer never holds the key to an encrypted Account's settings.
  expect(f.bootstrap.settingsWithheld ?? false).toBe(settingsLocked);
  const failed = createInvocationSavedSecretOperationContextV1({ credentials: signIn(actor), snapshot: null,
    loadSettingsSnapshot: async () => { throw new Error('Home did not answer'); }, serverHttpBaseUrl: f.bootstrap.serverHttpBaseUrl, isCurrent: async () => true });
  const signed = carries === 'signedRoot' || signedLocked ? await admitRequesterAccountActionContext({ authorization: signedRoot, credentials: signIn(actor),
    serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: f.bootstrap.serverHttpBaseUrl,
    isCurrent: async () => true, isCustodyCurrent: async () => true }) : null;
  if ((carries === 'signedRoot' || signedLocked) && !signed) throw new Error('The signed start was not admitted');
  if (signed) onTestFinished(() => signed.dispose());
  const authorization = signed && carries === 'signedSettingsLocked' ? rebindRequesterAccountActionContext(signed.authorization, signed.authorization,
    { ...readRequesterAccountActionContext(signed.authorization)!, savedSecretOperationContext: f.bootstrap.savedSecretOperationContext }) : signed?.authorization ?? signedRoot;
  const root = retainVerifiedExternalActionRequester({ isCurrent: async () => true, authorization });
  const ingress: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'account_automation',
    verifyMachineAdmissionCurrent: async () => true,
    ...(carries === 'noAdmission' ? {} : { machineAdmission }),
    ...(carries === 'settingsFailed' ? { requesterSessionBootstrap: { ...f.bootstrap, savedSecretOperationContext: failed } } : {}),
    ...(carries === 'settingsLocked' || carries === 'signIn' || carries === 'signInUnnamed' ? { requesterSessionBootstrap: f.bootstrap } : {}),
    ...(carries === 'signedRoot' || carries === 'signedRootOnly' || signedLocked || carries === 'ownRuntime' ? { callerInputAuthorization: root,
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
  expect([...answers.keys()], seen).toEqual([...used.map(([id]) => id), ...(refusesAccount || settingsLocked ? ['daemon.filesystem.writeFile'] : [])]);
  if (actor !== runtimeAccountId) {
    // No commit in the owner's name: the Action's own rule says so where the person is named.
    expect(readRecord(answers.get('scm.commit.create')).code, seen).toBe(carries === 'signIn' || carries === 'nothing' || carries === 'settingsLocked' || carries === 'settingsFailed' ? 'permission_denied' : 'requester_account_material_unavailable');
    answers.delete('scm.commit.create');
    // Everybody sees their own background Runs: the receiver gets the signed person, or nothing is asked.
    const signedHere = carries === 'signedRoot' || signedLocked;
    expect(runReaders, seen).toEqual(signedHere ? [actor] : []);
    if (signedHere) expect(answers.get(runs[0]), seen).toEqual({ runs: [] });
    else if (refusesAccount) expect(readRecord(answers.get(runs[0])).code, seen).toBe('requester_account_material_unavailable');
    answers.delete(runs[0]);
  }
  if (refusesAccount || settingsLocked) {
    // What the computer itself does stays possible, and it is told for whom. A signed start can't be spent on another Action, as before.
    const writes = carries !== 'signedRootOnly' && !signedLocked;
    expect(fileWriters, seen).toEqual(writes ? ['guest'] : []);
    if (writes) expect(answers.get('daemon.filesystem.writeFile'), seen).toMatchObject({ success: true });
    answers.delete('daemon.filesystem.writeFile');
  }
  if (settingsLocked) {
    // The guest's Agent only reads, as in their own Session.
    for (const id of ['settings.set', 'session.message.send', 'workflow.run.start', 'deployments.cancel'] as const) {
      expect(readRecord(answers.get(id)).code, seen).toBe('action_disabled');
      expect(homeRequests.filter(request => request.action === id), seen).toEqual([]);
    }
    expect(settings.guest!.sessionInactiveResumePolicy).toBe(settingValue.guest);
    expect(answers.get('agents.backends.list'), seen).not.toBeInstanceOf(Error);
    // Sealed content is named as sealed, never shown as empty.
    expect(answers.get('settings.get'), seen).toBeInstanceOf(Error);
    expect(answers.get('artifact.get'), seen).toBeInstanceOf(Error);
    // One request doesn't load the list of secret names; a Session does.
    if (carries === 'signedRequestLocked') expect(readRecord(answers.get('secrets.list')).code, seen).toBe('requester_account_material_unavailable');
    else expect(answers.get('secrets.list'), seen).toMatchObject({ secrets: [], older: [{ secretId: 'credential', status: 'unreadable' }] });
    const reads = homeRequests.filter(request => request.action !== 'daemon.filesystem.writeFile');
    expect(reads.map(request => request.action), seen).toEqual(expect.arrayContaining([
      ...(carries === 'signedRequestLocked' ? [] : ['secrets.list']), 'settings.get', 'artifact.get']));
    expect([...new Set(reads.map(request => request.account).filter(account => account !== null))], seen).toEqual(['guest']);
    return;
  }
  if (refusesAccount) {
    expect([...answers.values()].map(answer => readRecord(answer).code), seen)
      .toEqual([...calls, ...ownerReaching].map(() => 'requester_account_material_unavailable'));
    expect(homeRequests.filter(request => request.action !== 'daemon.filesystem.writeFile')).toEqual([]);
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
