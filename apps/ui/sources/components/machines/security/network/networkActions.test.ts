import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { MachineReachabilityInspectResultV1Schema, MachineReachabilityPlanV1Schema, MachineServiceRowV1Schema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHostResourceFollowSocketBoundary, type HostResourceFollowPage } from '@/dev/testkit/harness/hostResourceFollowSocketBoundary';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createMachineFixture, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import type { MachineNetworkModel } from './useMachineNetwork';

const personAsked = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm: personAsked } }).module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
// The services list follows its Resource over an ephemeral Home socket; the receiving daemon's half is the shared testkit.
let readFollowBaseline: () => HostResourceFollowPage = () => { throw new Error('No Resource is being followed'); };
const follow = createHostResourceFollowSocketBoundary({ readBaseline: () => readFollowBaseline() });
installDisconnectedServerSocketBoundary(follow.configure);
const { inspectMachineNetwork, configureMachineNetwork } = await import('./networkActions');
const { createReceivingExecutorMachineActionBoundary, servedMachineActionRelayInstallationPublicKey, servedMachineActionRelayInstallationRecipient } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
const { useMachineNetwork } = await import('./useMachineNetwork');
const { storage } = await import('@/sync/domains/state/storageStore');
const baseline = storage.getState();
let serverId: string;
const requests: Array<ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse> & Readonly<{ actionId: string }>> = [];
let execution: unknown;
function readEnvelope(body: unknown) {
  // The real transport posts a bare envelope for an own non-finite UI target;
  // requester/foreign placement carries the same envelope in the authorized wrapper.
  const direct = ExternalActionRequestEnvelopeV1Schema.safeParse(body);
  return direct.success ? direct.data : ExternalActionRequestEnvelopeV1Schema.parse(
    ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope,
  );
}
beforeEach(async () => {
  await homes.reset();
  requests.length = 0;
  personAsked.mockClear();
  serverId = await homes.addHome({ name: 'Network actions', serverUrl: 'https://network-actions.test',
    serverIdentityId: 'srv_network_actions', accountId: 'network-owner', currentAccount: true });
  const row = { ...createPlainMachineRowFixture({ id: 'network-machine', accountId: 'network-owner' }), installationId: 'installation-a',
    installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() };
  homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
    body: await createMachineReadBatchResponseFixture(body, () => row).json(),
  }) });
  for (const actionId of ['machines.reachability.inspect', 'machines.reachability.configure']) {
    const path = `/v1/actions/${actionId}`;
    homes.answer(serverId, `${path}/execution-authorization`, { select: body => {
      const envelope = readEnvelope(body);
      return { body: { v: 1, token: 'network-action-proof', installationRecipient: servedMachineActionRelayInstallationRecipient('installation-a'), binding: {
        serverIdentityId: 'srv_network_actions', accountId: 'network-owner', authentication: { kind: 'account', tokenEpoch: 0 },
        actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'network-machine' },
        machineId: 'network-machine', installationId: 'installation-a', custodianAccountId: 'network-owner', accountEncryptionMode: 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } } };
    } });
    homes.answer(serverId, path, { select: async body => {
      const envelope = readEnvelope(body);
      requests.push({ actionId, ...envelope });
      return { body: { v: 1, actionId, requestId: envelope.requestId, execution: await execution } };
    } });
  }
});
afterEach(async () => { standardCleanup(); await homes.reset(); storage.setState(baseline, true); });

const posture = { revision: 3, management: { providers: [], publicSsh: { kind: 'closed' } },
  defaultServiceIngress: { kind: 'none' } } as const;
const observed = MachineReachabilityInspectResultV1Schema.parse({ machineId: 'network-machine', metadataVersion: 4, posture, selections: [], observation: {
  revision: 7, management: { daemon: 'ready', providers: [], publicSsh: 'unknown' }, privateNetworks: [], ingress: [],
} });
const plan = MachineReachabilityPlanV1Schema.parse({ reviewedPlanDigest: 'a'.repeat(64), basis: {
  machineId: observed.machineId, installationId: 'installation-a', currentSelections: [],
  currentPostureRevision: 2, change: { kind: 'posture', posture }, occurrences: [], recipePlans: [],
} });

async function loadNetworkPage() {
  const [{ MachineSecurityTab }, { MachinePageStateContext }, { RetainedPanelSurface }, { useManagedEnrolledMachine }] = await Promise.all([
    import('../MachineSecurityTab'), import('../../page/machinePageContext'),
    import('@/components/ui/panels/RetainedPanelSurface'), import('@/components/settings/machines/managed/ManagedMachineSections'),
  ]);
  const machine = createHydratedPlainMachineFixture({ id: observed.machineId, accountId: 'network-owner' });
  function Page({ presented, refreshKey }: { presented: boolean; refreshKey: number }) {
    const managedEnrolled = useManagedEnrolledMachine({ serverId, enrolledMachineId: undefined });
    return createElement(MachinePageStateContext.Provider, { value: {
      target: { machine, machineId: machine.id, serverId, requestedServerId: serverId, activeServerId: serverId,
        machineName: 'Network Machine', machineSentenceName: 'Network Machine',
        isServerSwitching: false, isHydratingMachine: false, switchReady: true },
      managedEnrolled, refreshKey, reload: async () => {},
    } }, createElement(RetainedPanelSurface, { isActive: presented, suspendWhenHidden: true, children:
      createElement(MachineSecurityTab, { serverId, machineId: machine.id, machineName: 'Network Machine', online: true,
        params: { id: 'security', page: 'network' }, setParams: () => {} }) }));
  }
  return (presented: boolean, refreshKey = 0) => createElement(Page, { presented, refreshKey });
}

describe('M-P21E Network adapters through the real public Action owner', () => {
  it('opens the secure administrator question from Network Leave before its response and only once', async () => {
    const { Modal } = await import('@/modal');
    const { actionOperationPresentationCoordinator } = await import('@/components/inbox/actionOperations/actionOperationPresentationRuntime');
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const { consumeActionOperationSnapshotPush } = await import('@/sync/domains/actionOperations/consumeActionOperationSnapshotPush');
    const show = vi.mocked(Modal.show);
    show.mockClear();
    const provider = { kind: 'builtin', id: 'tailscale' } as const;
    const joined = MachineReachabilityInspectResultV1Schema.parse({ ...observed, observation: { ...observed.observation,
      privateNetworks: [{ provider, networkIdentity: 'work', displayName: 'work', dnsName: null, state: 'ready',
        addresses: ['100.101.7.12'], interfaceName: 'tailscale0', sourceRanges: [], magicDnsEnabled: false }],
    } });
    const actionId = 'machines.reachability.configure';
    const inspect = 'machines.reachability.inspect';
    homes.answer(serverId, `/v1/actions/${inspect}`, { select: body => {
      const request = readEnvelope(body);
      const input = request.input as { change?: unknown };
      const reviewed = input.change ? MachineReachabilityPlanV1Schema.parse({ ...plan, basis: { ...plan.basis, change: input.change } }) : undefined;
      return { body: { v: 1, actionId: inspect, requestId: request.requestId, execution: { ok: true, result: { ...joined, plan: reviewed } } } };
    } });
    const response = createDeferred<unknown>();
    execution = response.promise;
    const page = await loadNetworkPage();
    const screen = await renderScreen(page(true));
    const leave = 'machine-network-private-tailscale:work-leave';
    const applied = { ...observed, status: 'applied' };
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(leave)).toBeTruthy());
      await screen.pressByTestIdAsync(leave);
      await vi.waitFor(() => expect(screen.findHostByTestId('machine-network-apply')).toBeTruthy());
      await screen.pressByTestIdAsync('machine-network-apply');
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0]).toMatchObject({ actionId, input: { change: { kind: 'privateNetwork', intent: 'leave', selection: { provider } } } });
      const running = ActionOperationSnapshotV1Schema.parse({
        version: 1, operationId: 'network-operation', requestId: requests[0]!.requestId, revision: 1, actionId, state: 'running',
        scope: { accountId: 'network-owner', machineId: observed.machineId }, title: 'Configure Machine reachability',
        createdAt: 1_000, startedAt: 1_001, cancellation: 'unsupported',
      });
      const push = (operation: ActionOperationSnapshotV1) => act(async () => {
        await consumeActionOperationSnapshotPush({
          update: { type: 'action-operation-updated', machineId: observed.machineId, content: { t: 'plain', v: operation } },
          accountEncryptionMode: 'plain', accountId: 'network-owner', sourceServerId: serverId,
          readSnapshot: async () => ({ kind: 'found', operation }), onSnapshot: actionOperationPresentationCoordinator.observe,
        });
      });
      await push(running);
      expect(show).not.toHaveBeenCalled();
      await push(ActionOperationSnapshotV1Schema.parse({ ...running, revision: 2, cancellation: 'supported',
        domainRef: { kind: 'machineSetup', serverId: 'srv_network_actions', machineId: observed.machineId,
          setupTask: { id: 'reachability-task', taskKind: 'machine.setup.apply.v1',
            prompt: { kind: 'sudo.password', adminUsername: 'ops.admin' } } },
      }));
      expect(show).toHaveBeenCalledOnce();
      const detail = show.mock.calls[0]![0];
      expect(detail.props).toMatchObject({ operationId: running.operationId });
      const details = await renderScreen(createElement(detail.component, { ...detail.props, onClose: () => {} }));
      await vi.waitFor(() => expect(details.findHostByTestId('action-operation-sudo-password')?.props.secureTextEntry).toBe(true));
      await act(async () => { response.resolve({ ok: true, result: applied }); });
      await push(ActionOperationSnapshotV1Schema.parse({ ...running, revision: 3, state: 'succeeded', settledAt: 1_002, result: applied }));
      await vi.waitFor(() => expect(screen.findHostByTestId('machine-network-settled')).toBeTruthy());
      expect(show).toHaveBeenCalledOnce();
    } finally {
      response.resolve({ ok: true, result: applied });
      await screen.unmount();
      actionOperationStore.reset();
      actionOperationPresentationCoordinator.reset();
    }
  });

  it.each([
    { reply: 'lost', title: 'machineDetailPage.network.outcomeUnknown' },
    { reply: 'refused', title: 'machineDetailPage.network.applyFailed' },
  ] as const)('reports a $reply reply after sending Leave', async ({ reply, title }) => {
    const { t } = await import('@/text');
    const provider = { kind: 'builtin', id: 'tailscale' } as const;
    const joined = MachineReachabilityInspectResultV1Schema.parse({ ...observed, observation: { ...observed.observation,
      privateNetworks: [{ provider, networkIdentity: 'work', displayName: 'work', dnsName: null, state: 'ready',
        addresses: ['100.101.7.12'], interfaceName: 'tailscale0', sourceRanges: [], magicDnsEnabled: false }],
    } });
    const inspect = 'machines.reachability.inspect';
    const configure = 'machines.reachability.configure';
    homes.answer(serverId, `/v1/actions/${inspect}`, { select: body => {
      const request = readEnvelope(body);
      const input = request.input as { change?: unknown };
      const reviewed = input.change ? MachineReachabilityPlanV1Schema.parse({ ...plan, basis: { ...plan.basis, change: input.change } }) : undefined;
      return { body: { v: 1, actionId: inspect, requestId: request.requestId, execution: { ok: true, result: { ...joined, plan: reviewed } } } };
    } });
    homes.answer(serverId, `/v1/actions/${configure}`, { select: body => {
      const request = readEnvelope(body);
      requests.push({ actionId: configure, ...request });
      return reply === 'lost' ? { dispatchThenFail: true } : {
        body: { v: 1, actionId: configure, requestId: request.requestId,
          execution: { ok: false, errorCode: 'plan_changed', error: 'plan_changed', effectAttempted: false } },
      };
    } });
    const page = await loadNetworkPage();
    const screen = await renderScreen(page(true));
    try {
      const leave = 'machine-network-private-tailscale:work-leave';
      await vi.waitFor(() => expect(screen.findHostByTestId(leave)).toBeTruthy());
      await screen.pressByTestIdAsync(leave);
      await vi.waitFor(() => expect(screen.findHostByTestId('machine-network-apply')).toBeTruthy());
      await screen.pressByTestIdAsync('machine-network-apply');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(title, { machine: 'Network Machine' })));
      expect(screen.getTextContent()).toContain(t('common.refresh'));
      expect(requests).toMatchObject([{ actionId: configure, input: { change: { kind: 'privateNetwork', intent: 'leave' } } }]);
    } finally { await screen.unmount(); }
  });

  it('consumes effective service bindings only while visible and follows a real binding change without another native inspect', async () => {
    const row = MachineServiceRowV1Schema.parse({ serviceId: 'web', name: 'Web', authority: 'project', lifecyclePurpose: 'deployment',
      environmentId: 'shop-production',
      generation: 'generation-a', state: 'running', watchId: 'watch-web', watchRevision: 'revision-a',
      capabilities: { start: true, stop: true, restart: true, logs: true, accounting: true },
      configuration: { ports: [{ target: 8080, published: '49153', bindAddress: '127.0.0.1', protocol: 'tcp' }] },
    });
    let services = { kind: 'snapshot' as const, services: [row] };
    let reads = 0;
    const content = () => {
      const bytes = Buffer.from(JSON.stringify(services));
      return { contentType: 'application/json', bytesBase64: bytes.toString('base64'),
        digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
    };
    // Substitute only the Home HTTP Resource wire; Action admission, Resource
    // demand/delivery and the service/Network hooks remain production code.
    readFollowBaseline = content;
    const actionId = 'machines.services.list';
    const path = `/v1/actions/${actionId}`;
    homes.answer(serverId, `${path}/execution-authorization`, { select: body => {
      const envelope = readEnvelope(body);
      return { body: { v: 1, token: 'network-services-proof', installationRecipient: servedMachineActionRelayInstallationRecipient('installation-a'), binding: {
        serverIdentityId: 'srv_network_actions', accountId: 'network-owner', authentication: { kind: 'account', tokenEpoch: 0 },
        actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'network-machine' },
        machineId: 'network-machine', installationId: 'installation-a', custodianAccountId: 'network-owner', accountEncryptionMode: 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } } };
    } });
    homes.answer(serverId, path, { select: async (body, request) => {
      const envelope = readEnvelope(body);
      const continuation = envelope.resourceContinuation;
      let result: unknown = services;
      if (continuation?.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
        reads++;
        result = { ok: true, resource: continuation.params.resource, ...content() };
      }
      return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } } };
    } });
    execution = { ok: true, result: observed };
    const hook = await renderHook(({ enabled, needsManage }: { enabled: boolean; needsManage: boolean }) => useMachineNetwork({
      serverId, machineId: observed.machineId, enabled, reachable: true, needsManage,
    }), { initialProps: { enabled: true, needsManage: true } });
    try {
      await flushHookEffects();
      expect(hook.getCurrent().state).toBe('needsManage');
      expect(reads).toBe(0);
      expect(requests).toHaveLength(0);
      await hook.rerender({ enabled: false, needsManage: false });
      await flushHookEffects();
      expect(reads).toBe(0);
      expect(requests).toHaveLength(0);
      await hook.rerender({ enabled: true, needsManage: false });
      await vi.waitFor(() => expect(hook.getCurrent()).toHaveProperty('services.rows', [row]));
      expect(reads).toBe(1);
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      services = { ...services, services: [{ ...row, configuration: { ports: [{ target: 8080, published: '49154',
        bindAddress: '0.0.0.0', protocol: 'tcp' }] } }] };
      await vi.waitFor(() => expect(follow.opened).toBeGreaterThan(0));
      await act(async () => { follow.invalidate(content().digest); });
      await vi.waitFor(() => expect(hook.getCurrent()).toHaveProperty('services.rows', services.services));
      expect(reads).toBe(2);
      expect(requests).toHaveLength(1);
      await hook.rerender({ enabled: false, needsManage: false });
      await flushHookEffects();
      expect(reads).toBe(2);
      expect(requests).toHaveLength(1);
    } finally { await hook.unmount(); }
  });

  it('inspects and prepares the exact addressed Machine even when the active Home changes', async () => {
    await homes.addHome({ name: 'Other', serverUrl: 'https://other-network.test', accountId: 'other', currentAccount: true });
    execution = { ok: true, result: { ...observed, plan } };
    const target = { serverId, machineId: observed.machineId };
    const context = { expectedAccountId: 'network-owner' };
    expect(await inspectMachineNetwork(target, plan.basis.change, context)).toMatchObject({ ok: true, result: { plan } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ actionId: 'machines.reachability.inspect',
      target: { kind: 'machine', machineId: observed.machineId },
      input: { serverId: 'srv_network_actions', machineId: observed.machineId, change: plan.basis.change } });
  });

  it('configures only the reviewed owned-field basis through the same Action executor', async () => {
    execution = { ok: true, result: { ...observed, status: 'applied' } };
    expect(await configureMachineNetwork(serverId, plan, { expectedAccountId: 'network-owner' }))
      .toMatchObject({ ok: true, result: { status: 'applied', machineId: observed.machineId } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ actionId: 'machines.reachability.configure',
      target: { kind: 'machine', machineId: observed.machineId }, input: { serverId: 'srv_network_actions', machineId: observed.machineId,
        change: plan.basis.change, reviewedPlanBasis: plan.basis, reviewedPlanDigest: plan.reviewedPlanDigest } });
  });

  it.each([
    ['nothing', { actions: {} }, 0],
    ['Ask', { actions: { 'machines.reachability.configure': { enabled: true, approvalRequiredSurfaces: ['ui'] } } }, 1],
    ['Ask for this computer', { actions: {}, scopedApprovalPreferences: [{ actionId: 'machines.reachability.configure',
      scope: { kind: 'machine', machineId: 'network-machine' }, approvalRequiredSurfaces: ['ui'], approvalWaivedSurfaces: [] }] }, 1],
  ] as const)('takes Apply as the yes, and asks again only for the person\'s own Ask (saved: %s)', async (_name, saved, questions) => {
    const actionsSettingsV1 = normalizeActionsSettingsV1({ v: 1, ...saved });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 } });
    storage.getState().applySettingsForScope({ serverId, accountId: 'network-owner' }, { ...storage.getState().settings, actionsSettingsV1 }, 1);
    storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1 } });
    // The daemon hosts the real executor: an unconfirmed press comes back as its own review.
    const actionId = 'machines.reachability.configure' as const;
    const applied = vi.fn(async () => ({ ...observed, status: 'applied' as const }));
    const receiver = createActionExecutor(createActionExecutorBoundaryFixture({ machineReachabilityAction: applied,
      actionAutomations: { select: async () => ({ status: 'ready', subjects: [], before: [], after: [] }), settle: async () => {} } }));
    const daemon = await createReceivingExecutorMachineActionBoundary({ serverId, serverUrl: 'https://network-actions.test',
      serverIdentityId: 'srv_network_actions', accountId: 'network-owner', machineId: 'network-machine', installationId: 'installation-a', actionId,
      receiver });
    for (const path of ['POST /v1/machines/read-batch', `/v1/actions/${actionId}/execution-authorization`, `/v1/actions/${actionId}`]) {
      homes.answer(serverId, path, { select: async (body, request) => {
        // The person's own press without a confirmation travels bare; the Home relays it to the same receiver.
        const bare = path === `/v1/actions/${actionId}` ? ExternalActionRequestEnvelopeV1Schema.safeParse(body).data : undefined;
        if (bare && !new Headers(request.init?.headers).has(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)) return { body: {
          v: 1, actionId, requestId: bare.requestId, execution: await receiver.execute(actionId, bare.input, {
            surface: 'ui', authority: resolveInvocationAuthority({ credential: 'account', surface: 'ui', actionId }), actionsSettings: actionsSettingsV1,
            interactivePresentation: 'unavailable', serverId, serverIdentityId: 'srv_network_actions', runtimeAccountId: 'network-owner',
            actionRequestId: bare.requestId, externalActionTarget: bare.target }) } };
        const response = await daemon.handle(new URL(request.url), request.init);
        return { status: response!.status, body: await response!.json() };
      } });
    }
    expect(await configureMachineNetwork(serverId, plan, { expectedAccountId: 'network-owner' })).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(applied).toHaveBeenCalledTimes(1);
    expect(personAsked).toHaveBeenCalledTimes(questions);
  });

  it('keeps controller refusal details and unknown native outcomes visible without a retry', async () => {
    const refused = { ok: false, errorCode: 'machine_unavailable', error: 'unavailable',
      details: { machineId: 'controller-c', role: 'controller' } };
    execution = refused;
    expect(await inspectMachineNetwork({ serverId, machineId: observed.machineId }, undefined,
      { expectedAccountId: 'network-owner' })).toMatchObject(refused);
    expect(requests).toHaveLength(1);
    execution = { ok: true, result: { ...observed, status: 'outcome_unknown', errorCode: 'native_result_unknown' } };
    expect(await configureMachineNetwork(serverId, plan, { expectedAccountId: 'network-owner' }))
      .toMatchObject({ ok: true, result: { status: 'outcome_unknown', errorCode: 'native_result_unknown' } });
    expect(requests).toHaveLength(2);
  });

  it('returns the canonical pending approval instead of reporting configure as applied or resubmitting it', async () => {
    execution = { ok: true, result: { kind: 'approval_request_created',
      artifactId: 'network-approval', actionId: 'machines.reachability.configure' } };
    expect(await configureMachineNetwork(serverId, plan, { expectedAccountId: 'network-owner' })).toEqual(execution);
    expect(requests).toHaveLength(1);
  });

  it('never demands the Manage-only inspect for a Use grantee and settles on needs-Manage', async () => {
    execution = { ok: true, result: observed };
    const hook = await renderHook(() => useMachineNetwork({
      serverId, machineId: observed.machineId, enabled: true, reachable: true, needsManage: true,
    }));
    try {
      await flushHookEffects();
      await act(async () => { await hook.getCurrent().refresh(); });
      expect(requests).toHaveLength(0);
      expect(hook.getCurrent()).toMatchObject({ state: 'needsManage', failure: null, read: { kind: 'unrequested' } });
    } finally { await hook.unmount(); }
  });

  it('cancels the retained Security Network inspect on hide and reads once on return', async () => {
    const { MachineNetworkSection } = await import('./MachineNetworkSection');
    const actionId = 'machines.reachability.inspect';
    const signals: AbortSignal[] = [];
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: async (body, request) => {
      signals.push(request.signal!);
      return { body: { v: 1, actionId, requestId: readEnvelope(body).requestId, execution: await execution } };
    } });
    const held = createDeferred<unknown>();
    const fresh = createDeferred<unknown>();
    const page = await loadNetworkPage();
    execution = { ok: true, result: observed };
    const screen = await renderScreen(page(true));
    const network = (): MachineNetworkModel => screen.root.findByType(MachineNetworkSection).props.network;
    try {
      await vi.waitFor(() => expect(network().facts.observation?.revision).toBe(7));
      execution = held.promise;
      const refresh = network().refresh();
      await vi.waitFor(() => expect(signals).toHaveLength(2));

      await screen.update(page(false));
      expect(signals[1]?.aborted).toBe(true);
      held.resolve({ ok: true, result: { ...observed, observation: { ...observed.observation, revision: 8 } } });
      await act(async () => { await refresh; await network().refresh(); });
      expect(signals).toHaveLength(2);
      expect(network().facts.observation?.revision).toBe(7);

      execution = fresh.promise;
      await screen.update(page(true));
      await vi.waitFor(() => expect(signals).toHaveLength(3));
      expect(signals[2]?.aborted).toBe(false);
      expect(network().facts.observation?.revision).toBe(7);
      await act(async () => {
        fresh.resolve({ ok: true, result: { ...observed, observation: { ...observed.observation, revision: 9 } } });
        await network().refresh();
      });
      expect(network().facts.observation?.revision).toBe(9);
      expect(signals).toHaveLength(3);

      execution = { ok: true, result: { kind: 'approval_request_created', artifactId: 'inspect-approval', actionId } };
      void network().refresh();
      await vi.waitFor(() => expect(network().approval?.artifactId).toBe('inspect-approval'));
      const approval = network().approval;
      await screen.update(page(false));
      expect(approval?.signal?.aborted).toBe(true);
      expect(signals).toHaveLength(4);
    } finally {
      held.resolve({ ok: true, result: observed });
      fresh.resolve({ ok: true, result: observed });
      await screen.unmount();
    }
  });

  it('reopens a cancelled first review when SSH is closed and saves the observed posture', async () => {
    const [{ SurfaceFreshnessLine }, { SurfaceStateCard }, { t }] = await Promise.all([
      import('@/components/ui/surfaces/SurfaceFreshnessLine'), import('@/components/ui/surfaces/SurfaceStateCard'),
      import('@/text'),
    ]);
    const inspectId = 'machines.reachability.inspect';
    const configureId = 'machines.reachability.configure';
    const nativeFirewall = { status: 'available', ownedTable: 'absent', externalInterfaces: ['eth0'],
      privateInterfaces: [], retainedSshEndpoints: [] } as const;
    const readable = MachineReachabilityInspectResultV1Schema.parse({ ...observed, posture: null,
      observation: { ...observed.observation, management: { ...observed.observation.management, publicSsh: 'closed' },
        nativeFirewall },
      initialPostureReview: { kind: 'required' },
    });
    const firstPosture = { ...posture, revision: 0 };
    const firstPlan = MachineReachabilityPlanV1Schema.parse({ ...plan, basis: {
      ...plan.basis, currentPostureRevision: null, change: { kind: 'posture', posture: firstPosture }, nativeFirewall,
    } });
    const configureInput = { serverId: 'srv_network_actions', machineId: readable.machineId,
      change: firstPlan.basis.change, reviewedPlanBasis: firstPlan.basis, reviewedPlanDigest: firstPlan.reviewedPlanDigest };
    const reviewed = MachineReachabilityInspectResultV1Schema.parse({ ...readable,
      initialPostureReview: { kind: 'required', configureInput },
    });
    const unread = MachineReachabilityInspectResultV1Schema.parse({ ...readable, observation: {
      ...observed.observation, nativeFirewall: { status: 'unavailable', requiredFact: 'protectedNativeFirewall' },
    } });
    homes.answer(serverId, `/v1/actions/${inspectId}`, { select: body => {
      const request = readEnvelope(body);
      requests.push({ ...request, actionId: inspectId });
      const { reviewCurrentPosture } = request.input as { reviewCurrentPosture?: boolean };
      return { body: { v: 1, actionId: inspectId, requestId: request.requestId,
        execution: reviewCurrentPosture ? { ok: true, result: reviewed } : execution } };
    } });

    execution = { ok: true, result: unread };
    const page = await loadNetworkPage();
    const screen = await renderScreen(page(true));
    try {
      const protectedRead = () => screen.root.findAllByType(SurfaceFreshnessLine)
        .find(line => line.props.testID === 'machine-network-native-unavailable')?.props.action;
      await vi.waitFor(() => expect(protectedRead()).toBeTruthy());
      await act(async () => { protectedRead()?.onPress(); });
      const firewallWarning = () => screen.root.findAllByType(SurfaceStateCard)
        .find(card => card.props.testID === 'machine-network-firewall-off');
      const cancel = 'machine-network-cancel';
      await vi.waitFor(() => expect(screen.findHostByTestId(cancel) ?? firewallWarning()).toBeTruthy());
      expect(requests.at(-1)).toMatchObject({ actionId: inspectId, input: { reviewCurrentPosture: true } });
      if (screen.findHostByTestId(cancel)) {
        await screen.pressByTestIdAsync(cancel);
      } else {
        await act(async () => { firewallWarning()?.props.secondaryAction?.onPress(); });
      }
      expect(screen.findHostByTestId('machine-network-apply')).toBeNull();
      expect(requests.some(request => request.actionId === configureId)).toBe(false);

      await screen.update(page(false));
      execution = { ok: true, result: readable };
      await screen.update(page(true));
      const firstReview = 'machine-network-initial-posture-review';
      await vi.waitFor(() => expect(screen.findHostByTestId(firstReview)).toBeTruthy());
      await screen.pressByTestIdAsync(firstReview);
      await vi.waitFor(() => expect(screen.findHostByTestId('machine-network-apply')).toBeTruthy());
      const rowText = (key: string) => {
        const row = screen.findByTestId(`machine-network-change-${key}`);
        return row ? screen.getTextContent(row) : '';
      };
      await vi.waitFor(() => {
        expect(rowText('public-ssh')).toContain(t('machineDetailPage.network.publicSsh'));
        expect(rowText('public-ssh')).toContain(t('machineDetailPage.network.publicSshClosed'));
        expect(rowText('ingress')).toContain(t('machineDetailPage.network.ingressTitle'));
        expect(rowText('ingress')).toContain(t('machineDetailPage.network.nothingPublic'));
      });
      const applyButton = screen.findByTestId('machine-network-apply');
      expect(applyButton && screen.getTextContent(applyButton)).toContain(t('machineDetailPage.network.apply'));
      const reviewCard = screen.findByTestId('machine-network-review-card');
      expect(reviewCard).toBeTruthy();
      expect(screen.getTextContent(reviewCard ?? undefined)).not.toContain(
        t('machineDetailPage.network.reviewDescription', { machine: 'Network Machine' }),
      );
      expect(requests.at(-1)).toMatchObject({ actionId: inspectId, input: { reviewCurrentPosture: true } });

      execution = { ok: true, result: { machineId: readable.machineId, metadataVersion: readable.metadataVersion + 1,
        posture: firstPosture, selections: readable.selections, observation: readable.observation, status: 'applied' } };
      await screen.pressByTestIdAsync('machine-network-apply');
      await vi.waitFor(() => expect(screen.findHostByTestId('machine-network-settled')).toBeTruthy());
      expect(requests.filter(request => request.actionId === configureId)).toMatchObject([{ input: configureInput }]);
      expect(screen.findHostByTestId(firstReview)).toBeNull();
    } finally { await screen.unmount(); }
  });

  it.each(['private-only', 'two public ports'] as const)('keeps the existing Network controls without an unreviewable first save for %s', async kind => {
    const privateOnly = kind === 'private-only';
    const endpoint = { interfaceName: 'eth0', hostAddress: '192.0.2.3', port: 22, sourceCidrs: ['0.0.0.0/0'] };
    const noUnchangedPosture = MachineReachabilityInspectResultV1Schema.parse({ ...observed, posture: null,
      observation: { ...observed.observation,
        management: { ...observed.observation.management, publicSsh: privateOnly ? 'closed' : 'open' },
        privateNetworks: privateOnly ? [{
          provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'work', displayName: 'Work', dnsName: null,
          state: 'ready', addresses: ['100.101.7.12'], interfaceName: 'tailscale0', sourceRanges: [], magicDnsEnabled: false,
        }] : [],
        nativeFirewall: { status: 'available', ownedTable: 'present', externalInterfaces: ['eth0'],
          privateInterfaces: privateOnly ? [{
            providerId: 'tailscale', networkIdentity: 'work', hostAddress: '100.101.7.12', interfaceName: 'tailscale0',
          }] : [],
          retainedSshEndpoints: privateOnly
            ? [{ ...endpoint, interfaceName: 'tailscale0', hostAddress: '100.101.7.12', sourceCidrs: ['100.64.0.0/10'] }]
            : [endpoint, { ...endpoint, port: 2222 }],
        },
      },
      initialPostureReview: { kind: 'required' },
    });
    execution = { ok: true, result: noUnchangedPosture };
    const page = await loadNetworkPage();
    const screen = await renderScreen(page(true));
    try {
      const existingAction = privateOnly ? 'machine-network-private-tailscale:work-leave' : 'machine-network-close-public-ssh';
      await vi.waitFor(() => expect(screen.findHostByTestId(existingAction)).toBeTruthy());
      expect(screen.findHostByTestId('machine-network-initial-posture-review')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('reviews Leave after Join is published and Network is refreshed', async () => {
    const inspectId = 'machines.reachability.inspect';
    const configureId = 'machines.reachability.configure';
    const unsaved = { ...observed, posture: null, selections: [] };
    const join = { kind: 'privateNetwork' as const, intent: 'join' as const,
      selection: { provider: { kind: 'builtin' as const, id: 'tailscale' }, config: {}, credentialRefs: [] } };
    const joinPlan = MachineReachabilityPlanV1Schema.parse({ reviewedPlanDigest: 'b'.repeat(64), basis: {
      ...plan.basis, currentPostureRevision: null, change: join } });
    const page = await loadNetworkPage();
    execution = { ok: true, result: unsaved };
    const screen = await renderScreen(page(true));
    try {
      await vi.waitFor(() => expect(screen.findByTestId('machine-network-private-join-0')).not.toBeNull());
      execution = { ok: false, errorCode: 'needsAuth', error: 'needsAuth', effectAttempted: false };
      await screen.pressByTestIdAsync('machine-network-private-join-0');
      const { t } = await import('@/text');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineDetailPage.network.joinNeedsSignIn', { machine: 'Network Machine' })));
      expect(requests.filter(request => request.actionId === configureId)).toEqual([]);

      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      await act(async () => { screen.root.findByProps({ testID: 'machine-network-review-failed', kind: 'error' }).props.secondaryAction.onPress(); });
      execution = { ok: true, result: { ...unsaved, plan: joinPlan } };
      await screen.pressByTestIdAsync('machine-network-private-join-0');
      await vi.waitFor(() => expect(screen.findByTestId('machine-network-change-private-network')).not.toBeNull());
      expect(requests.at(-1)).toMatchObject({ actionId: inspectId, input: { change: join } });

      execution = { ok: true, result: { ...unsaved, selections: [join.selection], status: 'applied' } };
      await screen.pressByTestIdAsync('machine-network-apply');
      await vi.waitFor(() => expect(screen.root.findAllByType(SurfaceStateCard)
        .some(card => card.props.testID === 'machine-network-settled' && card.props.kind === 'success')).toBe(true));
      expect(requests.at(-1)).toMatchObject({ actionId: configureId, input: { change: join, reviewedPlanDigest: 'b'.repeat(64) } });
      expect(personAsked).not.toHaveBeenCalled();

      const joinedObservation = MachineReachabilityInspectResultV1Schema.parse({ ...unsaved, observation: { ...observed.observation,
        revision: observed.observation.revision + 1,
        privateNetworks: [{ provider: join.selection.provider, networkIdentity: 'work', displayName: 'Work', dnsName: null,
          state: 'ready', addresses: ['100.101.7.12'], interfaceName: 'tailscale0', sourceRanges: [], magicDnsEnabled: false }],
      } }).observation;
      const machine = createMachineFixture({ id: observed.machineId, metadataVersion: observed.metadataVersion + 1,
        daemonStateVersion: observed.observation.revision + 1, daemonState: { status: 'running', reachability: joinedObservation } });
      await act(async () => {
        storage.getState().applyMachines([{ ...machine, metadata: { ...machine.metadata!, accessProviderSelections: [join.selection] } }],
          false, { sourceServerId: serverId });
      });
      const refreshed = { ...joinedObservation, revision: joinedObservation.revision + 1,
        privateNetworks: joinedObservation.privateNetworks.map(network => ({ ...network, displayName: 'Refreshed Work' })),
      };
      execution = { ok: true, result: { ...unsaved, observation: refreshed, selections: [join.selection] } };
      await screen.update(page(true, 1));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Refreshed Work'));
      expect(screen.findHostByTestId('machine-network-settled')).toBeTruthy();

      const leave = { ...join, intent: 'leave' } as const;
      const leavePlan = MachineReachabilityPlanV1Schema.parse({ ...joinPlan, basis: { ...joinPlan.basis,
        change: leave, currentSelections: [join.selection] } });
      execution = { ok: true, result: { ...unsaved, observation: refreshed, selections: [join.selection], plan: leavePlan } };
      const leaveId = 'machine-network-private-tailscale:work-leave';
      await vi.waitFor(() => expect(screen.findHostByTestId(leaveId)).toBeTruthy());
      await screen.pressByTestIdAsync(leaveId);
      await vi.waitFor(() => expect(screen.findHostByTestId('machine-network-apply')).toBeTruthy());
      expect(requests.at(-1)).toMatchObject({ actionId: inspectId, input: { change: leave } });
    } finally { await screen.unmount(); }
  });

  it('reads only on visible demand and reconnect, keeps pushed facts, and joins explicit in-flight refreshes', async () => {
    const base = createMachineFixture({ id: observed.machineId, daemonState: { status: 'running', reachability: observed.observation } });
    const machine = { ...base, metadata: { ...base.metadata!, reachabilityPosture: plan.basis.change.kind === 'posture'
      ? plan.basis.change.posture : undefined, accessProviderSelections: [] } };
    storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
    const held = createDeferred<unknown>();
    const reconnected = createDeferred<unknown>();
    execution = held.promise;
    const hook = await renderHook((props: { enabled: boolean; reachable: boolean }) => useMachineNetwork({
      serverId, machineId: observed.machineId, needsManage: false, ...props,
    }), { initialProps: { enabled: false, reachable: true } });
    try {
      expect(requests).toHaveLength(0);
      await hook.rerender({ enabled: true, reachable: true });
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      expect(hook.getCurrent()).toMatchObject({ state: 'ready', refreshing: true, read: { kind: 'pending' } });
      expect(hook.getCurrent().facts.observation?.management.publicSsh).toBe('unknown');
      const first = hook.getCurrent().refresh();
      const second = hook.getCurrent().refresh();
      expect(second).toBe(first);
      await act(async () => {
        storage.getState().applyMachines([{ ...machine, metadataVersion: machine.metadataVersion + 1,
          metadata: { ...machine.metadata, host: 'renamed-without-network-change' } }], false, { sourceServerId: serverId });
      });
      expect(requests).toHaveLength(1);
      held.resolve({ ok: true, result: observed });
      await act(async () => { await first; });
      expect(hook.getCurrent()).toMatchObject({ state: 'ready', refreshing: false, read: { kind: 'settled' } });
      await hook.rerender({ enabled: true, reachable: false });
      expect(hook.getCurrent()).toMatchObject({ stale: true, refreshing: false });
      expect(hook.getCurrent().facts.observation?.management.publicSsh).toBe('unknown');
      execution = reconnected.promise;
      await hook.rerender({ enabled: true, reachable: true });
      await vi.waitFor(() => expect(requests).toHaveLength(2));
      await act(async () => {
        const refresh = hook.getCurrent().refresh();
        reconnected.resolve({ ok: true, result: observed });
        await refresh;
      });
      expect(hook.getCurrent().read.kind).toBe('settled');
      await hook.rerender({ enabled: false, reachable: true });
      expect(requests).toHaveLength(2);
    } finally {
      held.resolve({ ok: true, result: observed });
      reconnected.resolve({ ok: true, result: observed });
      await hook.unmount();
    }
  });
});
