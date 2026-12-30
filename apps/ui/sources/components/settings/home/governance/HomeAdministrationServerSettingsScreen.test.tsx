import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import type { HomeSettingEntryV1, HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';

/**
 * Imported from their own testkit modules rather than the `@/dev/testkit` barrel, for the reason
 * `HomeAdministrationTeamsScreen.test.tsx` gives: the barrel binds the real transports before the
 * Home boundaries are installed.
 */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    homeGovernanceProjectionFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { homeAdministrationFeaturesPath } from './homeAdministrationRoutes';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

const routerPush = vi.hoisted(() => vi.fn());
const routeParams = vi.hoisted(() => ({ value: {} as Record<string, string> }));

installSettingsViewCommonModuleMocks({
    storage: 'real',
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ confirmResult: true }).module;
    },
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: vi.fn(), setParams: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn(), addListener: vi.fn(() => () => {}) }),
        useLocalSearchParams: () => routeParams.value,
    }),
});

// Only the network and the device credential store are replaced; the Action executor, strict
// schemas, the registry codec and the page's row logic are the production ones.
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } = await import("@/sync/api/capabilities/serverFeaturesClient");
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const SETTINGS_GET = '/v1/home/settings/get';
const SETTINGS_SET = '/v1/home/settings/set';

type RenderedNode = Readonly<{ children: ReadonlyArray<RenderedNode | string> | null }>;

function textUnder(node: RenderedNode | null): string {
    if (!node?.children) return '';
    return node.children.map((child) => (typeof child === 'string' ? child : textUnder(child))).join('|');
}

/** Registry-declared entries as a current Home projects them (with their declaration). */
const metricsPort = (overrides?: Partial<HomeSettingEntryV1>): HomeSettingEntryV1 => homeSettingEntryFixture('METRICS_PORT', {
    value: 9090,
    apply: 'restart',
    declaration: { type: 'int', section: 'server', group: 'monitoring', default: 9090, bounds: { min: 0, max: 65535 } },
    applied: { value: 9090, pending: false },
    ...overrides,
});
const listenPort = (): HomeSettingEntryV1 => homeSettingEntryFixture('PORT', {
    value: 3005,
    apply: 'restart',
    declaration: { type: 'int', section: 'server', group: 'process', default: 3005, bounds: { min: 1, max: 65535 } },
    applied: { value: 3005, pending: false },
});
const metricsEnabled = (): HomeSettingEntryV1 => homeSettingEntryFixture('HAPPIER_SELF_HOST_LOG_DIR', {
    value: null,
    declaration: { type: 'string', section: 'server', group: 'logging' },
});
const authDiagnostics = (): HomeSettingEntryV1 => homeSettingEntryFixture('HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS', {
    value: false,
    declaration: { type: 'boolean', section: 'server', group: 'logging', default: false },
});
const redisUrl = (overrides?: Partial<HomeSettingEntryV1>): HomeSettingEntryV1 => homeSettingEntryFixture('REDIS_URL', {
    value: null,
    apply: 'restart',
    secretSet: false,
    declaration: { type: 'string', section: 'server', group: 'sockets' },
    applied: { value: null, pending: false },
    ...overrides,
});
const presenceTick = (): HomeSettingEntryV1 => homeSettingEntryFixture('HAPPIER_PRESENCE_TIMEOUT_TICK_MS', {
    value: 1000,
    apply: 'restart',
    declaration: { type: 'int', section: 'server', group: 'presence', default: 1000, bounds: { min: 1 } },
    applied: { value: 1000, pending: false },
});
const databaseUrl = (): HomeSettingEntryV1 => homeSettingEntryFixture('DATABASE_URL', {
    value: null,
    source: 'deployment',
    fixed: true,
    editable: 'bootstrap',
    apply: 'restart',
    secretSet: true,
    readOnlyReason: 'Read before the database opens.',
    declaration: { type: 'string', section: 'server', group: 'database', readOnlyReason: 'before_database' },
});
const emailHost = (): HomeSettingEntryV1 => homeSettingEntryFixture('HAPPIER_AUTH_EMAIL_SMTP_HOST', {
    value: 'smtp.example.com',
    source: 'home',
    declaration: { type: 'string', section: 'email' },
});

function serverProjection(overrides?: Partial<HomeSettingsProjectionV1>): HomeSettingsProjectionV1 {
    return homeSettingsProjectionFixture({
        revision: 7,
        startedAt: '2026-09-27T08:00:00.000Z',
        entries: [listenPort(), metricsPort(), metricsEnabled(), authDiagnostics(), redisUrl(), presenceTick(), databaseUrl(), emailHost()],
        ...overrides,
    });
}

async function addHome(): Promise<string> {
    const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example' });
    harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
    return home;
}

async function renderServerSettings(serverId: string) {
    const { HomeAdministrationServerSettingsScreen } = await import('./HomeAdministrationServerSettingsScreen');
    const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
    resetHomeGovernanceEngineForTests();
    const screen = await renderScreen(<HomeAdministrationServerSettingsScreen serverId={serverId} />);
    await waitForHomeGovernance(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-server-setting:METRICS_PORT');
    });
    return screen;
}

async function typeAndLeave(screen: Awaited<ReturnType<typeof renderServerSettings>>, testID: string, text: string) {
    await act(async () => {
        screen.findByTestId(testID)?.props.onChangeText(text);
    });
    await act(async () => {
        screen.findByTestId(testID)?.props.onBlur();
    });
}

beforeEach(async () => {
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    resetHomeGovernanceSnapshotsForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
});

afterEach(() => {
    standardCleanup();
    routeParams.value = {};
});

describe('HomeAdministrationServerSettingsScreen', { timeout: 180_000 }, () => {
    it('mounts the S3 region when reached from the settings search declaration on a local-files Home', async () => {
        const { HOME_SERVER_SETTINGS } = await import('./homeServerSettings');
        const { homeAdministrationServerSettingsPath } = await import('./homeAdministrationRoutes');
        const { buildSettingHref } = await import('@/components/settings/catalog/settingDeclarations');
        const home = await addHome();
        const path = homeAdministrationServerSettingsPath(home);
        const href = buildSettingHref(HOME_SERVER_SETTINGS.subpage!.route,
            HOME_SERVER_SETTINGS.settings.S3_REGION, { pathname: path, params: { serverId: home } });
        expect(href?.split('?')[0]).toBe(path);
        routeParams.value = Object.fromEntries(new URLSearchParams(href?.split('?')[1]));
        const backend = 'HAPPIER_FILES_BACKEND';
        harness.answer(home, SETTINGS_GET, {
            body: serverProjection({ entries: [
                metricsPort(),
                homeSettingEntryFixture(backend, {
                    value: 'local', declaration: { type: 'enum', section: 'server', group: 'storage', bounds: { values: ['local', 's3'] } },
                }),
                homeSettingEntryFixture('S3_REGION', {
                    value: 'us-east-1', apply: 'restart', declaration: {
                        type: 'string', section: 'server', group: 'storage', appliesWhen: { key: backend, values: ['s3'] },
                    },
                }),
            ] }),
        });
        const screen = await renderServerSettings(home);
        expect(screen.findByTestId('home-server-setting:S3_REGION')).not.toBeNull();
    });

    it('leads a search for a feature\'s limit to Features, where it is set', async () => {
        const home = await addHome();
        const limit = homeSettingEntryFixture('HAPPIER_TEAMS__MAX_MEMBERS', {
            value: 3, source: 'home', declaration: { type: 'int', section: 'features', family: 'teams', bounds: { min: 1 } },
        });
        harness.answer(home, SETTINGS_GET, { body: serverProjection({ entries: [...serverProjection().entries, limit] }) });
        const screen = await renderServerSettings(home);
        const row = `home-server-settings-feature:${limit.key}`;
        expect(screen.findByTestId(row)).toBeNull();
        await act(async () => { screen.findByTestId('home-server-settings-search')?.props.onChangeText(limit.key.toLowerCase()); });

        expect(textUnder(screen.findByTestId(row))).toContain(`homeFeatures.keys.${limit.key}.title`);
        expect(screen.findByTestId('home-server-settings-empty')).toBeNull();
        await act(async () => { screen.pressByTestId(row); });
        expect(routerPush).toHaveBeenLastCalledWith(homeAdministrationFeaturesPath(home));
    });

    it('omits the deployment certificate mode from Server settings', async () => {
        const home = await addHome();
        const key = 'HAPPIER_FEATURE_AUTH_MTLS__MODE';
        const mode = homeSettingEntryFixture(key, {
            value: 'direct', source: 'home',
            declaration: { type: 'enum', section: 'policies', group: 'mtls', default: 'forwarded', bounds: { values: ['forwarded', 'direct'] } },
        });
        harness.answer(home, SETTINGS_GET, { body: serverProjection({ entries: [metricsPort(), mode] }) });
        const screen = await renderServerSettings(home);
        const header = 'home-server-settings-more:mtls.header';
        if (screen.findByTestId(header)) await screen.pressByTestIdAsync(header);
        expect(screen.findByTestId(`home-server-setting:${key}`)).toBeNull();
    });


    it('presents the projected effective default in the facts and unset segmented selection', async () => {
        const home = await addHome();
        const backend = homeSettingEntryFixture('HAPPIER_FILES_BACKEND', {
            value: 's3', source: 'default', apply: 'restart',
            // A resolved value is authoritative even when an older declaration is still static.
            declaration: { type: 'enum', section: 'server', group: 'storage', default: 'local', bounds: { values: ['local', 's3'] } },
        });
        harness.answer(home, SETTINGS_GET, { body: serverProjection({ entries: [metricsPort(), backend] }) });
        const screen = await renderServerSettings(home);
        const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
        const { homeSettingChoiceLabel } = await import('./homeServerSettingLabels');
        const row = screen.findAllByType(SegmentedChoiceItem).find((node) => node.props.testID === 'home-server-setting:HAPPIER_FILES_BACKEND');
        expect(row?.props.value).toBe('s3');
        expect(textUnder(screen.findByTestId('home-server-setting:HAPPIER_FILES_BACKEND.facts')))
            .toContain(`homeSettings.row.defaultValue(value=${homeSettingChoiceLabel('s3')})`);
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
    });

    it.each([
        { status: 500, error: 'unrecognized_response', reason: 'homeGovernance.unavailableBody', retry: true },
        { status: 200, error: 'unrecognized_response', reason: 'homeGovernance.unavailableBody', retry: false },
        { status: 404, error: 'Not Found', reason: 'homeGovernance.unsupportedBody', retry: false },
        { status: 403, error: 'home_governance_forbidden', reason: 'homeGovernance.forbiddenBody', retry: false },
        { status: 400, error: 'invalid_home_input', reason: 'homeGovernance.invalidRead', retry: false },
    ])('presents a $status initial settings read failure with an action only when retryable', async ({ status, error, reason, retry }) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { status, body: { error } });
        const { HomeAdministrationServerSettingsScreen } = await import('./HomeAdministrationServerSettingsScreen');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const screen = await renderScreen(<HomeAdministrationServerSettingsScreen serverId={home} />);
        await waitForHomeGovernance(() => {
            expect(screen.findAllByType(SurfaceStateCard).find((node) => node.props.testID === 'home-server-settings-error')).toBeDefined();
        });
        const errorState = screen.findAllByType(SurfaceStateCard).find((node) => node.props.testID === 'home-server-settings-error')!;
        expect(errorState.props).toMatchObject({ kind: 'error', reason });
        if (!retry) {
            expect(errorState.props.action).toBeUndefined();
            return;
        }
        expect(errorState.props.action).toMatchObject({ testID: 'home-server-settings-retry' });
    });

    it('explains a failed initial read and retries it through one recovery action', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { dispatchThenFail: true });
        const { HomeAdministrationServerSettingsScreen } = await import('./HomeAdministrationServerSettingsScreen');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const screen = await renderScreen(<HomeAdministrationServerSettingsScreen serverId={home} />);
        await waitForHomeGovernance(() => {
            expect(screen.findAllByType(SurfaceStateCard).find((node) => node.props.testID === 'home-server-settings-error')?.props)
                .toMatchObject({ kind: 'error', reason: 'homeGovernance.reasonHomeUnreachable' });
        });
        const errorState = screen.findAllByType(SurfaceStateCard).find((node) => node.props.testID === 'home-server-settings-error')!;
        expect(errorState.props.action).toMatchObject({ testID: 'home-server-settings-retry' });
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        await act(async () => { errorState.props.action.onPress(); });
        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-server-setting:METRICS_PORT');
            expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('home-server-settings-error');
        });
    });

    it('keeps settings after a failed refresh, retries, and withdraws them after a refusal', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        const screen = await renderServerSettings(home);
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const refresh = () => act(async () => publishHomeAccountChange(home, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1]));
        const row = 'home-server-setting:METRICS_PORT';

        harness.answer(home, SETTINGS_GET, { status: 503, body: { error: 'unavailable' } });
        await refresh();
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-server-settings-stale')).not.toBeNull());
        expect(screen.findByTestId(row)).not.toBeNull();

        harness.answer(home, SETTINGS_GET, { body: serverProjection({ revision: 8 }) });
        await screen.pressByTestIdAsync('home-server-settings-retry');
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-server-settings-stale')).toBeNull());
        expect(screen.findByTestId(row)).not.toBeNull();

        harness.answer(home, SETTINGS_GET, { status: 403, body: { error: 'home_governance_forbidden' } });
        await refresh();
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-server-settings-error')).not.toBeNull());
        expect(screen.findByTestId(row)).toBeNull();
        expect(screen.findByTestId('home-server-settings-retry')).toBeNull();
    });

    it('renders the registry keys no other page owns, and every bootstrap key read-only with its reason', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        const screen = await renderServerSettings(home);
        const ids = collectRenderedTestIds(screen.tree.toJSON());

        expect(ids).toContain('home-server-setting:PORT');
        expect(ids).toContain('home-server-setting:HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS');
        // Presence lives in a closed "More" group until opened.
        expect(ids).toContain('home-server-settings-more:realtime');
        expect(ids).not.toContain('home-server-setting:HAPPIER_PRESENCE_TIMEOUT_TICK_MS');
        // Email keys belong to the Email page.
        expect(ids).not.toContain('home-server-setting:HAPPIER_AUTH_EMAIL_SMTP_HOST');

        const database = screen.findByTestId('home-server-setting:DATABASE_URL');
        // The shared reason is the section's description, said once, not on every row.
        expect(textUnder(database)).toContain('DATABASE_URL');
        expect(textUnder(database)).not.toContain('homeSettings.readOnly.before_database');
        expect(ids.filter((id) => /^home-server-setting:DATABASE_URL.*(input|switch|-set|-replace)$/.test(id))).toEqual([]);
    });

    it('lists the startup values the deployment set, and folds the unset ones into one closed row', async () => {
        const home = await addHome();
        const logDir = homeSettingEntryFixture('HAPPIER_SERVER_LOG_DIR', {
            value: null,
            source: 'default',
            editable: 'bootstrap',
            apply: 'restart',
            declaration: { type: 'string', section: 'server', group: 'logging', readOnlyReason: 'before_database' },
        });
        harness.answer(home, SETTINGS_GET, {
            body: serverProjection({ entries: [listenPort(), metricsPort(), databaseUrl(), logDir] }),
        });
        const screen = await renderServerSettings(home);
        const ids = collectRenderedTestIds(screen.tree.toJSON());

        expect(ids).toContain('home-server-setting:DATABASE_URL');
        expect(ids).toContain('home-server-settings-read-only-unset');
        expect(ids).not.toContain('home-server-setting:HAPPIER_SERVER_LOG_DIR');
        // No page footnote: the page ends with its last section.
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('homeSettings.page.note');
    });

    it('says a deployment-fixed key through the shared fixed note, with the key as a chip and never as prose', async () => {
        const home = await addHome();
        const fixedPort = { ...listenPort(), value: 43250, source: 'deployment' as const, fixed: true };
        harness.answer(home, SETTINGS_GET, { body: serverProjection({ entries: [fixedPort, metricsPort()] }) });
        const screen = await renderServerSettings(home);

        expect(textUnder(screen.findByTestId('home-server-setting:PORT.fixed-key:0'))).toBe('PORT');
        expect(textUnder(screen.findByTestId('home-server-setting:PORT'))).not.toContain('homeGovernance.fixedByDeployment(');
        expect(screen.findByTestId('home-server-setting:PORT.input')).toBeNull();
    });

    it('states each row\'s facts as one flowing line with the key as a chip, the default in words, and a number\'s unit', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        const screen = await renderServerSettings(home);

        expect(textUnder(screen.findByTestId('home-server-setting:METRICS_PORT.facts-key'))).toBe('METRICS_PORT');
        expect(textUnder(screen.findByTestId('home-server-setting:METRICS_PORT.facts'))).toContain('homeSettings.row.defaultValue(value=9090)');
        expect(screen.findByTestId('home-server-setting:METRICS_PORT.facts')?.props.numberOfLines).toBe(2);
        await act(async () => {
            screen.pressByTestId('home-server-settings-more:realtime.header');
        });
        expect(textUnder(screen.findByTestId('home-server-setting:HAPPIER_PRESENCE_TIMEOUT_TICK_MS')))
            .toContain('homeSettings.row.defaultValue(value=1000 homeSettings.units.ms)');
        // Nothing stored yet: a write-only value offers Set, not an open field.
        expect(screen.findByTestId('home-server-setting:REDIS_URL-set')).not.toBeNull();
        expect(screen.findByTestId('home-server-setting:REDIS_URL-input')).toBeNull();
    });

    it('shows no "Updating" note once the Home has answered', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        const screen = await renderServerSettings(home);

        await waitForHomeGovernance(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('home-admin-updating');
        });
    });

    it.each(['apply', 'discard'] as const)('shows a staged clear in Changed until %s', async (settlement) => {
        const home = await addHome();
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const refresh = () => act(async () => publishHomeAccountChange(home, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1]));
        const staged = metricsPort({ applied: { value: 9191, pending: true } });
        const explicit = metricsPort({ value: 9191, source: 'home', applied: { value: 9191, pending: false } });
        harness.answer(home, SETTINGS_GET, { body: serverProjection({ entries: [metricsPort()] }) });
        const screen = await renderServerSettings(home);

        const { SelectionListFilterChip } = await import('@/components/ui/selectionList/SelectionListFilterChips');
        const filter = () => screen.findByType(SelectionListFilterChip)?.props.filter;
        await act(async () => { filter()?.onChange?.('changed'); });
        const chip = () => filter()?.valueLabel;
        const row = 'home-server-setting:METRICS_PORT';
        expect(chip()).toContain('homeSettings.page.filterChanged(count=0)');
        expect(screen.findByTestId(row)).toBeNull();

        harness.answer(home, SETTINGS_GET, { body: serverProjection({ revision: 8, entries: [staged] }) });
        await refresh();
        await waitForHomeGovernance(() => expect(screen.findByTestId(row + '.pending')).not.toBeNull());
        expect(chip()).toContain('homeSettings.page.filterChanged(count=1)');

        const settled = serverProjection({ revision: 9, entries: [settlement === 'apply' ? metricsPort() : explicit] });
        if (settlement === 'apply') {
            harness.answer(home, SETTINGS_GET, { body: settled });
            await refresh();
        } else {
            harness.answer(home, SETTINGS_SET, { body: settled });
            await screen.pressByTestIdAsync('home-runtime-pending-restart.discard');
            await waitForHomeGovernance(() => {
                expect(harness.requestsFor(SETTINGS_SET).map(({ input }) => input)).toEqual([
                    { expectedRevision: 8, values: {}, discardPendingRestart: true },
                ]);
            });
        }
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-runtime-pending-restart')).toBeNull());
        expect(chip()).toContain(`homeSettings.page.filterChanged(count=${settlement === 'apply' ? 0 : 1})`);
        expect(screen.findByTestId(row) !== null).toBe(settlement === 'discard');
    });

    it('saves a restart key when its field is left, and shows it pending after the Home answers', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        harness.answer(home, SETTINGS_SET, {
            body: serverProjection({
                revision: 8,
                entries: [listenPort(), metricsPort({ value: 9191, source: 'home', applied: { value: 9090, pending: true } }), databaseUrl()],
            }),
        });
        const screen = await renderServerSettings(home);

        await typeAndLeave(screen, 'home-server-setting:METRICS_PORT.input', '9191');

        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).map((request) => request.input)).toEqual([
                { expectedRevision: 7, values: { METRICS_PORT: 9191 } },
            ]);
            expect(screen.findByTestId('home-server-setting:METRICS_PORT.pending')).not.toBeNull();
        });
        const row = textUnder(screen.findByTestId('home-server-setting:METRICS_PORT'));
        expect(row).toContain('homeSettings.row.appliesAfterRestart');
        expect(row).toContain('homeSettings.row.runningWith(value=9090)');
        expect(textUnder(screen.findByTestId('home-runtime-pending-restart'))).toContain('homeGovernance.runtime.pendingRestart(count=1)');
    });

    it('refuses an out-of-range value at the field, with its bounds, without writing', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        const screen = await renderServerSettings(home);

        await typeAndLeave(screen, 'home-server-setting:METRICS_PORT.input', '70000');

        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
        expect(textUnder(screen.findByTestId('home-server-setting:METRICS_PORT.input.error')))
            .toBe('homeSettings.row.outOfBounds(bounds=homeGovernance.features.rangeBetween(min=0,max=65535))');
    });

    it.each([
        { name: 'on the row it names', refusal: { reason: 'invalid_type' }, shown: 'homeSettings.row.invalid' },
        { name: 'in the words the Home gives for it', refusal: { reason: 'out_of_bounds', message: 'Does not fit another setting.' }, shown: 'Does not fit another setting.' },
    ])('shows the Home\'s refusal $name', async ({ refusal, shown }) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        harness.answer(home, SETTINGS_SET, {
            status: 400,
            body: { error: 'home_settings_invalid', key: 'HAPPIER_SELF_HOST_LOG_DIR', ...refusal },
        });
        const screen = await renderServerSettings(home);

        await typeAndLeave(screen, 'home-server-setting:HAPPIER_SELF_HOST_LOG_DIR.input', '/var/log/happier');

        await waitForHomeGovernance(() => {
            expect(textUnder(screen.findByTestId('home-server-setting:HAPPIER_SELF_HOST_LOG_DIR.input.error'))).toBe(shown);
        });
    });

    it.each([
        { reason: 'unknown_key', notice: 'homeSettings.refused.unknownKey' },
        { reason: 'not_home_editable', notice: 'homeSettings.refused.notEditable' },
        { reason: 'secret_in_values', notice: 'homeSettings.refused.secretInValues' },
        { reason: 'not_secret', notice: 'homeSettings.refused.notSecret' },
    ])('explains a structural settings refusal $reason rather than blaming the typed value', async ({ reason, notice }) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        harness.answer(home, SETTINGS_SET, {
            status: 400,
            body: { error: 'home_settings_invalid', key: 'HAPPIER_SELF_HOST_LOG_DIR', reason },
        });
        const screen = await renderServerSettings(home);
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alertAsync).mockClear();

        await typeAndLeave(screen, 'home-server-setting:HAPPIER_SELF_HOST_LOG_DIR.input', '/var/log/happier');

        await waitForHomeGovernance(() => expect(Modal.alertAsync).toHaveBeenCalledWith('homeGovernance.changeFailedTitle', notice));
        expect(screen.findByTestId('home-server-setting:HAPPIER_SELF_HOST_LOG_DIR.input.error')).toBeNull();
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1);
    });

    it('explains why a proxy edit cannot remove a Team’s certificate sign-in', async () => {
        const home = await addHome();
        const key = 'HAPPIER_SERVER_TRUST_PROXY';
        const entry = homeSettingEntryFixture(key, {
            value: '10.0.0.4', declaration: { type: 'string', section: 'server', group: 'process' },
        });
        harness.answer(home, SETTINGS_GET, { body: serverProjection({ entries: [metricsPort(), entry] }) });
        harness.answer(home, SETTINGS_SET, { status: 409, body: {
            error: 'home_mtls_mapping_review',
            confirmation: null,
            impact: { counts: { automatic: 0, needsAttention: 0, blocked: 0 }, items: [], nextCursor: null, teamRequiresCertificate: true },
        } });
        const screen = await renderServerSettings(home);
        await screen.pressByTestIdAsync('home-server-settings-more:process.header');
        const input = `home-server-setting:${key}.input`;
        expect(screen.findByTestId(input)?.props.value).toBe('10.0.0.4');
        await typeAndLeave(screen, input, 'false');
        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1));
        await waitForHomeGovernance(() => expect(textUnder(screen.findByTestId(`${input}.error`)))
            .toContain('homeGovernance.certificate.mappingReview.teamRequired'));
        expect(screen.findByTestId(input)?.props.value).toBe('false');
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1);
    });

    it('applies a live switch at once', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        harness.answer(home, SETTINGS_SET, { body: serverProjection({ revision: 8 }) });
        const screen = await renderServerSettings(home);

        await act(async () => {
            screen.findByTestId('home-server-setting:HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS.switch')?.props.onValueChange(true);
        });

        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).map((request) => request.input)).toEqual([
                { expectedRevision: 7, values: { HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS: true } },
            ]);
        });
    });

    it('stages a write-only value through blur and submit until explicit Save, then never shows it', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection() });
        harness.answer(home, SETTINGS_SET, { body: serverProjection({ revision: 8 }) });
        const screen = await renderServerSettings(home);
        await act(async () => {
            screen.pressByTestId('home-server-settings-more:realtime.header');
        });

        await act(async () => {
            screen.pressByTestId('home-server-setting:REDIS_URL-set');
        });
        await act(async () => {
            screen.changeTextByTestId('home-server-setting:REDIS_URL-input', 'redis://cache:6379');
        });
        await act(async () => {
            const input = screen.findByTestId('home-server-setting:REDIS_URL-input');
            input?.props.onBlur?.();
            input?.props.onSubmitEditing?.();
        });
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
        expect(screen.findByTestId('home-server-setting:REDIS_URL-input')?.props.value).toBe('redis://cache:6379');
        await act(async () => {
            screen.pressByTestId('home-server-setting:REDIS_URL-save');
        });

        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).map((request) => request.input)).toEqual([
                { expectedRevision: 7, values: {}, secrets: { REDIS_URL: { replace: 'redis://cache:6379' } } },
            ]);
        });
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('redis://cache:6379');
    });

    it.each([true, false])('does not present a redacted pending value as absent from the running Home (saved: %s)', async (saved) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, {
            body: serverProjection({ entries: [
                metricsPort(),
                redisUrl({ source: saved ? 'home' : 'default', secretSet: saved, applied: { value: null, pending: true } }),
            ] }),
        });
        const screen = await renderServerSettings(home);
        await screen.pressByTestIdAsync('home-server-settings-more:realtime.header');

        const row = 'home-server-setting:REDIS_URL';
        expect(screen.findByTestId(row + '.pending')).not.toBeNull();
        expect(textUnder(screen.findByTestId(row))).not.toContain('homeSettings.row.runningWithout');
    });

    it('stages Clear for a saved secret until explicit Save and can keep it instead', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: serverProjection({ entries: [metricsPort(), redisUrl({ secretSet: true })] }) });
        harness.answer(home, SETTINGS_SET, { body: serverProjection({ revision: 8 }) });
        const screen = await renderServerSettings(home);
        const { Item } = await import('@/components/ui/lists/Item');
        await act(async () => {
            screen.pressByTestId('home-server-settings-more:realtime.header');
        });
        await act(async () => {
            screen.pressByTestId('home-server-setting:REDIS_URL-clear');
        });
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
        await act(async () => {
            screen.pressByTestId('home-server-setting:REDIS_URL-keep');
        });
        expect(screen.findByTestId('home-server-setting:REDIS_URL-saved')).not.toBeNull();
        expect(screen.findAllByType(Item).find((node) => node.props.testID === 'home-server-setting:REDIS_URL')?.props.accessoryLayout)
            .toBe('adaptive');
        await act(async () => {
            screen.pressByTestId('home-server-setting:REDIS_URL-clear');
        });
        await act(async () => {
            screen.pressByTestId('home-server-setting:REDIS_URL-save');
        });
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).map((request) => request.input)).toEqual([
                { expectedRevision: 7, values: {}, secrets: { REDIS_URL: { clear: true } } },
            ]);
        });
    });

    it('keeps Discard unavailable until an immediate settings write settles', async () => {
        const home = await addHome();
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const pending = serverProjection({
            entries: [metricsPort({ value: 9191, source: 'home', applied: { value: 9090, pending: true } }), authDiagnostics()],
        });
        const updated = serverProjection({
            revision: 8,
            entries: [pending.entries[0]!, { ...authDiagnostics(), source: 'home', value: true }],
        });
        const writing = createDeferred<void>();
        harness.answer(home, SETTINGS_GET, { body: pending });
        harness.answer(home, SETTINGS_SET, { body: updated, respondAfter: writing.promise });
        const screen = await renderServerSettings(home);
        const discard = 'home-runtime-pending-restart.discard';
        try {
            await act(async () => {
                screen.findByTestId('home-server-setting:HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS.switch')?.props.onValueChange(true);
            });
            await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1));
            expect(screen.findHostByTestId(discard)?.props.accessibilityState?.disabled).toBe(true);
        } finally {
            await act(async () => { writing.resolve(); });
        }
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(discard)?.props.accessibilityState?.disabled).toBe(false));
        harness.answer(home, SETTINGS_SET, { body: serverProjection({ revision: 9 }) });
        await screen.pressByTestIdAsync(discard);
        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET).map(({ input }) => input)).toEqual([
            { expectedRevision: 7, values: { HAPPIER_AUTH_DECORATOR_DIAGNOSTIC_LOGS: true } },
            { expectedRevision: 8, values: {}, discardPendingRestart: true },
        ]));
    });

    it('discards pending changes through the Home, and offers no Restart now without an executor', async () => {
        const home = await addHome();
        const pending = serverProjection({
            entries: [listenPort(), metricsPort({ value: 9191, source: 'home', applied: { value: 9090, pending: true } }), databaseUrl()],
        });
        harness.answer(home, SETTINGS_GET, { body: pending });
        harness.answer(home, SETTINGS_SET, { body: serverProjection({ revision: 8 }) });
        const screen = await renderServerSettings(home);

        const banner = textUnder(screen.findByTestId('home-runtime-pending-restart'));
        expect(banner).not.toContain('homeGovernance.runtime.restartNow');
        await act(async () => {
            screen.pressByTestId('home-runtime-pending-restart.discard');
        });

        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).map((request) => request.input)).toEqual([
                { expectedRevision: 7, values: {}, discardPendingRestart: true },
            ]);
            expect(screen.findByTestId('home-runtime-pending-restart')).toBeNull();
        });
    });

    it('shows the ignored setting editor when Fix is pressed with Changed selected', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, {
            body: serverProjection({
                entries: [metricsPort({ applied: { value: 9090, pending: false, ignoredReason: 'out_of_bounds' } })],
            }),
        });
        const screen = await renderServerSettings(home);
        const { SelectionListFilterChip } = await import('@/components/ui/selectionList/SelectionListFilterChips');
        await act(async () => {
            screen.findByType(SelectionListFilterChip)?.props.filter.onChange?.('changed');
        });
        expect(screen.findByTestId('home-server-setting:METRICS_PORT')).toBeNull();

        await screen.pressByTestIdAsync('home-server-settings-ignored.action');
        expect(screen.findByTestId('home-server-setting:METRICS_PORT.input')).not.toBeNull();
    });

    it('says which setting the last start ignored, and why', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, {
            body: serverProjection({
                entries: [listenPort(), metricsPort({ value: 70000, source: 'home', applied: { value: 9090, pending: true, ignoredReason: 'out_of_bounds' } })],
            }),
        });
        const screen = await renderServerSettings(home);

        expect(textUnder(screen.findByTestId('home-server-settings-ignored'))).toContain('homeGovernance.features.ignoredOutOfBounds');
        expect(textUnder(screen.findByTestId('home-server-setting:METRICS_PORT'))).toContain('homeSettings.row.ignored');
    });
});
