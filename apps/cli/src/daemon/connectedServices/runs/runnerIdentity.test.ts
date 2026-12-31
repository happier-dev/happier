import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bindHeldWorkflowRun, type StoredCredentials } from '@/persistence';
import { reloadConfiguration } from '@/configuration';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { WorkflowRunSignInsV1Schema } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import type { TrackedSession } from '@/daemon/types';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createExecutionRunConnectedServicesRunnerIdentityCapture } from './runnerIdentity';
import { withPendingRunTeamAccount } from './pendingRunTeamAccount';
import { keepSignInsForSessionRuns } from '../sessionGrants/lentConnectedAccounts';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { RunTeamConnectedAccountV1Schema } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'run-runner-identity-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(directory, { recursive: true, force: true });
});

describe("the Team account a guest's start brought for a Run in their Session", () => {
  const requestId = 'team-start';
  const runId = deriveExecutionRunIdFromActionRequestId(requestId);
  const slot = { kind: 'connected_service_purpose' as const,
    purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'model_upstream_api_key' } };
  const disclosedMember = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'team-account' };
  const account = RunTeamConnectedAccountV1Schema.parse({
    selection: { teamId: 'team', resourceRevision: 1, parentSessionId: 'session', use: { resourceId: 'shared', disclosedMember, slot } },
    payload: { v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: 'home', teamId: 'team', resourceRevision: 1,
      resourceId: 'shared', recipientAccountId: 'account-b', sourceVersion: `csr_${'a'.repeat(22)}`,
      sourceMember: { kind: 'connected_account', service: disclosedMember.service, connectedAccountId: disclosedMember.accountId },
      material: { kind: 'qualified_connected_account', authenticationModeId: 'api-key', configuration: null,
        credential: { v: 1, values: { token: 'synthetic-team-key' } } } } });
  const brings = { requestId, requesterAccountId: 'account-b', expiresAt: Date.now() + 60_000, account };

  async function prepareAccounts() {
    const tracked = { trackingKey: mintSessionTrackingKey(), pid: 4242, sessionRunnerPid: 4242, processStartTimeMs: 1,
      startedBy: 'daemon' as const, happySessionId: 'session' };
    await retainExecutionRunState({ ...run('running'), runId, sessionId: 'session' });
    const identity = await createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
      externalActionAccountId: 'owner', trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]), isCurrent: () => true,
      getApiMachineForSessions: () => null })({ runnerPid: 4242, runId, selectedDirectTeamAccount: true });
    if (!identity || !('identity' in identity)) throw new Error('The Run was not captured');
    const answer = await identity.lentConnectedAccounts?.({ v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
      source: 'team_resource', deliveryMode: 'direct', resourceId: 'shared', disclosedMember } } });
    return answer?.ok === true && answer.runTeamCredentials?.length === 1;
  }

  it('waits for the Run that prepares its accounts after the start has answered, and is handed over once', async () => {
    await withPendingRunTeamAccount(brings, async () => ({ runId }));
    expect(await prepareAccounts()).toBe(true);
    expect(await prepareAccounts()).toBe(false);
  });

  it.each([
    ['the start was refused', brings, async () => ({ ok: false })],
    ['the start failed', brings, async () => { throw new Error('The Run could not start'); }],
    ['the signed choice has expired', { ...brings, expiresAt: 1 }, async () => ({ runId })],
    ['it came for somebody else', { ...brings, requesterAccountId: 'someone-else' }, async () => ({ runId })],
    ['it came for another Session', { ...brings, account: { ...account, selection: { ...account.selection, parentSessionId: 'other' } } }, async () => ({ runId })],
  ])('is gone when %s', async (_why, input, start) => {
    await withPendingRunTeamAccount<unknown>(input, start).catch(() => undefined);
    expect(await prepareAccounts()).toBe(false);
  });
});

const run = (status: ExecutionRunState['status']): ExecutionRunState => ({ runId: 'run-b', callId: 'call', sidechainId: 'side', depth: 0,
  sessionId: null, intent: 'delegate', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Inspect.',
  requesterWorkAttributionV1: { serverId: 'home', accountId: 'account-b', machineId: 'machine', installationId: 'installation' },
  permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status, startedAtMs: 1,
  ...(status === 'running' ? {} : { finishedAtMs: 2 }), resumeHandle: null });

it.each(['running', 'succeeded'] as const)('prepares a home, but no account, for a %s detached Run of another Account', async status => {
  await retainExecutionRunState(run(status));
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
    externalActionAccountId: 'account-a', trackedSessionsByKey: new Map(), isCurrent: () => true,
    getApiMachineForSessions: () => ({ captureExecutionRunRequester: async () => null,
      captureExecutionRunResumeMaterialization: (runId: string, occurrence: string) => ({
        isCurrent: () => runId === 'run-b' && occurrence === 'resume-occurrence' }) }) as unknown as ApiMachineClient });
  const request = { runnerPid: process.pid, runId: 'run-b', controllerOccurrenceId: 'resume-occurrence' };
  expect(await capture(request)).toBeNull();
  const home = await capture({ ...request, requesterHome: true });
  expect(home).toMatchObject({ parentSessionId: null });
  expect(home).not.toHaveProperty('requesterSessionBootstrap');
  if (status === 'succeeded') expect(await capture({ ...request, controllerOccurrenceId: 'earlier', requesterHome: true })).toBeNull();
});

it('reopens a resting detached Run with the replacement controller occurrence', async () => {
  const priorHost = fork(fileURLToPath(new URL('../../../agent/runtime/bridges/executionRun/testkit/retainedRunHost.fixture.ts', import.meta.url)), {
    execArgv: ['--import', fileURLToPath(new URL('../../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url))],
    env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../tsconfig.runtime.json', import.meta.url)) },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const departed = once(priorHost, 'exit');
  const checkpointMessage = () => Promise.race([
    once(priorHost, 'message').then(([message]) => message),
    departed.then(() => { throw new Error('Prior host exited before checkpointing'); }),
  ]);
  const checkpoint = { ...run('running'), runClass: 'long_lived', ioMode: 'streaming', turnInFlight: false,
    inputTurns: { occurrenceId: 'earlier-controller', last: { turnId: 'first-turn', inputIds: ['first-input'], state: 'completed' } },
  };
  try {
    expect(await checkpointMessage()).toBe('ready');
    const saved = checkpointMessage();
    priorHost.send(checkpoint);
    expect(await saved).toBe('retained');
  } finally {
    priorHost.kill('SIGKILL');
    await departed;
  }
  expect(await readRetainedExecutionRunRecord(checkpoint.runId)).toMatchObject({
    ownerPid: priorHost.pid, state: { status: 'running', turnInFlight: false },
  });

  let current = true;
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({
    machineId: 'machine', serverId: 'home', externalActionAccountId: 'account-a',
    trackedSessionsByKey: new Map(), isCurrent: () => true,
    getApiMachineForSessions: () => ({
      // Adapts the controller's existing exact-occurrence authority at the process boundary.
      captureExecutionRunResumeMaterialization: (runId: string, occurrence: string) =>
        runId === checkpoint.runId && occurrence === 'resuming-controller' && current
          ? { occurrenceId: occurrence, isCurrent: () => current } : null,
    }) as unknown as ApiMachineClient,
  });
  const request: Parameters<typeof capture>[0] = { runnerPid: process.pid, runId: checkpoint.runId, requesterHome: true };
  expect(await capture(request)).toBeNull();
  expect(await capture({ ...request, controllerOccurrenceId: 'earlier-controller' })).toBeNull();
  const identity = await capture({ ...request, controllerOccurrenceId: 'resuming-controller' });
  expect(identity).toMatchObject({ parentSessionId: null });
  expect(identity).not.toHaveProperty('requesterSessionBootstrap');
  if (!identity || !('identity' in identity)) throw new Error('Replacement Run controller was not captured');
  expect(identity.isCurrent()).toBe(true);
  current = false;
  expect(identity.isCurrent()).toBe(false);
  expect(await capture({ ...request, controllerOccurrenceId: 'resuming-controller' })).toBeNull();
}, 90_000);

it.each([
  { placement: 'encrypted guest', encrypted: true, ownMachine: false, lends: true },
  { placement: 'plain guest', encrypted: false, ownMachine: false, lends: false },
  { placement: 'encrypted owner', encrypted: true, ownMachine: true, lends: false },
])('chooses the account route for a detached Workflow Run of an $placement', async ({ encrypted, ownMachine, lends }) => {
  const { originWorkflowRunId, ...running } = { ...run('running'), originWorkflowRunId: 'workflow-1' };
  const { installationId } = await readOrCreateInstallationIdentity();
  const attribution = { ...running.requesterWorkAttributionV1!, installationId };
  await retainExecutionRunState({ ...running, originWorkflowRunId, requesterWorkAttributionV1: attribution });
  const credentials: StoredCredentials = { token: 'guest-token', encryption: null };
  const bootstrap = { attribution, allowNativeAccountCredentials: ownMachine, isCurrent: async () => true, credentials: encrypted
    ? bindHeldWorkflowRun(credentials, { runId: 'workflow-1', birth: { runDataKey: 'unused', dataEncryptionKey: 'unused' } } as never) : credentials };
  const captured = await createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
    externalActionAccountId: ownMachine ? attribution.accountId : 'account-a', trackedSessionsByKey: new Map(), isCurrent: () => true,
    getApiMachineForSessions: () => ({ captureExecutionRunRequester: async () => ({ workflowRunId: 'workflow-1', attribution, bootstrap, isCurrent: () => true }),
      captureExecutionRunResumeMaterialization: () => null }) as unknown as ApiMachineClient })({ runnerPid: process.pid, runId: 'run-b' });
  expect(captured).toMatchObject({ requesterSessionBootstrap: { attribution: { accountId: 'account-b' } } });
  expect(captured && 'lentConnectedAccounts' in captured).toBe(lends);
});

it.each([
  { person: 'an encrypted guest', settingsWithheld: true, lends: true },
  { person: 'a plain guest', settingsWithheld: undefined, lends: false },
])('answers a detached Run of $person with the accounts they may use there', async ({ settingsWithheld, lends }) => {
  const attribution = { ...run('running').requesterWorkAttributionV1!, installationId: (await readOrCreateInstallationIdentity()).installationId };
  await retainExecutionRunState({ ...run('running'), requesterWorkAttributionV1: attribution });
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [{
    account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'own' },
    content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1, values: { accessToken: 'lent' } } } }] });
  const bootstrap = { attribution, credentials: { token: 'guest-token', encryption: null }, isCurrent: async () => true, ...(settingsWithheld ? { settingsWithheld } : {}) } as unknown as AdmittedRequesterSessionBootstrap;
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
    externalActionAccountId: 'account-a', trackedSessionsByKey: new Map(), isCurrent: () => true,
    getApiMachineForSessions: () => ({ captureExecutionRunRequester: async () => ({ bootstrap, runSignIns: signIns, isCurrent: () => true }) }) as unknown as ApiMachineClient });
  const identity = await capture({ runnerPid: process.pid, runId: 'run-b' });
  if (!identity || !('identity' in identity)) throw new Error('The Run was not captured');
  expect(identity.requesterSessionBootstrap).toBe(bootstrap);
  const read = (profileId: string) => identity.lentConnectedAccounts?.({ v: 2, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId } } });
  if (!lends) return expect(identity.lentConnectedAccounts).toBeUndefined();
  expect(await read('own')).toMatchObject({ ok: true });
  expect(await read('of-the-owner')).toMatchObject({ ok: false, code: 'connected_account_not_lent' });
});

it("uses the owner’s lent accounts for their scoped Run and refuses their other stored accounts", async () => {
  const installation = await readOrCreateInstallationIdentity();
  const attribution = { ...run("running").requesterWorkAttributionV1!, installationId: installation.installationId };
  await retainExecutionRunState({ ...run("running"), requesterWorkAttributionV1: attribution });
  const service = { pluginId: "happier.agent.codex", localId: "openai-codex" };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [{
    account: { service, accountId: "lent-account" },
    content: { kind: "connectedService", authenticationModeId: "oauth", credentialRevision: `csr_${"a".repeat(22)}`,
      payload: { v: 1, values: { accessToken: "lent-fixture-token" } } },
  }] });
  let active = true;
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: attribution.machineId,
    serverId: attribution.serverId, externalActionAccountId: attribution.accountId, trackedSessionsByKey: new Map(),
    isCurrent: () => true,
    // This adapter represents the live controller port on the Machine API.
    getApiMachineForSessions: () => ({ captureExecutionRunRequester: async () => ({
      attribution, runSignIns: signIns, isCurrent: () => active,
    }) }) as unknown as ApiMachineClient });
  const request = { runnerPid: process.pid, runId: "run-b" };
  const identity = await capture(request);
  if (!identity || !("identity" in identity)) throw new Error("The scoped Run was not captured");
  const read = (profileId: string) => identity.lentConnectedAccounts?.({ v: 2, bindingsByServiceId: {
    "happier.agent.codex/openai-codex": { source: "connected", selection: "profile", profileId },
  } });
  expect(await read("lent-account")).toMatchObject({ ok: true });
  expect(await read("stored-account")).toMatchObject({ ok: false, code: "connected_account_not_lent" });
  active = false;
  await expect(capture(request)).resolves.toBeNull();
});

it.each([
  { starter: 'a guest', accountId: 'guest', ownersAccounts: false },
  { starter: 'the owner', accountId: 'owner', ownersAccounts: true },
  { starter: "the owner's Agent", accountId: undefined, ownersAccounts: true },
  { starter: 'nobody known', accountId: null, ownersAccounts: false },
])("looks up an account named for a Run of $starter in the owner's Session among that person's accounts", async ({ accountId, ownersAccounts }) => {
  const tracked = { trackingKey: mintSessionTrackingKey(), pid: 4242, sessionRunnerPid: 4242, processStartTimeMs: 1,
    startedBy: 'daemon' as const, happySessionId: 'session' };
  await retainExecutionRunState({ ...run('running'), sessionId: 'session', requesterWorkAttributionV1: undefined,
    ...(accountId === undefined ? {} : { nativeRequester: accountId === null ? null : { kind: 'isolated' as const,
      separationRequired: accountId === 'guest', requester: { ...run('running').requesterWorkAttributionV1!, accountId } } }) });
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
    externalActionAccountId: 'owner', trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]), isCurrent: () => true,
    getApiMachineForSessions: () => null });
  const identity = await capture({ runnerPid: 4242, runId: 'run-b' });
  if (!identity || !('identity' in identity)) throw new Error('The Run was not captured');
  expect(identity.parentSessionId).toBe('session');
  // Without a reader of lent accounts the name is looked up among the Session's, here the owner's.
  const answer = await identity.lentConnectedAccounts?.({ v: 2, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'of-the-owner' } } });
  if (ownersAccounts) expect(answer).toBeUndefined();
  else expect(answer).toMatchObject({ ok: false, code: 'connected_account_not_lent' });
});


it.each([
  { installedAccountId: undefined, ownMachine: undefined },
  { installedAccountId: 'computer-owner', ownMachine: false },
])('captures the Session sign-in with placement against installed Account $installedAccountId', async ({ installedAccountId, ownMachine }) => {
  const attribution = { ...run('running').requesterWorkAttributionV1!, accountId: 'session-owner' };
  const tracked = { trackingKey: mintSessionTrackingKey(), pid: 4242, sessionRunnerPid: 4242, processStartTimeMs: 1,
    startedBy: 'daemon' as const, happySessionId: 'session',
    scopedSessionRequester: { attribution, homeServerIdentityId: 'home' } };
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [{
    account: { service, accountId: 'subscription' },
    content: { kind: 'connectedService', authenticationModeId: 'setup-token', credentialRevision: `csr_${'a'.repeat(22)}`,
      payload: { v: 1, values: { token: 'synthetic-lent-sign-in' } } },
  }] });
  keepSignInsForSessionRuns(tracked, attribution.accountId, signIns);
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
    externalActionAccountId: installedAccountId, trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
    isCurrent: () => true, getApiMachineForSessions: () => null });
  const identity = await capture({ runnerPid: 4242, expectedParentSessionId: 'session' });
  if (!identity || !('identity' in identity)) throw new Error('The Session runner was not captured');
  expect(await identity.lentConnectedAccounts?.({ v: 2, bindingsByServiceId: {
    'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'subscription' },
  } })).toMatchObject({ ok: true });
  expect(identity.lentAccountsOwnMachine).toBe(ownMachine);
});

it.each(['e2ee', 'plain'] as const)("opens the helper Agent's named loan only for the admitted guest and respects withdrawal (%s)", async accountEncryptionMode => {
  const running = run('running');
  const target = readBackendTargetKeyV2(running.backendTarget)!;
  const serviceId = 'happier.agent.codex/openai-codex';
  const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'guest-default' };
  const selection = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
    [serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId },
  } });
  const granted = {
    account,
    content: { kind: 'connectedService' as const, authenticationModeId: 'oauth',
      credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1 as const, values: { accessToken: 'lent-fixture' } } },
  };
  const attribution = running.requesterWorkAttributionV1!;
  const start = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-start', binding: {
    actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode,
    accountId: attribution.accountId, custodianAccountId: 'computer-owner', serverIdentityId: 'srv_helper_home',
    machineId: 'machine', installationId: 'installation', requestId: 'start-guest-agent', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'machine' }, restrictedTarget: true,
    ...(accountEncryptionMode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}),
  } });
  const requester = { attribution, homeServerIdentityId: 'home', start,
    ...(accountEncryptionMode === 'e2ee' ? { guestWorkKey: 'work-key' } : {}), startValues: {
      sessionHelperAdmissionV1: { workDepth: 1, agentTargetKeys: [target] },
      defaultsByAgentTargetKey: { [target]: selection(account.accountId) },
    } };
  const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: 4242, sessionRunnerPid: 4242,
    processStartTimeMs: 1, startedBy: 'daemon', happySessionId: 'session', scopedSessionRequester: requester,
    lentConnectedAccounts: new Map() };
  await retainExecutionRunState({ ...running, sessionId: 'session', admittedAccountId: requester.attribution.accountId });
  const ownerRun = { ...running, runId: 'owner-run', admittedAccountId: 'computer-owner',
    requesterWorkAttributionV1: { ...requester.attribution, accountId: 'computer-owner' } };
  await retainExecutionRunState({ ...ownerRun, sessionId: 'session' });
  let withdrawn = false;
  const readHelperGrants = vi.fn(async () => withdrawn ? { connectedAccountMissing: true as const }
    : { grants: { environment: {}, teamCredentials: [], connectedServices: new Map([[serviceId, granted]]) },
      authorization: undefined as never, requester: undefined as never });
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
    externalActionAccountId: 'computer-owner', trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
    isCurrent: () => true, getApiMachineForSessions: () => null, readHelperGrants });
  const identity = await capture({ runnerPid: 4242, runId: running.runId });
  if (!identity || !('identity' in identity) || !identity.lentConnectedAccounts) throw new Error('The loan reader was not captured');
  expect(await identity.lentConnectedAccounts(selection(account.accountId))).toMatchObject({ ok: true, accounts: new Map([[serviceId, granted]]) });
  const credential = { kind: 'connectedService', ...account };
  expect(readHelperGrants).toHaveBeenLastCalledWith('session', { ...requester, startConnectedAccounts: [credential] }, [
    { serviceId, credential },
  ]);
  expect(await identity.lentConnectedAccounts(selection('account-named-by-the-computer')))
    .toMatchObject({ ok: false, code: 'connected_account_not_lent' });
  const owner = await capture({ runnerPid: 4242, runId: ownerRun.runId });
  if (!owner || !('identity' in owner) || !owner.lentConnectedAccounts) throw new Error('The owner Run was not captured');
  expect(await owner.lentConnectedAccounts(selection(account.accountId)))
    .toMatchObject({ ok: false, code: 'connected_account_not_lent' });
  expect(readHelperGrants).toHaveBeenCalledOnce();
  withdrawn = true;
  await expect(identity.lentConnectedAccounts(selection(account.accountId))).rejects.toMatchObject({ code: 'credential_unavailable' });
});
