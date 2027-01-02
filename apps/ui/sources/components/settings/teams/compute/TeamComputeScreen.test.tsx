import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { HomeComputeConnectionInventoryV1, TeamComputeMachinesListResultV1, TeamComputeReadV1 } from '@happier-dev/protocol/home/governance';
import {
  BrokerHomeComputeSaveV1Schema, TEAM_COMPUTE_START_PERMISSIONS_PATH_V1, TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1,
  TeamComputeStartPermissionsInputV1Schema, type HomeComputeSizeV1,
} from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { BrokerJobV1Schema, SignedBrokerWithdrawalV1Schema, computeBrokerEntryDigestV1, HOME_BROKER_JOBS_PATH_V1, verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { createBrokerPermissionSigningInputV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { accountDisplayProfileFixture, collectRenderedTestIds, renderScreen, standardCleanup, teamCapabilitiesFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { createBrokerRentalEntryFixture } from '@/dev/testkit/fixtures/brokerRentalOfferFixture';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createModalModuleMock } from '@/dev/testkit/mocks/modal';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const modal = createModalModuleMock({ confirmResult: true });
installSettingsViewCommonModuleMocks({
  storage: 'real',
  modal: () => modal.module,
  router: async () => ({
    useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
    useNavigation: () => ({ setOptions: vi.fn() }),
    useLocalSearchParams: () => ({}),
  }),
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { t } = await import('@/text');
const { TeamComputeProviderScreen, TeamComputeScreen } = await import('./TeamComputeScreen');

type Machine = TeamComputeMachinesListResultV1['items'][number];
type Provider = TeamComputeReadV1['providers'][number];

const PATH = '/v1/teams/compute';
const e2b = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, name: 'E2B', service: { pluginId: 'happier.machine.e2b', localId: 'e2b-account' } };
const boat = { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, name: 'Boat', service: { pluginId: 'happier.machine.boat', localId: 'boat-account' } };
const provider = (id: string, choice: typeof e2b): Provider => ({
  entry: { id, provider: choice.provider, state: 'active' }, name: choice.name, service: choice.service,
  hasKey: true, running: 0, stopped: 0, standardHoursThisMonth: 0,
});
const machine = (managedId: string, name: string, more: Partial<Machine>): Machine => ({
  managedId, accountId: `account-${managedId}`, profile: accountDisplayProfileFixture(name), providerId: 'first', size: 'small',
  since: Date.now() - 60_000, status: 'running', canStop: true, standardHoursThisMonth: 12, ...more,
} as Machine);

/** One change of the Team's limits: the hours of every member, those of one, or what the Team may spend. */
function savedMemberLimit(read: TeamComputeReadV1, change: any): Partial<TeamComputeReadV1> {
  const { memberOverride, payerSpendLimits, standardHoursPerMemberPerMonth = read.memberLimit.standardHoursPerMemberPerMonth } = change;
  const { [memberOverride?.accountId as string]: _previous, ...others } = read.memberOverrides ?? {};
  const spend = { ...read.payerSpendLimits, ...payerSpendLimits };
  return {
    memberLimit: { revision: read.memberLimit.revision + 1, standardHoursPerMemberPerMonth },
    ...(memberOverride ? { memberOverrides: memberOverride.standardHoursPerMonth === undefined ? others
      : { ...others, [memberOverride.accountId]: memberOverride.standardHoursPerMonth } } : {}),
    ...(payerSpendLimits ? { payerSpendLimits: Object.fromEntries(Object.entries(spend).filter(([, usd]) => usd !== null)) } : {}),
  };
}

/** A Team that keeps what is written to it, and refuses a change made against an older state. */
async function openTeam(options: Readonly<{ manages?: boolean; read?: Partial<TeamComputeReadV1>; machines?: readonly Machine[]; beforeMachineChange?: () => Promise<void>;
  inventory?: readonly HomeComputeConnectionInventoryV1[]; identity?: string; isOlder?: boolean;
  encryptedCredentials?: { token: string; secret: string } }> = {}) {
  const serverId = await harness.addHome({ name: 'Acme', serverUrl: 'https://acme.example', accountId: 'account-nora', teamsEnabled: true,
    ...(options.identity ? { serverIdentityId: options.identity } : {}),
    ...(options.encryptedCredentials ? { credentials: options.encryptedCredentials, currentAccount: true, accountEncryptionMode: 'e2ee' } : {}) });
  if (options.encryptedCredentials) harness.answer(serverId, '/v1/account/encryption/currentness', {
    body: createAccountEncryptionCurrentnessFixtureForCredentials(options.encryptedCredentials),
  });
  await harness.selectHomes([serverId]);
  harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({
    capabilities: teamCapabilitiesFixture({ viewRoster: true, manageMembers: options.manages ?? true }) }) });
  let read: TeamComputeReadV1 = { revision: 3, isDeploymentLocked: false, providers: [], choices: [boat, e2b], memberLimit: { revision: 5, standardHoursPerMemberPerMonth: null }, ...options.read };
  const refusals = new Map<string, string>();
  const onWrite = (path: string, next: (input: any) => Partial<TeamComputeReadV1>) => harness.answer(serverId, `${PATH}/${path}`, { select: (input) => {
    const refusal = refusals.get(path);
    if (refusal) return { status: 409, body: { error: refusal } };
    const { expectedRevision, memberLimit } = input as { expectedRevision: number; memberLimit?: { expectedRevision: number } };
    if (expectedRevision !== read.revision || (memberLimit && memberLimit.expectedRevision !== read.memberLimit.revision)) {
      return { status: 409, body: { error: 'home_settings_revision_conflict' } };
    }
    read = { ...read, ...next(input) };
    return { body: answered(input) };
  } });
  // Sizes are only for an App that asks for them, and an older Home refuses the question.
  const answered = (input: unknown) => (input as { includeProviderPolicy?: true }).includeProviderPolicy ? read : { ...read,
    choices: read.choices.map(({ sizes: _sizes, ...choice }) => choice),
    providers: read.providers.map((row) => { const { allowedSizes: _allowed, ...entry } = row.entry; return { ...row, entry }; }) };
  harness.answer(serverId, `${PATH}/get`, { select: (input) => options.isOlder && (input as { includeProviderPolicy?: true }).includeProviderPolicy
    ? { status: 400, body: { error: 'invalid_team_input' } } : { body: answered(input) } });
  onWrite('providers/set', ({ providers, memberLimit }) => ({
    ...(providers ? { revision: read.revision + 1, providers: providers.map((entry: Provider['entry']) => {
      // The Home keeps the signed entry itself; a write never carries it.
      const stored = read.providers.find((row) => row.entry.id === entry.id)!;
      return { ...stored, entry: { ...entry, ...(stored.entry.broker ? { broker: stored.entry.broker } : {}) } };
    }) } : {}),
    ...(memberLimit ? savedMemberLimit(read, memberLimit) : {}),
  }));
  onWrite('providers/connect', ({ provider: chosen }) => ({ revision: read.revision + 1, providers: [...read.providers, provider('added', chosen.localId === 'boat' ? boat : e2b)] }));
  // What the person signed with the key is what the provider has from then on.
  onWrite('providers/key/replace', ({ providerId, brokerJob }) => ({ revision: read.revision + 1, providers: read.providers.map((row) => row.entry.id !== providerId ? row
    : { ...row, entry: { ...brokerJob.input.enrollment.entry.settings.rental.provider, broker: row.entry.broker } }) }));
  onWrite('providers/remove', ({ providerId }) => ({ revision: read.revision + 1, providers: read.providers.filter(({ entry }) => entry.id !== providerId),
    invalidProviders: read.invalidProviders?.filter(({ id }) => id !== providerId) }));
  let machines = [...options.machines ?? []];
  harness.answer(serverId, `${PATH}/machines/list`, { select: (input) => {
    const { includeInventory, includeRecovery } = input as { includeInventory?: true; includeRecovery?: true };
    // A Home from before these options refuses the whole request.
    if (options.isOlder && (includeInventory || includeRecovery)) return { status: 400, body: { error: 'invalid_team_input' } };
    return { body: { items: machines, ...(includeInventory && options.inventory ? { inventory: options.inventory } : {}), nextCursor: null } };
  } });
  harness.answer(serverId, `${PATH}/machines/stop`, { select: async (input) => {
    await options.beforeMachineChange?.();
    machines = machines.map((row) => row.managedId === (input as { managedId: string }).managedId ? { ...row, status: 'stopped', canStop: false } as Machine : row);
    return { body: { ok: true } };
  } });
  harness.answer(serverId, `${PATH}/machines/delete`, { select: async (input) => {
    await options.beforeMachineChange?.();
    if (refusals.has('machines/delete')) return { status: 409, body: { error: refusals.get('machines/delete') } };
    machines = machines.filter((row) => row.managedId !== (input as { managedId: string }).managedId);
    return { body: { ok: true } };
  } });
  return {
    serverId,
    refuse: (path: string, error: string) => refusals.set(path, error),
    allow: (path: string) => refusals.delete(path),
    /** Somebody else's change, behind this page's back. */
    meanwhile: (next: Partial<TeamComputeReadV1>) => { read = { ...read, ...next }; },
    open: () => renderScreen(<TeamComputeScreen serverId={serverId} teamId="team-1" />),
  };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const ids = (screen: Screen) => collectRenderedTestIds(screen.tree.toJSON());
const sent = (path: string) => harness.requestsFor(`${PATH}/${path}`).map((request) => request.input as any);
const appears = (screen: Screen, testID: string) => waitForHomeGovernance(() => expect(ids(screen)).toContain(testID));
const HOURS = 'team-compute-member-hours.input';
const field = (screen: Screen, testID: string) => screen.tree.findAll((node) => node.props?.testID === testID && typeof node.props?.onChangeText === 'function')[0]!;
const type = (screen: Screen, testID: string, text: string) => act(async () => { field(screen, testID).props.onChangeText(text); });
async function fill(screen: Screen, testID: string, text: string) {
  await type(screen, testID, text);
  await act(async () => { field(screen, testID).props.onBlur(); });
}
/** The sheet the page opened, in a host that tells who opened it about every way to close it. */
async function openedSheet() {
  const { component: Sheet, props, onRequestClose } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object; onRequestClose?: () => void };
  const onClose = vi.fn(() => onRequestClose?.());
  const setChrome = vi.fn();
  const screen = await renderScreen(<Sheet {...props} onClose={onClose} setChrome={setChrome} />);
  const pressFooter = async (testID: string) => {
    const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
    await act(async () => { footer.findByTestId(testID)?.props.onPress(); });
    await footer.unmount();
  };
  return { screen, onClose, pressFooter };
}
/** Presses an entry of a computer's menu. */
async function choose(screen: Screen, managedId: string, action: string) {
  const { actions } = screen.tree.findAll((node) => node.props?.overflowTriggerTestID === `team-compute-actions:${managedId}` && node.props?.actions)[0]!.props;
  await act(async () => { actions.find((entry: { id: string }) => entry.id === action).onPress(); });
}

beforeEach(async () => {
  resetTeamsSnapshotsForTests();
  resetTeamsDirectoryEngineForTests();
  resetTeamActionClientForTests();
  await harness.reset();
  await harness.selectHomes([]);
  vi.clearAllMocks();
});
afterEach(standardCleanup);

describe('Team › Cloud computers', () => {
  it('reads nothing for somebody who does not manage the Team’s credentials', async () => {
    const team = await openTeam({ manages: false });
    const page = await team.open();
    await appears(page, 'team-compute-forbidden');
    expect(page.getTextContent()).toContain(t('teams.compute.managersOnly'));
    const detail = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId="first" />);
    await appears(detail, 'team-compute-forbidden');
    expect(sent('get')).toEqual([]);
  });

  it('connects the first provider for the Team', async () => {
    const team = await openTeam();
    const page = await team.open();
    await appears(page, 'team-compute-empty');
    // The page itself offers the first one; its head doesn't ask twice.
    expect(ids(page)).not.toContain('team-compute-add');
    await page.pressByTestIdAsync('team-compute-empty-add');
    const { component: Sheet, props } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object };
    const onClose = vi.fn();
    const setChrome = vi.fn();
    const sheet = await renderScreen(<Sheet {...props} onClose={onClose} setChrome={setChrome} />);
    await sheet.pressByTestIdAsync('team-compute-choice:happier.machine.e2b/e2b');
    await act(async () => { field(sheet, 'team-compute-key-input').props.onChangeText('e2b_key'); });
    const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
    await act(async () => { footer.findByTestId('team-compute-key-save')?.props.onPress(); });
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());
    expect(sent('providers/connect')).toEqual([{ teamId: 'team-1', expectedRevision: 3, provider: e2b.provider, key: 'e2b_key' }]);
    await appears(page, 'team-compute-provider:added');
    await appears(page, 'team-compute-add');
  });

  it('keeps the typed key on the device when the Team requires a Broker and has no pin', async () => {
    const team = await openTeam({ read: { brokerRequired: true } });
    const page = await team.open();
    await appears(page, 'team-compute-empty');
    await page.pressByTestIdAsync('team-compute-empty-add');
    const { component: Sheet, props } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object };
    const onClose = vi.fn();
    const setChrome = vi.fn();
    const sheet = await renderScreen(<Sheet {...props} onClose={onClose} setChrome={setChrome} />);
    await sheet.pressByTestIdAsync('team-compute-choice:happier.machine.e2b/e2b');
    await act(async () => { field(sheet, 'team-compute-key-input').props.onChangeText('only-the-device-sees-this-key'); });
    const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
    await act(async () => { await footer.findByTestId('team-compute-key-save')?.props.onPress(); });
    expect(sent('providers/connect')).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([['account-nora', true], ['account-lee', false]])('says who can replace a key the Broker keeps, and offers it to them alone (connected by %s)', async (signedBy, isOwn) => {
    const entry = createBrokerRentalEntryFixture({ id: 'first', signedBy, terms: { machinesAtOnce: 3, standardHourUsd: 0.12, allowedSizes: ['small'] } });
    const team = await openTeam({ read: { brokerRequired: true, providers: [{ ...provider('first', boat), entry }], choices: [{ ...boat, sizes: ['small', 'standard'] }] } });
    const page = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId="first" />);
    await appears(page, 'team-compute-key');
    expect(page.getTextContent().includes(t('homeGovernance.compute.brokerKeyOwner'))).toBe(!isOwn);
    expect(page.findByTestId('team-compute-key-replace') !== null).toBe(isOwn);
    // What only its signer can change is a value to everybody else, never a field that refuses.
    expect(page.findAllByTestId('team-compute-at-once.input').length > 0).toBe(isOwn);
    if (isOwn) return;
    for (const [row, value] of [['at-once', '3'], ['hour-price', '$0.12'], ['spend-limit', t('homeGovernance.compute.noLimit')], ['sizes', 'machineSummary.sizeCpu(count=2)']] as const) {
      expect(page.getTextContent(page.findByTestId(`team-compute-${row}`)!)).toContain(value);
    }
    expect(page.findAllByTestId('team-compute-sizes').every(node => !node.props.onPress)).toBe(true);
  });

  describe('a limit that needs the key of a provider the Broker keeps', () => {
    const homeId = 'srv_team_compute_limits';
    const accountId = 'account-nora';
    const brokerId = 'team-compute-broker';
    const AT_ONCE = 'team-compute-at-once.input';
    const KEY = 'team-compute-key-input';
    const leave = (page: Screen) => act(async () => { field(page, AT_ONCE).props.onBlur(); });
    const enter = (page: Screen) => act(async () => { field(page, AT_ONCE).props.onSubmitEditing(); });

    async function openProvider() {
      const row = provider('9b6b16cc-3eaa-4ac7-a3fd-877a2c865498', boat);
      const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url') };
      const wrappingKey = { keyId: 'test-key', publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(13))).publicKey, 'base64url') };
      const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
      const saved = await prepareInstalledBrokerEntry({ homeId, accountId, encryptionMode: 'e2ee', isCurrent: () => true, credentials }, {
        brokerId, wrappingKey, secret: 'boat-key', entry: { entryId: row.entry.id, entryVersion: 1, authenticationModeId: 'token', destination: null,
          ref: { service: boat.service, accountId: row.entry.id }, settings: { rentalTeamId: 'team-1', rental: { authority: 'team', provider: row.entry } } } });
      if (!saved) throw new Error('Expected the App to enroll the entry');
      const config = await import('@/sync/runtime/appConfig');
      const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
        v: 1, homeId, homeOrigin: 'https://acme.example', brokerId, wrappingKey, proofLifetimeMs: 55_000,
        callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
      } });
      onTestFinished(() => { pin.mockRestore(); });
      const providers = [{ ...row, entry: { ...row.entry, broker: { signedEntry: saved.signedEntry, entryDigest: saved.entryDigest } } }];
      const team = await openTeam({ identity: homeId, encryptedCredentials: credentials, read: { brokerRequired: true, providers } });
      harness.answer(team.serverId, `POST ${TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1}`, { body: { recipients: [] } });
      const page = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId={row.entry.id} />);
      await appears(page, 'team-compute-at-once');
      return { team, page, providers };
    }

    it('asks for the key once, and asks again after it was closed without saving', async () => {
      const { page } = await openProvider();
      await act(async () => { field(page, AT_ONCE).props.onChangeText('5'); });
      await enter(page);
      await leave(page);
      expect(modal.spies.show).toHaveBeenCalledTimes(1);
      await (await openedSheet()).pressFooter('team-compute-key-cancel');
      expect(field(page, AT_ONCE).props.value).toBe('5');
      expect(ids(page)).not.toContain(`${AT_ONCE}.error`);
      await fill(page, AT_ONCE, '5');
      expect(modal.spies.show).toHaveBeenCalledTimes(2);
      expect(sent('providers/key/replace')).toEqual([]);
    });

    it('keeps the number unsaved while the key is refused, and saves it with the next one', async () => {
      const { team, page } = await openProvider();
      team.refuse('providers/key/replace', 'home_compute_key_refused');
      await fill(page, AT_ONCE, '5');
      const refused = await openedSheet();
      await type(refused.screen, KEY, 'wrong-key');
      await refused.pressFooter('team-compute-key-save');
      await waitForHomeGovernance(() => expect(refused.screen.getTextContent()).toContain('homeGovernance.compute.refusedKey'));
      await refused.pressFooter('team-compute-key-cancel');
      expect(field(page, AT_ONCE).props.value).toBe('5');
      expect(ids(page)).not.toContain(`${AT_ONCE}.error`);

      team.allow('providers/key/replace');
      await enter(page);
      const sheet = await openedSheet();
      await type(sheet.screen, KEY, 'boat-key-2');
      await sheet.pressFooter('team-compute-key-save');
      await waitForHomeGovernance(() => expect(sheet.onClose).toHaveBeenCalled());
      expect(field(page, AT_ONCE).props.value).toBe('5');
      expect(ids(page)).not.toContain(`${AT_ONCE}.error`);
      await fill(page, AT_ONCE, '');
      expect(modal.spies.show).toHaveBeenCalledTimes(3);
    });

    it('shows the other number too when somebody else saved one while the sheet was open', async () => {
      const { team, page, providers } = await openProvider();
      await fill(page, AT_ONCE, '5');
      const sheet = await openedSheet();
      team.meanwhile({ revision: 4, providers: providers.map((row) => ({ ...row, entry: { ...row.entry, machinesAtOnce: 9 } })) });
      await type(sheet.screen, KEY, 'boat-key-2');
      await sheet.pressFooter('team-compute-key-save');
      await appears(page, `${AT_ONCE}.error`);
      await sheet.pressFooter('team-compute-key-cancel');
      expect(page.getTextContent(page.findByTestId(`${AT_ONCE}.error`)!)).toContain('homeGovernance.compute.changedMeanwhile(value=9)');
      expect(field(page, AT_ONCE).props.value).toBe('5');
    });
  });

  it('offers Start when resuming a provider and replaces changed keys only on Active again', async () => {
    const homeId = 'srv_team_compute_sharing';
    const accountId = 'account-nora';
    const brokerId = 'team-compute-broker';
    const row = provider('9b6b16cc-3eaa-4ac7-a3fd-877a2c865498', boat);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
      secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url') };
    const wrappingKey = { keyId: 'test-key',
      publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(13))).publicKey, 'base64url') };
    const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
    const original = await prepareInstalledBrokerEntry({
      homeId, accountId, encryptionMode: 'e2ee', isCurrent: () => true, credentials,
    }, { brokerId, wrappingKey, secret: 'old-provider-key',
      entry: { entryId: row.entry.id, entryVersion: 1, authenticationModeId: 'token', destination: null,
        ref: { service: boat.service, accountId: row.entry.id },
        settings: { rentalTeamId: 'team-1', rental: { authority: 'team', provider: row.entry } } } });
    if (!original) throw new Error('Expected the original Broker entry');
    const [oldKey, changedKey, unchangedKey] = await Promise.all([21, 22, 23].map(async seed =>
      encodeBase64(await deriveAccountMlDsa65PublicKey(new Uint8Array(32).fill(seed)), 'base64url')));
    const previousPermission = { permissionId: '8ee3cf43-88e0-4953-8db9-4adcb2f9acc4',
      permissionDigest: encodeBase64(new Uint8Array(32).fill(9), 'base64url') };
    const currentPermission = { permissionId: '4ac8ff0b-9284-437c-ab90-147a67bf24ff',
      permissionDigest: encodeBase64(new Uint8Array(32).fill(8), 'base64url') };

    const { Platform } = await import('react-native');
    const { installLocalStorageMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
    const previousPlatform = Platform.OS;
    const browserStorage = installLocalStorageMock();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    const config = await import('@/sync/runtime/appConfig');
    const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
      v: 1, homeId, homeOrigin: 'https://acme.example', brokerId, wrappingKey, proofLifetimeMs: 55_000,
      callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
    } });
    try {
      const read = { revision: 3, isDeploymentLocked: false, brokerRequired: true as const, choices: [boat, e2b],
        memberLimit: { revision: 5, standardHoursPerMemberPerMonth: null },
        providers: [{ ...row, entry: { ...row.entry, broker: { signedEntry: original.signedEntry, entryDigest: original.entryDigest } } }],
      };
      const team = await openTeam({ identity: homeId, encryptedCredentials: credentials, read });
      harness.answer(team.serverId, `POST ${TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1}`, { body: { recipients: [
        { accountId: 'member-changed', signingPublicKey: changedKey, previousSigningPublicKey: oldKey, previousPermission },
        { accountId: 'member-unchanged', signingPublicKey: unchangedKey, previousSigningPublicKey: unchangedKey, current: currentPermission },
      ] } });
      harness.answer(team.serverId, `POST ${TEAM_COMPUTE_START_PERMISSIONS_PATH_V1}`, { body: { ok: true } });
      const { prepareComputeProviderReplace } = await import('@/sync/ops/home/homeComputeBroker');
      const prepared = await prepareComputeProviderReplace({ scope: { serverId: team.serverId, accountId }, read, teamId: 'team-1' },
        { providerId: row.entry.id, key: 'new-provider-key' });
      expect(prepared).toHaveProperty('brokerJob');
      const replacement = BrokerHomeComputeSaveV1Schema.parse(
        BrokerJobV1Schema.parse((prepared as { brokerJob: unknown }).brokerJob).input);
      expect(replacement.teamStartPermissions?.map(({ permission }) => permission.subject.accountId)).toEqual(['member-unchanged']);
      const { enrollment: { entry, signature } } = replacement;
      // The Home's row can't widen or move what this person signed.
      const renew = async (claimed: Partial<typeof read.providers[number]>, review?: { revision: number; terms: { machinesAtOnce: number } }) => {
        const result = await prepareComputeProviderReplace({ scope: { serverId: team.serverId, accountId }, teamId: 'team-1',
          read: { ...read, providers: read.providers.map(item => ({ ...item, ...claimed })) },
        }, { providerId: row.entry.id, key: 'new-provider-key', ...(review ? { review } : {}) });
        return 'brokerJob' in result ? BrokerHomeComputeSaveV1Schema.parse(BrokerJobV1Schema.parse(result.brokerJob).input)
          .enrollment.entry.settings.rental : result;
      };
      const claimedEntry = { ...read.providers[0].entry, machinesAtOnce: 99 };
      expect(await renew({ entry: claimedEntry })).toMatchObject({ provider: row.entry });
      expect(await renew({ entry: claimedEntry })).not.toHaveProperty('provider.machinesAtOnce');
      expect(await renew({ entry: claimedEntry }, { revision: read.revision, terms: { machinesAtOnce: 2 } }))
        .toMatchObject({ provider: { ...row.entry, machinesAtOnce: 2 } });
      expect(await renew({ entry: { ...claimedEntry, provider: e2b.provider } })).toMatchObject({ kind: 'failed' });
      expect(await renew({ service: e2b.service })).toMatchObject({ kind: 'failed' });
      team.meanwhile({ revision: 4, providers: [{ ...row, entry: {
        ...row.entry, broker: { signedEntry: { entry, signature }, entryDigest: computeBrokerEntryDigestV1(entry) },
      } }] });
      const page = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId={row.entry.id} />);
      await appears(page, 'team-compute-state:active');
      await page.pressByTestIdAsync('team-compute-state:active');
      await waitForHomeGovernance(() => expect(harness.requestsFor(TEAM_COMPUTE_START_PERMISSIONS_PATH_V1)).toHaveLength(1));
      const renewed = TeamComputeStartPermissionsInputV1Schema.parse(
        harness.requestsFor(TEAM_COMPUTE_START_PERMISSIONS_PATH_V1)[0].input);
      expect(renewed.entryDigest).toBe(computeBrokerEntryDigestV1(replacement.enrollment.entry));
      expect(renewed.permissions.map(({ permission }) => ({ subject: permission.subject, replaces: permission.replaces }))).toEqual([
        { subject: { kind: 'person', rule: 'entry_hosted_operations', teamId: 'team-1', resourceId: row.entry.id,
          accountId: 'member-changed', signingPublicKey: changedKey }, replaces: previousPermission },
      ]);
      const [grant] = renewed.permissions;
      expect(await verifyBrokerOwnerSignatureV1(replacement.enrollment.entry.ownerSigningPublicKey, grant.signature,
        createBrokerPermissionSigningInputV1(grant.permission))).toBe(true);

      await page.pressByTestIdAsync('team-compute-state:paused');
      await waitForHomeGovernance(() => expect(sent('providers/set').at(-1)).toMatchObject({
        expectedRevision: 4, providers: [{ id: row.entry.id, state: 'paused' }],
      }));
      harness.answer(team.serverId, `POST ${TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1}`, { body: { recipients: [
        { accountId: 'member-changed', signingPublicKey: changedKey, previousSigningPublicKey: oldKey, previousPermission },
        { accountId: 'member-unchanged', signingPublicKey: unchangedKey, previousSigningPublicKey: unchangedKey },
      ] } });
      await page.pressByTestIdAsync('team-compute-state:draining');
      await waitForHomeGovernance(() => expect(sent('providers/set').at(-1)).toMatchObject({
        expectedRevision: 5, providers: [{ id: row.entry.id, state: 'draining' }],
      }));
      expect(harness.requestsFor(TEAM_COMPUTE_START_PERMISSIONS_PATH_V1)).toHaveLength(2);
      const resumed = TeamComputeStartPermissionsInputV1Schema.parse(
        harness.requestsFor(TEAM_COMPUTE_START_PERMISSIONS_PATH_V1)[1].input);
      expect(resumed.permissions.map(({ permission }) => permission.subject.accountId)).toEqual(['member-unchanged']);
    } finally {
      pin.mockRestore();
      Object.defineProperty(Platform, 'OS', { configurable: true, value: previousPlatform });
      browserStorage.restore();
    }
  });

  it.each([false, true])('takes out a Team provider when the signer is available: %s', async (hasSigner) => {
    const homeId = 'srv_team_compute_removal';
    const accountId = hasSigner ? 'account-nora' : 'account-lee';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
      secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url') };
    const brokerId = 'test-compute-broker';
    const row = provider('9b6b16cc-3eaa-4ac7-a3fd-877a2c865498', boat);
    const wrappingKey = { keyId: 'test-key',
      publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(13))).publicKey, 'base64url') };
    const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
    const old = await prepareInstalledBrokerEntry({
      homeId, accountId, encryptionMode: 'e2ee', isCurrent: () => true,
      credentials,
    }, { brokerId, wrappingKey, secret: 'boat-key',
      entry: { entryId: row.entry.id, entryVersion: 1, authenticationModeId: 'token', destination: null,
        ref: { service: boat.service, accountId: row.entry.id },
        settings: { rentalTeamId: 'team-1', rental: { authority: 'team', provider: row.entry } } } });
    if (!old) throw new Error('Expected the old App to enroll a Broker entry');
    const config = await import('@/sync/runtime/appConfig');
    const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
      v: 1, homeId, homeOrigin: 'https://acme.example', brokerId, wrappingKey, proofLifetimeMs: 55_000,
      callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
    } });
    try {
      const team = await openTeam({ identity: homeId, ...(hasSigner ? { encryptedCredentials: credentials } : {}),
        read: { brokerRequired: true, providers: [{
          ...row, entry: { ...row.entry, broker: { signedEntry: old.signedEntry, entryDigest: old.entryDigest } },
        }] } });
      const screen = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId={row.entry.id} />);
      await appears(screen, 'team-compute-remove');
      modal.spies.confirm.mockResolvedValueOnce(false);
      await screen.pressByTestIdAsync('team-compute-remove');
      await waitForHomeGovernance(() => expect(modal.spies.confirm).toHaveBeenCalledWith(
        expect.any(String), t(hasSigner ? 'homeGovernance.compute.takeOutBody' : 'homeGovernance.compute.removeWithoutBrokerWithdrawalBody'),
        { confirmText: t(hasSigner ? 'homeGovernance.compute.takeOut' : 'common.remove'), destructive: true }));
      expect(sent('providers/remove')).toEqual([]);
      modal.spies.confirm.mockResolvedValueOnce(true);
      await screen.pressByTestIdAsync('team-compute-remove');
      await waitForHomeGovernance(() => expect(sent('providers/remove')).toHaveLength(1));
      const [request] = sent('providers/remove');
      const basis = { teamId: 'team-1', expectedRevision: 3, includeProviderPolicy: true, providerId: row.entry.id };
      if (hasSigner) {
        expect(request).toMatchObject(basis);
        expect(request).not.toHaveProperty('removeWithoutBrokerWithdrawal');
        expect(SignedBrokerWithdrawalV1Schema.parse((request as Record<string, unknown>).withdrawal).request)
          .toMatchObject({ accountId, entryDigest: old.entryDigest, homeId, brokerId });
      } else {
        expect(request).toEqual({ ...basis, removeWithoutBrokerWithdrawal: true });
      }
      expect(harness.requestsFor(HOME_BROKER_JOBS_PATH_V1)).toEqual([]);
    } finally {
      pin.mockRestore();
    }
  });

  it('saves a member limit, keeps 0 apart from none, and clears it again', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] } });
    const page = await team.open();
    await appears(page, HOURS);
    expect(field(page, HOURS).props.value).toBe('');
    await fill(page, HOURS, '0');
    await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(1));
    await waitForHomeGovernance(() => expect(field(page, HOURS).props.value).toBe('0'));
    await fill(page, HOURS, '');
    expect(sent('providers/set')).toEqual([
      { teamId: 'team-1', expectedRevision: 3, memberLimit: { expectedRevision: 5, standardHoursPerMemberPerMonth: 0 } },
      { teamId: 'team-1', expectedRevision: 3, memberLimit: { expectedRevision: 6, standardHoursPerMemberPerMonth: null } },
    ]);
  });

  it('gives one member other hours: unlimited, none, and the Team’s own again', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)], memberOverrides: { mia: null },
      memberLimit: { revision: 5, standardHoursPerMemberPerMonth: 20 } } });
    harness.answer(team.serverId, '/v1/teams/members/list', { body: { items: [
      teamMembershipFixture({ id: 'm-mia', accountId: 'mia', account: accountDisplayProfileFixture('Mia') }),
      teamMembershipFixture({ id: 'm-lee', accountId: 'lee', account: accountDisplayProfileFixture('Lee') })], nextCursor: null } });
    const page = await team.open();
    const MIA = 'team-compute-member:mia.input';
    await appears(page, MIA);
    await waitForHomeGovernance(() => expect(page.getTextContent()).toContain('Mia'));
    // No number is no limit for this member, although the Team has one.
    expect(field(page, MIA).props.value).toBe('');
    await fill(page, MIA, '0');
    await waitForHomeGovernance(() => expect(field(page, MIA).props.value).toBe('0'));
    await fill(page, MIA, '');
    await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(2));
    await page.pressByTestIdAsync('team-compute-member-default:mia');
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain(MIA));
    expect(sent('providers/set').map(({ memberLimit }) => memberLimit)).toEqual([
      { expectedRevision: 5, memberOverride: { accountId: 'mia', standardHoursPerMonth: 0 } },
      { expectedRevision: 6, memberOverride: { accountId: 'mia', standardHoursPerMonth: null } },
      { expectedRevision: 7, memberOverride: { accountId: 'mia' } },
    ]);

    await page.pressByTestIdAsync('team-compute-member-add');
    const { component: Picker, props } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object };
    const picker = await renderScreen(<Picker {...props} onClose={vi.fn()} setChrome={vi.fn()} />);
    await appears(picker, 'team-credential-audience-pick-member:m-lee');
    await picker.pressByTestIdAsync('team-credential-audience-pick-member:m-lee');
    await appears(page, 'team-compute-member:lee.input');
    // They start with the hours they had.
    expect(sent('providers/set').at(-1).memberLimit).toEqual({ expectedRevision: 8, memberOverride: { accountId: 'lee', standardHoursPerMonth: 20 } });
  });

  it('limits what the Team may spend a day and a month, and keeps a refused amount with its reason', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)], payerSpendLimits: { monthlySpendUsd: 50 } } });
    const page = await team.open();
    const DAILY = 'team-compute-daily-spend.input';
    const MONTHLY = 'team-compute-monthly-spend.input';
    await appears(page, DAILY);
    expect(page.getTextContent()).toContain(t('homeGovernance.compute.notCounted', { providers: 'Boat' }));
    expect(field(page, MONTHLY).props.value).toBe('50');
    await fill(page, DAILY, '0');
    await waitForHomeGovernance(() => expect(field(page, DAILY).props.value).toBe('0'));
    await fill(page, MONTHLY, '');
    await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(2));
    expect(sent('providers/set').map(({ memberLimit }) => memberLimit)).toEqual([
      { expectedRevision: 5, payerSpendLimits: { dailySpendUsd: 0 } },
      { expectedRevision: 6, payerSpendLimits: { monthlySpendUsd: null } },
    ]);
    team.refuse('providers/set', 'team_forbidden');
    await fill(page, MONTHLY, '80');
    await appears(page, `${MONTHLY}.error`);
    expect(field(page, MONTHLY).props.value).toBe('80');
  });

  it('offers neither on a Home from before them', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] } });
    const page = await team.open();
    await appears(page, HOURS);
    expect(ids(page).filter((id) => /member-add|spend/.test(id))).toEqual([]);
  });

  it('shows what somebody else saved meanwhile and keeps the typed number until the person saves it again', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] } });
    const page = await team.open();
    await appears(page, HOURS);
    team.meanwhile({ memberLimit: { revision: 8, standardHoursPerMemberPerMonth: 20 } });
    await fill(page, HOURS, '35');
    await appears(page, `${HOURS}.error`);
    expect(page.getTextContent(page.findByTestId(`${HOURS}.error`)!)).toContain('homeGovernance.compute.changedMeanwhile(value=20)');
    expect(field(page, HOURS).props.value).toBe('35');
    // Leaving the field again doesn't overwrite the other person's value; Enter does.
    await act(async () => { field(page, HOURS).props.onBlur(); });
    expect(sent('providers/set')).toHaveLength(1);
    await act(async () => { field(page, HOURS).props.onSubmitEditing(); });
    expect(sent('providers/set').at(-1)).toEqual({ teamId: 'team-1', expectedRevision: 3, memberLimit: { expectedRevision: 8, standardHoursPerMemberPerMonth: 35 } });
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain(`${HOURS}.error`));
  });

  it('saves which sizes new computers on the Team’s provider may have, and leaves an older Home as it was', async () => {
    const sizes: HomeComputeSizeV1[] = ['small', 'standard'];
    const openProvider = async (isOlder: boolean) => {
      const team = await openTeam({ isOlder, read: { providers: [provider('first', boat)], choices: [{ ...boat, sizes }, e2b] } });
      const page = await renderScreen(<TeamComputeProviderScreen serverId={team.serverId} teamId="team-1" providerId="first" />);
      await appears(page, 'team-compute-at-once');
      return page;
    };
    const page = await openProvider(false);
    await appears(page, 'team-compute-sizes');
    const menu = () => page.tree.findAll((node) => node.props?.items && node.props?.onOpenChange && node.props?.onSelect)[0]!.props;
    await act(async () => { menu().onOpenChange(true); });
    await act(async () => { menu().onSelect('small'); });
    await act(async () => { menu().onOpenChange(false); });
    await waitForHomeGovernance(() => expect(page.getTextContent(page.findByTestId('team-compute-sizes')!)).toContain('machineSummary.sizeCpu(count=2)'));
    expect(sent('providers/set')).toEqual([{ teamId: 'team-1', expectedRevision: 3, includeProviderPolicy: true,
      providers: [{ id: 'first', provider: boat.provider, state: 'active', allowedSizes: ['small'] }] }]);
    expect(ids(await openProvider(true))).not.toContain('team-compute-sizes');
  });

  it('keeps the others usable beside a provider that can’t be read, which can only be removed', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)], invalidProviders: [{ id: 'broken', code: 'invalid_compute_provider_entry' }] } });
    const page = await team.open();
    await appears(page, 'team-compute-unreadable:broken');
    expect(ids(page)).toContain('team-compute-provider:first');
    await page.pressByTestIdAsync('team-compute-unreadable-remove:broken');
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain('team-compute-unreadable:broken'));
    expect(sent('providers/remove')).toEqual([{ teamId: 'team-1', expectedRevision: 3, providerId: 'broken' }]);
  });

  it('settles Stop and Delete when the page hides and shows the results on return', async () => {
    let answer = createDeferred<void>();
    const team = await openTeam({ read: { providers: [provider('first', boat)] },
      machines: [machine('a', 'Ana', { estimatedCostUsd: 1.5 }), machine('b', 'Ben', { status: 'stopped', canStop: false })],
      beforeMachineChange: () => answer.promise });
    const tree = (visible: boolean) => <DestinationInstanceContext.Provider value={{
      tabId: 'team-compute', ref: { kind: 'settings', params: {} }, pathname: '/settings/teams/team-1/compute',
      focused: visible, visible, isFocused: () => visible, stackOwned: true,
    }}><TeamComputeScreen serverId={team.serverId} teamId="team-1" /></DestinationInstanceContext.Provider>;
    const page = await renderScreen(tree(true));
    try {
      await appears(page, 'team-compute-machine:a');
      expect(page.getTextContent()).toContain('$1.50');
      await choose(page, 'a', 'stop');
      await waitForHomeGovernance(() => expect(sent('machines/stop')).toEqual([{ teamId: 'team-1', managedId: 'a' }]));
      expect(modal.spies.confirm.mock.calls.at(-1)!.slice(0, 2)).toEqual(['homeGovernance.compute.stopTitle(name=Ana)', 'homeGovernance.compute.stopBody']);
      const beforeStop = sent('machines/list').length;
      await page.update(tree(false));
      await act(async () => { answer.resolve(); });
      expect(sent('machines/list')).toHaveLength(beforeStop);
      await page.update(tree(true));
      await waitForHomeGovernance(() => expect(page.getTextContent(page.findByTestId('team-compute-machine:a')!))
        .toContain(t('homeGovernance.compute.stopped')));
      expect(sent('machines/list')).toHaveLength(beforeStop + 1);

      answer = createDeferred<void>();
      await choose(page, 'b', 'delete');
      await waitForHomeGovernance(() => expect(sent('machines/delete')).toEqual([{ teamId: 'team-1', managedId: 'b', reviewedDependencies: true }]));
      expect(modal.spies.confirm.mock.calls.at(-1)!.slice(0, 2)).toEqual(['homeGovernance.compute.deleteTitle(name=Ben)', 'homeGovernance.compute.deleteBody']);
      const beforeDelete = sent('machines/list').length;
      await page.update(tree(false));
      await act(async () => { answer.resolve(); });
      expect(sent('machines/list')).toHaveLength(beforeDelete);
      await page.update(tree(true));
      await waitForHomeGovernance(() => expect(ids(page)).not.toContain('team-compute-machine:b'));
      expect(sent('machines/list')).toHaveLength(beforeDelete + 1);
      expect(modal.spies.confirm).toHaveBeenCalledTimes(2);
    } finally {
      answer.resolve();
      await page.unmount();
    }
  });

  it('deletes a computer without a Happier record on the Team’s provider, and says why it could not', async () => {
    const DELETE = managedMachineActionEndpointPathV1('machines.managed.delete');
    const team = await openTeam({ read: { providers: [provider('first', boat)] }, machines: [machine('a', 'Ana', {})], identity: 'srv_acme',
      inventory: [{ providerId: 'first', status: 'checked', lastCheckedAt: Date.now(), items: [{ nativeId: 'sbx-one', managedId: 'managed-one' }] }] });
    const page = await team.open();
    await appears(page, 'team-compute-leftover:sbx-one');
    expect(ids(page)).toContain('team-compute-machine:a');
    harness.answer(team.serverId, DELETE, { status: 503, body: { code: 'provider_unavailable' } });
    await page.pressByTestIdAsync('team-compute-leftover-delete:sbx-one');
    await waitForHomeGovernance(() => expect(modal.spies.alertAsync.mock.calls.at(-1)).toContain('homeGovernance.compute.refusedUnavailable'));
    harness.answer(team.serverId, DELETE, { body: { kind: 'provider-inventory-deleted' } });
    await page.pressByTestIdAsync('team-compute-leftover-delete:sbx-one');
    await waitForHomeGovernance(() => expect(ids(page)).not.toContain('team-compute-leftover:sbx-one'));
    expect(harness.requestsFor(DELETE).at(-1)!.input).toEqual({ homeId: 'srv_acme', intent: 'delete', reviewedDependencies: true,
      providerInventory: { teamId: 'team-1', providerId: 'first', nativeId: 'sbx-one', managedId: 'managed-one' } });
  });

  it('lists the Team’s computers on a Home that doesn’t know about unrecorded ones', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] }, machines: [machine('a', 'Ana', {})], isOlder: true });
    const page = await team.open();
    await appears(page, 'team-compute-machine:a');
  });

  it('reads the list again when a computer changed before it could be deleted', async () => {
    const team = await openTeam({ read: { providers: [provider('first', boat)] }, machines: [machine('a', 'Ana', {})] });
    const page = await team.open();
    await appears(page, 'team-compute-machine:a');
    team.refuse('machines/delete', 'home_compute_machine_changed');
    const before = sent('machines/list').length;
    await choose(page, 'a', 'delete');
    await waitForHomeGovernance(() => expect(sent('machines/list').length).toBe(before + 1));
    expect(modal.spies.alertAsync.mock.calls.at(-1)).toContain('homeGovernance.compute.refusedMachineChanged');
  });
});
