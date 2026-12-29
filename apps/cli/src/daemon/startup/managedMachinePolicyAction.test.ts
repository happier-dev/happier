import { describe, expect, it, vi } from 'vitest';
import {
  ActionsSettingsV1Schema,
  API_TOKEN_FULL_GRANT_V1,
  ApprovalRequestV2Schema,
  createActionExecutor,
  createBlockingApprovalCoordinator,
  decideApprovalRequestTransition,
  resolveApprovalExecutor,
  type ActionExecutorDeps,
  type ApprovalRequestV2,
} from '@happier-dev/protocol';
import { readLiveCliApprovalOriginScope } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { deriveManagedStartApprovalRequestIdV1 } from '@happier-dev/protocol/approvals/creation';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedWakeTargetV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDeferred } from '@/testkit/async/deferred';
import { resolveCliApprovalDecisionPlacement } from '@/session/actions/approvals/decisionPlacement';
import { executeManagedMachinePolicyAction } from './managedMachinePolicyAction';

function buildFixture() {
  const controller = { machineId: 'retained-controller', installationId: 'controller-installation' };
  const provider = { pluginId: 'fixture.compute', localId: 'vm' };
  const machine = ManagedMachineFullV1Schema.parse({
    id: 'retained-guest',
    homeId: 'srv_home',
    custodianAccountId: 'owner',
    controller,
    enrolledMachineId: 'guest',
    desired: 'start',
    desiredWhen: 'now',
    intentRevision: 1,
    launch: { provider, schemaVersion: 1, name: 'Retained guest', choices: {} },
    resource: { contributionRef: provider, schemaVersion: 1, value: {} },
    allocation: 'bound',
    creationState: 'active',
    retention: { kind: 'until-delete' },
    wakeOnAcceptedMessage: true,
    observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
  });
  const target = ManagedWakeTargetV1Schema.parse({
    homeId: machine.homeId,
    managedId: machine.id,
    enrolledMachineId: machine.enrolledMachineId,
    expectedIntentRevision: machine.intentRevision,
    controller,
    reason: 'admitted-work',
    origin: {
      kind: 'session-input',
      session: { homeId: machine.homeId, sessionId: 'cold-session' },
      pendingRequestId: 'accepted-original-send',
      requestedAt: 1,
    },
  });
  return { controller, machine, target };
}

/** The controller's daemon runs Machine work itself, so it decides the Ask here instead of forwarding it. */
const admitOnController: NonNullable<ActionExecutorDeps['admitOpenApprovalDecision']> = ({ request }) =>
  resolveCliApprovalDecisionPlacement({ request, hostsMachineExecution: true, hasClientPort: false }).kind === 'local'
    ? { kind: 'local' } : null;

describe('executeManagedMachinePolicyAction', () => {
  it('marks installed-policy Start Asks person-only and routes approval through the retained controller instead of a live CLI room', async () => {
    const { controller, machine, target } = buildFixture();
    const coordinator = createBlockingApprovalCoordinator();
    const lifetime = new AbortController();
    let stored: ApprovalRequestV2 | undefined;
    const published = createDeferred<string>();
    const runApproved = vi.fn(async () => ({ ...machine, intentRevision: 2 }));

    const baseDeps = {
      ...createUnavailableActionTransportDeps(),
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsCreate: async ({ request }: { request: unknown }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        published.resolve('policy-start-ask');
        return { artifactId: 'policy-start-ask' };
      },
      approvalsGet: async ({ artifactId }: { artifactId: string }) =>
        artifactId === 'policy-start-ask' ? (stored ?? null) : null,
      approvalsUpdate: async ({ request }: { request: unknown }) => {
        const next = ApprovalRequestV2Schema.parse(request);
        if (stored) {
          const transition = decideApprovalRequestTransition(stored, next);
          if (!transition.ok) return transition;
        }
        stored = next;
        return { ok: true as const };
      },
      approvalsWaitForDecision: async (args: Parameters<NonNullable<ActionExecutorDeps['approvalsWaitForDecision']>>[0]) => ({
        ...await coordinator.waitForDecision({
          ...args,
          readRequest: async () => stored ?? null,
        }),
        request: stored!,
      }),
      approvalsResolveBlockingDecision: (args: Parameters<typeof coordinator.resolveBlockingDecision>[0]) =>
        coordinator.resolveBlockingDecision(args),
    };

    const pending = executeManagedMachinePolicyAction({
      machine,
      purpose: { kind: 'accepted-input-start', target },
      serverId: 'home',
      context: {
        surface: 'cli',
        runtimeAccountId: 'owner',
        serverIdentityId: 'srv_home',
        signal: lifetime.signal,
        operationAcceptance: { operationId: 'op-start', accept() {} },
        operationOwnerUpdate: { update() {} },
      },
      runApproved,
      createExecutor: overrides => createActionExecutor({ ...baseDeps, ...overrides }),
    });

    const artifactId = await published.promise;
    expect(stored).toMatchObject({
      status: 'open',
      actionId: 'machines.managed.power.set',
      deciderRequirement: 'person',
      approval: { flow: 'blocking', result: 'required' },
      executionOriginV1: {
        authority: 'account_automation',
        surface: 'cli',
        caller: { kind: 'host' },
        target: { kind: 'machine', machineId: controller.machineId },
        requestId: deriveManagedStartApprovalRequestIdV1({
          homeId: machine.homeId,
          managedId: machine.id,
          expectedRevision: 1,
        }),
      },
    });
    // Must route to the retained controller daemon, never an ephemeral live CLI socket room.
    expect(resolveApprovalExecutor(stored!)).toEqual({
      kind: 'live_invocation',
      daemonMachineId: controller.machineId,
    });
    expect(readLiveCliApprovalOriginScope(stored!)).toBeNull();

    // Non-person deciders must all be refused while the Ask remains open.
    const controllerExecutor = createActionExecutor({ ...baseDeps, admitOpenApprovalDecision: admitOnController });
    const agentSettings = ActionsSettingsV1Schema.parse({
      v: 1,
      actions: {},
      approvalWaivedSurfaces: { 'approval.request.decide': ['agent', 'mcp'] },
    });
    const baseDecision = {
      runtimeAccountId: 'owner',
      serverId: 'home',
      serverIdentityId: 'srv_home',
      actionCaller: { kind: 'host' as const },
    };
    for (const nonPerson of [
      { ...baseDecision, surface: 'rpc' as const, authority: 'account_automation' as const },
      { ...baseDecision, surface: 'agent' as const, authority: 'account_automation' as const, defaultSessionId: 's1', actionsSettings: agentSettings },
      { ...baseDecision, surface: 'mcp' as const, authority: 'account_automation' as const, defaultSessionId: 's1', actionsSettings: agentSettings },
      {
        ...baseDecision,
        surface: 'api' as const,
        authority: 'account_automation' as const,
        externalActionCredential: {
          accountId: 'owner',
          principalId: 'principal',
          credentialId: 'credential',
          grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true },
        },
      },
    ]) {
      const refused = await controllerExecutor.execute(
        'approval.request.decide',
        { artifactId, decision: 'approve' },
        nonPerson,
      );
      expect(refused, nonPerson.surface).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    }
    expect(stored?.status).toBe('open');
    expect(runApproved).not.toHaveBeenCalled();

    // Present-person approval delivered to the retained controller wakes the policy closure once.
    const approved = await controllerExecutor.execute(
      'approval.request.decide',
      { artifactId, decision: 'approve' },
      { ...baseDecision, surface: 'ui', authority: 'present_user' },
    );
    expect(approved).toMatchObject({ ok: true });
    await expect(pending).resolves.toMatchObject({ id: machine.id, intentRevision: 2 });
    expect(runApproved).toHaveBeenCalledOnce();
    expect(stored?.status).toBe('executed');

    // Replaying the decision returns the recorded result with zero additional policy runs.
    const replay = await controllerExecutor.execute(
      'approval.request.decide',
      { artifactId, decision: 'approve' },
      { ...baseDecision, surface: 'ui', authority: 'present_user' },
    );
    expect(replay).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(runApproved).toHaveBeenCalledOnce();
    coordinator.dispose();
  });

  it('settles as live_invocation_unavailable without falling back to detached control if the retained policy operation already exited', async () => {
    const { controller, machine, target } = buildFixture();
    const coordinator = createBlockingApprovalCoordinator();
    const lifetime = new AbortController();
    let stored: ApprovalRequestV2 | undefined;
    const published = createDeferred<string>();
    const runApproved = vi.fn(async () => machine);
    const detachedControl = vi.fn(async () => ({
      kind: 'accepted' as const,
      managedId: machine.id,
      intentRevision: 2,
      operation: { operationId: 'detached' },
    }));

    const baseDeps = {
      ...createUnavailableActionTransportDeps(),
      isApprovalExecutionOriginCurrent: async () => true,
      managedMachineAction: detachedControl,
      approvalsCreate: async ({ request }: { request: unknown }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        published.resolve('policy-start-gone');
        return { artifactId: 'policy-start-gone' };
      },
      approvalsGet: async ({ artifactId }: { artifactId: string }) =>
        artifactId === 'policy-start-gone' ? (stored ?? null) : null,
      approvalsUpdate: async ({ request }: { request: unknown }) => {
        const next = ApprovalRequestV2Schema.parse(request);
        if (stored) {
          const transition = decideApprovalRequestTransition(stored, next);
          if (!transition.ok) return transition;
        }
        stored = next;
        return { ok: true as const };
      },
      approvalsWaitForDecision: async (args: Parameters<NonNullable<ActionExecutorDeps['approvalsWaitForDecision']>>[0]) => ({
        ...await coordinator.waitForDecision({
          ...args,
          readRequest: async () => stored ?? null,
        }),
        request: stored!,
      }),
      approvalsResolveBlockingDecision: (args: Parameters<typeof coordinator.resolveBlockingDecision>[0]) =>
        coordinator.resolveBlockingDecision(args),
    };

    const pending = executeManagedMachinePolicyAction({
      machine,
      purpose: { kind: 'accepted-input-start', target },
      serverId: 'home',
      context: {
        surface: 'cli',
        runtimeAccountId: 'owner',
        serverIdentityId: 'srv_home',
        signal: lifetime.signal,
        operationAcceptance: { operationId: 'op-start', accept() {} },
        operationOwnerUpdate: { update() {} },
      },
      runApproved,
      createExecutor: overrides => createActionExecutor({ ...baseDeps, ...overrides }),
    }).catch(() => undefined);

    const artifactId = await published.promise;
    expect(resolveApprovalExecutor(stored!)).toEqual({
      kind: 'live_invocation',
      daemonMachineId: controller.machineId,
    });
    lifetime.abort();
    await pending;

    const controllerExecutor = createActionExecutor({ ...baseDeps, admitOpenApprovalDecision: admitOnController });
    const decided = await controllerExecutor.execute(
      'approval.request.decide',
      { artifactId, decision: 'approve' },
      {
        surface: 'ui',
        authority: 'present_user',
        runtimeAccountId: 'owner',
        serverId: 'home',
        serverIdentityId: 'srv_home',
        actionCaller: { kind: 'host' },
      },
    );
    expect(decided).toMatchObject({
      ok: true,
      result: {
        status: 'failed',
        execution: {
          ok: false,
          effectAttempted: false,
          errorCode: 'approval_origin_unavailable',
          details: { reason: 'live_invocation_unavailable' },
        },
      },
    });
    expect(stored).toMatchObject({
      status: 'failed',
      execution: {
        ok: false,
        effectAttempted: false,
        errorCode: 'approval_origin_unavailable',
        details: { reason: 'live_invocation_unavailable' },
      },
    });
    expect(runApproved).not.toHaveBeenCalled();
    expect(detachedControl).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  describe('the saved approval setting', () => {
    const allow = (actionId: string) => ({ v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] } });
    const allowPower = allow('machines.managed.power.set');
    const teamCredential = { purpose: { kind: 'plugin', consumer: { pluginId: 'fixture.compute', localId: 'vm' }, purpose: 'default' },
      teamId: 'team', selection: { kind: 'automatic' } };

    async function runPolicy(input: Readonly<{ settings: unknown; own?: boolean; causedByCustodian?: false; acceptedWork?: true; machine?: Record<string, unknown>; retention?: true }>) {
      const { machine: base, target } = buildFixture();
      const machine = { ...base, ...input.machine } as typeof base;
      const runApproved = vi.fn(async () => machine);
      const asks: ApprovalRequestV2[] = [];
      const settings = ActionsSettingsV1Schema.parse(input.settings);
      const pending = executeManagedMachinePolicyAction({
        machine, purpose: input.retention ? { kind: 'retention' } : { kind: 'accepted-input-start', target }, serverId: 'home', runApproved,
        // The daemon's own operation names no surface.
        context: { runtimeAccountId: 'owner', serverIdentityId: 'srv_home', signal: new AbortController().signal,
          operationAcceptance: { operationId: 'op', accept() {} }, operationOwnerUpdate: { update() {} } },
        ...(input.causedByCustodian === false || input.retention ? {} : { causedByCustodian: true as const }),
        ...(input.acceptedWork ? { acceptedWork: true as const } : {}),
        ...(input.own === false ? {} : { readOwnActionsSettings: () => settings }),
        createExecutor: overrides => createActionExecutor({ ...createUnavailableActionTransportDeps(), ...overrides,
          readActionsSettings: () => settings, isApprovalExecutionOriginCurrent: async () => true,
          approvalsCreate: async ({ request }: { request: unknown }) => {
            asks.push(ApprovalRequestV2Schema.parse(request));
            return { artifactId: 'ask' };
          },
          approvalsWaitForDecision: async () => { throw Object.assign(new Error('still_open'), { code: 'still_open' }); } }),
      });
      await pending.catch(() => undefined);
      return { asks, runApproved };
    }

    it.each(['start', 'resume', 'stop', 'suspend'] as const)('lets a saved Allow answer the automatic %s of the person\'s own computer', async desired => {
      const { asks, runApproved } = await runPolicy({ settings: allowPower, machine: { desired },
        ...(desired === 'stop' || desired === 'suspend' ? { retention: true as const } : {}) });
      expect(asks).toEqual([]);
      expect(runApproved).toHaveBeenCalledOnce();
    });

    it.each([
      ['their own', {}],
      ['somebody else\'s', { causedByCustodian: false }],
      ['somebody else\'s with a saved Allow', { causedByCustodian: false, settings: allowPower }],
      ['one that resumes it', { machine: { desired: 'resume' } }],
      ['on a computer made for a Team member', { causedByCustodian: false, machine: { enrollmentAccountId: 'member' } }],
      ['on a computer a Team pays for', { causedByCustodian: false, machine: { launch: { ...buildFixture().machine.launch, credentials: [teamCredential] } } }],
    ] as const)('starts a computer for an accepted message without a question (%s)', async (_name, input) => {
      const { asks, runApproved } = await runPolicy({ settings: { v: 1 }, acceptedWork: true, ...input });
      expect(asks).toEqual([]);
      expect(runApproved).toHaveBeenCalledOnce();
    });

    it.each([
      ['an accepted message with a saved Ask', { acceptedWork: true, settings: { v: 1, actions: { 'machines.managed.power.set': { approvalRequiredSurfaces: ['cli'] } } } }],
      ['an accepted message on a Team member\'s computer with a saved Ask', { acceptedWork: true, machine: { enrollmentAccountId: 'member' }, settings: { v: 1, actions: { 'machines.managed.power.set': { approvalRequiredSurfaces: ['cli'] } } } }],
      ['an accepted message on another person\'s computer', { settings: allowPower, acceptedWork: true, own: false }],
      ['other work with no setting', { settings: { v: 1 } }],
      ['a saved Ask', { settings: { v: 1, actions: { 'machines.managed.power.set': { approvalRequiredSurfaces: ['cli'] } } } }],
      ['Delete with a saved Allow', { settings: allow('machines.managed.delete'), machine: { desired: 'delete' }, retention: true }],
      ['a message somebody else wrote, or whose author isn\'t known', { settings: allowPower, causedByCustodian: false }],
      ['another person\'s computer', { settings: allowPower, own: false }],
      ['a computer made for a Team member', { settings: allowPower, machine: { enrollmentAccountId: 'member' } }],
      ['a computer a Team pays for', { settings: allowPower, machine: { launch: { ...buildFixture().machine.launch, credentials: [teamCredential] } } }],
    ] as const)('still asks a person for %s', async (_name, input) => {
      const { asks, runApproved } = await runPolicy(input);
      expect(asks).toMatchObject([{ status: 'open', deciderRequirement: 'person' }]);
      expect(runApproved).not.toHaveBeenCalled();
    });
  });
});
