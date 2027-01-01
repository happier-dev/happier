import { parseCapabilitiesDetectResponse } from '@happier-dev/protocol/capabilities';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { SystemTaskResultSchema } from '@happier-dev/protocol/system/tasks/spec';
import { parseToken } from '@/utils/auth/parseToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

let answerRpc: Parameters<typeof installSessionActionRpcBoundary>[0] = () => { throw new Error('Unexpected daemon request'); };
const transportContexts: Parameters<Parameters<typeof installSessionActionRpcBoundary>[0]>[1][] = [];
const requests = installSessionActionRpcBoundary((request, context) => {
  transportContexts.push(context);
  return answerRpc(request, context);
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { createDefaultActionExecutor, executeDefaultActionInCapturedAccount } = await import('./defaultActionExecutor');

describe('UI connected Machine Home restart Action', () => {
  beforeEach(async () => {
    await harness.reset();
    requests.length = 0;
    transportContexts.length = 0;
    answerRpc = () => { throw new Error('Unexpected daemon request'); };
  });
  afterEach(() => standardCleanup());

  it.each([
    [{ enabled: true }, 'ready'],
    [{ enabled: false, reason: 'indexing' }, 'indexing'],
    [{ enabled: false, reason: 'index_unavailable' }, 'unavailable'],
    [undefined, 'unknown'],
  ] as const)('reads search readiness from the addressed Home feature owner (%s)', async (homeSearch, searchReadiness) => {
    const serverId = await harness.addHome({ name: 'Search Home', serverUrl: 'https://readiness.test', accountId: 'alice' });
    harness.answer(serverId, '/v1/features/authenticated', { body: createRootLayoutFeaturesResponse({ capabilities: {
      ...(homeSearch ? { homeSearch } : {}),
    } }) });
    expect(await createDefaultActionExecutor().execute('home.runtime.get', { force: true }, {
      surface: 'ui', serverId, expectedAccountId: 'alice',
    })).toMatchObject({ ok: true, result: { status: 'ready', searchReadiness } });
  });

  it('does not open unrelated Action ports on the scoped execute or prepare paths', async () => {
    const serverId = await harness.addHome({ name: 'Action Ports', serverUrl: 'https://action-ports.test', accountId: 'alice' });
    const theme = vi.spyOn(await import('@/theme/profiles/themeTryOnRuntime'), 'getThemeTryOnOwner');
    const workflow = vi.spyOn(await import('./workflowActionDeps'), 'createUiWorkflowAction');
    onTestFinished(() => { theme.mockRestore(); workflow.mockRestore(); });
    const context = { surface: 'ui' as const, serverId, expectedAccountId: 'alice' };
    const executor = createDefaultActionExecutor();
    const input = { anchor: 'appearance.glassTint' };
    expect(await executor.execute('settings.get', input, context)).toMatchObject({ ok: true });
    const prepared = await executor.prepare('settings.get', input, context);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind === 'ready') expect(await prepared.invocation.run()).toMatchObject({ ok: true });
    const { captureLazyActionAccountContext } = await import('./actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(account.dispose);
    expect(await executeDefaultActionInCapturedAccount(account, 'settings.get', input, context)).toMatchObject({ ok: true });
    expect({ theme: theme.mock.calls.length, workflow: workflow.mock.calls.length }).toEqual({ theme: 0, workflow: 0 });
  });

  it('reuses one Account request transport across Action index refreshes after the first borrower leaves', async () => {
    const serverId = await harness.addHome({ name: 'Index Transport', serverUrl: 'https://index-transport.test', accountId: 'alice' });
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
    const transport = await import('./actionAccountContext');
    const { createUiActionAutomationPortV1 } = await import('./actionAutomations');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const borrower = new AbortController();
    const account = await transport.captureLazyActionAccountContext(serverId, borrower.signal);
    onTestFinished(account.dispose);
    const capture = vi.spyOn(transport, 'captureActionAccountTransport');
    onTestFinished(() => capture.mockRestore());
    const port = createUiActionAutomationPortV1(account);
    const selection = { actionId: 'account.name.set', input: { name: 'Next' },
      context: { surface: 'ui' as const, authority: 'present_user' as const, serverId, runtimeAccountId: 'alice' } };
    expect(await port.select(selection)).toMatchObject({ status: 'ready' });
    borrower.abort();
    account.dispose();
    for (let refresh = 0; refresh < 2; refresh++) {
      publishHomeAccountChange(serverId, undefined, { source: 'snapshot' });
      expect(await port.select(selection)).toMatchObject({ status: 'ready' });
    }
    const reads = harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1);
    expect(reads.map(read => parseToken(read.token ?? ''))).toEqual(['alice', 'alice', 'alice']);
    expect(capture).toHaveBeenCalledTimes(1);

    await harness.switchAccount(serverId, 'bob');
    await expect(port.admitOccurrence!({ evidence: { v: 1, kind: 'action', actionId: 'account.name.set',
      requestId: 'retired-account', phase: 'before', occurredAt: 1, subjects: [] }, triggers: [] }, selection.context))
      .rejects.toMatchObject({ code: 'action_account_scope_changed' });
    expect(harness.requestsFor(AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1)).toHaveLength(0);
    const nextAccount = await transport.captureLazyActionAccountContext(serverId);
    onTestFinished(nextAccount.dispose);
    const nextPort = createUiActionAutomationPortV1(nextAccount);
    expect(await nextPort.select({ ...selection, context: { ...selection.context, runtimeAccountId: 'bob' } }))
      .toMatchObject({ status: 'ready' });
    expect(harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1).map(read => parseToken(read.token ?? '')))
      .toEqual(['alice', 'alice', 'alice', 'bob']);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('refreshes a retained Action index and admits at the rotated Home endpoint with the same credential', async () => {
    const oldOrigin = 'https://index-before-rotation.test';
    const newOrigin = 'https://index-after-rotation.test';
    const identity = 'srv_action_index_rotation';
    const serverId = await harness.addHome({ name: 'Rotation Home', serverUrl: oldOrigin,
      serverIdentityId: identity, accountId: 'alice', active: false });
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId: identity } } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
    harness.answer(serverId, AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1, { body: { results: [] } });
    const { getServerProfileById, reconcileServerProfileHomeConnectionDescriptor } = await import('@/sync/domains/server/serverProfiles');
    const rotate = (origin: string, revision: number) => reconcileServerProfileHomeConnectionDescriptor({
      serverUrl: oldOrigin, observedServerIdentityId: identity,
      descriptor: { v: 1, revision, homeServerIdentityId: identity, canonicalServerUrl: origin,
        endpoints: [{ kind: 'https', url: origin }] },
    });
    expect(await rotate(oldOrigin, 1)).toMatchObject({ kind: 'applied' });
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const indexOrigins: string[] = [];
    const admissionOrigins: string[] = [];
    setRuntimeFetch((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) indexOrigins.push(url.origin);
      if (url.pathname === AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1) admissionOrigins.push(url.origin);
      const addressed = url.origin === newOrigin ? new URL(url.pathname + url.search, oldOrigin).href : input;
      return harness.request(addressed, init);
    });
    const { captureLazyActionAccountContext } = await import('./actionAccountContext');
    const { createUiActionAutomationPortV1 } = await import('./actionAutomations');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(account.dispose);
    const port = createUiActionAutomationPortV1(account);
    const selection = { actionId: 'account.name.set', input: { name: 'Next' },
      context: { surface: 'ui' as const, authority: 'present_user' as const, serverId, runtimeAccountId: 'alice' } };
    expect(await port.select(selection)).toMatchObject({ status: 'ready' });
    expect(indexOrigins).toEqual([oldOrigin]);
    account.dispose();

    await rotate(newOrigin, 2);
    // The move is made once the new address has answered as this Home.
    await vi.waitFor(() => expect(getServerProfileById(serverId)).toMatchObject({ id: serverId, homeConnectionDescriptor: { revision: 2 } }));
    publishHomeAccountChange(serverId, undefined, { source: 'snapshot' });
    expect(await port.select(selection)).toMatchObject({ status: 'ready' });
    expect(indexOrigins).toEqual([oldOrigin, newOrigin]);
    expect(harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1).map(read => read.token))
      .toEqual([account.credentials.token, account.credentials.token]);
    await expect(port.admitOccurrence!({ evidence: { v: 1, kind: 'action', actionId: 'account.name.set',
      requestId: 'rotated-home-admission', phase: 'before', occurredAt: 1, subjects: [] }, triggers: [] }, selection.context))
      .resolves.toEqual({ results: [] });
    expect(admissionOrigins).toEqual([newOrigin]);
    expect(harness.requestsFor(AUTOMATION_ACTION_ADMIT_HTTP_PATH_V1).map(read => read.token)).toEqual([account.credentials.token]);
  });

  it('seeds the structural automation index without constructing private Artifact ports', async () => {
    const serverId = await harness.addHome({ name: 'Action Index Home', serverUrl: 'https://admission-index.test', accountId: 'alice' });
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
    const { captureLazyActionAccountContext } = await import('./actionAccountContext');
    const { createUiActionAutomationPortV1 } = await import('./actionAutomations');
    const artifactAccess = await import('@/sync/api/artifacts/apiArtifacts');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(account.dispose);
    const access = vi.spyOn(artifactAccess, 'createArtifactAccessApi');
    onTestFinished(() => access.mockRestore());
    const port = createUiActionAutomationPortV1(account);
    const selection = await port.select({ actionId: 'account.name.set', input: { name: 'Next' },
      context: { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' } });
    expect(selection).toMatchObject({ status: 'ready', before: [], after: [] });
    expect(harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toHaveLength(1);
    expect(access).not.toHaveBeenCalled();
  });

  it('pre-warms the Account Action index off the Send path and reuses that exact warm index and transport on first select', async () => {
    const serverId = await harness.addHome({ name: 'Warm Index Home', serverUrl: 'https://warm-index.test', accountId: 'alice' });
    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
    const transport = await import('./actionAccountContext');
    const artifactAccess = await import('@/sync/api/artifacts/apiArtifacts');
    const automations = await import('./actionAutomations');
    const capture = vi.spyOn(transport, 'captureActionAccountTransport');
    const access = vi.spyOn(artifactAccess, 'createArtifactAccessApi');
    onTestFinished(() => { capture.mockRestore(); access.mockRestore(); });

    expect(typeof automations.warmUiActionAutomationIndexV1).toBe('function');
    await automations.warmUiActionAutomationIndexV1({ serverId, accountId: 'alice' });
    expect(harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toHaveLength(1);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(access).not.toHaveBeenCalled();

    const account = await transport.captureLazyActionAccountContext(serverId);
    onTestFinished(account.dispose);
    const port = automations.createUiActionAutomationPortV1(account);
    const selection = await port.select({ actionId: 'session.message.send', input: { sessionId: 's1', message: 'hi' },
      context: { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' } });
    expect(selection).toMatchObject({ status: 'ready', before: [], after: [] });
    // First Send hits the pre-warmed index with zero extra index HTTP requests and zero extra transport captures.
    expect(harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toHaveLength(1);
    expect(capture).toHaveBeenCalledTimes(1);

    // Snapshot recovery warms in the background so the next Send also incurs zero extra index HTTP requests.
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    publishHomeAccountChange(serverId, undefined, { source: 'snapshot' });
    await waitForHomeGovernance(() => expect(harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toHaveLength(2));
    expect(await port.select({ actionId: 'session.message.send', input: { sessionId: 's1', message: 'hi2' },
      context: { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' } })).toMatchObject({ status: 'ready' });
    expect(harness.requestsFor(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)).toHaveLength(2);
  });

  it('defers an automation restart to durable approval and never dispatches a rejected task', async () => {
    const serverId = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://approval-restart.test', accountId: 'alice' });
    harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
    const result = await createDefaultActionExecutor().execute('home.runtime.restart', { machineId: 'machine' }, {
      surface: 'agent', authority: 'account_automation', serverId, expectedAccountId: 'alice', actionRequestId: 'restart-approval',
    });
    expect(result).toMatchObject({ ok: true });
    const created = ActionApprovalRequestCreatedResultSchema.parse(result.ok ? result.result : null);
    const artifacts = harness.artifacts(serverId);
    await waitForHomeGovernance(() => expect(artifacts.list()).toHaveLength(1));
    const artifactId = created.artifactId;
    expect(artifacts.list()[0]!.id).toBe(artifactId);
    const request = StoredApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!));
    expect(request).toMatchObject({ status: 'open', actionId: 'home.runtime.restart',
      actionArgs: { machineId: 'machine' }, approval: { flow: 'deferred', result: 'required' } });
    expect(requests).toHaveLength(0);
    expect(await createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'reject' }, {
      surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'alice',
    })).toMatchObject({ ok: true });
    expect(StoredApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!)))
      .toMatchObject({ status: 'rejected', decision: { kind: 'reject' } });
    expect(requests).toHaveLength(0);
  });

  it('rebuilds the captured Personal Home index and refuses an unexpected success body', async () => {
    const serverId = await harness.addHome({ name: 'Index Home', serverUrl: 'https://index.test', accountId: 'alice' });
    harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
    harness.answer(serverId, '/v1/home/search/rebuild', { body: { ok: true } });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, expectedAccountId: 'alice',
      presentUserConfirmation: { actionId: 'home.search.rebuild' as const } };
    expect(await createDefaultActionExecutor().execute('home.search.rebuild', {}, context))
      .toEqual({ ok: true, result: { ok: true } });
    harness.answer(serverId, '/v1/home/search/rebuild', { body: { ok: false } });
    expect(await createDefaultActionExecutor().execute('home.search.rebuild', {}, context)).toMatchObject({ ok: false });
  });

  it('keeps an admitted restart pending until its exact task terminates in the captured Home', async () => {
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://restart.test', accountId: 'alice' });
    harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
    harness.answer(serverId, '/v1/machines/machine', { body: { machine: createPlainMachineRowFixture({ id: 'machine', accountId: 'alice' }) } });
    const terminal = SystemTaskResultSchema.parse({ protocolVersion: 1, taskId: 'restart-task', ok: false, error: { code: 'restart_failed', message: 'Restart failed' } });
    let finish!: (value: unknown) => void;
    let admitted!: () => void;
    const admission = new Promise<void>(resolve => { admitted = resolve; });
    const task = new Promise<unknown>(resolve => { finish = resolve; });
    answerRpc = async ({ method, params }) => {
      if (method.endsWith(':capabilities.detect')) return parseCapabilitiesDetectResponse({ protocolVersion: 1, results: {
        'tool.systemTasks': { ok: true, checkedAt: 1, data: { available: true,
          kinds: ['relay.runtime.restart.v1'], methods: ['start', 'wait'] } },
      } });
      if ((params as { method?: string }).method === 'start') return { ok: true, result: { taskId: terminal.taskId } };
      return { ok: true, result: await task };
    };
    let settled = false;
    const signal = new AbortController().signal;
    const action = createDefaultActionExecutor().execute('home.runtime.restart', { machineId: 'machine', channel: 'preview' }, {
      surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'alice', signal,
      presentUserConfirmation: { actionId: 'home.runtime.restart' },
      operationAcceptance: { operationId: 'restart', accept: admitted },
    }).then(value => { settled = true; return value; });
    const initial = await Promise.race([admission.then(() => 'admitted' as const), action]);
    expect(initial).toBe('admitted');
    expect(settled).toBe(false);
    await harness.addHome({ name: 'Other', serverUrl: 'https://other.test', accountId: 'bob' });
    finish(terminal);
    expect(await action).toEqual({ ok: true, result: { status: 'completed', taskId: terminal.taskId, result: terminal } });
    expect(requests.map(request => request.method)).toEqual([
      'machine:capabilities.detect', 'machine:capabilities.invoke', 'machine:capabilities.invoke',
    ]);
    expect(transportContexts.map(context => context.serverUrl)).toEqual([
      'https://restart.test', 'https://restart.test', 'https://restart.test',
    ]);
    const machineReads = harness.requestsFor('/v1/machines/read-batch');
    expect(machineReads.length).toBeGreaterThan(0);
    for (const request of machineReads) {
      expect(request.serverId).toBe(serverId);
      expect(parseToken(request.token ?? '')).toBe('alice');
    }
    // Each serialized RPC retains the captured caller's cancellation custody at the SDK boundary.
    for (const context of transportContexts) expect(context.signal).toBeInstanceOf(AbortSignal);
  });
});
