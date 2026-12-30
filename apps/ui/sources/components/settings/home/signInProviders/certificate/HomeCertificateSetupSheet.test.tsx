import * as React from 'react';
import { act } from 'react-test-renderer';
import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    homeGovernanceProjectionFixture,
    homeReachabilityFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { installSettingsViewCommonModuleMocks } from '../../../settingsViewTestHelpers';

const routerPush = vi.hoisted(() => vi.fn());
installSettingsViewCommonModuleMocks({
    storage: 'real',
    // The flow sheet is a custom modal: the boundary renders it beside the page, as the app's modal host does.
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ confirmResult: true, renderCustomModals: true }).module;
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ params: () => ({}), navigation: { setOptions: () => undefined }, router: { push: routerPush, replace: vi.fn(), dismissTo: vi.fn() } }).module;
    },
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { HomeAdministrationSignInProvidersScreen } = await import('../HomeAdministrationSignInProvidersScreen');
const { Modal, ModalProvider } = await import('@/modal');
const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
const { storage } = await import('@/sync/domains/state/storage');
let restorePopoverGlobals: (() => void) | undefined;

const MTLS = 'HAPPIER_FEATURE_AUTH_MTLS__';
const ROW = 'home-sign-in-platform:certificate';
const SHEET = 'home-certificate-setup';

/** A Home that has never set certificates up: every certificate key at its default, the method off. */
const notSetUp = (overrides: Readonly<Record<string, Partial<HomeSettingEntryV1>>> = {}) => Object.entries({
    [`${MTLS}IDENTITY_SOURCE`]: { value: 'san_email', declaration: { type: 'enum', section: 'features', group: 'mtls', bounds: { values: ['san_email', 'fingerprint'] } } },
    [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: false, declaration: { type: 'boolean', section: 'features', group: 'mtls' } },
    [`${MTLS}AUTO_PROVISION`]: { value: false, declaration: { type: 'boolean', section: 'features', group: 'mtls' } },
    [`${MTLS}ALLOWED_ISSUERS`]: { declaration: { type: 'string', section: 'features', group: 'mtls' } },
    HAPPIER_SERVER_TRUST_PROXY: { apply: 'restart', applied: { value: null, pending: false }, declaration: { type: 'string', section: 'server' } },
} satisfies Record<string, Partial<HomeSettingEntryV1>>).map(([key, base]) => homeSettingEntryFixture(key, { ...base, ...overrides[key] } as Partial<HomeSettingEntryV1>));

function governanceWithCertificate() {
    const projection = homeGovernanceProjectionFixture();
    projection.authenticationOptions = {
        ...projection.authenticationOptions,
        methods: [...projection.authenticationOptions.methods, { id: 'mtls', actions: [{ id: 'login', enabled: false, mode: 'either' }] }],
    };
    return projection;
}

async function openSetup(url: string, revision: number) {
    const serverId = await harness.addHome({ name: 'Harbor', serverUrl: url, accountId: 'owner-1' });
    harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
    harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision, entries: notSetUp() }) });
    const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
    expect(screen.getTextContent()).toContain('homeGovernance.certificate.stateNotSetUp');
    await screen.pressByTestIdAsync(`${ROW}.header`);
    // Not set up yet: the card offers Set up, not its settings.
    expect(screen.findByTestId(`${ROW}.section:gateway`)).toBeNull();
    await screen.pressByTestIdAsync(`${ROW}.set-up`);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${SHEET}.ready`)).not.toBeNull());
    return { serverId, screen };
}

beforeEach(async () => {
    standardCleanup();
    routerPush.mockReset();
    resetHomeGovernanceEngineForTests();
    resetHomeGovernanceSnapshotsForTests();
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    await harness.reset();
    restorePopoverGlobals = withPopoverWebGlobals();
});
afterEach(() => {
    standardCleanup();
    storage.getState().clearProfileScope();
    restorePopoverGlobals?.();
    restorePopoverGlobals = undefined;
});

describe('Certificate first setup', () => {
    it.each(['inferred', 'home'] as const)('uses the %s address source when turning direct connections off on Your gateway', async (source) => {
        const { HomeCertificateSectionScreen } = await import('./HomeCertificateSectionScreen');
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://gateway-iroh.example', accountId: 'owner-1' });
        if (source === 'home') await harness.setActionPolicy(serverId, 'home.reachability.iroh.set', 'ui', 'allowed');
        const reach = homeReachabilityFixture({ publicAddress: { url: 'https://gateway-iroh.example', source } });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ entries: notSetUp() }) });
        harness.answer(serverId, '/v1/home/reachability/get', { body: reach });
        const screen = await renderScreen(<ModalProvider><HomeCertificateSectionScreen serverId={serverId} section="gateway" /></ModalProvider>);
        const id = 'home-certificate-page:gateway.body.iroh-switch';
        await waitForHomeGovernance(() => expect(screen.findByTestId(id)).not.toBeNull());
        const control = screen.findByTestId(id);
        expect(control?.props.disabled).toBe(source === 'inferred');
        const action = '/v1/home/reachability/iroh/set';
        if (source === 'home') {
            harness.answer(serverId, action, { body: { ...reach, iroh: { ...reach.iroh, mode: 'disabled', state: 'retired', endpointId: null } } });
            await act(async () => { await control?.props.onValueChange(false); });
            await waitForHomeGovernance(() => expect(harness.requestsFor(action).map(({ input }) => input)).toEqual([{ mode: 'disabled' }]));
            expect(screen.findByTestId(id)?.props.value).toBe(false);
        } else {
            expect(screen.getTextContent()).toContain('homeGovernance.reach.irohNeedsAddressHint');
            expect(harness.requestsFor(action)).toHaveLength(0);
        }
    });

    it('walks the steps without writing, needs the gateway’s address, and saves once at Save and continue', async () => {
        const { serverId, screen } = await openSetup('https://harbor-certificate-setup.example', 4);
        harness.answer(serverId, '/v1/home/settings/set', {
            body: homeSettingsProjectionFixture({
                revision: 5,
                entries: notSetUp({
                    [`${MTLS}IDENTITY_SOURCE`]: { value: 'fingerprint', source: 'home' },
                    [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
                    HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: null, pending: true } },
                }),
            }),
        });

        await screen.pressByTestIdAsync(`${SHEET}.continue`);
        // Which gateway: no address yet, so the setup cannot go on, and says why.
        expect(screen.findByTestId(`${SHEET}.trust`)).not.toBeNull();
        expect(screen.findByTestId(`${SHEET}.continue`)?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.setupTrustNeedsAddress');
        // What the step needs comes first; the optional issuers are last.
        const step = screen.getTextContent();
        const at = ['trustedProxies', 'forwardedTrustChoice', 'onlyTheseIssuers'].map((key) => step.indexOf(`homeGovernance.certificate.${key}`));
        expect(at).not.toContain(-1);
        expect(at).toEqual([...at].sort((a, b) => a - b));
        await screen.pressByTestIdAsync(`${SHEET}.trust.proxies.add`);
        // A network range is what the server refuses for certificates: the setup says what to enter instead.
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, '10.20.0.0/16'); });
        expect(screen.findByTestId(`${SHEET}.continue`)?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.setupTrustNeedsSingleAddress');
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, '10.20.0.4'); });
        // Naming the gateway is the yes to its certificates: nothing else to turn on.
        const trust = () => screen.findByTestId(`${SHEET}.trust.forwarded-trust`)?.props;
        expect(trust()?.value).toBe(true);
        expect(screen.findByTestId(`${SHEET}.continue`)?.props.disabled).not.toBe(true);
        // Turned off by hand it stays off, also while the address is edited, and the step says what is missing.
        await act(async () => { trust()?.onValueChange(false); });
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, ''); });
        expect(trust()?.value).toBe(false);
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, '10.20.0.5'); });
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, '10.20.0.4'); });
        expect(trust()?.value).toBe(false);
        expect(screen.findByTestId(`${SHEET}.continue`)?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.setupTrustNeedsForwarded(choice=homeGovernance.certificate.forwardedTrustChoice)');
        await act(async () => { trust()?.onValueChange(true); });
        expect(screen.findByTestId(`${SHEET}.continue`)?.props.disabled).not.toBe(true);
        await screen.pressByTestIdAsync(`${SHEET}.continue`);

        await screen.pressByTestIdAsync(`${SHEET}.recognise.source:fingerprint`);
        await screen.pressByTestIdAsync(`${SHEET}.continue`);
        expect(screen.findByTestId(`${SHEET}.opening`)).not.toBeNull();
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);

        await screen.pressByTestIdAsync(`${SHEET}.save`);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([{
                expectedRevision: 4,
                values: {
                    HAPPIER_SERVER_TRUST_PROXY: '10.20.0.4',
                    [`${MTLS}IDENTITY_SOURCE`]: 'fingerprint',
                    [`${MTLS}TRUST_FORWARDED_HEADERS`]: true,
                },
            }]);
            // Step 5 reads back what was saved.
            expect(screen.findByTestId(`${SHEET}.summary.proxies`)?.props.children).toBe('10.20.0.4');
            expect(screen.findByTestId(`${SHEET}.summary.forwarded-trust`)?.props.children).toBe('common.on');
        });
        expect(screen.findByTestId(`${SHEET}.save`)).toBeNull();
        expect(screen.findByTestId(`${SHEET}.finish`)).not.toBeNull();
        expect(screen.findByTestId('home-runtime-pending-restart')).not.toBeNull();
        expect(screen.findByTestId(`${SHEET}.test.test`)).toBeNull();
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(0);
    });

    it('records the way it recognises people even when nobody changed it', async () => {
        const { serverId, screen } = await openSetup('https://harbor-certificate-setup-default.example', 4);
        harness.answer(serverId, '/v1/home/settings/set', { body: homeSettingsProjectionFixture({ revision: 5, entries: notSetUp() }) });
        await screen.pressByTestIdAsync(`${SHEET}.continue`);
        await screen.pressByTestIdAsync(`${SHEET}.trust.proxies.add`);
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, '10.20.0.4'); });
        await screen.pressByTestIdAsync(`${SHEET}.continue`);
        // Nothing to confirm on the way: Save does it.
        expect(screen.findByTestId(`${SHEET}.recognise.confirm`)).toBeNull();
        await screen.pressByTestIdAsync(`${SHEET}.continue`);
        await screen.pressByTestIdAsync(`${SHEET}.save`);
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/home/settings/set').map((request) => request.input)).toEqual([{
            expectedRevision: 4,
            values: {
                HAPPIER_SERVER_TRUST_PROXY: '10.20.0.4',
                [`${MTLS}IDENTITY_SOURCE`]: 'san_email',
                [`${MTLS}TRUST_FORWARDED_HEADERS`]: true,
            },
        }]));
    });

    it('offers the restart remedy until the fixed certificate method can be tested against applied proxies', async () => {
        const serverId = await harness.addHome({
            name: 'Harbor', serverUrl: 'https://harbor-fixed-certificate.example', accountId: 'owner-1', serverIdentityId: 'srv_harbor-fixed-certificate',
        });
        const projection = governanceWithCertificate();
        projection.authenticationOptions = {
            ...projection.authenticationOptions,
            methods: projection.authenticationOptions.methods.map(method => method.id === 'mtls' ? {
                ...method,
                fixedBy: `${MTLS}ENABLED`,
                actions: [{ id: 'connect', enabled: true, mode: 'keyed' }],
            } : method),
        };
        harness.answer(serverId, '/v1/home/governance/get', { body: projection });
        function answerSettings(pending: boolean) {
            harness.answer(serverId, '/v1/home/settings/get', {
                body: homeSettingsProjectionFixture({ revision: 3, entries: notSetUp({
                    [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: true, source: 'home' },
                    HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: {
                        value: pending ? '10.20.0.3' : '10.20.0.4', pending,
                    } },
                }) }),
            });
        }
        async function reopen() {
            const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${ROW}.header`);
            return screen;
        }
        answerSettings(true);
        const pending = await reopen();
        await waitForHomeGovernance(() => expect(pending.findByTestId('home-runtime-pending-restart')).not.toBeNull());
        expect(pending.findByTestId(`${ROW}.test`)).toBeNull();
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(0);

        await pending.unmount();
        resetHomeSettingsEngineForTests();
        resetHomeSettingsSnapshotsForTests();
        answerSettings(false);
        const running = await reopen();
        await waitForHomeGovernance(() => expect(running.findByTestId(`${ROW}.test`)).not.toBeNull());
        expect(running.findByTestId('home-runtime-pending-restart')).toBeNull();
        harness.answer(serverId, '/v1/home/mtls/test', { body: { status: 'recognized', identity: { displayName: 'Ana' }, eligibility: 'existing' } });
        await running.pressByTestIdAsync(`${ROW}.test`);
        await waitForHomeGovernance(() => expect(running.getTextContent()).toContain('homeGovernance.certificate.testRecognisedTitle'));
        expect(harness.requestsFor('/v1/home/mtls/test')).toHaveLength(1);
    });

    it('reopens the gateway settings after forwarded certificate trust is saved off', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-trust-off.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', {
            body: homeSettingsProjectionFixture({ revision: 3, entries: notSetUp({
                [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: false, source: 'home' },
                HAPPIER_SERVER_TRUST_PROXY: { value: '10.20.0.4', source: 'home', applied: { value: '10.20.0.4', pending: false } },
            }) }),
        });
        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        expect(screen.findByTestId(`${ROW}.section:gateway`)).not.toBeNull();
        expect(screen.findByTestId(`${ROW}.set-up`)).toBeNull();
    });

    it('stops at the gateway step when the deployment turns forwarded certificates off', async () => {
        const serverId = await harness.addHome({ name: 'Harbor', serverUrl: 'https://harbor-certificate-setup-fixed.example', accountId: 'owner-1' });
        harness.answer(serverId, '/v1/home/governance/get', { body: governanceWithCertificate() });
        harness.answer(serverId, '/v1/home/settings/get', { body: homeSettingsProjectionFixture({ revision: 3, entries: notSetUp({
            [`${MTLS}TRUST_FORWARDED_HEADERS`]: { value: false, fixed: true },
        }) }) });
        const screen = await renderScreen(<ModalProvider><HomeAdministrationSignInProvidersScreen serverId={serverId} /></ModalProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${ROW}.header`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${ROW}.header`);
        await screen.pressByTestIdAsync(`${ROW}.set-up`);
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${SHEET}.ready`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${SHEET}.continue`);
        await screen.pressByTestIdAsync(`${SHEET}.trust.proxies.add`);
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, '10.20.0.4'); });

        expect(screen.findByTestId(`${SHEET}.continue`)?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('homeGovernance.certificate.setupTrustFixedOff');
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
    });

    it('asks before closing with unsaved answers, and Discard ends the draft without a write', async () => {
        const { screen } = await openSetup('https://harbor-certificate-setup-close.example', 2);
        const show = vi.mocked(Modal.show);
        const config = show.mock.calls.at(-1)?.[0];
        const guard = config?.onDismissRequest;
        expect(guard).toBeTypeOf('function');
        // Untouched: closes at once, asking nothing.
        const alert = vi.mocked(Modal.alert);
        alert.mockClear();
        await expect(Promise.resolve(guard?.('shared'))).resolves.toBe(true);
        expect(alert).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync(`${SHEET}.continue`);
        await screen.pressByTestIdAsync(`${SHEET}.trust.proxies.add`);
        await act(async () => { screen.changeTextByTestId(`${SHEET}.trust.proxies.item.0`, '10.20.0.4'); });

        alert.mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        });
        await expect(Promise.resolve(guard?.('shared'))).resolves.toBe(false);
        expect(alert).toHaveBeenCalledOnce();

        alert.mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'destructive')?.onPress?.();
        });
        let allowed: boolean | void = undefined;
        await act(async () => { allowed = await guard?.('shared'); });
        expect(allowed).toBe(true);
        // The draft is gone with it: a second close asks nothing.
        alert.mockClear();
        await expect(Promise.resolve(guard?.('shared'))).resolves.toBe(true);
        expect(alert).not.toHaveBeenCalled();
        expect(harness.requestsFor('/v1/home/settings/set')).toHaveLength(0);
    });
});
