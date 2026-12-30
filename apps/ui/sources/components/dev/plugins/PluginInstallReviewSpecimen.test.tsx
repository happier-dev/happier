import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createAutomaticApprovalContinuation } from '@happier-dev/protocol/actions/executor/automaticApprovalContinuation';
import type { ApprovalAutomaticChecksV1 } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import { createApprovalChecksSceneFixture } from '@/dev/testkit/fixtures/approvalAutomaticChecksFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { PluginInstallReviewRow } from '@/components/settings/plugins/model/usePluginInstallReviewSet';
import type { CustomModalChromeConfig } from '@/modal/types';
import { Text } from 'react-native';

installApprovalCommonModuleMocks({
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ renderCustomModals: true }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock();
    },
});
const account = createProviderSettingsAccountHarness();
const { PluginInstallReviewSpecimen } = await import('./PluginInstallReviewSpecimen');
const { PluginInstallOnMachinesSheet, readSharedConsentFacts } = await import('@/components/settings/plugins/listing/PluginInstallOnMachines');
const { Modal, ModalProvider } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storage');

afterEach(async () => {
    standardCleanup();
    vi.unstubAllGlobals();
    await account.reset();
});

it.each((['plain', 'e2ee'] as const).flatMap(mode => (['review', 'settled', 'single'] as const).map(state => ({ mode, state }))))('renders $mode $state approvals after the live inventory drops local rows', async ({ mode, state }) => {
    await account.restore({ serverIdentityId: 'srv_specimen_home', machines: [],
        ...(mode === 'e2ee' ? { e2eeSecret: new Uint8Array(32).fill(17) } : {}) });
    // The dev HTTP overlay forwards unrelated requests to the real Home boundary.
    vi.stubGlobal('fetch', account.home.request);
    const screen = await renderScreen(<ModalProvider><PluginInstallReviewSpecimen state={state} /></ModalProvider>);
    if (state !== 'single') {
        await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.installOnMachines.target.build-box.switch')).not.toBeNull());
        const machineIds = state === 'review' ? ['build-box', 'lab-pi', 'guest-laptop'] : ['build-box', 'media-server', 'office-nas'];
        for (const machineId of machineIds) {
            await act(async () => {
                screen.findByTestId(`settings.plugins.installOnMachines.target.${machineId}.switch`)?.props.onValueChange(true);
            });
        }
        await screen.pressByTestIdAsync('settings.plugins.installOnMachines.submit');
    }
    await act(async () => { storage.getState().applyArtifacts([], storage.getState().artifacts); });
    await vi.waitFor(() => {
        const text = screen.getTextContent();
        expect(text).not.toContain('approvals.loadError');
        if (state === 'single') {
            expect(screen.findByTestId('approvals.in-place')).not.toBeNull();
        } else if (state === 'review') {
            expect(text).toContain('settingsPlugins.installDeclined');
            expect(text).toContain('actionConfirmations.homeUnavailable');
            expect(text).toContain('This Machine does not allow plugin installation.');
            expect(screen.findByTestId('settings.plugins.installOnMachines.install')?.props.disabled, text).toBe(false);
            // Studio Mac mini and build-box report the same release: its facts read once, above the Machines.
            expect(text.split('settingsPlugins.installReviewSections.identity').length - 1, text).toBe(1);
            expect(screen.findByTestId('settings.plugins.installOnMachines.shared')).not.toBeNull();
            // Its section says what is specific to it: Studio Mac mini waits on this confirm.
            expect(text).toContain('settingsPlugins.multiInstall.ready');
            // A confirm is pending: the reassurance stays.
            expect(text).toContain('settingsPlugins.multiInstall.footerNote');
        } else {
            expect(text).toContain('settingsPlugins.multiInstall.installed');
            expect(text).toContain('settingsPlugins.installDeclined');
            expect(text).toContain('settingsPlugins.multiInstall.superseded');
            expect(text).toContain('This Machine runs Happier 0.2.14');
            expect(text).not.toContain('actionConfirmations.homeUnavailable');
            expect(text.split('settingsPlugins.installReviewSections.identity').length - 1, text).toBe(1);
            // Nothing waits on a confirm any more, so "Nothing installs until you confirm" would be false.
            expect(text).not.toContain('settingsPlugins.multiInstall.footerNote');
        }
    });
});

it('preserves the current Home transport during and after the install review specimen', async () => {
    await account.restore({ serverIdentityId: 'srv_transport_home', machines: [] });
    const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
    const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
    const { preparePluginInstallReviewHttpFixture } = await import('./pluginInstallReviewHttpFixture');
    const server = getServerProfileById(account.serverId);
    if (!server) throw new Error('Expected the specimen Home');
    const url = new URL('/health', server.serverUrl);
    const install = await preparePluginInstallReviewHttpFixture(account.serverId, [], new AbortController().signal);
    vi.stubGlobal('fetch', async () => new Response(null, { status: 418 }));
    const baseline = (await runtimeFetch(url)).status;
    const dispose = install();
    let during: number;
    try {
        during = (await runtimeFetch(url)).status;
    } finally { dispose(); }
    const after = (await runtimeFetch(url)).status;
    expect(baseline).not.toBe(418);
    expect([during, after]).toEqual([baseline, baseline]);
});

it('reads a fact once only when every Machine that reported facts reported it identically', () => {
    const identity = (version: string) => ({ key: 'identity', title: 'Identity', value: `Storage Sync · ${version}` });
    const access = { key: 'access', title: 'Required host access', value: 'Storage account' };
    expect(readSharedConsentFacts([[identity('2.4.0'), access], [identity('2.4.0'), access]])).toEqual([identity('2.4.0'), access]);
    // A different version stays with each Machine; what still matches is read once.
    expect(readSharedConsentFacts([[identity('2.4.0'), access], [identity('2.3.9'), access]])).toEqual([access]);
    // A fact one Machine lacks is not common.
    expect(readSharedConsentFacts([[identity('2.4.0'), access], [identity('2.4.0')]])).toEqual([identity('2.4.0')]);
    // One Machine's facts are its own; Machines without facts (unavailable Home, refused) do not count.
    expect(readSharedConsentFacts([[identity('2.4.0'), access], []])).toEqual([]);
});

const bulkOwner = 'account-a';
const bulkHome = 'srv_bulk_home';

function buildBulkInstallRequest(input: Readonly<{
    id: string; machineId: string; now: number; checks?: ApprovalAutomaticChecksV1; unevaluated?: boolean;
}>): ApprovalRequestV2 {
    const { id, machineId, now, checks, unevaluated } = input;
    const actionArgs = { machineId, source: { kind: 'marketplace', sourceId: 'acme-catalog', pluginId: 'acme.storage-sync', version: '2.4.0' } };
    return ApprovalRequestV2Schema.parse({
        v: 2, status: 'open', createdAtMs: now, updatedAtMs: now, createdBy: { surface: 'system' }, requestedSurface: 'ui',
        actionId: 'plugins.install', actionArgs, summary: 'Install Storage Sync',
        executionOriginV1: buildApprovalExecutionOriginV1({ actionId: 'plugins.install', input: actionArgs, targetSessionId: null,
            context: { surface: 'ui', authority: 'present_user', serverId: account.serverId, serverIdentityId: bulkHome,
                runtimeAccountId: bulkOwner, actionRequestId: id, actionCaller: { kind: 'host' },
                externalActionTarget: { kind: 'machine', machineId } } }),
        ...(checks ? { automaticChecks: { ...checks, humanApprovalRequired: true,
            selected: checks.selected.map(selected => ({ ...selected, actionIds: ['plugins.install'] })) } } : {}),
        preview: { actionId: 'plugins.install', actionArgs, summary: 'Install Storage Sync',
            ...(unevaluated ? {} : { pluginInstall: {
                permissionsDisclosure: 'daemonEvaluated', pendingReview: { kind: 'reviewRequired', reviewKind: 'installation',
                    pendingChangeId: `candidate-${machineId}`, reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
                    review: createPluginInstallationReviewFixture({ pluginId: 'acme.storage-sync', displayName: 'Storage Sync', version: '2.4.0' }) },
            } }),
        },
    });
}

function storeBulkInstallRequest(id: string, machineId: string, request: ApprovalRequestV2): PluginInstallReviewRow {
    const serverId = account.serverId;
    account.home.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
        id, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request), title: request.summary,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: request.createdAtMs, updatedAt: request.updatedAtMs, isDecrypted: true,
    }, bulkOwner));
    return { kind: 'approval', artifactId: id, serverId, target: { serverIdentityId: bulkHome, machineId },
        targetLabel: { machine: machineId, server: 'Home' } };
}

async function openBulkInstallReview(rows: PluginInstallReviewRow[], now: number, waitForSecond?: Promise<void>) {
    const candidates = rows.map(row => ({ target: row.target, displayName: row.targetLabel.machine, serverLabel: 'Home',
        availability: 'online' as const, observation: 'live' as const, observedAt: now }));
    // The card frame draws the sheet's subtitle and footer from its published chrome, as the modal host does. Its props
    // keep their identity across that re-render, as the memoized input the real caller passes does.
    const review = { pluginId: 'acme.storage-sync', rows };
    const close = () => undefined;
    function CardChrome() {
        const [shownReview, setShownReview] = React.useState(waitForSecond ? null : review);
        const run = React.useCallback(async () => {
            if (!waitForSecond) return;
            setShownReview({ ...review, rows: rows.slice(0, 1) });
            await waitForSecond;
            setShownReview(review);
        }, []);
        const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
        const card = chrome?.kind === 'card' ? chrome : null;
        return <>
            <PluginInstallOnMachinesSheet name="Storage Sync" candidates={candidates}
                initialTarget={rows[0]!.target} review={shownReview} run={run}
                onClosed={close} onClose={close} setChrome={setChrome} />
            {card?.subtitle ? <Text testID="installOnMachines.subtitle">{card.subtitle}</Text> : null}
            {card?.footer ?? null}
        </>;
    }
    const screen = await renderScreen(<ModalProvider><CardChrome /></ModalProvider>);
    if (waitForSecond) {
        const second = screen.findByTestId(`settings.plugins.installOnMachines.target.${rows[1]!.target.machineId}.switch`);
        await act(async () => second?.props.onValueChange(true));
    }
    await screen.pressByTestIdAsync('settings.plugins.installOnMachines.submit');
    return screen;
}

it('shows a ready Machine beside a checking Machine and waits to offer confirmation', async () => {
    await account.restore({ serverIdentityId: bulkHome, machines: [] });
    const now = Date.now();
    const rows = ['ready', 'delayed'].map(machineId => {
        const id = `bulk-progress-${machineId}`;
        return storeBulkInstallRequest(id, machineId, buildBulkInstallRequest({ id, machineId, now }));
    });
    const second = createDeferred<void>();
    try {
        const screen = await openBulkInstallReview(rows, now, second.promise);
        const prefix = 'settings.plugins.installOnMachines';
        try {
            await vi.waitFor(() => expect(screen.findByTestId(`${prefix}.outcome.ready`)).not.toBeNull());
            expect(screen.getTextContent()).toContain('settingsPlugins.multiInstall.checking');
            expect(screen.findByTestId(`${prefix}.outcome.delayed`)).toBeNull();
            expect(screen.findByTestId(`${prefix}.install`)).toBeNull();
        } finally {
            await act(async () => second.resolve());
        }
        await vi.waitFor(() => {
            expect(screen.findByTestId(`${prefix}.outcome.delayed`)).not.toBeNull();
            expect(screen.findByTestId(`${prefix}.install`)?.props.disabled).toBe(false);
        });
    } finally { second.resolve(); }
});

it('reviews one Machine’s pending check consent and returns it to the mixed bulk install without implicitly approving it', async () => {
    await account.restore({ serverIdentityId: bulkHome, machines: [] });
    const serverId = account.serverId;
    const now = Date.now();
    const rows = ['checked', 'ordinary', 'unevaluated'].map(machineId => {
        const id = `bulk-consent-${machineId}`;
        const checks = machineId === 'checked'
            ? createApprovalChecksSceneFixture('aconsent', { serverId, accountId: bulkOwner, nowMs: now, asker: 'person' }).approval.automaticChecks
            : undefined;
        return storeBulkInstallRequest(id, machineId, buildBulkInstallRequest({ id, machineId, now, checks, unevaluated: machineId === 'unevaluated' }));
    });
    const stringify = vi.spyOn(JSON, 'stringify');
    onTestFinished(() => { stringify.mockRestore(); });
    const screen = await openBulkInstallReview(rows, now);
    // The no-check neighbor stays eligible while consent holds only the checked Machine.
    await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.installOnMachines.outcome.ordinary')).not.toBeNull());
    expect(screen.getTextContent()).toContain('settingsPlugins.installReviewSections.identity');
    expect(screen.findByTestId('settings.plugins.installOnMachines.install')?.props.disabled).toBe(false);
    expect(screen.findByTestId('settings.plugins.installOnMachines.outcome.checked')).toBeNull();
    expect.soft(screen.getTextContent()).toContain('capabilities.store.softwarePage.installOnOne(machine=ordinary)');
    await screen.pressByTestIdAsync('settings.plugins.installOnMachines.install');
    await vi.waitFor(() => expect(JSON.parse(account.home.artifacts(serverId).readPlainBody('bulk-consent-ordinary') ?? 'null')).toMatchObject({
        decision: { kind: 'approve' },
    }));
    const held = ApprovalRequestV2Schema.parse(JSON.parse(account.home.artifacts(serverId).readPlainBody('bulk-consent-checked')!));
    expect(held.decision).toBeUndefined();
    expect(held.automaticChecks?.humanDecision).toBeUndefined();
    expect(held.automaticChecks?.consents[0]?.decision).toBe('pending');
    await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.installOnMachines.withheld.unevaluated')).not.toBeNull());
    expect(ApprovalRequestV2Schema.parse(JSON.parse(account.home.artifacts(serverId).readPlainBody('bulk-consent-unevaluated')!)).decision)
        .toBeUndefined();
    expect(screen.findByTestId('settings.plugins.installOnMachines.review.checked')).not.toBeNull();
    const rosterReads = () => account.home.requestsFor('/v1/artifacts/bulk-consent-checked/access/grants')
        .filter(request => request.method === 'GET' && request.serverId === serverId).length;
    expect(rosterReads()).toBe(0);
    await screen.pressByTestIdAsync('settings.plugins.installOnMachines.review.checked');
    await vi.waitFor(() => expect(screen.findByTestId('approvals.automatic-checks:consent')).not.toBeNull());
    expect(rosterReads(), 'opening Review requests the held Machine roster once').toBe(1);
    expect(screen.getTextContent()).toContain('workflows.triggers.checks.allow');
    expect(screen.getTextContent()).toContain('workflows.triggers.checks.skip');
    await screen.pressByTestIdAsync('approvals.reject');
    await vi.waitFor(() => expect(JSON.parse(account.home.artifacts(serverId).readPlainBody('bulk-consent-checked') ?? 'null')).toMatchObject({
        status: 'open', automaticChecks: { consents: [{ decision: 'skip' }] },
    }));
    const updated = ApprovalRequestV2Schema.parse(JSON.parse(account.home.artifacts(serverId).readPlainBody('bulk-consent-checked')!));
    expect(updated.decision).toBeUndefined();
    expect(updated.automaticChecks?.humanDecision).toBeUndefined();
    // Closing the native/modal presentation boundary returns to the already-mounted bulk sheet.
    const openedReview = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
    const modalId = vi.mocked(Modal.show).mock.results.at(-1)?.value;
    if (!openedReview || typeof modalId !== 'string') throw new Error('Expected the in-place approval review');
    await act(async () => { openedReview.onRequestClose?.(); Modal.hide(modalId); });
    // The canonical Artifact update reaches the existing row; the next bulk press includes this Machine.
    await vi.waitFor(() => expect(screen.findByTestId('settings.plugins.installOnMachines.outcome.checked')).not.toBeNull());
    expect(screen.findByTestId('settings.plugins.installOnMachines.install')?.props.disabled).toBe(false);
    expect(screen.getTextContent()).toContain('capabilities.store.softwarePage.installOnOne(machine=checked)');
    await screen.pressByTestIdAsync('settings.plugins.installOnMachines.install');
    await vi.waitFor(() => expect(JSON.parse(account.home.artifacts(serverId).readPlainBody('bulk-consent-checked') ?? 'null')).toMatchObject({
        decision: { kind: 'approve' }, automaticChecks: { humanDecision: { kind: 'approve' }, consents: [{ decision: 'skip' }] },
    }));
    const cloneAttempts = stringify.mock.calls.filter(([value]) => Array.isArray(value) && value.some(
        (fact: unknown) => typeof fact === 'object' && fact !== null && 'key' in fact && fact.key === 'identity'
            && 'title' in fact && fact.title === 'settingsPlugins.installReviewSections.identity' && 'value' in fact,
    ));
    expect(cloneAttempts, 'mounted consent facts are kept as render data').toHaveLength(0);
    await screen.unmount();
});

it('keeps a failed check out of bulk install and offers its explicit override in Review', async () => {
    await account.restore({ serverIdentityId: bulkHome, machines: [] });
    const serverId = account.serverId;
    const now = Date.now();
    const overrideId = 'bulk-override-checked';
    const ordinaryId = 'bulk-override-ordinary';
    const checks = createApprovalChecksSceneFixture('achecking', { serverId, accountId: bulkOwner, nowMs: now, asker: 'person' }).approval.automaticChecks;
    const checking = buildBulkInstallRequest({ id: overrideId, machineId: 'checked', now, checks });
    const continuation = createAutomaticApprovalContinuation({
        actionAutomations: {
            select: async () => { throw new Error('The saved selection should be reused'); },
            wait: async () => ({ state: 'failed', errorCode: 'workflow_failed' }),
            settle: async () => undefined,
        },
        approvalsUpdate: async ({ request }) => {
            expect(decideApprovalRequestTransition(checking, request)).toEqual({ ok: true, changed: true });
            return { ok: true };
        },
    }, async () => { throw new Error('A failed check should wait for an override'); });
    const outcome = await continuation.resume(overrideId, checking, { surface: 'ui', serverId });
    expect(outcome).toMatchObject({ kind: 'pending', request: { status: 'open', automaticChecks: {
        phase: 'override', results: [{ outcome: 'failed', reason: 'workflow_failed' }],
    } } });
    if ('ok' in outcome || outcome.kind !== 'pending') throw new Error('Expected to produce an open override request');
    const screen = await openBulkInstallReview([
        storeBulkInstallRequest(overrideId, 'checked', ApprovalRequestV2Schema.parse(outcome.request)),
        storeBulkInstallRequest(ordinaryId, 'ordinary', buildBulkInstallRequest({ id: ordinaryId, machineId: 'ordinary', now })),
    ], now);
    try {
        const prefix = 'settings.plugins.installOnMachines';
        await vi.waitFor(() => {
            expect(screen.findByTestId(`${prefix}.withheld.checked`)).not.toBeNull();
            expect(screen.findByTestId(`${prefix}.outcome.ordinary`)).not.toBeNull();
        });
        // One outcome row per Machine: the failed check's question carries its Review, never a second Review row.
        expect(screen.findByTestId(`${prefix}.review.checked`)).toBeNull();
        // Every Machine is on the one Home: no Machine repeats it under its name.
        const machineGroups = screen.findAll(node => typeof node.type !== 'string' && node.props.testID === `${prefix}.machine.checked`);
        expect(machineGroups.length).toBeGreaterThan(0);
        expect(machineGroups.map(node => node.props.description)).toEqual(machineGroups.map(() => undefined));
        const getRosterReads = (id: string) => account.home.requestsFor(`/v1/artifacts/${id}/access/grants`)
            .filter(request => request.method === 'GET' && request.serverId === serverId).length;
        expect.soft([getRosterReads(overrideId), getRosterReads(ordinaryId)], 'two loaded Machine rows before opening Review').toEqual([0, 0]);
        expect.soft(screen.findByTestId(`${prefix}.outcome.checked`) === null).toBe(true);
        expect.soft(screen.findByTestId(`${prefix}.withheld.checked`) !== null).toBe(true);
        expect.soft(screen.getTextContent()).toContain('workflows.triggers.checks.overrideTitle');
        expect.soft(screen.getTextContent()).toContain('capabilities.store.softwarePage.installOnOne(machine=ordinary)');
        expect(screen.getTextContent()).toContain('settingsPlugins.multiInstall.reviewOnOne(machine=ordinary)');
        await screen.pressByTestIdAsync(`${prefix}.install`);
        await vi.waitFor(() => expect(JSON.parse(account.home.artifacts(serverId).readPlainBody(ordinaryId) ?? 'null')).toMatchObject({
            decision: { kind: 'approve' },
        }));
        await vi.waitFor(() => expect(screen.findByTestId(`${prefix}.install`)?.props.loading).not.toBe(true));
        // Only the held Machine is left open and nothing here can confirm it: no "Install on 0 Machines" primary, and
        // no "Confirm once" subtitle.
        await vi.waitFor(() => expect(screen.findByTestId(`${prefix}.install`)).toBeNull());
        expect(screen.findByTestId(`${prefix}.cancel`)).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('settingsPlugins.multiInstall.reviewOnOne(machine=ordinary)');
        const approvalWrites = () => account.home.requestsFor(`/v1/artifacts/${overrideId}`).filter(request => request.method === 'POST');
        expect.soft(approvalWrites()).toHaveLength(0);
        const afterFooter = JSON.parse(account.home.artifacts(serverId).readPlainBody(overrideId) ?? 'null');
        expect.soft(afterFooter?.decision).toBeUndefined();
        expect(afterFooter).toMatchObject({ status: 'open', automaticChecks: { phase: 'override' } });
        await screen.pressByTestIdAsync(`${prefix}.withheld.checked`);
        await vi.waitFor(() => expect(screen.findByTestId('approvals.automatic-checks:override')).not.toBeNull());
        expect.soft(getRosterReads(overrideId), 'opening one Review reads its roster once').toBe(1);
        expect.soft(getRosterReads(ordinaryId), 'the other Machine stays unread').toBe(0);
        expect(screen.getTextContent()).toContain('workflows.triggers.checks.approveAnyway');
        await screen.pressByTestIdAsync('approvals.approve');
        await vi.waitFor(() => expect(JSON.parse(account.home.artifacts(serverId).readPlainBody(overrideId) ?? 'null')).toMatchObject({
            status: 'approved', decision: { kind: 'approve' }, automaticChecks: { phase: 'passed' },
        }));
        expect(approvalWrites()).toHaveLength(1);
    } finally {
        await screen.unmount();
    }
});

it('says a Machine\'s refused install in this flow\'s words: the registry it needs, or the plugin by name while another change runs', async () => {
    await account.restore({ serverIdentityId: bulkHome, machines: [] });
    const now = Date.now();
    const settled = (machineId: string, result: Extract<PluginInstallReviewRow, { kind: 'settled' }>['result']): PluginInstallReviewRow => ({
        kind: 'settled', target: { serverIdentityId: bulkHome, machineId }, targetLabel: { machine: machineId, server: 'Home' }, result });
    const screen = await openBulkInstallReview([
        settled('registry-box', { ok: false, errorCode: 'plugin_registry_profile_required',
            error: "Npm registry 'https://registry.example.test' requires a usable registry profile before installing acme-storage-sync.",
            details: { registryOrigin: 'https://registry.example.test', packageName: 'acme-storage-sync', registryProfileId: null } }),
        settled('busy-box', { ok: false, errorCode: 'busy', error: 'Another plugin change is already in progress for acme.storage-sync.' }),
    ], now);
    try {
        const prefix = 'settings.plugins.installOnMachines';
        await vi.waitFor(() => expect(screen.findByTestId(`${prefix}.outcome.busy-box`)).not.toBeNull());
        const text = screen.getTextContent();
        expect(text).toContain('settingsPlugins.discover.registrySelectionRequired(origin=https://registry.example.test)');
        expect(text).toContain('settingsPlugins.multiInstall.busyReason(name=Storage Sync)');
        expect(text).not.toContain('requires a usable registry profile');
        expect(text).not.toContain('acme.storage-sync');
    } finally {
        await screen.unmount();
    }
});
