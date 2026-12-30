import * as React from 'react';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema,
  ExternalActionExecutionAuthorizationRequestV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1,
  projectExternalActionDeploymentPreparationEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationSnapshotV1Schema, projectActionOperationListSnapshotV1,
  type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const modal = vi.hoisted(() => ({ confirm: null as null | ReturnType<typeof vi.fn> }));
vi.mock('@/modal', async () => {
  const boundary = (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true });
  modal.confirm = boundary.spies.confirm;
  return boundary.module;
});
// Metro's lazy module loader is the boundary here; the real Action front door still executes.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
// The computer's own answers about the setup it runs.
const daemon = vi.hoisted(() => ({ operation: null as null | (() => ActionOperationSnapshotV1) }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return createServerScopedMachineRpcBoundaryMock(async request => {
    if (!daemon.operation) throw new Error(`Unexpected machine RPC: ${request.method}`);
    if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list) return { items: [projectActionOperationListSnapshotV1(daemon.operation())], nextCursor: null };
    return { kind: 'found', operation: daemon.operation() };
  });
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { MachineLookedAfterBySection } = await import('./MachineLookedAfterBySection');
const { MachinePageStateContext } = await import('./machinePageContext');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { readOriginalAccountActionAuthentication } = await import('@/sync/api/externalActionAccountTransport');
const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { Modal, ModalProvider } = await import('@/modal');
const { t } = await import('@/text');
await loadSyncSingletonForTests();

afterEach(() => {
  daemon.operation = null;
  modal.confirm?.mockReset();
  actionOperationStore.reset();
  resetAccountPlanResourceForTests();
  standardCleanup();
});

const ROW = 'machine-detail.response.repair';
const HOME = 'Homelab';
const HOST = 'vps.example.com';
type Reply = Readonly<{ status?: number; body: unknown }>;

const LIMITS = { sessionRetentionDays: 30, subagentRetentionDays: 7, toolOutputRetentionDays: 7, pinnedSessions: 3,
  artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25 } satisfies AccountPlanResponseV1['limits'];
/** The Home already looks after this server. */
const LOOKED_AFTER: AccountPlanResponseV1 = {
  plan: { id: 'always-on', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
  limits: { ...LIMITS, managedServers: 3 }, usage: { pinnedSessions: 0, artifactStorageBytes: null },
  supporter: { active: false, since: null, number: null, recurringSince: null }, supporterRing: false,
  offers: { baseLimits: LIMITS, graceDays: 0, teams: null, supporter: null, portalUrl: null, billingReference: 'account',
    plans: [{ id: 'always-on', name: 'Pro', limits: LIMITS, prices: [{ interval: 'month', amountMinor: 1900, currency: 'USD', checkoutUrl: 'https://checkout.example' }] }],
    alwaysOn: { homeKind: 'cloud', homeName: HOME, alwaysOn: { status: 'active', monthlyPriceCents: 1900, currency: 'USD' },
      managedServers: { active: 1, included: 3, addOnUnits: 0, unitPriceCents: 400, enrolledMachines: [{ machineId: 'vps', canControlPower: false }] },
      serverMonitors: { active: 0, included: 25, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 500 } } },
};

const installationKey = () => sodium.crypto_sign_seed_keypair(new Uint8Array(32).fill(19));
let mounts = 0;
/** A server the Home looks after, on its page; `repair` is what that Home answers for its SSH access. */
async function mount(repair: Reply, options: Readonly<{ online?: boolean; platform?: string; role?: 'manage' | 'use' }> = {}) {
  const { online = true, platform = 'linux', role = 'manage' } = options;
  const index = ++mounts;
  const serverIdentityId = `srv_${index.toString(16).padStart(32, 'b')}`;
  const serverUrl = `https://repair-${index}.example`;
  const serverId = await homes.addHome({ name: HOME, serverUrl, accountId: 'alice', serverIdentityId, currentAccount: true });
  let answer = repair;
  homes.answer(serverId, '/v1/machines/repair/get', { select: () => answer });
  homes.answer(serverId, '/v1/account/plan', { body: LOOKED_AFTER });
  homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { machineOfflineAlertsV1: { machineIds: ['vps'] } } }, version: 1 } });
  const account = await captureLazyActionAccountContext(serverId);
  onTestFinished(() => account.dispose());
  const base = createMachineFixture({ id: 'vps', installationId: 'vps-installation', activeAt: Date.now(),
    access: { role, resourceMode: 'plain', accessState: 'ready', custodian: { accountId: 'alice', displayName: 'Alice' } } });
  const machine = { ...base, metadata: { ...base.metadata!, platform, host: HOST } };
  homes.answer(serverId, '/v1/machines/vps', { body: { machine: {
    ...createPlainMachineRowFixture({ id: 'vps', accountId: 'alice', machine }), installationPublicKey: encodeBase64(installationKey().publicKey, 'base64') } } });
  await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
  const page = { target: { machineId: 'vps', requestedServerId: serverId, serverId, activeServerId: serverId, machine, machineName: 'hetzner-vps',
    machineSentenceName: 'hetzner-vps' }, managedEnrolled: null, refreshKey: 0, reload: async () => {} };
  const render = () => renderScreen(<ModalProvider>
    <MachinePageStateContext.Provider value={page as unknown as React.ContextType<typeof MachinePageStateContext>}>
      <MachineLookedAfterBySection serverId={serverId} machineId="vps" machineName="hetzner-vps" online={online} provider={null}
        accountScope={account.accountLifetime.scope} />
    </MachinePageStateContext.Provider>
  </ModalProvider>);
  let screen = await render();
  onTestFinished(async () => { await act(async () => Modal.hideAll()); });
  const settle = (check: () => unknown) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  const has = (testID: string) => screen.root.findAll(node => node.props.testID === testID).length > 0;
  const text = (testID: string) => screen.root.findAll(node => node.props.testID === testID)
    .flatMap(node => node.findAll(child => typeof child.children?.[0] === 'string').map(child => String(child.children[0]))).join(' ');
  const sent = (path: string) => homes.requests.filter(request => request.serverUrl === serverUrl && request.path === path).map(({ input }) => input);
  await settle(() => expect(has('machine-detail.responses')).toBe(true));

  /** The computer accepts the setup Action; `operation` is what it then says about it. */
  const applied: unknown[] = [];
  const answerSetup = (operation: Partial<ActionOperationSnapshotV1>) => {
    const actionId = MACHINE_SETUP_APPLY_ACTION_ID_V1;
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: input => {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
      const { publicKey, privateKey } = installationKey();
      return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'repair-setup',
        installationRecipient: installationRecipientAnswerFixture({ publicKey, secretKey: privateKey }, 'vps-installation'), binding: {
          accountId: 'alice', authentication: readOriginalAccountActionAuthentication(account.credentials.token), serverIdentityId, machineId: 'vps',
          custodianAccountId: 'alice', installationId: 'vps-installation', actionId, accountEncryptionMode: 'plain',
          requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          deploymentPreparationAdmission: projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({ actionId, envelope }) } }) };
    } });
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: input => {
      const authorization = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(input);
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorization.success ? authorization.data.envelope : input);
      applied.push((envelope.input as { targets: { repair?: unknown }[] }).targets[0]?.repair);
      daemon.operation = () => ActionOperationSnapshotV1Schema.parse({ version: 1, revision: 2, operationId: 'repair-run', actionId,
        title: 'Setup', cancellation: 'unsupported', requestId: envelope.requestId, scope: { accountId: 'alice', machineId: 'vps' },
        createdAt: 1, startedAt: 2, settledAt: 3, ...operation });
      return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId,
        execution: { ok: true, result: { operationId: 'repair-run' } } }) };
    } });
  };
  return { serverId, screen, settle, has, text, sent, answerSetup, applied, answerRepair: (next: Reply) => { answer = next; },
    reopen: async () => { await screen.unmount(); screen = await render(); } };
}

const row = 'alwaysOnLookAfter.repair' as const;

describe('Repair over SSH on a server the Home looks after', () => {
  it('turns it on: the known address, one approved setup on the server, and the row then offers both presses', async () => {
    const view = await mount({ body: { state: 'off' } });
    view.answerSetup({ state: 'succeeded', result: { operationId: 'repair-run' } });
    await view.settle(() => expect(view.text(ROW)).toContain(t(`${row}.setUp`)));
    expect(view.has(`${ROW}.restart`)).toBe(false);

    await view.screen.pressByTestIdAsync(ROW);
    await view.settle(() => expect(view.has('machine-repair.address')).toBe(true));
    view.answerRepair({ body: { state: 'ready' } });
    await view.screen.pressByTestIdAsync('machine-repair.submit');
    await view.settle(() => expect(view.applied).toEqual([{ kind: 'install', address: HOST, port: 22 }]));
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    expect(view.has('machine-repair.submit')).toBe(false);
  });

  it.each(['pending', 'host_key_changed', 'authentication_failed'] as const)('never offers a press while it can’t work (%s), but a way to finish or turn it off', async state => {
    const view = await mount({ body: { state } });
    await view.settle(() => expect(view.has(`${ROW}.setUp`)).toBe(true));
    expect(view.has(`${ROW}.turnOff`)).toBe(true);
    expect(view.has(`${ROW}.restart`)).toBe(false);
    expect(view.text(ROW)).not.toContain(t('common.on'));
  });

  it('says before setting a working one up again that the current access ends', async () => {
    const view = await mount({ body: { state: 'ready' } });
    await view.settle(() => expect(view.has(`${ROW}.more`)).toBe(true));
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const menu = view.screen.root.findAll(node => node.type === DropdownMenu && node.props.items.some((item: { id: string }) => item.id === 'setUpAgain'))[0]!;
    await act(async () => menu.props.onSelect('setUpAgain'));
    await view.settle(() => expect(view.screen.getTextContent()).toContain(t(`${row}.replacesAccess`)));
  });

  it('restarts Happier, says the service still fails, and reboots only after the confirmation', async () => {
    const dueAt = Date.now() + 10 * 60_000;
    const view = await mount({ body: { state: 'ready' } }, { online: false });
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    homes.answer(view.serverId, '/v1/machines/repair/restart', { select: () => {
      view.answerRepair({ body: { state: 'ready', awaiting: 'service', serviceFailureConfirmed: true, dueAt } });
      return { body: { outcome: 'service_failed' } };
    } });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.serviceDown`)));
    // What happened stands where the row otherwise says what repair does.
    expect(view.text(ROW)).not.toContain(t(`${row}.line`, { home: HOME }));

    homes.answer(view.serverId, '/v1/machines/repair/reboot', { select: () => {
      view.answerRepair({ body: { state: 'ready', awaiting: 'reboot', dueAt } });
      return { body: { outcome: 'dispatched' } };
    } });
    modal.confirm!.mockResolvedValueOnce(false);
    await view.screen.pressByTestIdAsync(`${ROW}.reboot`);
    await view.settle(() => expect(modal.confirm).toHaveBeenCalledTimes(1));
    expect(view.sent('/v1/machines/repair/reboot')).toEqual([]);
    modal.confirm!.mockResolvedValueOnce(true);
    await view.screen.pressByTestIdAsync(`${ROW}.reboot`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.rebootSent`)));
    expect(view.sent('/v1/machines/repair/reboot')).toEqual([{ machineId: 'vps' }]);
    const { formatHappierAsOfTime } = await import('@happier-dev/plugin-ui/presentation');
    const { getPreferredLanguage } = await import('@/text');
    expect(view.text(`${ROW}.result`)).toContain(t(`${row}.waitingUntil`, { machine: 'hetzner-vps',
      time: formatHappierAsOfTime(dueAt, Date.now(), getPreferredLanguage()) }));
  });

  it('refreshes an online row after an authenticated return and reads the cleared state when reopened', async () => {
    const view = await mount({ body: { state: 'ready' } });
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    const dueAt = Date.now() + 60_000;
    homes.answer(view.serverId, '/v1/machines/repair/restart', { select: () => {
      view.answerRepair({ body: { state: 'ready', awaiting: 'service', serviceFailureConfirmed: true, dueAt } });
      return { body: { outcome: 'service_failed' } };
    } });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.serviceDown`)));
    const returned = { body: { state: 'ready' } };
    view.answerRepair(returned);
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    await act(async () => publishHomeAccountChange(view.serverId, ['vps'], { changeKinds: ['machine'], feedPageConsumed: true }));
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.backOnline`, { machine: 'hetzner-vps' })));
    const reads = view.sent('/v1/machines/repair/get').length;
    await view.reopen();
    await view.settle(() => {
      expect(view.sent('/v1/machines/repair/get').length).toBeGreaterThan(reads);
      expect(view.has(`${ROW}.restart`)).toBe(true);
    });
    expect(view.has(`${ROW}.result`)).toBe(false);
  });

  it('shows a missed repair after a Home update and on reopening an online server', async () => {
    const dueAt = Date.now() + 60_000;
    const view = await mount({ body: { state: 'ready', awaiting: 'reboot', dueAt } });
    await view.settle(() => expect(view.has(`${ROW}.result`)).toBe(true));
    const missed = { body: { state: 'ready', dueAt } };
    view.answerRepair(missed);
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    await act(async () => publishHomeAccountChange(view.serverId, ['vps'], { changeKinds: ['machine'], feedPageConsumed: true }));
    const { formatHappierAsOfTime } = await import('@happier-dev/plugin-ui/presentation');
    const { getPreferredLanguage } = await import('@/text');
    const result = t(`${row}.notBack`, { machine: 'hetzner-vps',
      time: formatHappierAsOfTime(dueAt, Date.now(), getPreferredLanguage()) });
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(result));
    const reopened = await mount(missed);
    await reopened.settle(() => expect(reopened.text(`${ROW}.result`)).toContain(result));
  });

  it('says that nothing was sent when the server can’t be reached, and what the Home refused', async () => {
    const view = await mount({ body: { state: 'ready' } }, { online: false });
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    homes.answer(view.serverId, '/v1/machines/repair/restart', { body: { outcome: 'ssh_unavailable' } });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.notReached`, { home: HOME })));
    homes.answer(view.serverId, '/v1/machines/repair/restart', { status: 409, body: { ok: false, error: 'repair_in_progress' } });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.refusals.inProgress`, { machine: 'hetzner-vps' })));
  });

  it('gives connection checks when SSH cannot reach the server and keeps repair available', async () => {
    const view = await mount({ body: { state: 'ready' } });
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    homes.answer(view.serverId, '/v1/machines/repair/restart', { body: { outcome: 'ssh_unavailable' } });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.addressHint`, { home: HOME })));
    expect(view.text(`${ROW}.result`)).toContain(t(`${row}.notReached`, { home: HOME }));
    expect(view.has(`${ROW}.restart`)).toBe(true);
  });

  it.each(['press read first', 'Machine read first'] as const)('keeps the press outcome for its receipt when the %s resolves', async order => {
    const view = await mount({ body: { state: 'ready' } }, { online: false });
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    const get = '/v1/machines/repair/get';
    const initialReads = view.sent(get).length;
    const pressRead = createDeferred<Reply>();
    const machineRead = createDeferred<Reply>();
    homes.answer(view.serverId, '/v1/machines/repair/restart', { body: { outcome: 'uncertain', cleanupWarning: true } });
    homes.answer(view.serverId, get, { select: () => pressRead.promise });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.sent(get)).toHaveLength(initialReads + 1));
    homes.answer(view.serverId, get, { select: () => machineRead.promise });
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const changed = () => act(async () => publishHomeAccountChange(view.serverId, ['vps'], {
      changeKinds: ['machine'], feedPageConsumed: true,
    }));
    await changed();
    await view.settle(() => expect(view.sent(get)).toHaveLength(initialReads + 2));

    const dueAt = Date.now() + 60_000;
    const receipt = { body: { state: 'ready', awaiting: 'service', dueAt } };
    const [first, second] = order === 'press read first' ? [pressRead, machineRead] : [machineRead, pressRead];
    await act(async () => { first.resolve(receipt); });
    await act(async () => { second.resolve(receipt); });
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.unclear`)));
    expect(view.text(`${ROW}.result`)).toContain(t(`${row}.cleanupLeft`, { home: HOME }));

    homes.answer(view.serverId, get, { body: {
      state: 'ready', awaiting: 'service', serviceFailureConfirmed: true, dueAt: dueAt + 60_000,
    } });
    await changed();
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.serviceDown`)));
    expect(view.text(`${ROW}.result`)).not.toContain(t(`${row}.unclear`));
    expect(view.text(`${ROW}.result`)).not.toContain(t(`${row}.cleanupLeft`, { home: HOME }));
  });

  it('shows a newer Home repair after the last press could not reach SSH', async () => {
    const view = await mount({ body: { state: 'ready' } }, { online: false });
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    homes.answer(view.serverId, '/v1/machines/repair/restart', { body: { outcome: 'ssh_unavailable' } });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.notReached`, { home: HOME })));

    const dueAt = Date.now() + 60_000;
    view.answerRepair({ body: { state: 'ready', awaiting: 'service', serviceFailureConfirmed: true, dueAt } });
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    await act(async () => publishHomeAccountChange(view.serverId, ['vps'], { changeKinds: ['machine'], feedPageConsumed: true }));
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.serviceDown`)));
    expect(view.text(`${ROW}.result`)).not.toContain(t(`${row}.notReached`, { home: HOME }));
    view.answerRepair({ body: { state: 'ready' } });
    await act(async () => publishHomeAccountChange(view.serverId, ['vps'], { changeKinds: ['machine'], feedPageConsumed: true }));
    await view.settle(() => expect(view.has(`${ROW}.result`)).toBe(false));
  });

  it('keeps a lost reply uncertain while waiting and shows when the online machine has returned', async () => {
    const view = await mount({ body: { state: 'ready' } });
    await view.settle(() => expect(view.has(`${ROW}.restart`)).toBe(true));
    const dueAt = Date.now() + 60_000;
    homes.answer(view.serverId, '/v1/machines/repair/restart', { select: () => {
      view.answerRepair({ body: { state: 'ready', awaiting: 'service', dueAt } });
      return { body: { outcome: 'uncertain' } };
    } });
    await view.screen.pressByTestIdAsync(`${ROW}.restart`);
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.unclear`)));
    const { formatHappierAsOfTime } = await import('@happier-dev/plugin-ui/presentation');
    const { getPreferredLanguage } = await import('@/text');
    expect(view.text(`${ROW}.result`)).toContain(t(`${row}.waitingUntil`, { machine: 'hetzner-vps',
      time: formatHappierAsOfTime(dueAt, Date.now(), getPreferredLanguage()) }));
    view.answerRepair({ body: { state: 'ready' } });
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    await act(async () => publishHomeAccountChange(view.serverId, ['vps'], { changeKinds: ['machine'], feedPageConsumed: true }));
    await view.settle(() => expect(view.text(`${ROW}.result`)).toContain(t(`${row}.backOnline`, { machine: 'hetzner-vps' })));
    expect(view.text(`${ROW}.result`)).toContain(t(`${row}.unclear`));
  });

  it('leads from a setup that needs administrator access to the place where it is set', async () => {
    const view = await mount({ body: { state: 'off' } });
    view.answerSetup({ state: 'failed', error: { errorCode: 'mode_none', error: 'mode_none' } });
    await view.settle(() => expect(view.text(ROW)).toContain(t(`${row}.setUp`)));
    await view.screen.pressByTestIdAsync(ROW);
    await view.settle(() => expect(view.has('machine-repair.address')).toBe(true));
    const address = view.screen.root.findAll(node => node.props.testID === 'machine-repair.address' && typeof node.props.onChangeText === 'function')[0]!;
    await act(async () => address.props.onChangeText('203.0.113.7'));
    expect(view.has('machine-repair.adminAccess')).toBe(false);
    await view.screen.pressByTestIdAsync('machine-repair.submit');
    await view.settle(() => expect(view.text('machine-repair.refusal'))
      .toContain(t('projects.deployments.review.domainSetup.administratorOff', { machine: 'hetzner-vps' })));
    const show = vi.spyOn(Modal, 'show');
    await view.screen.pressByTestIdAsync('machine-repair.adminAccess');
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ serverId: view.serverId, machineId: 'vps' }) }));
  });

  it('keeps the typed address and says why the server refused the setup', async () => {
    const view = await mount({ body: { state: 'off' } });
    view.answerSetup({ state: 'failed', error: { errorCode: 'repair_access_conflict', error: 'repair_access_conflict' } });
    await view.settle(() => expect(view.text(ROW)).toContain(t(`${row}.setUp`)));
    await view.screen.pressByTestIdAsync(ROW);
    await view.settle(() => expect(view.has('machine-repair.address')).toBe(true));
    const field = (testID: string) => view.screen.root.findAll(node => node.props.testID === testID && typeof node.props.onChangeText === 'function')[0]!;
    await act(async () => field('machine-repair.address').props.onChangeText('203.0.113.7'));
    await act(async () => field('machine-repair.port').props.onChangeText('2222'));
    await view.screen.pressByTestIdAsync('machine-repair.submit');
    await view.settle(() => expect(view.text('machine-repair.refusal')).toContain(t(`${row}.refusals.conflict`, { machine: 'hetzner-vps' })));
    expect(view.applied).toEqual([{ kind: 'install', address: '203.0.113.7', port: 2222 }]);
    expect(field('machine-repair.address').props.value).toBe('203.0.113.7');
  });

  it('turns it off while the server is offline: the key is gone at once, and the command for the server is shown', async () => {
    const view = await mount({ body: { state: 'pending' } }, { online: false });
    await view.settle(() => expect(view.has(`${ROW}.turnOff`)).toBe(true));
    homes.answer(view.serverId, '/v1/machines/repair/disable', { select: () => {
      view.answerRepair({ body: { state: 'off' } });
      return { body: { state: 'off', remove: { kind: 'remove' } } };
    } });
    await view.screen.pressByTestIdAsync(`${ROW}.turnOff`);
    await view.settle(() => expect(view.has('machine-repair.submit')).toBe(true));
    await view.screen.pressByTestIdAsync('machine-repair.submit');
    await view.settle(() => expect(view.screen.getTextContent()).toContain('sudo "$(command -v happier)" machine repair-access remove'));
    expect(view.sent('/v1/machines/repair/disable')).toEqual([{ machineId: 'vps' }]);
    expect(view.applied).toEqual([]);
    expect(view.text(ROW)).toContain(t('common.off'));
  });

  it('turns it off while the server is online: the key first, then the access on the server', async () => {
    const view = await mount({ body: { state: 'authentication_failed' } });
    view.answerSetup({ state: 'succeeded', result: { operationId: 'repair-run' } });
    await view.settle(() => expect(view.has(`${ROW}.turnOff`)).toBe(true));
    homes.answer(view.serverId, '/v1/machines/repair/disable', { select: () => {
      expect(view.applied).toEqual([]);
      view.answerRepair({ body: { state: 'off' } });
      return { body: { state: 'off', remove: { kind: 'remove' } } };
    } });
    await view.screen.pressByTestIdAsync(`${ROW}.turnOff`);
    await view.settle(() => expect(view.has('machine-repair.submit')).toBe(true));
    await view.screen.pressByTestIdAsync('machine-repair.submit');
    await view.settle(() => expect(view.applied).toEqual([{ kind: 'remove' }]));
    await view.settle(() => expect(view.has('machine-repair.submit')).toBe(false));
  });

  it('says that a Home with a separate key service has no repair, with nothing to press', async () => {
    const view = await mount({ status: 409, body: { ok: false, error: 'broker_unavailable' } });
    await view.settle(() => expect(view.text(ROW)).toContain(t(`${row}.refusals.privateBroker`, { home: HOME })));
    expect(view.screen.root.findAll(node => node.props.testID === ROW && typeof node.props.onPress === 'function')).toHaveLength(0);
  });

  it.each([{ platform: 'darwin' }, { platform: 'win32' }, { role: 'use' as const }])('shows nothing where it can’t work (%o)', async options => {
    const view = await mount({ body: { state: 'off' } }, options);
    await view.settle(() => expect(view.has('machine-detail.response.investigate')).toBe(true));
    expect(view.has(ROW)).toBe(false);
    expect(view.sent('/v1/machines/repair/get')).toEqual([]);
  });
});
