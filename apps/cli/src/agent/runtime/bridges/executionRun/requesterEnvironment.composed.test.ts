import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => (
  createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>())
));

import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { isInstalledAccountExecutionRun } from './requesterScope';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

const SAMPLE_NAMES = ['EXAMPLE_HOST_VALUE', 'OPENAI_API_KEY'] as const;

/** Compares names, not values. */
function readNames(environment: { values: Readonly<Record<string, string>>; unset: readonly string[] } | undefined) {
  if (!environment) throw new Error('The Agent received no launch environment');
  return {
    present: SAMPLE_NAMES.filter(name => Object.hasOwn(environment.values, name)),
    unset: SAMPLE_NAMES.filter(name => environment.unset.includes(name)),
    path: Object.hasOwn(environment.values, 'PATH'),
    caBundle: Object.hasOwn(environment.values, 'NODE_EXTRA_CA_CERTS'),
    noProxy: Object.hasOwn(environment.values, 'NO_PROXY'),
  };
}

function stubEnvironment() {
  for (const name of SAMPLE_NAMES) vi.stubEnv(name, 'dummy-value');
  vi.stubEnv('NODE_EXTRA_CA_CERTS', '/etc/ssl/dummy-ca.pem');
  vi.stubEnv('NO_PROXY', 'localhost');
}

const filtered = { present: [], unset: [...SAMPLE_NAMES], path: true, caBundle: true, noProxy: true };
const inherited = { present: [...SAMPLE_NAMES], unset: [], path: true, caBundle: true, noProxy: true };

it.each([
  { requesterKind: 'requester B', installedAccountId: 'account-a', expected: filtered },
  { requesterKind: 'requester A', installedAccountId: undefined, expected: inherited },
])('resolves the launch environment of a detached Run for $requesterKind', async ({ installedAccountId, expected }) => {
  stubEnvironment();
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
    // The launch runs without Agent isolation.
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: installedAccountId !== undefined },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) }),
    run: async fixture => {
    const requester = fixture.requesterWorkAttributionV1;
    const custodianAccountId = installedAccountId ?? requester.accountId;
    const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
      fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
    const bridge = new ExecutionRunHostBridge({ parentProvider: agentId, cwd: fixture.directory, machineId: requester.machineId,
      sendAcp: async () => {}, runtimeAccountId: custodianAccountId,
      resolveExecutionRunProfileCatalog: () => acquireExecutionRunRuntimeSnapshot({ sessionId: null, machineId: requester.machineId }) });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
      accountId: requester.accountId, custodianAccountId, admittedMachineRole: installedAccountId ? 'use' : 'manage',
      authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain', serverIdentityId: 'fixture-home',
      machineId: requester.machineId, installationId: requester.installationId, actionId: 'execution.run.start',
      requestId: 'detached-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: requester.machineId },
    } });
    const custody = await admitRequesterAccountActionContext({ authorization, credentials: fixture.credentials,
      serverId: requester.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
      isCurrent: async () => true });
    if (!custody) throw new Error('The signed requester was not admitted');
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
      policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      context: { cwd: fixture.directory, sessionId: null, serverId: requester.serverId, serverUrl: fixture.serverHttpBaseUrl,
        runtimeAccountId: custodianAccountId, readPromptCredentials: () => fixture.credentials } });
    const result = await actions.execute('execution.run.start', {
      sessionId: null, intent: 'plan', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
      ioMode: 'request_response', modelSelection: null, connectedServices: null,
    }, buildActionExecutorContextForRpc({ actionId: 'execution.run.start', serverId: requester.serverId,
      callerAuthority: 'present_user', callerInputAuthorization: custody.authorization, localActionContext: { surface: 'rpc' } }));
    if (!result.ok) throw new Error(`Start refused: ${result.errorCode}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
    try {
      await vi.waitFor(() => expect(fixture.nativeDetachedOpen, JSON.stringify(bridge.getPublic(runId)?.error)).toHaveBeenCalledTimes(1));
      expect(bridge.get(runId)?.requesterWorkAttributionV1?.accountId).toBe(requester.accountId);
      expect(readNames(fixture.nativeDetachedOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
    } finally {
      await bridge.stop(runId);
      await bridge.waitForTerminal(runId);
      await bridge.dispose();
    }
  } });
});

it.each([
  { starter: 'requester B', other: true, expected: filtered },
  { starter: 'requester A', other: false, expected: inherited },
])('resolves the launch environment of a Session Run for $starter', async ({ other, expected }) => {
  stubEnvironment();
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const requester = other ? { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' } : fixture.requesterWorkAttributionV1;
    const { runId } = await fixture.start({ requesterWorkAttributionV1: requester });
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(fixture.bridge!.getPublic(runId)?.error)).toHaveBeenCalledTimes(1));
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
    } finally {
      await fixture.bridge!.stop(runId);
      await fixture.bridge!.waitForTerminal(runId);
    }
  } });
});

it.each([
  { origin: 'names no Account', receipt: undefined, expected: inherited },
  { origin: 'has a receipt without an owner', receipt: 'writer', expected: filtered },
  { origin: 'has the owner receipt', receipt: 'owner', expected: inherited },
  { origin: 'has the owner receipt and Machine admission', receipt: 'admitted owner', expected: inherited },
] as const)('records the Account when a Session start $origin', async ({ receipt, expected }) => {
  stubEnvironment();
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const { serverId, accountId, machineId, installationId } = fixture.requesterWorkAttributionV1;
    const { sessionId } = fixture.session;
    const bridge = fixture.bridge!;
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
      policy: resolveExecutionRunPolicy(),
      context: { cwd: fixture.directory, sessionId, machineId, serverId, serverUrl: fixture.serverHttpBaseUrl,
        runtimeAccountId: accountId, readPromptCredentials: () => fixture.credentials,
        readHomeServerIdentityId: () => 'fixture-home',
        readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1 } });
    const result = await actions.execute('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
      ioMode: 'request_response', modelSelection: null, connectedServices: null,
    }, buildActionExecutorContextForRpc({ actionId: 'execution.run.start', defaultSessionId: sessionId, serverId,
      callerAuthority: 'present_user', runtimeAccountId: accountId,
      ...(receipt ? { rpcSessionAuthorization: { kind: 'session.write', sessionId,
        ...(receipt === 'writer' ? {} : { authority: 'sessionOwner' as const }) } } : {}),
      ...(receipt === 'admitted owner' ? { machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId,
        machineId, installationId, role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true } : {}) }));
    if (!result.ok) throw new Error(`Start refused: ${JSON.stringify(result)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(bridge.getPublic(runId)?.error)).toHaveBeenCalledTimes(1));
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
      expect(bridge.get(runId)?.admittedAccountId).toBe(expected === inherited ? accountId : null);
    } finally {
      await bridge.stop(runId);
      await bridge.waitForTerminal(runId);
    }
  } });
});

const attribution = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
const own = { requesterWorkAttributionV1: { ...attribution, accountId: 'account-a' } };

it('matches a Run to the installed Account by its retained requester', () => {
  const other = { ...attribution, accountId: 'account-b' };
  const matches = (run: Parameters<typeof isInstalledAccountExecutionRun>[0]['run']) =>
    isInstalledAccountExecutionRun({ run, installedAccountId: 'account-a' });
  expect(matches(own)).toBe(true);
  expect(matches({ admittedAccountId: 'account-a' })).toBe(true);
  expect(matches({ ...own, nativeRequester: null })).toBe(false);
  expect(matches({ ...own, admittedAccountId: null })).toBe(false);
  expect(matches({ requesterWorkAttributionV1: other })).toBe(false);
  expect(matches({ admittedAccountId: 'account-a', requesterWorkAttributionV1: other })).toBe(false);
  expect(matches({ ...own, nativeRequester: { kind: 'isolated', separationRequired: true, requester: other } })).toBe(false);
});

it('does not match a Run whose record names no Account', () => {
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: 'account-a' })).toBe(false);
  expect(isInstalledAccountExecutionRun({ run: undefined, installedAccountId: 'account-a' })).toBe(false);
  // The launch of a resumed Run names the person resuming it.
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: 'account-a', launch: { ingress: {
    machineAdmission: { actorAccountId: 'account-a', custodianAccountId: 'account-a', machineId: 'machine',
      installationId: 'installation', role: 'manage', encryptionMode: 'plain' } } } })).toBe(false);
});

it('matches no Run while the installed Account is unknown', () => {
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: undefined })).toBe(false);
  expect(isInstalledAccountExecutionRun({ run: own, installedAccountId: undefined })).toBe(false);
});
