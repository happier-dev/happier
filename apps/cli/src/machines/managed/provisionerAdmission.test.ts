import { afterEach, expect, it, vi } from 'vitest';
import {
  ApprovalRequestV2Schema,
  createActionExecutor,
  createBlockingApprovalCoordinator,
  type ApprovalRequestV2,
} from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { executeCliManagedAccountPower } from './accountPower';
import { executeCliManagedAccountDelete } from './accountDelete';
import { prepareCliManagedProvisionerAdmission } from './provisionerAdmission';
import { ManagedGetOutputV1Schema, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { GuestCliIdentityV1Schema } from '@happier-dev/protocol/features';
import { resolveCliApprovalDecisionPlacement } from '@/session/actions/approvals/decisionPlacement';
import { executeManagedMachinePolicyAction } from '@/daemon/startup/managedMachinePolicyAction';

afterEach(() => vi.restoreAllMocks());

it.each(['machines.managed.bootstrap.retry', 'machines.managed.delete'] as const)(
  'leaves controller %s custody to Home without reading requester metadata or opening private content', async actionId => {
  const guestCli = GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'publicdev', payloads: [{
    target: { os: 'linux', arch: 'x64' }, sha256: 'b'.repeat(64), url: '/v1/runtime/guest-cli/payloads/linux/x64',
  }] });
  const machine = ManagedMachineFullV1Schema.parse({ id: 'managed', homeId: 'home', custodianAccountId: 'owner',
    controller: { machineId: 'controller', installationId: 'installation' },
    launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
    allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
  const input = actionId === 'machines.managed.bootstrap.retry'
    ? { homeId: 'home', managedId: 'managed', expectedIntentRevision: 1, guestCli }
    : { homeId: 'home', managedId: 'managed', expectedRevision: 1,
      when: 'now', intent: 'delete', reviewedDependencies: true };
  const features = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ capabilities: { guestCli } }));
  const prepare = (approvalReplay?: true) => prepareCliManagedProvisionerAdmission({ actionId,
    input, context: { surface: 'cli' }, ...(approvalReplay ? { approvalReplay } : {}) }, {
    serverUrl: 'https://home.example',
    // The host Action HTTP adapter is the network boundary. Private hydration
    // and provisioner selection remain real and require no key for this row.
    managedMachineAction: async () => machine,
  });
  expect(await prepare()).toBeNull();
  expect(await prepare(true)).toBeNull();
  expect(features).not.toHaveBeenCalled();
});

it.each([['stop', 'homeStop'], ['start', 'homeStop'], ['stop', 'homePower'], ['start', 'homePower'], ['stop', 'homeCreation']] as const)('passes Home-managed %s (%s) to admission without opening an encrypted preset', async (intent, homeFact) => {
  const machine = { id: 'managed', homeId: 'home', custodianAccountId: 'owner', [homeFact]: homeFact === 'homeCreation' ? {} : true as const,
    preset: { id: 'preset', revision: 0, contentEncryptionMode: 'e2ee' }, enrolledMachineId: 'guest',
    allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 2,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } as const;
  const presetContent = { content: { t: 'encrypted', c: Buffer.alloc(48).toString('base64') }, recipientEnvelope: null };
  const structural = unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse({ machine, presetContent }));
  const input = { homeId: 'home', managedId: 'managed', intent, when: 'now', expectedRevision: 2 } as const;
  const actionId = MANAGED_POWER_SET_ACTION_ID_V1;
  const context = { surface: 'cli', actionRequestId: 'home-stop' } as const;
  const serverUrl = 'https://home.example';
  await expect(prepareCliManagedProvisionerAdmission({ actionId, input, context }, {
    serverUrl, managedMachineAction: async () => ({ machine, presetContent }),
  })).resolves.toBeNull();
  await expect(executeCliManagedAccountPower({ body: input, context, serverUrl, credentials: { token: 'test', encryption: null },
    readMachine: async () => structural,
    post: async (path, body, schema) => {
      expect(path).toBe('admit-control');
      expect(body).toEqual({ action: actionId, input, requestId: 'home-stop' });
      return schema.parse({ machine: { ...machine, desired: intent, intentRevision: 3 },
        presetContent: { content: presetContent.content, recipients: [] }, replayed: false });
    },
  })).resolves.toMatchObject({ kind: 'accepted', managedId: 'managed', intentRevision: 3 });
});

it('leaves a failed funded creation\'s Delete to Home cleanup without opening its encrypted preset', async () => {
  // A Broker-funded row whose bootstrap failed: no enrollment, possible allocation, no receipt.
  const machine = { id: 'managed', homeId: 'home', custodianAccountId: 'owner', homeStop: true,
    preset: { id: 'preset', revision: 0, contentEncryptionMode: 'e2ee' },
    allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 2,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } as const;
  const presetContent = { content: { t: 'encrypted', c: Buffer.alloc(48).toString('base64') }, recipientEnvelope: null };
  const actionId = 'machines.managed.delete';
  const input = { homeId: 'home', managedId: 'managed', intent: 'delete', when: 'now', expectedRevision: 2, reviewedDependencies: true } as const;
  const context = { surface: 'cli', actionRequestId: 'funded-cleanup' } as const;
  await expect(prepareCliManagedProvisionerAdmission({ actionId, input, context }, {
    serverUrl: 'https://home.example', managedMachineAction: async () => ({ machine, presetContent }),
  })).resolves.toBeNull();
  const paths: string[] = [];
  await expect(executeCliManagedAccountDelete({ body: input, context, serverUrl: 'https://home.example',
    credentials: { token: 'test', encryption: null },
    readMachine: async () => unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse({ machine, presetContent })),
    post: async (path, _body, schema) => {
      paths.push(path);
      return schema.parse({ machine: { ...machine, desired: 'delete', intentRevision: 3 },
        presetContent: { content: presetContent.content, recipients: [] }, replayed: false });
    },
  })).resolves.toMatchObject({ kind: 'accepted', managedId: 'managed', intentRevision: 3 });
  expect(paths).toEqual(['admit-control']);
});

it('admits an accepted-input Start without feeding the opened E2EE Machine to the public read parser', async () => {
  const controller = { machineId: 'controller', installationId: 'installation' };
  const structural = { id: 'managed', homeId: 'home', custodianAccountId: 'owner', controller,
    preset: { id: 'preset', revision: 0, contentEncryptionMode: 'e2ee' }, enrolledMachineId: 'guest',
    allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 2,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true } as const;
  const provider = { pluginId: 'acme.compute', localId: 'vm' };
  const machine = ManagedMachineFullV1Schema.parse({ ...structural,
    launch: { provider, schemaVersion: 1, name: 'Private guest', choices: {} },
    resource: { contributionRef: provider, schemaVersion: 1, value: {} } });
  const reviewedMachineRead = ManagedGetOutputV1Schema.parse({ machine: structural,
    presetContent: { content: { t: 'encrypted', c: Buffer.alloc(48).toString('base64') }, recipientEnvelope: null } });
  const signal = new AbortController().signal;
  const runApproved = vi.fn(async () => machine);
  const coordinator = createBlockingApprovalCoordinator();
  let stored: ApprovalRequestV2 | undefined;
  const published = Promise.withResolvers<string>();
  const approvalDeps = {
    isApprovalExecutionOriginCurrent: async () => true,
    approvalsCreate: async ({ request }: { request: unknown }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      published.resolve('opaque-start-ask');
      return { artifactId: 'opaque-start-ask' };
    },
    approvalsGet: async () => stored ?? null,
    approvalsUpdate: async ({ request }: { request: unknown }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true as const };
    },
    approvalsWaitForDecision: async args => {
      const result = await coordinator.waitForDecision({ ...args, readRequest: async () => stored ?? null });
      return { ...result, request: ApprovalRequestV2Schema.parse(result.request) };
    },
    approvalsResolveBlockingDecision: (args: Parameters<typeof coordinator.resolveBlockingDecision>[0]) =>
      coordinator.resolveBlockingDecision(args),
  } satisfies ActionExecutorDeps;
  const policy: Parameters<typeof executeManagedMachinePolicyAction<typeof machine>>[0] & {
    reviewedMachineRead: typeof reviewedMachineRead;
  } = {
    machine, reviewedMachineRead, runApproved, serverId: 'home',
    purpose: { kind: 'accepted-input-start', target: { homeId: 'home', managedId: 'managed', controller,
      enrolledMachineId: 'guest', expectedIntentRevision: 2, reason: 'admitted-work', origin: { kind: 'session-input',
        session: { homeId: 'home', sessionId: 'session' }, pendingRequestId: 'send', requestedAt: 123 } } },
    context: { surface: 'cli', signal, runtimeAccountId: 'owner', serverIdentityId: 'home',
      operationAcceptance: { operationId: 'operation', accept() {} },
      operationOwnerUpdate: { update() {} }, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'machines.managed.power.set': ['cli'] } }) },
    createExecutor: overrides => createActionExecutor({ ...approvalDeps, ...overrides,
      prepareHostReviewedChildren: request => prepareCliManagedProvisionerAdmission(request, {
        serverUrl: 'https://home.example', managedMachineAction: overrides.managedMachineAction,
      }),
    }),
  };
  const pending = executeManagedMachinePolicyAction(policy);
  try {
    const artifactId = await published.promise;
    expect(stored).toMatchObject({ deciderRequirement: 'person' });
    // The controller's daemon runs Machine work itself, so it decides the Ask here instead of forwarding it.
    const decided = await createActionExecutor({ ...approvalDeps, admitOpenApprovalDecision: ({ request }) =>
      resolveCliApprovalDecisionPlacement({ request, hostsMachineExecution: true, hasClientPort: false }).kind === 'local'
        ? { kind: 'local' } : null }).execute('approval.request.decide',
      { artifactId, decision: 'approve' },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner', serverId: 'home', serverIdentityId: 'home',
        actionCaller: { kind: 'host' } });
    expect(decided).toMatchObject({ ok: true });
    await expect(pending).resolves.toBe(machine);
    expect(runApproved).toHaveBeenCalledOnce();
  } finally {
    coordinator.dispose();
  }
});
