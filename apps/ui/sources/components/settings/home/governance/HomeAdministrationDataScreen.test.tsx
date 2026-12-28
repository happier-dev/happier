import * as React from 'react';

import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import type { HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';

/**
 * Imported from their own testkit modules rather than the `@/dev/testkit` barrel, for the reason
 * `HomeAdministrationTeamsScreen.test.tsx` gives: the barrel binds the real transports before the
 * Home boundaries are installed.
 */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    homeGovernanceProjectionFixture,
    homeRetentionDomainEntriesFixture,
    homeRetentionGlobalEntriesFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { expectHomePageReadCosts } from '@/dev/testkit/harness/expectHomePageReadCosts';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createNativeViewRenderCounts } from '@/dev/testkit/performance/nativeViewRenderCounts';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

const rowRenders = createNativeViewRenderCounts('home-retention:sessions', 'home-retention:usageEvents');

installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: rowRenders.reactNative,
    router: async () => ({
        useRouter: () => ({ push: vi.fn(), back: vi.fn(), setParams: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

// Only the network and the device credential store are replaced; the Action executor, strict
// schemas, the registry codec and the page's retention logic are the production ones.
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } = await import("@/sync/api/capabilities/serverFeaturesClient");
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
const { HomeAdministrationDataScreen } = await import('./HomeAdministrationDataScreen');
const { Modal } = await import('@/modal');
const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const SETTINGS_GET = '/v1/home/settings/get';
const SETTINGS_SET = '/v1/home/settings/set';
const DRY_RUN = '/v1/home/retention/dry-run';
const SESSIONS_MODE = 'HAPPIER_SERVER_RETENTION__SESSIONS__MODE';
const SESSIONS_DAYS = 'HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS';
const USAGE_DAYS = 'HAPPIER_SERVER_RETENTION__USAGE_EVENTS__DAYS';

type RenderedNode = Readonly<{ children: ReadonlyArray<RenderedNode | string> }>;

function textUnder(node: RenderedNode | null): string {
    if (!node) return '';
    return node.children.map((child) => (typeof child === 'string' ? child : textUnder(child))).join('|');
}

/** Sessions keep forever (the default); usage events delete after 365 days; one system domain. */
function dataProjection(overrides?: Partial<HomeSettingsProjectionV1>): HomeSettingsProjectionV1 {
    return homeSettingsProjectionFixture({
        revision: 5,
        entries: [
            ...homeRetentionGlobalEntriesFixture({ enabled: { value: true, source: 'home' } }),
            ...homeRetentionDomainEntriesFixture({ domain: 'sessions', envName: 'SESSIONS', group: 'user', deleteMode: 'delete_inactive' }),
            ...homeRetentionDomainEntriesFixture({
                domain: 'usageEvents',
                envName: 'USAGE_EVENTS',
                group: 'user',
                mode: { value: 'delete_older_than', source: 'home' },
                days: { value: 365, source: 'home' },
            }),
            ...homeRetentionDomainEntriesFixture({ domain: 'accountChanges', envName: 'ACCOUNT_CHANGES', group: 'system' }),
        ],
        ...overrides,
    });
}

async function addHome(options?: Readonly<{ admin?: boolean }>): Promise<string> {
    const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example' });
    const projection = homeGovernanceProjectionFixture();
    harness.answer(home, GOVERNANCE_PATH, {
        body: options?.admin
            ? {
                ...projection,
                viewer: { ...projection.viewer, homeRole: 'admin' },
                capabilities: { ...projection.capabilities, manageHomeSettings: false },
            }
            : projection,
    });
    return home;
}

async function renderData(serverId: string) {
    resetHomeGovernanceEngineForTests();
    const screen = await renderScreen(<HomeAdministrationDataScreen serverId={serverId} />);
    await waitForHomeGovernance(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-retention:sessions');
    });
    return screen;
}

beforeEach(async () => {
    rowRenders.reset();
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    resetHomeGovernanceSnapshotsForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
});

afterEach(() => {
    standardCleanup();
});

describe('HomeAdministrationDataScreen', () => {
    it('reads the registry once across a cold open and return within the Home console', async () => {
        const serverId = await addHome();
        harness.answer(serverId, SETTINGS_GET, { body: dataProjection() });
        const frame = (page: React.ReactNode) => <>{page}</>;
        const page = frame(<HomeAdministrationDataScreen serverId={serverId} />);
        await expectHomePageReadCosts({
            home: harness,
            mount: () => renderScreen(page),
            leave: frame(null), returnTo: page,
            settled: screen => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-retention:sessions'),
            cold: { [GOVERNANCE_PATH]: 1, [SETTINGS_GET]: 1 },
            returning: { [GOVERNANCE_PATH]: 0, [SETTINGS_GET]: 0 },
        });
    });

    it('renders only the changed retention rule and preserves the draft in a sibling row', async () => {
        const home = await addHome();
        const initial = dataProjection();
        harness.answer(home, SETTINGS_GET, { body: initial });
        const screen = await renderData(home);
        const sessionsDays = 'home-retention:sessions.days';
        const usageDays = 'home-retention:usageEvents.days';
        expect(screen.findByTestId(usageDays)?.props.value).toBe('365');
        expect(Object.values(rowRenders.read()).every(count => count > 0)).toBe(true);
        await act(async () => { screen.pressByTestId('home-retention:sessions.mode:delete_inactive'); });
        await act(async () => { screen.changeTextByTestId(sessionsDays, '90'); });
        rowRenders.reset();

        harness.answer(home, SETTINGS_GET, {
            body: dataProjection({
                revision: 6,
                entries: initial.entries.map(entry => entry.key === USAGE_DAYS
                    ? { ...entry, value: 180 }
                    : entry),
            }),
        });
        await act(async () => {
            publishHomeAccountChange(home, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId(usageDays)?.props.value).toBe('180'));
        expect(rowRenders.read()).toEqual({ 'home-retention:sessions': 0, 'home-retention:usageEvents': 1 });
        expect(screen.findByTestId(sessionsDays)?.props.value).toBe('90');
        expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(2);
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);

        harness.answer(home, SETTINGS_SET, {
            body: dataProjection({
                revision: 7,
                entries: initial.entries.map(entry => {
                    if (entry.key === SESSIONS_MODE) return { ...entry, value: 'delete_inactive', source: 'home' };
                    if (entry.key === SESSIONS_DAYS) return { ...entry, value: 90, source: 'home' };
                    if (entry.key === USAGE_DAYS) return { ...entry, value: 180 };
                    return entry;
                }),
            }),
        });
        await act(async () => { screen.findByTestId(sessionsDays)?.props.onSubmitEditing(); });
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).map(request => request.input)).toEqual([{
                expectedRevision: 6,
                values: { [SESSIONS_MODE]: 'delete_inactive', [SESSIONS_DAYS]: 90 },
            }]);
            expect(screen.findByTestId(sessionsDays)?.props.editable).toBe(true);
        });
        expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(2);
    });

    it('preserves cloud-copy removal when the owner edits its duration', async () => {
        const home = await addHome();
        const entries = dataProjection().entries.map(entry => {
            if (entry.key === SESSIONS_MODE && entry.declaration) return {
                ...entry,
                value: 'remove_cloud_copy',
                declaration: { ...entry.declaration, bounds: { values: ['keep_forever', 'delete_inactive', 'remove_cloud_copy'] } },
            };
            if (entry.key === SESSIONS_DAYS) return { ...entry, value: 30 };
            return entry;
        });
        harness.answer(home, SETTINGS_GET, { body: dataProjection({ entries }) });
        harness.answer(home, SETTINGS_SET, { body: dataProjection({
            revision: 6, entries: entries.map(entry => entry.key === SESSIONS_DAYS ? { ...entry, value: 60 } : entry),
        }) });

        const screen = await renderData(home);
        const days = 'home-retention:sessions.days';
        await act(async () => { screen.changeTextByTestId(days, '60'); });
        await act(async () => { screen.findByTestId(days)?.props.onSubmitEditing(); });
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).map(request => request.input)).toEqual([{
                expectedRevision: 5,
                values: { [SESSIONS_MODE]: 'remove_cloud_copy', [SESSIONS_DAYS]: 60 },
            }]);
        });
        await screen.pressByTestIdAsync('home-retention:sessions.mode:delete_inactive');
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET).at(-1)?.input).toEqual({
                expectedRevision: 6,
                values: { [SESSIONS_MODE]: 'delete_inactive', [SESSIONS_DAYS]: 60 },
            });
        });
    });

    it('waits for the days before deleting, then writes the mode and the days together', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: dataProjection() });
        harness.answer(home, SETTINGS_SET, { body: dataProjection({ revision: 6 }) });

        const screen = await renderData(home);
        expect(screen.findByTestId('home-retention:sessions.days')).toBeNull();

        await act(async () => {
            screen.pressByTestId('home-retention:sessions.mode:delete_inactive');
        });
        // Choosing "Delete after" alone writes nothing: the Home refuses a deleting mode without days.
        expect(screen.findByTestId('home-retention:sessions.days')).not.toBeNull();
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);

        await act(async () => {
            screen.changeTextByTestId('home-retention:sessions.days', '90');
        });
        await act(async () => {
            screen.findByTestId('home-retention:sessions.days')?.props.onSubmitEditing();
        });

        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1));
        expect(harness.requestsFor(SETTINGS_SET)[0]?.input).toEqual({
            expectedRevision: 5,
            values: { [SESSIONS_MODE]: 'delete_inactive', [SESSIONS_DAYS]: 90 },
        });
        expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(1);
    });

    it.each([
        { status: 403, body: { error: 'home_governance_forbidden' }, notice: 'homeGovernance.errorForbidden' },
        {
            status: 400,
            body: { error: 'home_settings_invalid', key: USAGE_DAYS, reason: 'not_home_editable' },
            notice: 'homeSettings.refused.notEditable',
        },
    ])('explains a refused retention write without adopting its draft', async ({ status, body, notice }) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: dataProjection() });
        harness.answer(home, SETTINGS_SET, { status, body });
        const alert = vi.mocked(Modal.alertAsync);
        alert.mockClear();
        const screen = await renderData(home);
        const days = 'home-retention:usageEvents.days';

        await act(async () => { screen.changeTextByTestId(days, '90'); });
        await act(async () => { screen.findByTestId(days)?.props.onSubmitEditing(); });

        await waitForHomeGovernance(() => expect(alert).toHaveBeenCalledWith('homeGovernance.changeFailedTitle', notice));
        expect(textUnder(screen.findByTestId('home-retention:usageEvents')))
            .toContain('server.retention.deleteOlderThanDays(count=365)');
        expect(screen.findByTestId(days)?.props.value).toBe('90');
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1);
    });

    it('reloads the current retention rule after a revision conflict before a new write', async () => {
        const home = await addHome();
        const initial = dataProjection();
        harness.answer(home, SETTINGS_GET, { body: initial });
        const screen = await renderData(home);
        const days = 'home-retention:usageEvents.days';
        const current = dataProjection({
            revision: 6,
            entries: initial.entries.map(entry => entry.key === USAGE_DAYS ? { ...entry, value: 180 } : entry),
        });
        harness.answer(home, SETTINGS_GET, { body: current });
        harness.answer(home, SETTINGS_SET, { status: 409, body: { error: 'home_settings_revision_conflict' } });

        await act(async () => { screen.changeTextByTestId(days, '90'); });
        await act(async () => { screen.findByTestId(days)?.props.onSubmitEditing(); });

        await waitForHomeGovernance(() => expect(screen.findByTestId(days)?.props.value).toBe('180'));
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1);

        harness.answer(home, SETTINGS_SET, { body: {
            ...current,
            revision: 7,
            entries: current.entries.map(entry => entry.key === USAGE_DAYS ? { ...entry, value: 90 } : entry),
        } });
        await act(async () => { screen.changeTextByTestId(days, '90'); });
        await act(async () => { screen.findByTestId(days)?.props.onSubmitEditing(); });

        await waitForHomeGovernance(() => expect(textUnder(screen.findByTestId('home-retention:usageEvents')))
            .toContain('server.retention.deleteOlderThanDays(count=90)'));
        expect(harness.requestsFor(SETTINGS_SET).map(request => request.input)).toMatchObject([
            { expectedRevision: 5, values: { [USAGE_DAYS]: 90 } },
            { expectedRevision: 6, values: { [USAGE_DAYS]: 90 } },
        ]);
    });

    it('keeps System records closed until opened, and shows each dry-run count under its row', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: dataProjection() });
        harness.answer(home, DRY_RUN, {
            body: {
                ranAt: '2026-09-27T10:42:00.000Z',
                byDomain: {
                    sessions: { wouldDelete: 0, candidatesExamined: 0, stopReason: 'exhausted' },
                    usageEvents: { wouldDelete: 88, candidatesExamined: 88, stopReason: 'time_budget' },
                    accountChanges: { wouldDelete: 12, candidatesExamined: 12, stopReason: 'exhausted' },
                },
            },
        });

        const screen = await renderData(home);
        let ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('home-retention-system.header');
        expect(ids).not.toContain('home-retention:accountChanges');

        await act(async () => {
            await screen.pressByTestIdAsync('home-retention-dry-run.run');
        });

        await waitForHomeGovernance(() => {
            expect(textUnder(screen.findByTestId('home-retention:usageEvents')))
                .toContain('homeGovernance.data.wouldDelete(count=88,examined=88) · homeGovernance.data.stopTimeBudget');
        });
        expect(textUnder(screen.findByTestId('home-retention:sessions'))).toContain('homeGovernance.data.nothingToDelete');
        expect(textUnder(screen.findByTestId('home-retention-dry-run'))).toContain('homeGovernance.data.ranAt(');
        // A dry run opens the System records so their counts can be read.
        ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('home-retention:accountChanges');
        expect(textUnder(screen.findByTestId('home-retention:accountChanges')))
            .toContain('homeGovernance.data.wouldDelete(count=12,examined=12)');
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
    });

    it('shows deletion counts only for the current retention rules', async () => {
        const home = await addHome();
        const initial = dataProjection();
        harness.answer(home, SETTINGS_GET, { body: initial });
        harness.answer(home, SETTINGS_SET, { body: dataProjection({
            revision: 6,
            entries: initial.entries.map(entry => entry.key === USAGE_DAYS ? { ...entry, value: 30 } : entry),
        }) });
        const preview = (count: number) => ({
            ranAt: '2026-09-27T10:42:00.000Z',
            byDomain: {
                usageEvents: { wouldDelete: count, candidatesExamined: count, stopReason: 'exhausted' },
                accountChanges: { wouldDelete: count, candidatesExamined: count, stopReason: 'exhausted' },
            },
        });
        harness.answer(home, DRY_RUN, { body: preview(88) });

        const screen = await renderData(home);
        const row = 'home-retention:usageEvents';
        const summary = 'home-retention-dry-run';
        const run = () => screen.pressByTestIdAsync('home-retention-dry-run.run');
        await run();
        await waitForHomeGovernance(() => expect(textUnder(screen.findByTestId(row))).toContain('count=88'));
        expect(textUnder(screen.findByTestId('home-retention:accountChanges'))).toContain('count=88');
        expect(textUnder(screen.findByTestId(summary))).toContain('homeGovernance.data.ranAt');

        const delayed = createDeferred<ReturnType<typeof preview>>();
        harness.answer(home, DRY_RUN, { select: async () => ({ body: await delayed.promise }) });
        await run();
        await waitForHomeGovernance(() => expect(harness.requestsFor(DRY_RUN)).toHaveLength(2));
        await act(async () => { screen.changeTextByTestId(`${row}.days`, '30'); });
        await act(async () => { screen.findByTestId(`${row}.days`)?.props.onSubmitEditing(); });
        await waitForHomeGovernance(() => expect(textUnder(screen.findByTestId(row))).toContain('count=30'));
        const afterSave = textUnder(screen.findByTestId(row));
        await act(async () => { delayed.resolve(preview(89)); });
        expect(afterSave).not.toContain('count=88');
        await waitForHomeGovernance(() => {
            expect(screen.tree.root.findAllByProps({ testID: 'home-retention-dry-run.run' })
                .some(node => node.props.loading === false)).toBe(true);
        });
        expect(textUnder(screen.findByTestId(row))).not.toContain('count=89');
        expect(textUnder(screen.findByTestId('home-retention:accountChanges'))).not.toContain('count=89');
        expect(textUnder(screen.findByTestId(summary))).not.toContain('homeGovernance.data.ranAt');

        harness.answer(home, DRY_RUN, { body: preview(9) });
        await run();
        await waitForHomeGovernance(() => expect(textUnder(screen.findByTestId(row))).toContain('count=9,examined=9'));
        expect(textUnder(screen.findByTestId('home-retention:accountChanges'))).toContain('count=9,examined=9');
    });

    it.each([
        { status: 400, error: 'invalid_home_input', message: 'homeGovernance.invalidRead', retryable: false },
        { status: 403, error: 'home_governance_forbidden', message: 'homeGovernance.data.previewOwnerOnly', retryable: false },
        { status: 503, error: 'Service Unavailable', message: 'homeGovernance.unavailableBody', retryable: true },
    ])('presents the retention preview refusal $error and its actual recovery', async ({ status, error, message, retryable }) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: dataProjection() });
        harness.answer(home, DRY_RUN, { status, body: { error } });

        const screen = await renderData(home);
        await screen.pressByTestIdAsync('home-retention-dry-run.run');

        await waitForHomeGovernance(() => {
            expect(textUnder(screen.findByTestId('home-retention-dry-run'))).toContain(message);
        });
        const run = screen.findByTestId('home-retention-dry-run.run');
        if (retryable) {
            expect(run).not.toBeNull();
            harness.answer(home, DRY_RUN, { body: { ranAt: '2026-09-27T10:42:00.000Z', byDomain: {} } });
            await screen.pressByTestIdAsync('home-retention-dry-run.run');
            await waitForHomeGovernance(() => {
                expect(textUnder(screen.findByTestId('home-retention-dry-run'))).toContain('homeGovernance.data.ranAt');
            });
        } else {
            expect(run).toBeNull();
        }
    });

    it('keeps retention rules visible after a failed refresh and retries the settings read', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: dataProjection() });
        const screen = await renderData(home);
        const row = 'home-retention:usageEvents';
        expect(screen.findByTestId(row)).not.toBeNull();

        harness.answer(home, SETTINGS_GET, { status: 503, body: { error: 'unavailable' } });
        await act(async () => publishHomeAccountChange(home, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1]));
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-data-stale')).not.toBeNull());
        expect(screen.findByTestId(row)).not.toBeNull();

        harness.answer(home, SETTINGS_GET, { body: dataProjection({ revision: 6 }) });
        await screen.pressByTestIdAsync('home-data-retry');
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-data-stale')).toBeNull());
        expect(screen.findByTestId(row)).not.toBeNull();
    });

    it('says a clean-up is running when the sweep holds the lock', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: dataProjection() });
        harness.answer(home, DRY_RUN, { status: 409, body: { error: 'retention_sweep_in_progress' } });

        const screen = await renderData(home);
        await act(async () => {
            await screen.pressByTestIdAsync('home-retention-dry-run.run');
        });

        await waitForHomeGovernance(() => {
            expect(textUnder(screen.findByTestId('home-retention-dry-run'))).toContain('homeGovernance.data.sweepInProgress');
        });
    });

    it('says once that the deployment fixed a domain whose mode and days are both fixed', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, {
            body: dataProjection({
                entries: [
                    ...homeRetentionGlobalEntriesFixture(),
                    ...homeRetentionDomainEntriesFixture({
                        domain: 'sessionSidechainMessages',
                        envName: 'SESSION_SIDECHAIN_MESSAGES',
                        group: 'user',
                        mode: { value: 'delete_older_than', source: 'deployment', fixed: true },
                        days: { value: 7, source: 'deployment', fixed: true },
                    }),
                    ...homeRetentionDomainEntriesFixture({ domain: 'sessions', envName: 'SESSIONS', group: 'user', deleteMode: 'delete_inactive' }),
                ],
            }),
        });

        const screen = await renderData(home);
        const row = textUnder(screen.findByTestId('home-retention:sessionSidechainMessages'));

        // One lock line, at the row that owns it, naming the key as a code chip.
        expect(row.split('homeGovernance.fixedByDeploymentLead').length - 1).toBe(1);
        expect(textUnder(screen.findByTestId('home-retention:sessionSidechainMessages.fixed-key:0')))
            .toBe('HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE');
        expect(row).not.toContain('homeGovernance.fixedByDeployment(');
        expect(screen.findByTestId('home-retention:sessionSidechainMessages.mode:keep')).toBeNull();
    });

    it('holds the deletion section in place from the first frame while the Home and its settings are read', async () => {
        const home = await addHome();
        let answerGovernance!: () => void;
        let answerSettings!: () => void;
        harness.answer(home, GOVERNANCE_PATH, {
            body: homeGovernanceProjectionFixture(),
            respondAfter: new Promise<void>((resolve) => { answerGovernance = resolve; }),
        });
        harness.answer(home, SETTINGS_GET, { body: dataProjection(), respondAfter: new Promise<void>((resolve) => { answerSettings = resolve; }) });
        resetHomeGovernanceEngineForTests();
        const screen = await renderScreen(<HomeAdministrationDataScreen serverId={home} />);
        const reserved = () => collectRenderedTestIds(screen.tree.toJSON()).filter((id) => /^home-data-loading(-described)?-skeleton:\d+$/.test(id));
        const text = () => JSON.stringify(screen.tree.toJSON());

        // Before the Home answers: the section's title and purpose, and the two Home switches every Home has.
        await waitForHomeGovernance(() => expect(reserved()).toHaveLength(2));
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('home-admin-loading');
        expect(text()).toContain('homeGovernance.data.deletionDescription');

        // The owner's dry run joins them once the Home says who is reading.
        await act(async () => { answerGovernance(); });
        await waitForHomeGovernance(() => expect(reserved()).toHaveLength(3));
        expect(text()).toContain('homeGovernance.data.deletionDescription');

        await act(async () => { answerSettings(); });
        await waitForHomeGovernance(() => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-retention:sessions'));
        expect(reserved()).toEqual([]);
    });

    it('shows an admin the rules read-only, with no control and no dry run', async () => {
        const home = await addHome({ admin: true });
        harness.answer(home, SETTINGS_GET, { body: dataProjection() });

        const screen = await renderData(home);
        const ids = collectRenderedTestIds(screen.tree.toJSON());

        expect(ids).toContain('home-data-admin-read-only');
        expect(ids).not.toContain('home-retention-dry-run.run');
        expect(ids.filter((id) => id.includes('.mode:') || id.endsWith('.switch'))).toEqual([]);
        expect(textUnder(screen.findByTestId('home-retention:usageEvents')))
            .toContain('server.retention.deleteOlderThanDays(count=365)');
    });

    it('offers no age rule for records that expire by themselves', async () => {
        const serverId = await addHome();
        const base = dataProjection();
        harness.answer(serverId, SETTINGS_GET, { body: { ...base, entries: [
            ...base.entries,
            ...homeRetentionDomainEntriesFixture({ domain: 'authPairingSessions', envName: 'AUTH_PAIRING_SESSIONS', group: 'system' }),
            ...homeRetentionDomainEntriesFixture({ domain: 'repeatKeys', envName: 'REPEAT_KEYS', group: 'system' }),
        ] } });
        const screen = await renderData(serverId);
        await act(async () => { await screen.pressByTestIdAsync('home-retention-system.header'); });

        for (const domain of ['authPairingSessions', 'repeatKeys']) {
            expect(textUnder(screen.findByTestId(`home-retention:${domain}`)))
                .toContain('homeGovernance.data.expiresAutomatically');
        }
        const controls = collectRenderedTestIds(screen.tree.toJSON()).filter((id) => id.includes('.mode:'));
        expect(controls.some((id) => id.includes('accountChanges'))).toBe(true);
        expect(controls.filter((id) => /authPairingSessions|repeatKeys/.test(id))).toEqual([]);
    });
});
