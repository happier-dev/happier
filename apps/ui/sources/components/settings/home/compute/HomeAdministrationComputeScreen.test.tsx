import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { HomeAccountListInputV1Schema, type HomeComputeConnectionInventoryV1, type HomeComputeMachineV1, type HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { BrokerJobV1Schema, HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { accountDisplayProfileFixture, homeAccountRowFixture, homeGovernanceProjectionFixture, homePlansFixture, homeSettingEntryFixture, homeSettingsProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createCapturingLegendListMock } from '@/dev/testkit/mocks/legendList';
import { createModalModuleMock } from '@/dev/testkit/mocks/modal';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerBoundary = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }));
const modal = createModalModuleMock({ confirmResult: true });
installSettingsViewCommonModuleMocks({
    storage: 'real',
    modal: () => modal.module,
    router: async () => ({ useRouter: () => routerBoundary, useNavigation: () => ({ setOptions: vi.fn() }), useLocalSearchParams: () => ({}) }),
});

const device = vi.hoisted(() => ({ type: 'desktop' as 'desktop' | 'phone' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(), useDeviceType: () => device.type }));

const { module: capturedLegendList, state: legendListState } = createCapturingLegendListMock({ renderItems: true });
vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
    ...await importOriginal<typeof import('@legendapp/list/react-native')>(),
    LegendList: capturedLegendList.LegendList,
}));

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { HomeAdministrationComputeScreen } = await import('./HomeAdministrationComputeScreen');
const { HomeComputePlanHourRows } = await import('./HomeComputePlanHours');
const { HomeAdministrationComputeProviderScreen } = await import('./HomeAdministrationComputeProviderScreen');
const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');

const PATH = '/v1/home/compute';
const e2b = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, name: 'E2B', service: { pluginId: 'happier.machine.e2b', localId: 'e2b-account' } };
const boat = { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, name: 'Boat', service: { pluginId: 'happier.machine.boat', localId: 'boat-account' } };
const provider = (id: string, choice: typeof e2b, more: Partial<HomeComputeReadV1['providers'][number]> = {}): HomeComputeReadV1['providers'][number] => ({
    entry: { id, provider: choice.provider, state: 'active' }, name: choice.name, service: choice.service,
    hasKey: true, running: 0, stopped: 0, standardHoursThisMonth: 0, ...more,
});
const withPolicy = (choice: typeof e2b, ...sizes: HomeComputeSizeV1[]) => ({ ...choice, sizes });
/** What a Home keeps of a saved entry: its private-service part, and sizes nobody mentions; none named means every size again. */
function withSizes(row: HomeComputeReadV1['providers'][number], { allowedSizes, ...entry }: HomeComputeReadV1['providers'][number]['entry']) {
    const sizes = allowedSizes ?? row.entry.allowedSizes;
    return { ...row, entry: { ...entry, ...(sizes?.length ? { allowedSizes: sizes } : {}), ...(row.entry.broker ? { broker: row.entry.broker } : {}) } };
}
const twoProviders = () => [provider('first', boat, { running: 1 }), provider('second', e2b)];

/** A Home that keeps what is written to it and refuses a write made against an older state. */
async function openHome(options: Readonly<{ role?: 'owner' | 'admin'; paid?: boolean; read?: Partial<HomeComputeReadV1>; machines?: readonly HomeComputeMachineV1[];
    inventory?: readonly HomeComputeConnectionInventoryV1[]; identity?: string; credentials?: { token: string; secret: string };
    isOlder?: boolean; teamsEnabled?: boolean }> = {}) {
    const catalogue = options.read?.plansDecide === true;
    const serverId = await harness.addHome({
        name: 'Acme', serverUrl: 'https://acme.example', accountId: 'account-ada',
        ...(options.identity ? { serverIdentityId: options.identity } : {}),
        ...(options.credentials ? { credentials: options.credentials, accountEncryptionMode: 'e2ee' as const, currentAccount: true } : {}),
        ...(options.teamsEnabled ? { teamsEnabled: true } : {}),
        ...(catalogue ? { plansEnabled: true, paidPlansEnabled: options.paid ?? false } : {}),
    });
    if (options.credentials) harness.answer(serverId, '/v1/account/encryption/currentness', {
        body: createAccountEncryptionCurrentnessFixtureForCredentials(options.credentials) });
    if (catalogue && !options.paid) {
        const plans = homePlansFixture({ planIds: ['pro'] });
        harness.answer(serverId, '/v1/plans', { body: { ...plans, plans: plans.plans.map((plan) => ({ ...plan, prices: [] })) } });
    }
    harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture() });
    const projection = homeGovernanceProjectionFixture();
    harness.answer(serverId, '/v1/home/governance/get', { body: options.role === 'admin'
        ? { ...projection, viewer: { ...projection.viewer, homeRole: 'admin' }, capabilities: { ...projection.capabilities, manageHomeSettings: false } } : projection });
    let read: HomeComputeReadV1 = { revision: 3, isDeploymentLocked: false, providers: [], choices: [boat, e2b], access: { who: 'everyone' }, plansDecide: false, ...options.read };
    const refusals = new Map<string, { status: number; body: { error: string } }>();
    // Sizes are only for an App that asks for them: an older one refuses them, and an older Home refuses the question.
    const answered = (input: unknown) => (input as { includeProviderPolicy?: true }).includeProviderPolicy ? read : { ...read,
        choices: read.choices.map(({ sizes: _sizes, ...choice }) => choice),
        providers: read.providers.map((row) => { const { allowedSizes: _allowed, ...entry } = row.entry; return { ...row, entry }; }) };
    harness.answer(serverId, `${PATH}/get`, { select: (input) => options.isOlder && (input as { includeProviderPolicy?: true }).includeProviderPolicy
        ? { status: 400, body: { error: 'invalid_home_input' } } : { body: answered(input) } });
    const onWrite = (path: string, next: (input: any) => Partial<HomeComputeReadV1>) => harness.answer(serverId, `${PATH}/${path}`, { select: (input) => {
        const refusal = refusals.get(path);
        if (refusal) return refusal;
        if ((input as { expectedRevision: number }).expectedRevision !== read.revision) return { status: 409, body: { error: 'home_settings_revision_conflict' } };
        read = { ...read, ...next(input), revision: read.revision + 1 };
        return { body: answered(input) };
    } });
    onWrite('providers/set', ({ providers, dailySpendUsd, monthlySpendUsd }) => ({
        ...(providers ? { providers: providers.map((entry: HomeComputeReadV1['providers'][number]['entry']) =>
            withSizes(read.providers.find((row) => row.entry.id === entry.id)!, entry)) } : {}),
        ...(dailySpendUsd === undefined ? {} : { dailySpendUsd: dailySpendUsd ?? undefined }),
        ...(read.payerSpendLimits ? { payerSpendLimits: { ...read.payerSpendLimits,
            ...(dailySpendUsd === undefined ? {} : { dailySpendUsd: dailySpendUsd ?? undefined }),
            ...(monthlySpendUsd === undefined ? {} : { monthlySpendUsd: monthlySpendUsd ?? undefined }) } } : {}),
    }));
    onWrite('providers/connect', ({ provider: chosen }) => ({ providers: [...read.providers, provider('added', chosen.localId === 'boat' ? boat : e2b)] }));
    // What the person signed with the key is what the provider has from then on.
    onWrite('providers/key/replace', ({ providerId, brokerJob }) => brokerJob ? { providers: read.providers.map((row) => row.entry.id !== providerId ? row
        : { ...row, entry: { ...brokerJob.input.enrollment.entry.settings.rental.provider, broker: row.entry.broker } }) } : {});
    // A withdrawn entry stays until its computers are gone.
    onWrite('providers/remove', ({ providerId, withdrawal }) => ({ providers: read.providers.flatMap((row) => row.entry.id !== providerId ? [row]
        : withdrawal ? [{ ...row, entry: { ...row.entry, state: 'draining' as const, broker: { ...row.entry.broker!, withdrawn: true as const } } }] : []) }));
    onWrite('access/set', ({ access }) => ({ access }));
    let machines = [...options.machines ?? []];
    harness.answer(serverId, `${PATH}/machines/list`, { select: (input) => {
        const { includeInventory, includeRecovery } = input as { includeInventory?: true; includeRecovery?: true };
        // A Home from before these options refuses the whole request.
        if (options.isOlder && (includeInventory || includeRecovery)) return { status: 400, body: { error: 'invalid_home_input' } };
        return { body: { items: machines, ...(includeInventory && options.inventory ? { inventory: options.inventory } : {}), nextCursor: null } };
    } });
    harness.answer(serverId, `${PATH}/machines/stop`, { select: () => { machines = []; return { body: { ok: true } }; } });
    resetHomeGovernanceEngineForTests();
    return { serverId, refuse: (path: string, status: number, error: string) => refusals.set(path, { status, body: { error } }),
        allow: (path: string) => refusals.delete(path),
        replaceMachines: (rows: HomeComputeMachineV1[]) => { machines = rows; },
        replaceProviders: (providers: HomeComputeReadV1['providers']) => { read = { ...read, providers }; },
        /** Somebody else's change, behind this page's back. */
        meanwhile: (change: (row: HomeComputeReadV1['providers'][number]) => HomeComputeReadV1['providers'][number]) => {
            read = { ...read, revision: read.revision + 1, providers: read.providers.map(change) };
        } };
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const ids = (screen: Screen) => collectRenderedTestIds(screen.tree.toJSON());
const sent = (path: string) => harness.requestsFor(`${PATH}/${path}`).map((request) => request.input as any);
const appears = (screen: Screen, testID: string) => waitForHomeGovernance(() => expect(ids(screen)).toContain(testID));
const field = (screen: Screen, testID: string) => screen.tree.findAll((node) => node.props?.testID === testID && typeof node.props?.onChangeText === 'function')[0]!;
const type = (screen: Screen, testID: string, text: string) => act(async () => { field(screen, testID).props.onChangeText(text); });
async function fill(screen: Screen, testID: string, text: string) {
    await type(screen, testID, text);
    await act(async () => { field(screen, testID).props.onBlur(); });
}
/** The sheet the page opened, with its footer's primary. */
async function openedSheet() {
    const { component, props, onRequestClose } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object; onRequestClose?: () => void };
    // The modal host tells who opened it about every way to close it.
    const onClose = vi.fn(() => onRequestClose?.());
    const setChrome = vi.fn();
    const Sheet = component;
    const screen = await renderScreen(<Sheet {...props} onClose={onClose} setChrome={setChrome} />);
    const pressFooter = async (testID: string) => {
        const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
        await act(async () => { footer.findByTestId(testID)?.props.onPress(); });
        await footer.unmount();
    };
    return { screen, save: () => pressFooter('home-compute-key-save'), pressFooter, onClose };
}

beforeEach(async () => {
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    resetHomeGovernanceSnapshotsForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
    vi.clearAllMocks();
});
afterEach(() => { device.type = 'desktop'; standardCleanup(); });

describe('Cloud computers', () => {
    it('links the provider policy to Reach until the Home saves its first sign-in address', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const settingsPath = '/v1/home/settings/get';
        const signInAddress = homeSettingEntryFixture('HAPPIER_CANONICAL_SERVER_URL', { editable: 'bootstrap', apply: 'restart' });
        harness.answer(home.serverId, settingsPath, { body: homeSettingsProjectionFixture({ entries: [signInAddress] }) });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-sign-in-address-setup');
        expect(page.getTextContent()).toContain('managedMachines.creation.homeSignInAddressSetPublic');
        await page.pressByTestIdAsync('home-sign-in-address-setup');
        expect(routerBoundary.push).toHaveBeenCalledWith(`/settings/home/${home.serverId}/reach`);
        harness.answer(home.serverId, settingsPath, { body: homeSettingsProjectionFixture({ revision: 4, entries: [
            { ...signInAddress, source: 'home', fixed: true, value: 'https://acme.example' },
        ] }) });
        await act(async () => {
            publishHomeAccountChangeWake(home.serverId, {
                t: 'account-change', changeKinds: ['account'], entityIds: [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1],
            }, 'socket');
        });
        await waitForHomeGovernance(() => expect(ids(page)).not.toContain('home-sign-in-address-setup'));
    });

    it('sets and clears the daily limit with unrated providers and no suggested amount', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-daily-spend.input');
        const shown = ids(page);
        expect(shown.indexOf('home-compute-provider:second')).toBeGreaterThanOrEqual(0);
        expect(shown.indexOf('home-compute-daily-spend.input')).toBeGreaterThan(shown.indexOf('home-compute-provider:second'));
        expect(field(page, 'home-compute-daily-spend.input').props.value).toBe('');
        expect(field(page, 'home-compute-daily-spend.input').props.editable).toBe(true);
        await fill(page, 'home-compute-daily-spend.input', '2.5');
        await waitForHomeGovernance(() => expect(field(page, 'home-compute-daily-spend.input').props.value).toBe('2.5'));
        await fill(page, 'home-compute-daily-spend.input', '');
        expect(sent('providers/set')).toEqual([
            { expectedRevision: 3, dailySpendUsd: 2.5 },
            { expectedRevision: 4, dailySpendUsd: null },
        ]);
    });

    it('connects the first provider, keeps the sheet open while the provider refuses the key, and goes on to who may use it', async () => {
        const home = await openHome({ read: { dailySpendUsd: 2.5 } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-empty');
        expect(ids(page)).not.toContain('home-compute-daily-spend.input');
        await page.pressByTestIdAsync('home-compute-empty-add');
        const { screen, save, pressFooter, onClose } = await openedSheet();
        await screen.pressByTestIdAsync('home-compute-choice:happier.machine.e2b/e2b');
        await act(async () => { field(screen, 'home-compute-key-input').props.onChangeText(' e2b_key '); });

        home.refuse('providers/connect', 400, 'home_compute_key_refused');
        await save();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.compute.refusedKey'));
        expect(onClose).not.toHaveBeenCalled();

        home.allow('providers/connect');
        await save();
        await appears(screen, 'home-compute-who:everyone');
        expect(sent('providers/connect').at(-1)).toEqual({ expectedRevision: 3, provider: e2b.provider, key: 'e2b_key' });
        await appears(page, 'home-compute-provider:added');
        expect(onClose).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('home-compute-who:nobody');
        await waitForHomeGovernance(() => expect(sent('access/set')).toEqual([{ expectedRevision: 4, access: { who: 'nobody' } }]));
        await pressFooter('home-compute-key-done');
        expect(onClose).toHaveBeenCalledOnce();
    });

    it.each([
        { who: 'whichNobody', read: { access: { who: 'nobody' as const } } },
        { who: 'whichChosen', read: { access: { who: 'selected' as const, accountIds: ['mia'], teamIds: [] } } },
        { who: 'whichPlans', read: { access: { who: 'everyone' as const }, plansDecide: true } },
        { who: 'whichEveryone', read: { access: { who: 'everyone' as const } } },
    ])('says who can start computers before the first provider is connected: $who', async ({ who, read }) => {
        const home = await openHome({ read });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-empty');
        expect(page.getTextContent()).toContain(`who=homeGovernance.compute.${who}`);
    });

    it('closes after the key where plans decide who may use a provider', async () => {
        const home = await openHome({ read: { plansDecide: true } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-empty');
        await page.pressByTestIdAsync('home-compute-empty-add');
        const { screen, save, onClose } = await openedSheet();
        await screen.pressByTestIdAsync('home-compute-choice:happier.machine.e2b/e2b');
        await act(async () => { field(screen, 'home-compute-key-input').props.onChangeText('e2b_key'); });
        await save();
        await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledOnce());
        expect(ids(screen)).not.toContain('home-compute-who');
    });

    it('keeps the monthly limit of the Home apart from the daily one, 0 apart from none, and says why a change was refused', async () => {
        const priced = provider('first', boat);
        const home = await openHome({ read: { payerSpendLimits: { dailySpendUsd: 5 },
            providers: [{ ...priced, entry: { ...priced.entry, standardHourUsd: 0.12 } }, provider('second', e2b)] } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        const MONTHLY = 'home-compute-monthly-spend.input';
        await appears(page, MONTHLY);
        // Only a provider with a price counts.
        expect(page.getTextContent()).toContain('homeGovernance.compute.notCounted(providers=E2B)');
        expect(field(page, 'home-compute-daily-spend.input').props.value).toBe('5');
        expect(field(page, MONTHLY).props.value).toBe('');
        await fill(page, MONTHLY, '0');
        await waitForHomeGovernance(() => expect(field(page, MONTHLY).props.value).toBe('0'));
        await fill(page, MONTHLY, '');
        await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(2));
        expect(sent('providers/set')).toMatchObject([
            { expectedRevision: 3, monthlySpendUsd: 0, includePayerSpendLimits: true }, { expectedRevision: 4, monthlySpendUsd: null }]);
        expect(sent('providers/set').every((input) => !('dailySpendUsd' in input) && !('providers' in input))).toBe(true);
        home.refuse('providers/set', 403, 'home_governance_forbidden');
        await fill(page, MONTHLY, '20');
        await appears(page, `${MONTHLY}.error`);
        expect(field(page, MONTHLY).props.value).toBe('20');
    });

    it('says what a provider costs and how often it failed, and nothing a Home does not report', async () => {
        const running = { managedId: 'm1', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'), providerId: 'first', size: 'small',
            status: 'running', canStop: true, since: Date.now() } as const;
        const home = await openHome({ read: { providers: twoProviders(), operatorDetails: {
            first: {
                sizeRates: [{ size: 'small', estimatedHourUsd: 0.06 }],
                billing: { location: 'cloud', stoppedBilling: 'unknown', storageCharges: [
                    { amount: '0.1', currency: 'USD', unit: 'gb-month', source: 'boat', observedAt: 1 },
                ] },
                failedLeaseCount: 2,
            },
            second: { sizeRates: [], failedLeaseCount: 0 } } }, machines: [running, { ...running, managedId: 'm2', providerId: 'second' }] });
        const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
        await appears(page, 'home-compute-failed-starts');
        expect(page.getTextContent(page.findByTestId('home-compute-failed-starts')!)).toContain('2');
        expect(page.getTextContent(page.findByTestId('home-compute-rate:small')!)).toContain('homeGovernance.compute.anHour(amount=$0.06)');
        expect(page.getTextContent(page.findByTestId('home-compute-stopped-cost')!)).toContain('homeGovernance.compute.storageRate');
        const unknown = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="second" />);
        await appears(unknown, 'home-compute-at-once');
        expect(ids(unknown).filter((id) => /^home-compute-(rate|stopped-cost|failed-starts)/.test(id))).toEqual([]);
        const list = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(list, 'home-compute-tab:running');
        await list.pressByTestIdAsync('home-compute-tab:running');
        await appears(list, 'home-compute-machine:m2');
        const row = (id: string) => list.getTextContent(list.findByTestId(`home-compute-machine:${id}`)!);
        expect(row('m1')).toContain('homeGovernance.compute.anHour(amount=$0.06)');
        expect(row('m2')).not.toContain('homeGovernance.compute.anHour');
    });

    it('saves the order the operator makes, with each provider as it was', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-provider:second');
        const { binding } = page.tree.findAll((node) => node.props?.testID === 'home-compute-order' && node.props?.binding)[0]!.props;
        const admission = binding.resolve('second', { placement: 'before', anchorId: 'first' });
        await act(async () => { expect(await binding.execute(admission.effect)).toEqual({ status: 'applied' }); });
        expect(sent('providers/set')).toEqual([{ expectedRevision: 3, providers: [
            { id: 'second', provider: e2b.provider, state: 'active' }, { id: 'first', provider: boat.provider, state: 'active' }] }]);
        const shown = ids(page).filter((id) => /^home-compute-provider:\w+$/.test(id));
        expect([...new Set(shown)]).toEqual(['home-compute-provider:second', 'home-compute-provider:first']);
    });

    it('shows the state and price of each provider in its row, a failed start first', async () => {
        const priced = provider('first', boat);
        const home = await openHome({ read: { providers: [{ ...priced, entry: { ...priced.entry, standardHourUsd: 0.12 } },
            provider('second', e2b, { lastStart: { result: 'failed', at: Date.now() } })] } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-provider:second');
        const line = (id: string) => page.tree.findAll((node) => node.props?.testID === `home-compute-provider:${id}` && node.props?.subtitle)[0]!.props.subtitle;
        expect(line('first')).toBe('homeGovernance.compute.stateActive · homeGovernance.compute.anHour(amount=$0.12)');
        expect(line('second')).toBe('homeGovernance.compute.startFailed\nhomeGovernance.compute.stateActive · homeGovernance.compute.noPrice');
    });

    it.each([
        ['native_billing_required', 'homeGovernance.compute.billUnpaid'],
        ['guest_payload_missing', 'managedMachines.creation.homeFilesMissing'],
    ])('shows a refused start (%s) in the list and on the provider page', async (code, reason) => {
        const home = await openHome({ read: { providers: [provider('first', boat, { lastStart: { result: 'failed', at: Date.now(), code } })] } });
        const list = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(list, 'home-compute-provider:first');
        expect(list.getTextContent()).toContain(reason);
        const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
        await appears(page, 'home-compute-last-start');
        expect(page.getTextContent()).toContain(reason);
    });

    it.each([[25, 'homeGovernance.compute.ofAmount(amount=$25.00)'], [undefined, 'homeGovernance.compute.thisMonth']] as const)(
        'says on a phone what the spent amount belongs to (limit %s)', async (monthlySpendUsd, ofMonth) => {
        device.type = 'phone';
        const priced = provider('first', boat, { standardHoursThisMonth: 10 });
        const home = await openHome({ read: { providers: [{ ...priced, entry: { ...priced.entry, standardHourUsd: 0.12, ...(monthlySpendUsd === undefined ? {} : { monthlySpendUsd }) } }] } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-provider:first');
        expect(page.getTextContent()).toContain(`homeGovernance.compute.runningCount(count=0) · $1.20 ${ofMonth}`);
    });

    it('shows the key right under the last start, where a refused key is told', async () => {
        const home = await openHome({ read: { providers: [provider('first', boat)] } });
        const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
        await appears(page, 'home-compute-key');
        const order = ['home-compute-last-start', 'home-compute-key', 'home-compute-at-once', 'home-compute-remove'];
        expect([...new Set(ids(page).filter((id) => order.includes(id)))]).toEqual(order);
    });

    it('does not present a Home-stored key as a Broker key when the Home advertises a Broker', async () => {
        const home = await openHome({ read: { providers: [provider('first', boat)] } });
        harness.answer(home.serverId, '/v1/account/plan', { status: 404, body: { error: 'not_found',
            offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: true } } });
        const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
        await appears(page, 'home-compute-key');
        expect(harness.requestsFor('/v1/account/plan')).toHaveLength(0);
        expect(page.getTextContent()).not.toContain('homeGovernance.compute.brokerStoredKey');
    });

    it('drains a provider and saves its limits, a spending limit only with a price', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
        await appears(page, 'home-compute-state');
        expect(field(page, 'home-compute-spend-limit.input').props.editable).toBe(false);
        await page.pressByTestIdAsync('home-compute-state:draining');
        await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(1));
        await fill(page, 'home-compute-at-once.input', '2.5');
        expect(page.getTextContent()).toContain('homeGovernance.compute.wholeNumber');
        await fill(page, 'home-compute-at-once.input', '5');
        await fill(page, 'home-compute-hour-price.input', '0,4');
        await waitForHomeGovernance(() => expect(field(page, 'home-compute-spend-limit.input').props.editable).toBe(true));
        await fill(page, 'home-compute-spend-limit.input', '200');
        await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(4));
        expect(sent('providers/set').at(-1).providers).toEqual([
            { id: 'first', provider: boat.provider, state: 'draining', machinesAtOnce: 5, standardHourUsd: 0.4, monthlySpendUsd: 200 },
            { id: 'second', provider: e2b.provider, state: 'active' }]);
        await waitForHomeGovernance(() => expect(field(page, 'home-compute-spend-limit.input').props.value).toBe('200'));
        await fill(page, 'home-compute-hour-price.input', '');
        expect(page.getTextContent()).toContain('homeGovernance.compute.spendLimitFirst');
        expect(sent('providers/set')).toHaveLength(4);
    });

    describe('the sizes new computers may have', () => {
        const ROW = 'home-compute-sizes';
        const openProvider = async (options: Parameters<typeof openHome>[0]) => {
            const home = await openHome(options);
            const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
            await appears(page, 'home-compute-at-once');
            return { home, page };
        };
        /** Opens the choice, presses these entries, and closes it, which saves. */
        const choose = async (page: Screen, ...entries: string[]) => {
            const menu = () => page.tree.findAll((node) => node.props?.items && node.props?.onOpenChange && node.props?.onSelect)[0]!.props;
            await act(async () => { menu().onOpenChange(true); });
            const items = menu().items as ReadonlyArray<{ id: string; title: string; subtitle?: string; checked: boolean }>;
            for (const entry of entries) await act(async () => { menu().onSelect(entry); });
            await act(async () => { menu().onOpenChange(false); });
            return items;
        };
        const row = (page: Screen) => page.getTextContent(page.findByTestId(ROW)!);

        it('starts with all, saves the ticked ones, keeps them when another limit changes, and goes back to all', async () => {
            const { page } = await openProvider({ read: { providers: twoProviders(), choices: [withPolicy(boat, 'small', 'standard', 'large'), e2b] } });
            await appears(page, ROW);
            expect(row(page)).toContain('homeGovernance.compute.allSizes');
            const items = await choose(page, 'standard', 'small');
            expect(items.map(({ id, checked }) => [id, checked])).toEqual([['all', true], ['small', false], ['standard', false], ['large', false]]);
            await waitForHomeGovernance(() => expect(row(page)).toContain('machineSummary.sizeCpu(count=2)'));
            expect(row(page)).not.toContain('homeGovernance.compute.allSizes');
            await fill(page, 'home-compute-at-once.input', '5');
            await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(2));
            await waitForHomeGovernance(() => expect(field(page, 'home-compute-at-once.input').props.value).toBe('5'));
            expect(row(page)).toContain('machineSummary.sizeCpu(count=2)');
            // The last tick doesn’t come off by itself: only "All sizes" lifts the rule.
            await choose(page, 'small', 'standard');
            await choose(page, 'all');
            await waitForHomeGovernance(() => expect(row(page)).toContain('homeGovernance.compute.allSizes'));
            const boats = { id: 'first', provider: boat.provider, state: 'active' };
            const other = { id: 'second', provider: e2b.provider, state: 'active' };
            expect(sent('providers/set')).toEqual([
                { expectedRevision: 3, includeProviderPolicy: true, providers: [{ ...boats, allowedSizes: ['small', 'standard'] }, other] },
                { expectedRevision: 4, includeProviderPolicy: true, providers: [{ ...boats, machinesAtOnce: 5 }, other] },
                { expectedRevision: 5, includeProviderPolicy: true, providers: [{ ...boats, machinesAtOnce: 5, allowedSizes: ['standard'] }, other] },
                { expectedRevision: 6, includeProviderPolicy: true, providers: [{ ...boats, machinesAtOnce: 5, allowedSizes: [] }, other] },
            ]);
        });

        it('keeps a ticked size the provider no longer offers until the operator unticks it', async () => {
            const first = provider('first', boat);
            const { page } = await openProvider({ read: { choices: [withPolicy(boat, 'small', 'standard')],
                providers: [{ ...first, entry: { ...first.entry, allowedSizes: ['small', 'xlarge'] } }] } });
            await appears(page, ROW);
            // An unrelated limit edit leaves the saved sizes alone.
            await fill(page, 'home-compute-at-once.input', '5');
            await waitForHomeGovernance(() => expect(sent('providers/set').at(-1)?.providers[0]).toEqual({ ...first.entry, machinesAtOnce: 5 }));
            const items = await choose(page, 'standard');
            expect(items.find(({ id }) => id === 'xlarge')).toMatchObject({ checked: true, subtitle: 'homeGovernance.compute.sizeGone' });
            await waitForHomeGovernance(() => expect(sent('providers/set').at(-1).providers[0].allowedSizes).toEqual(['small', 'standard', 'xlarge']));
            await waitForHomeGovernance(() => expect(row(page)).toContain('homeGovernance.compute.sizesAllowed(count=3)'));
            await choose(page, 'xlarge');
            await waitForHomeGovernance(() => expect(sent('providers/set').at(-1).providers[0].allowedSizes).toEqual(['small', 'standard']));
            expect((await choose(page)).map(({ id }) => id)).toEqual(['all', 'small', 'standard']);
        });

        it('has no such row for a provider that names no sizes', async () => {
            const { page } = await openProvider({ read: { providers: twoProviders(), choices: [boat, withPolicy(e2b, 'small')] } });
            expect(ids(page)).not.toContain(ROW);
        });

        it('leaves the page as it was on a Home from before them', async () => {
            const { page } = await openProvider({ isOlder: true, read: { providers: twoProviders(), choices: [withPolicy(boat, 'small'), e2b] } });
            expect(ids(page)).not.toContain(ROW);
            await fill(page, 'home-compute-at-once.input', '5');
            await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(1));
            expect(sent('providers/set')[0]).not.toHaveProperty('includeProviderPolicy');
        });
    });

    it('says when a new key belongs to another account', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
        await appears(page, 'home-compute-key-replace');
        await page.pressByTestIdAsync('home-compute-key-replace');
        home.refuse('providers/key/replace', 409, 'home_compute_key_other_account');
        const { screen, save } = await openedSheet();
        await act(async () => { field(screen, 'home-compute-key-input').props.onChangeText('other_key'); });
        await save();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.compute.refusedOtherAccount'));
        expect(sent('providers/key/replace')).toEqual([{ expectedRevision: 3, providerId: 'first', key: 'other_key' }]);
    });

    it('removes a provider only once it has no computers left, and only after the person says so', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const busy = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="first" />);
        await appears(busy, 'home-compute-remove');
        expect(busy.getTextContent()).toContain('homeGovernance.compute.removeFirst(count=1)');
        expect(busy.findByTestId('home-compute-remove')?.props.disabled).toBe(true);
        await busy.unmount();
        const free = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId="second" />);
        await appears(free, 'home-compute-remove');
        modal.spies.confirm.mockResolvedValueOnce(false);
        await free.pressByTestIdAsync('home-compute-remove');
        expect(modal.spies.confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('homeGovernance.compute.removeProvider'),
            expect.stringContaining('homeGovernance.compute.removeBody'), { confirmText: 'common.remove', destructive: true });
        expect(sent('providers/remove')).toEqual([]);
        await free.pressByTestIdAsync('home-compute-remove');
        await waitForHomeGovernance(() => expect(routerBoundary.replace).toHaveBeenCalledWith(`/settings/home/${home.serverId}/compute`));
        expect(sent('providers/remove')).toEqual([{ expectedRevision: 3, providerId: 'second' }]);
    });

    it('asks the person to revoke a lost provider key externally before removing the Home row', async () => {
        const homeId = 'srv_compute_removal';
        const accountId = 'account-ada';
        const brokerId = 'test-compute-broker';
        const row = provider('9b6b16cc-3eaa-4ac7-a3fd-877a2c865498', boat);
        const wrappingKey = { keyId: 'test-key',
            publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(13))).publicKey, 'base64url') };
        const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
        const old = await prepareInstalledBrokerEntry({
            homeId, accountId, encryptionMode: 'e2ee', isCurrent: () => true,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url') },
        }, { brokerId, wrappingKey, secret: 'boat-key',
            entry: { entryId: row.entry.id, entryVersion: 1, authenticationModeId: 'token', destination: null,
                ref: { service: boat.service, accountId: row.entry.id },
                settings: { rental: { authority: 'operator', provider: row.entry } } } });
        if (!old) throw new Error('Expected the old App to enroll a Broker entry');
        const config = await import('@/sync/runtime/appConfig');
        const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
            v: 1, homeId, homeOrigin: 'https://acme.example', brokerId, wrappingKey, proofLifetimeMs: 55_000,
            callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
        } });
        try {
            const home = await openHome({ identity: homeId, read: { brokerRequired: true, providers: [{
                ...row, entry: { ...row.entry, broker: { signedEntry: old.signedEntry, entryDigest: old.entryDigest } },
            }] } });
            const screen = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId={row.entry.id} />);
            await appears(screen, 'home-compute-remove');
            modal.spies.confirm.mockResolvedValueOnce(false);
            await screen.pressByTestIdAsync('home-compute-remove');
            await waitForHomeGovernance(() => expect(modal.spies.confirm).toHaveBeenCalledWith(
                expect.stringContaining('homeGovernance.compute.removeProvider'),
                expect.stringContaining('homeGovernance.compute.removeWithoutBrokerWithdrawalBody'),
                { confirmText: 'common.remove', destructive: true }));
            expect(sent('providers/remove')).toEqual([]);
            await screen.pressByTestIdAsync('home-compute-remove');
            await waitForHomeGovernance(() => expect(routerBoundary.replace).toHaveBeenCalledWith(`/settings/home/${homeId}/compute`));
            expect(sent('providers/remove')).toEqual([{ expectedRevision: 3, includeProviderPolicy: true,
                providerId: row.entry.id, removeWithoutBrokerWithdrawal: true }]);
            expect(harness.requestsFor(HOME_BROKER_JOBS_PATH_V1)).toEqual([]);
        } finally {
            pin.mockRestore();
        }
    });

    describe('a provider whose key the private service keeps', () => {
        const homeId = 'srv_compute_take_out';
        const brokerId = 'test-compute-broker';
        const accountId = 'account-ada';
        const id = '4a1a5a0e-3c5b-4b5e-9a53-0d2f2c2b7a11';
        type Row = HomeComputeReadV1['providers'][number];
        async function openProvider(more: Partial<Row>, state: Row['entry']['state'] = 'active') {
            const row = provider(id, boat, more);
            const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url') };
            const wrappingKey = { keyId: 'test-key',
                publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(13))).publicKey, 'base64url') };
            const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
            const saved = await prepareInstalledBrokerEntry({ homeId, accountId, encryptionMode: 'e2ee', isCurrent: () => true, credentials }, {
                brokerId, wrappingKey, secret: 'boat-key', entry: { entryId: id, entryVersion: 1, authenticationModeId: 'token', destination: null,
                    ref: { service: boat.service, accountId: id }, settings: { rental: { authority: 'operator', provider: row.entry } } } });
            if (!saved) throw new Error('Expected the App to enroll the entry');
            const config = await import('@/sync/runtime/appConfig');
            const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
                v: 1, homeId, homeOrigin: 'https://acme.example', brokerId, wrappingKey, proofLifetimeMs: 55_000,
                callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
            } });
            onTestFinished(() => { pin.mockRestore(); });
            const home = await openHome({ identity: homeId, credentials, read: { brokerRequired: true, providers: [
                { ...row, entry: { ...row.entry, state, broker: { signedEntry: saved.signedEntry, entryDigest: saved.entryDigest } } }] } });
            const page = await renderScreen(<HomeAdministrationComputeProviderScreen serverId={home.serverId} providerId={id} />);
            await appears(page, 'home-compute-remove');
            return { home, page };
        }
        /** The person presses the button with this text in the question; without one, they close it. */
        const answer = (text?: string) => modal.spies.alertAsync.mockImplementationOnce(async (_title, _message, buttons) => {
            buttons?.find((button) => text ? button.text?.startsWith(text) : button.style === 'cancel')?.onPress?.();
        });
        const LET_GO_ON = 'homeGovernance.compute.takeOutLetGoOn';
        const DELETE = 'homeGovernance.compute.takeOutDelete';

        const AT_ONCE = 'home-compute-at-once.input';
        const leave = (page: Screen) => act(async () => { field(page, AT_ONCE).props.onBlur(); });
        const enter = (page: Screen) => act(async () => { field(page, AT_ONCE).props.onSubmitEditing(); });

        it('asks for the key once per limit, and asks again after it was closed without saving', async () => {
            const { page } = await openProvider({});
            await act(async () => { field(page, AT_ONCE).props.onChangeText('5'); });
            await enter(page);
            await leave(page);
            expect(modal.spies.show).toHaveBeenCalledTimes(1);
            await (await openedSheet()).pressFooter('home-compute-key-cancel');
            // Nothing was saved and nobody else changed anything: the number stands there, and no error with it.
            expect(field(page, AT_ONCE).props.value).toBe('5');
            expect(ids(page)).not.toContain(`${AT_ONCE}.error`);
            // Focus comes back to the field, so leaving it once more is no new wish.
            await leave(page);
            expect(modal.spies.show).toHaveBeenCalledTimes(1);
            await enter(page);
            expect(modal.spies.show).toHaveBeenCalledTimes(2);
            await (await openedSheet()).pressFooter('home-compute-key-cancel');
            await fill(page, AT_ONCE, '5');
            expect(modal.spies.show).toHaveBeenCalledTimes(3);
            expect(sent('providers/key/replace')).toEqual([]);
        });

        it('keeps a limit unsaved while the key is refused, and saves it with the next one', async () => {
            const { home, page } = await openProvider({});
            home.refuse('providers/key/replace', 409, 'home_compute_key_refused');
            await fill(page, AT_ONCE, '5');
            const refused = await openedSheet();
            await type(refused.screen, 'home-compute-key-input', 'wrong-key');
            await refused.save();
            await waitForHomeGovernance(() => expect(refused.screen.getTextContent()).toContain('homeGovernance.compute.refusedKey'));
            await refused.pressFooter('home-compute-key-cancel');
            expect(field(page, AT_ONCE).props.value).toBe('5');
            expect(ids(page)).not.toContain(`${AT_ONCE}.error`);

            home.allow('providers/key/replace');
            await enter(page);
            const sheet = await openedSheet();
            await type(sheet.screen, 'home-compute-key-input', 'boat-key-2');
            await sheet.save();
            await waitForHomeGovernance(() => expect(sheet.onClose).toHaveBeenCalled());
            expect(field(page, AT_ONCE).props.value).toBe('5');
            expect(ids(page)).not.toContain(`${AT_ONCE}.error`);
            // It is the saved value now: emptying the field is the next change.
            await fill(page, AT_ONCE, '');
            expect(modal.spies.show).toHaveBeenCalledTimes(3);
        });

        it('shows the other number too when somebody else saved one while the sheet was open', async () => {
            const { home, page } = await openProvider({});
            await fill(page, AT_ONCE, '5');
            const sheet = await openedSheet();
            home.meanwhile((row) => ({ ...row, entry: { ...row.entry, machinesAtOnce: 9 } }));
            await type(sheet.screen, 'home-compute-key-input', 'boat-key-2');
            await sheet.save();
            await appears(page, `${AT_ONCE}.error`);
            await sheet.pressFooter('home-compute-key-cancel');
            expect(page.getTextContent(page.findByTestId(`${AT_ONCE}.error`)!)).toContain('homeGovernance.compute.changedMeanwhile(value=9)');
            expect(field(page, AT_ONCE).props.value).toBe('5');
        });

        it('asks what happens to its computers, and closing the question changes nothing', async () => {
            const { page } = await openProvider({ running: 1, stopped: 2 });
            expect(page.getTextContent()).toContain('homeGovernance.compute.takeOutChoiceBody');
            expect(page.getTextContent()).not.toContain('homeGovernance.compute.takeOutBody');
            answer();
            await page.pressByTestIdAsync('home-compute-remove');
            await waitForHomeGovernance(() => expect(modal.spies.alertAsync).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining('homeGovernance.compute.takeOutProvider'), 'homeGovernance.compute.takeOutAsk(count=3)', [
                    expect.objectContaining({ text: LET_GO_ON }), expect.objectContaining({ text: `${DELETE}(count=3)`, style: 'destructive' }),
                    expect.objectContaining({ text: 'common.cancel', style: 'cancel' })]));
            await waitForHomeGovernance(() => expect(page.findByTestId('home-compute-remove')?.props.disabled).toBe(false));
            expect(modal.spies.confirm).not.toHaveBeenCalled();
            expect([...sent('providers/set'), ...sent('providers/remove')]).toEqual([]);
        });

        it('lets the computers go on with the change the state switch makes, and offers the deletion alone after it', async () => {
            const { page } = await openProvider({ running: 1 });
            answer(LET_GO_ON);
            await page.pressByTestIdAsync('home-compute-remove');
            await waitForHomeGovernance(() => expect(sent('providers/set')).toHaveLength(1));
            expect(sent('providers/set')[0].providers).toEqual([{ id, provider: boat.provider, state: 'draining' }]);
            await waitForHomeGovernance(() => expect(page.getTextContent()).toContain('homeGovernance.compute.takeOutBody'));
            expect(sent('providers/remove')).toEqual([]);
            modal.spies.confirm.mockResolvedValueOnce(false);
            await page.pressByTestIdAsync('home-compute-remove');
            await waitForHomeGovernance(() => expect(modal.spies.confirm).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining('homeGovernance.compute.takeOutProvider'), 'homeGovernance.compute.takeOutBody',
                { confirmText: 'homeGovernance.compute.takeOut', destructive: true }));
            expect(modal.spies.alertAsync).toHaveBeenCalledTimes(1);
        });

        it('deletes them now with the signed withdrawal, without a second question', async () => {
            const { page } = await openProvider({ running: 1 });
            answer(DELETE);
            await page.pressByTestIdAsync('home-compute-remove');
            await waitForHomeGovernance(() => expect(sent('providers/remove')).toHaveLength(1));
            expect(sent('providers/remove')[0]).toMatchObject({ expectedRevision: 3, providerId: id, withdrawal: { request: { accountId } } });
            expect(sent('providers/set')).toEqual([]);
            expect(modal.spies.confirm).not.toHaveBeenCalled();
        });

        it('says why letting them go on was refused', async () => {
            const { home, page } = await openProvider({ running: 1 });
            home.refuse('providers/set', 409, 'home_compute_deployment_locked');
            answer(LET_GO_ON);
            await page.pressByTestIdAsync('home-compute-remove');
            await waitForHomeGovernance(() => expect(modal.spies.alertAsync).toHaveBeenCalledTimes(2));
            expect(page.findByTestId('home-compute-remove')?.props.disabled).toBe(false);
        });

        it.each([['without computers', {}, 'active'], ['that already drains', { running: 1 }, 'draining']] as const)(
            'asks for the plain confirmation at a provider %s', async (_case, more, state) => {
                const { page } = await openProvider(more, state);
                modal.spies.confirm.mockResolvedValueOnce(false);
                await page.pressByTestIdAsync('home-compute-remove');
                await waitForHomeGovernance(() => expect(modal.spies.confirm).toHaveBeenCalledTimes(1));
                expect(modal.spies.alertAsync).not.toHaveBeenCalled();
                expect(sent('providers/remove')).toEqual([]);
            });
    });

    it('opens and stops a retained cloud computer with no deployment providers', async () => {
        const home = await openHome({ read: { isDeploymentLocked: true }, machines: [{
            managedId: 'retained', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
            providerId: 'removed-provider', size: 'large', since: Date.now() - 3_600_000,
            status: 'running', canStop: true,
        }] });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-empty');
        expect(sent('machines/list')).toEqual([]);
        await appears(page, 'home-compute-tab:running');
        await page.pressByTestIdAsync('home-compute-tab:running');
        await appears(page, 'home-compute-stop:retained');
        await page.pressByTestIdAsync('home-compute-stop:retained');
        await appears(page, 'home-compute-running-empty');
        expect(sent('machines/stop')).toEqual([{ managedId: 'retained' }]);
        await page.pressByTestIdAsync('home-compute-tab:providers');
        await appears(page, 'home-compute-empty');
    });

    it('shows Stop for a bound restart and a running computer', async () => {
        const machine = { accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
            providerId: 'first', size: 'large' as const, since: Date.now() - 2 * 3_600_000 };
        const home = await openHome({ read: { providers: twoProviders() }, machines: [
            { ...machine, managedId: 'unbound', status: 'starting', canStop: false },
            { ...machine, managedId: 'lost-create', status: 'starting', canStop: false },
            { ...machine, managedId: 'restart', status: 'starting', canStop: true },
            { ...machine, managedId: 'running', status: 'running', canStop: true },
        ] });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:running');
        await page.pressByTestIdAsync('home-compute-tab:running');
        for (const id of ['unbound', 'lost-create', 'restart', 'running']) {
            await appears(page, `home-compute-machine:${id}`);
        }
        expect(page.getTextContent()).toContain('Mia Chen');
        expect(page.getTextContent()).toContain('homeGovernance.compute.starting');
        expect(ids(page)).not.toContain('home-compute-stop:unbound');
        expect(ids(page)).not.toContain('home-compute-stop:lost-create');
        await appears(page, 'home-compute-stop:restart');
        await page.pressByTestIdAsync('home-compute-stop:running');
        await appears(page, 'home-compute-running-empty');
        expect(sent('machines/stop')).toEqual([{ managedId: 'running' }]);
    });

    describe('computers without a Happier record', () => {
        const DELETE = managedMachineActionEndpointPathV1('machines.managed.delete');
        const checkedAt = Date.now() - 12 * 60_000;
        const left = (nativeId: string) => ({ nativeId, managedId: `managed-${nativeId}` });
        const boatLeftovers = (more: Partial<HomeComputeConnectionInventoryV1> = {}): HomeComputeConnectionInventoryV1 =>
            ({ providerId: 'first', status: 'checked', lastCheckedAt: checkedAt, items: [left('sbx-one'), left('sbx-two')], ...more });
        async function openRunning(options: Parameters<typeof openHome>[0]) {
            const home = await openHome({ read: { providers: twoProviders() }, identity: 'srv_acme', ...options });
            const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
            await appears(page, 'home-compute-tab:running');
            await page.pressByTestIdAsync('home-compute-tab:running');
            return { home, page };
        }

        it('names the provider and the ID, asks first, and drops the row once it is deleted', async () => {
            const { home, page } = await openRunning({ inventory: [boatLeftovers()] });
            harness.answer(home.serverId, DELETE, { body: { kind: 'provider-inventory-deleted' } });
            await appears(page, 'home-compute-leftover:sbx-one');
            const row = page.getTextContent(page.findByTestId('home-compute-leftover:sbx-one')!);
            expect(row).toContain('Boat');
            expect(row).toContain('sbx-one');
            expect(row).toContain('homeGovernance.compute.lastLooked');
            // They are on, so the page doesn’t say that nothing is.
            expect(ids(page)).not.toContain('home-compute-running-empty');

            modal.spies.confirm.mockResolvedValueOnce(false);
            await page.pressByTestIdAsync('home-compute-leftover-delete:sbx-one');
            expect(modal.spies.confirm).toHaveBeenCalledExactlyOnceWith('homeGovernance.compute.leftoverDeleteTitle(provider=Boat)',
                expect.stringMatching(/sbx-one[^]*homeGovernance\.compute\.leftoverDeleteBody/), expect.objectContaining({ confirmText: 'common.delete', destructive: true }));
            expect(harness.requestsFor(DELETE)).toEqual([]);

            await page.pressByTestIdAsync('home-compute-leftover-delete:sbx-one');
            await waitForHomeGovernance(() => expect(ids(page)).not.toContain('home-compute-leftover:sbx-one'));
            expect(harness.requestsFor(DELETE).map(({ input }) => input)).toEqual([{ homeId: 'srv_acme', intent: 'delete', reviewedDependencies: true,
                providerInventory: { providerId: 'first', nativeId: 'sbx-one', managedId: 'managed-sbx-one' } }]);
            expect(ids(page)).toContain('home-compute-leftover:sbx-two');
            // The Home asked the person once; the Action doesn’t ask again.
            expect(modal.spies.confirm).toHaveBeenCalledTimes(2);
        });

        it('sends the signed Delete for the selected provider through the Home Action', async () => {
            const homeId = 'srv_compute_inventory';
            const accountId = 'account-ada';
            const brokerId = 'test-compute-broker';
            const providerId = '4a1a5a0e-3c5b-4b5e-9a53-0d2f2c2b7a11';
            const row = provider(providerId, boat);
            const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url') };
            const wrappingKey = { keyId: 'test-key',
                publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(13))).publicKey, 'base64url') };
            const { prepareInstalledBrokerEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
            const saved = await prepareInstalledBrokerEntry({ homeId, accountId, encryptionMode: 'e2ee', isCurrent: () => true, credentials }, {
                brokerId, wrappingKey, secret: 'boat-key', entry: { entryId: providerId, entryVersion: 1, authenticationModeId: 'token', destination: null,
                    ref: { service: boat.service, accountId: providerId }, settings: { rental: { authority: 'operator', provider: row.entry } } } });
            if (!saved) throw new Error('Expected the App to enroll the entry');
            const config = await import('@/sync/runtime/appConfig');
            const pin = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ ...config.loadAppConfig(), happierCloudBrokerPin: {
                v: 1, homeId, homeOrigin: 'https://acme.example', brokerId, wrappingKey, proofLifetimeMs: 55_000,
                callbackUrl: 'https://broker.example.test/oauth/callback', appCallbackUrl: 'happier://broker/callback',
            } });
            onTestFinished(() => { pin.mockRestore(); });

            const { home, page } = await openRunning({ identity: homeId, credentials, read: { brokerRequired: true, providers: [
                { ...row, entry: { ...row.entry, broker: { signedEntry: saved.signedEntry, entryDigest: saved.entryDigest } } }],
            }, inventory: [boatLeftovers({ providerId, items: [left('sbx-one')] })] });
            harness.answer(home.serverId, DELETE, { body: { kind: 'provider-inventory-deleted' } });
            await appears(page, 'home-compute-leftover:sbx-one');
            await page.pressByTestIdAsync('home-compute-leftover-delete:sbx-one');

            await waitForHomeGovernance(() => expect(harness.requestsFor(DELETE)).toHaveLength(1));
            const { brokerJob, ...target } = harness.requestsFor(DELETE)[0]!.input as { brokerJob: unknown };
            expect(target).toEqual({ homeId, intent: 'delete', reviewedDependencies: true,
                providerInventory: { providerId, nativeId: 'sbx-one', managedId: 'managed-sbx-one' } });
            expect(BrokerJobV1Schema.parse(brokerJob)).toMatchObject({ input: target, press: { request: {
                homeId, brokerId, requester: { accountId, sessionId: null }, entries: [{ entryDigest: saved.entryDigest }],
                actionId: 'machines.managed.delete',
            } } });
            await waitForHomeGovernance(() => expect(ids(page)).not.toContain('home-compute-leftover:sbx-one'));
        });

        it('keeps a pending delete through refresh and reopening, and offers Delete again when blocked', async () => {
            const { home, page } = await openRunning({ inventory: [boatLeftovers()] });
            const rowId = 'home-compute-leftover:sbx-one';
            const deleteId = 'home-compute-leftover-delete:sbx-one';
            const answerList = (deletion: 'pending' | 'native_delete_blocked') => harness.answer(home.serverId, `${PATH}/machines/list`, {
                body: { items: [], inventory: [boatLeftovers({ items: [{ ...left('sbx-one'), deletion }] })], nextCursor: null },
            });
            await appears(page, rowId);
            harness.answer(home.serverId, DELETE, { select: () => {
                answerList('pending');
                return { status: 409, body: { code: 'inventory_delete_pending' } };
            } });
            await page.pressByTestIdAsync(deleteId);
            const status = (view: Screen, label: string) => waitForHomeGovernance(() =>
                expect(view.getTextContent(view.findByTestId(rowId)!)).toContain(label));
            await status(page, 'homeGovernance.compute.deleting');
            expect(modal.spies.alertAsync).not.toHaveBeenCalled();
            await page.unmount();

            // Reopen with an empty client store, as on reload.
            resetHomeGovernanceEngineForTests();
            const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
            resetHomeGovernanceSnapshotsForTests();
            const reopened = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
            await appears(reopened, 'home-compute-tab:running');
            await reopened.pressByTestIdAsync('home-compute-tab:running');
            await status(reopened, 'homeGovernance.compute.deleting');
            harness.answer(home.serverId, DELETE, { select: () => {
                answerList('native_delete_blocked');
                return { status: 409, body: { code: 'native_delete_blocked' } };
            } });
            await reopened.pressByTestIdAsync(deleteId);
            await status(reopened, 'homeGovernance.compute.leftoverDeleteBlocked(provider=Boat)');
            expect(reopened.findByTestId(deleteId)).not.toBeNull();
            expect(harness.requestsFor(DELETE)).toHaveLength(2);
        });

        it.each([
            ['inventory_connection_unavailable', 503, 'homeGovernance.compute.leftoverNotConnected', true],
            ['inventory_resource_missing', 404, 'homeGovernance.compute.leftoverMissing', false],
            ['inventory_ownership_mismatch', 409, 'homeGovernance.compute.leftoverNotOurs(provider=Boat)', true],
            ['inventory_resource_recorded', 409, 'homeGovernance.compute.leftoverRecorded', false],
            ['permission_denied', 403, 'errors.permissionDenied', true],
            ['provider_unavailable', 503, 'homeGovernance.compute.refusedUnavailable', true],
        ] as const)('says why it was not deleted (%s)', async (code, status, sentence, stays) => {
            const { home, page } = await openRunning({ inventory: [boatLeftovers()] });
            harness.answer(home.serverId, DELETE, { status, body: { code } });
            await appears(page, 'home-compute-leftover:sbx-one');
            await page.pressByTestIdAsync('home-compute-leftover-delete:sbx-one');
            await waitForHomeGovernance(() => expect(modal.spies.alertAsync.mock.calls.at(-1)).toContain(sentence));
            await waitForHomeGovernance(() => expect(ids(page).includes('home-compute-leftover:sbx-one')).toBe(stays));
        });

        it('keeps the last computers of a provider it can’t reach, and says which it hasn’t looked at', async () => {
            const { page } = await openRunning({ inventory: [boatLeftovers({ status: 'unavailable' }),
                { providerId: 'second', status: 'pending', lastCheckedAt: null, items: [] }] });
            await appears(page, 'home-compute-leftover:sbx-one');
            expect(page.getTextContent(page.findByTestId('home-compute-leftovers-note:first')!)).toContain('homeGovernance.compute.leftoverUnreached(provider=Boat)');
            expect(page.getTextContent(page.findByTestId('home-compute-leftovers-note:second')!)).toContain('homeGovernance.compute.leftoverPending(provider=E2B)');
        });

        it('adds nothing when nothing is left over', async () => {
            const { page } = await openRunning({ inventory: [boatLeftovers({ items: [] })] });
            await appears(page, 'home-compute-running-empty');
            expect(ids(page).filter((id) => id.includes('leftover'))).toEqual([]);
        });

        it('lists the computers of a Home that doesn’t know about them', async () => {
            const { page } = await openRunning({ isOlder: true, machines: [{ managedId: 'running', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
                providerId: 'first', size: 'small', status: 'running', canStop: true, since: Date.now() }] });
            await appears(page, 'home-compute-stop:running');
            expect(ids(page)).not.toContain('home-compute-running-failed');
        });

        it('says that a recorded computer may not exist, and opens it at the provider', async () => {
            const { page } = await openRunning({ machines: [{ managedId: 'unsure', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
                providerId: 'first', size: 'small', status: 'starting', canStop: false, since: Date.now(),
                recovery: { reference: 'unsure', reason: 'provider_unavailable', consoleUrl: 'https://boat.example/sandboxes/unsure' } }] });
            await appears(page, 'home-compute-machine:unsure');
            const row = page.getTextContent(page.findByTestId('home-compute-machine:unsure')!);
            expect(row).toContain('homeGovernance.compute.existenceUnanswered(provider=Boat)');
            const open = vi.fn();
            vi.stubGlobal('open', open);
            try {
                await page.pressByTestIdAsync('home-compute-open:unsure');
                expect(open).toHaveBeenCalledWith('https://boat.example/sandboxes/unsure', '_blank', 'noopener,noreferrer');
            } finally { vi.unstubAllGlobals(); }
        });
    });

    it('refreshes the Running row and count on hosted settlement without refocus', async () => {
        const machine: HomeComputeMachineV1 = { managedId: 'running', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
            providerId: 'first', size: 'small', status: 'running', canStop: true, since: Date.now() };
        const providers = twoProviders();
        const home = await openHome({ read: { providers }, machines: [machine] });
        harness.answer(home.serverId, `${PATH}/machines/stop`, { select: () => {
            home.replaceMachines([{ ...machine, status: 'stopping', canStop: false }]);
            return { body: { ok: true } };
        } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        const runningLabel = () => page.findByTestId('home-compute-tab:running')?.props.accessibilityLabel;
        const wake = () => act(async () => {
            publishHomeAccountChangeWake(home.serverId, {
                t: 'account-change', changeKinds: ['account'], entityIds: [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1],
            }, 'socket');
        });
        try {
            await appears(page, 'home-compute-tab:running');
            expect(runningLabel()).toBe('homeGovernance.compute.running 1');
            await page.pressByTestIdAsync('home-compute-tab:running');
            await appears(page, 'home-compute-stop:running');
            await page.pressByTestIdAsync('home-compute-stop:running');
            await waitForHomeGovernance(() => expect(page.getTextContent()).toContain('homeGovernance.compute.stopping'));
            expect(sent('machines/stop')).toEqual([{ managedId: 'running' }]);

            home.replaceMachines([]);
            home.replaceProviders(providers.map((row) => ({ ...row, running: 0 })));
            await wake();
            await waitForHomeGovernance(() => expect(runningLabel()).toBe('homeGovernance.compute.running'));
            await appears(page, 'home-compute-running-empty');
            expect(ids(page)).not.toContain('home-compute-machine:running');

            await page.pressByTestIdAsync('home-compute-tab:providers');
            const listReads = sent('machines/list').length;
            home.replaceMachines([machine]);
            home.replaceProviders(providers);
            await wake();
            await waitForHomeGovernance(() => expect(runningLabel()).toBe('homeGovernance.compute.running 1'));
            expect(sent('machines/list')).toHaveLength(listReads);
        } finally {
            await page.unmount();
        }
    });

    it('refreshes the retained Running list when the operator comes back after another person stopped a computer', async () => {
        const home = await openHome({ read: { providers: twoProviders() }, machines: [{
            managedId: 'running', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
            providerId: 'first', size: 'small', status: 'running', canStop: true, since: Date.now(),
        }] });
        const tree = (focused: boolean) => <DestinationInstanceContext.Provider value={{
            tabId: 'compute', ref: { kind: 'settings', params: {} }, pathname: '/settings/home/compute',
            focused, visible: focused, isFocused: () => focused, stackOwned: true,
        }}><HomeAdministrationComputeScreen serverId={home.serverId} /></DestinationInstanceContext.Provider>;
        const page = await renderScreen(tree(true));
        await appears(page, 'home-compute-tab:running');
        await page.pressByTestIdAsync('home-compute-tab:running');
        await appears(page, 'home-compute-machine:running');
        expect(sent('machines/list')).toHaveLength(1);

        await page.update(tree(false));
        const summaryReads = sent('get').length;
        expect(summaryReads).toBeGreaterThan(0);
        home.replaceMachines([]);
        await act(async () => {
            publishHomeAccountChangeWake(home.serverId, {
                t: 'account-change', changeKinds: ['account'], entityIds: [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1],
            }, 'socket');
        });
        expect(sent('get')).toHaveLength(summaryReads);
        expect(sent('machines/list')).toHaveLength(1);
        await page.update(tree(true));
        await appears(page, 'home-compute-running-empty');
        expect(sent('machines/list')).toHaveLength(2);
        await waitForHomeGovernance(() => expect(sent('get')).toHaveLength(summaryReads + 1));
        expect(sent('machines/stop')).toEqual([]);
    });

    it.each([
        ['settlement', 2], ['return', 2], ['return', 20], ['in-flight More', 2],
    ] as const)('keeps the requested Running pages on %s with %i pages', async (scenario, pageCount) => {
        const first: HomeComputeMachineV1 = { managedId: 'first', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
            providerId: 'first', size: 'small', status: 'starting', canStop: false, since: Date.now() };
        const moreRows = Array.from({ length: pageCount - 1 }, (_, index) => ({
            ...first, managedId: `machine-${index + 2}`, status: 'running' as const, canStop: true,
        }));
        const cursors = [null, ...moreRows.map((row) => row.managedId)];
        const freshCursors = [null, ...moreRows.map((row) => `fresh-${row.managedId}`)];
        const home = await openHome({ read: { providers: twoProviders() } });
        const oldMore = createDeferred<void>();
        const refreshedMore = createDeferred<void>();
        const hiddenAnswer = createDeferred<void>();
        let settled = false;
        harness.answer(home.serverId, `${PATH}/machines/list`, { select: async input => {
            const { cursor = null } = input as { cursor?: string | null };
            const pageIndex = (settled ? freshCursors : cursors).indexOf(cursor);
            if (pageIndex === 0) {
                if (settled && scenario === 'return') await hiddenAnswer.promise;
                const current = settled ? { ...first, status: 'running', canStop: true } : first;
                return { body: { items: [current], nextCursor: (settled ? freshCursors : cursors)[1] } };
            }
            const row = moreRows[pageIndex - 1];
            if (settled && scenario !== 'return') await refreshedMore.promise;
            if (!settled && scenario === 'in-flight More') {
                await oldMore.promise;
                return { body: { items: [{ ...row, managedId: 'stale' }], nextCursor: null } };
            }
            const nextCursor = (settled ? freshCursors : cursors)[pageIndex + 1] ?? (scenario === 'return' ? 'last-page' : null);
            return { body: { items: [row], nextCursor } };
        } });
        const tree = (visible: boolean) => <DestinationInstanceContext.Provider value={{
            tabId: 'compute', ref: { kind: 'settings', params: {} }, pathname: '/settings/home/compute',
            focused: false, visible, isFocused: () => false, stackOwned: true,
        }}><HomeAdministrationComputeScreen serverId={home.serverId} /></DestinationInstanceContext.Provider>;
        const page = await renderScreen(tree(true));
        try {
            await appears(page, 'home-compute-tab:running');
            await page.pressByTestIdAsync('home-compute-tab:running');
            const more = 'home-compute-running-more';
            for (const row of moreRows) {
                await appears(page, more);
                await page.pressByTestIdAsync(more);
                if (scenario !== 'in-flight More') await appears(page, `home-compute-machine:${row.managedId}`);
            }
            const requestedCursors = () => sent('machines/list').map(input => input.cursor ?? null);
            expect(requestedCursors()).toEqual(cursors);

            settled = true;
            await act(async () => {
                publishHomeAccountChangeWake(home.serverId, {
                    t: 'account-change', changeKinds: ['account'], entityIds: [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1],
                }, 'socket');
            });
            if (scenario === 'return') {
                await waitForHomeGovernance(() => expect(requestedCursors()).toEqual([...cursors, null]));
                await page.update(tree(false));
                await act(async () => { hiddenAnswer.resolve(); });
                expect(requestedCursors()).toEqual([...cursors, null]);
                expect(ids(page)).not.toContain('home-compute-stop:first');
                for (const row of moreRows) expect(ids(page)).toContain(`home-compute-machine:${row.managedId}`);
                expect(page.findByTestId(more)?.props.disabled).toBe(true);
                await page.update(tree(true));
                await waitForHomeGovernance(() => expect(requestedCursors()).toEqual([...cursors, null, ...freshCursors]));
            } else {
                await waitForHomeGovernance(() => expect(requestedCursors()).toEqual([...cursors, ...freshCursors]));
                if (scenario === 'settlement') expect(ids(page)).toContain('home-compute-machine:machine-2');
                await act(async () => { refreshedMore.resolve(); });
            }
            await appears(page, 'home-compute-stop:first');
            if (scenario === 'in-flight More') await act(async () => { oldMore.resolve(); });
            for (const row of moreRows) expect(ids(page)).toContain(`home-compute-machine:${row.managedId}`);
            expect(ids(page)).not.toContain('home-compute-machine:stale');
            if (scenario === 'return') {
                expect(page.findByTestId(more)?.props.disabled).toBe(false);
                expect(requestedCursors()).toEqual([...cursors, null, ...freshCursors]);
            } else {
                expect(ids(page)).not.toContain(more);
            }
        } finally {
            oldMore.resolve();
            refreshedMore.resolve();
            hiddenAnswer.resolve();
            await page.unmount();
        }
    });

    it('skips a Running list read for an unrelated Account settings document update', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:running');
        await page.pressByTestIdAsync('home-compute-tab:running');
        await appears(page, 'home-compute-running-empty');
        await act(async () => {
            publishHomeAccountChangeWake(home.serverId, { t: 'account-settings-changed', settingsVersion: 4 }, 'socket',
                undefined, undefined, { changedAccountSettingsKeys: ['tabBarSize'] });
            publishHomeAccountChange(home.serverId, ['self'], {
                changeKinds: ['account'], feedPageConsumed: true, settingsDocumentChange: 'only',
                managedMachineInventoryAffect: false,
            });
        });
        expect(sent('machines/list')).toHaveLength(1);
    });

    it('appends the paying Team to the Running row subtitle', async () => {
        const machine: Omit<HomeComputeMachineV1, 'managedId'> = { accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
            providerId: 'first', size: 'small', status: 'running', canStop: true, since: Date.now() };
        const home = await openHome({ read: { providers: twoProviders() }, machines: [
            { ...machine, managedId: 'personal' },
            { ...machine, managedId: 'team-funded', teamName: 'Research' },
        ] });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:running');
        await page.pressByTestIdAsync('home-compute-tab:running');
        await appears(page, 'home-compute-machine:personal');
        await appears(page, 'home-compute-machine:team-funded');
        const subtitle = (id: string) => page.tree.findAll(node => node.props?.testID === `home-compute-machine:${id}` && node.props?.subtitle)[0]!.props.subtitle;
        expect(subtitle('personal')).toMatch(/^Boat · /);
        expect(subtitle('team-funded')).toBe(`${subtitle('personal')} · Research`);
    });

    it('says that a computer is being deleted, with nothing left to stop', async () => {
        const home = await openHome({ read: { providers: twoProviders() }, machines: [{ managedId: 'm1', accountId: 'mia', profile: accountDisplayProfileFixture('Mia Chen'),
            providerId: 'first', size: 'large', status: 'deleting', canStop: false, since: Date.now() - 2 * 3_600_000 }] });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:running');
        await page.pressByTestIdAsync('home-compute-tab:running');
        await appears(page, 'home-compute-machine:m1');
        expect(page.getTextContent()).toContain('homeGovernance.compute.deleting');
        expect(page.findByTestId('home-compute-stop:m1')).toBeNull();
    });

    it('saves who may start computers and what each person gets', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:access');
        await page.pressByTestIdAsync('home-compute-tab:access');
        expect(ids(page)).not.toContain('home-compute-open-plans');
        await fill(page, 'home-compute-person-hours.input', '40');
        await waitForHomeGovernance(() => expect(sent('access/set')).toHaveLength(1));
        await page.pressByTestIdAsync('home-compute-who:nobody');
        await waitForHomeGovernance(() => expect(sent('access/set')).toHaveLength(2));
        expect(sent('access/set').at(-1)).toEqual({ expectedRevision: 4, access: { who: 'nobody', standardHoursPerPersonPerMonth: 40 } });
        await waitForHomeGovernance(() => expect(ids(page)).not.toContain('home-compute-person-hours'));
    });

    it('lets chosen people and Teams start computers, and takes one away again', async () => {
        const home = await openHome({ teamsEnabled: true, read: { providers: twoProviders(), access: { who: 'everyone', accountIds: ['gone'] } } });
        await harness.selectHomes([home.serverId]);
        harness.answer(home.serverId, '/v1/home/accounts/list', { body: { items: [
            homeAccountRowFixture('mia', { profile: accountDisplayProfileFixture('Mia Chen') })], nextCursor: null } });
        harness.answer(home.serverId, '/v1/home/accounts/get', { status: 404, body: { error: 'home_account_not_found' } });
        harness.answer(home.serverId, '/v1/teams/list', { body: { items: [teamSummaryFixture({ id: 'research', name: 'Research' })], nextCursor: null } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:access');
        await page.pressByTestIdAsync('home-compute-tab:access');
        expect(ids(page)).not.toContain('home-compute-chosen-add');
        await page.pressByTestIdAsync('home-compute-who:selected');
        await appears(page, 'home-compute-chosen:gone');
        // Somebody who left the Home still has a row, so that it can be taken away.
        await waitForHomeGovernance(() => expect(page.getTextContent(page.findByTestId('home-compute-chosen:gone')!)).toContain('homeGovernance.compute.chosenGone'));
        await page.pressByTestIdAsync('home-compute-chosen-add');
        const { component: Picker, props } = modal.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<any>; props: object };
        const picker = await renderScreen(<Picker {...props} onClose={vi.fn()} setChrome={vi.fn()} />);
        await appears(picker, 'home-compute-pick:mia');
        await appears(picker, 'home-compute-pick:research');
        await picker.pressByTestIdAsync('home-compute-pick:mia');
        await appears(page, 'home-compute-chosen:mia');
        await picker.pressByTestIdAsync('home-compute-pick:research');
        await appears(page, 'home-compute-chosen:research');
        await page.pressByTestIdAsync('home-compute-chosen-remove:gone');
        await waitForHomeGovernance(() => expect(ids(page)).not.toContain('home-compute-chosen:gone'));
        expect(sent('access/set').map(({ access }) => access)).toEqual([
            { who: 'selected', accountIds: ['gone'] },
            { who: 'selected', accountIds: ['gone', 'mia'] },
            { who: 'selected', accountIds: ['gone', 'mia'], teamIds: ['research'] },
            { who: 'selected', accountIds: ['mia'], teamIds: ['research'] },
        ]);
        expect(page.getTextContent()).toContain('homeGovernance.compute.chosenRemoved');
    });

    it('loads the next roster page each time the audience picker reaches the end', async () => {
        const home = await openHome({ read: { providers: twoProviders(), access: { who: 'selected' } } });
        await harness.selectHomes([home.serverId]);
        harness.answer(home.serverId, '/v1/home/accounts/list', { select: input => {
            const { cursor } = HomeAccountListInputV1Schema.parse(input);
            if (cursor === undefined) return { body: { items: [homeAccountRowFixture('mia')], nextCursor: 'page-2' } };
            if (cursor === 'page-2') return { body: { items: [homeAccountRowFixture('ada')], nextCursor: 'page-3' } };
            if (cursor === 'page-3') return { body: { items: [homeAccountRowFixture('kai')], nextCursor: null } };
            throw new Error(`Unexpected roster cursor ${cursor}`);
        } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:access');
        await page.pressByTestIdAsync('home-compute-tab:access');
        await page.pressByTestIdAsync('home-compute-chosen-add');
        const modalContent = modal.spies.show.mock.calls.at(-1)?.[0];
        if (!modalContent) throw new Error('The audience picker did not open');
        const { component: Picker, props } = modalContent;
        const picker = await renderScreen(<Picker {...props} onClose={vi.fn()} setChrome={vi.fn()} />);
        const reachEnd = () => act(async () => {
            const onEndReached = legendListState.props?.onEndReached;
            if (!onEndReached) throw new Error('The picker has no end-of-list handler');
            onEndReached();
        });
        await appears(picker, 'home-compute-pick:mia');
        await reachEnd();
        await appears(picker, 'home-compute-pick:ada');
        await reachEnd();
        await appears(picker, 'home-compute-pick:kai');
        expect(ids(picker)).toContain('home-compute-pick:mia');
    });

    it('keeps the choice as it was when the Home refuses it', async () => {
        const home = await openHome({ read: { providers: twoProviders() } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:access');
        await page.pressByTestIdAsync('home-compute-tab:access');
        home.refuse('access/set', 403, 'home_governance_forbidden');
        await page.pressByTestIdAsync('home-compute-who:nobody');
        await waitForHomeGovernance(() => expect(modal.spies.alertAsync).toHaveBeenCalledOnce());
        expect(ids(page)).toContain('home-compute-person-hours');
    });

    it('says the hours each plan gives where plans decide, 0 as 0', async () => {
        const home = await openHome({ read: { providers: twoProviders(), plansDecide: true } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        const hours = (id: string) => page.getTextContent(page.findByTestId(`home-compute-plan-hours:${id}`)!);
        harness.answer(home.serverId, '/v1/plans', { status: 503, body: { error: 'unavailable' } });
        await appears(page, 'home-compute-tab:access');
        await page.pressByTestIdAsync('home-compute-tab:access');
        await appears(page, 'home-compute-plan-hours-failed');
        const plans = homePlansFixture({ planIds: ['pro'], limits: { pro: { cloudComputerHoursPerMonth: 40 } } });
        harness.answer(home.serverId, '/v1/plans', { body: { ...plans, baseLimits: { ...plans.baseLimits, cloudComputerHoursPerMonth: 0 } } });
        await page.pressByTestIdAsync('home-compute-plan-hours-failed-retry');
        await appears(page, 'home-compute-plan-hours:pro');
        expect(hours('pro')).toContain('cloudComputers.planHours(hours=40)');
        expect(hours('free')).toContain('cloudComputers.planHours(hours=0)');
        expect(ids(page)).toContain('home-compute-open-plans');
    });

    it('shows zero hours for a null plan allowance without Intl.NumberFormat', async () => {
        const plans = homePlansFixture({ planIds: ['pro'], limits: { pro: { cloudComputerHoursPerMonth: null } } });
        const intl = Intl;
        vi.stubGlobal('Intl', Object.create(intl, { NumberFormat: { value: undefined } }));
        try {
            const page = await renderScreen(<HomeComputePlanHourRows plans={plans} />);
            const planHours = page.findByTestId('home-compute-plan-hours:pro');
            expect(planHours).not.toBeNull();
            expect(page.getTextContent(planHours!)).toContain('cloudComputers.planHours(hours=0)');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each([false, true])('links to Plans when the catalogue controls access (paid=%s)', async (paid) => {
        const home = await openHome({ paid, read: { providers: twoProviders(), plansDecide: true } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-tab:access');
        await page.pressByTestIdAsync('home-compute-tab:access');
        await appears(page, 'home-compute-plans-decide');
        await appears(page, 'home-compute-open-plans');
        await page.pressByTestIdAsync('home-compute-open-plans');
        expect(routerBoundary.push).toHaveBeenLastCalledWith(`/settings/home/${home.serverId}/plans`);
        expect(ids(page)).not.toContain('home-compute-who');
    });

    it('asks the Home nothing for an administrator who is not an owner', async () => {
        const home = await openHome({ role: 'admin' });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-forbidden');
        expect(sent('get')).toEqual([]);
    });

    it('shows what the deployment set and changes none of it', async () => {
        const home = await openHome({ read: { providers: twoProviders(), isDeploymentLocked: true } });
        const page = await renderScreen(<HomeAdministrationComputeScreen serverId={home.serverId} />);
        await appears(page, 'home-compute-locked');
        expect(ids(page)).toContain('home-compute-provider:first');
        expect(ids(page)).not.toContain('home-compute-add');
        expect(ids(page)).not.toContain('home-compute-provider:first.grip');
    });
});
