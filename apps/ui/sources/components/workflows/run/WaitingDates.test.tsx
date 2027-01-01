import * as React from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CLOUD_COMPUTER_OFFER_PATH_V1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { WORKFLOW_RUN_MACHINE_ENDED_V1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// Only Home HTTP/credentials, navigation and paint leave the real path.
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 320, placement: 'bottom' }));
// The computer list draws its rows after a layout pass this renderer has none of.
vi.mock('@legendapp/list/react-native', async importOriginal => ({ ...(await importOriginal<Record<string, unknown>>()),
    LegendList: (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({ renderItems: true }).module.LegendList }));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { resetWorkflowLibraryReadsForTests } = await import('@/components/workflows/library/workflowLibraryReads');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { WorkflowTriggerRunHistory } = await import('@/components/workflows/triggers/WorkflowTriggerRunHistory');
const { findHomeHubBuiltinSection } = await import('@/components/hub/homeHubSections');
const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
const { presentReadyHome } = await import('@/components/hub/homeArrival');
const { PresentationNoticeHost } = await import('@/components/sessions/presentation/PresentationNoticeHost');
const { retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');

const route = '/v3/automations/runs/workflow-storage';
const triggerId = AutomationTriggerIdSchema.parse('monthly-report');
const DAY = 24 * 60 * 60 * 1000;
let serverId: string;
let homeId: string;
let runs: WorkflowRunSummaryV1[];
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();

const weekday = (at: number) => new Date(at).toLocaleDateString('en', { weekday: 'long' });

function queuedDate(at: number, overrides: Parameters<typeof createWorkflowRunSummaryFixture>[0] = {}, automationId = 'report') {
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerRevision: 1, triggerKind: 'schedule',
        occurrenceKey: 'A'.repeat(43), occurredAt: at, evidence: { scheduledFor: at, timezone: 'UTC' } });
    return createWorkflowRunSummaryFixture({ id: 'date-1', ownerAccountId: 'account-a', state: 'queued', revision: 4, machineId: 'shop',
        origin: { kind: 'automation', automationId, cause }, moveScopeEligible: overrides.automationScopeSessionId == null, ...overrides });
}

function machine(id: string, displayName: string, on: boolean, managedInputRuntime?: ReturnType<typeof createMachineFixture>['managedInputRuntime']) {
    return createMachineFixture({ id, active: on, activeAt: on ? Date.now() : Date.now() - 2 * DAY,
        metadata: { ...createMachineFixture().metadata!, displayName }, ...(managedInputRuntime ? { managedInputRuntime } : {}) });
}

async function publishMachines(...machines: ReturnType<typeof machine>[]) {
    await publishMachineInventoryForTest({ serverId, accountId: 'account-a' }, machines);
}

const renderHistory = () => renderScreen(<WorkflowTriggerRunHistory automationId="report" triggerId={triggerId} triggerName="Monthly report" />);
const row = 'workflow-run-row:date-1';
const option = (machineId: string) => `waiting-occurrence:date-1-option:${machineId}`;

beforeEach(async () => {
    previous = storage.getState();
    applied = getAppliedActiveServerSnapshot();
    available = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    homeId = `srv_dates_${crypto.randomUUID()}`;
    await home.addHome({ name: 'Shop Home', serverUrl: `https://waiting-dates-${crypto.randomUUID()}.test`, serverIdentityId: homeId, accountId: 'account-a', currentAccount: true });
    // Its own Account's work names the Home by its published identity.
    serverId = homeId;
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.getState().activateProfileScope({ serverId, accountId: 'account-a' });
    storage.setState({ workflowRunsById: {}, workflowRunDetailsById: {}, workflowRunListWindows: {}, workflowRunInvocationsByRunId: {} });
    home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    home.answer(serverId, '/v1/features', { body: createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true }, automations: { enabled: true } } }) });
    home.answer(serverId, '/v3/automations', { body: { automations: [], nextCursor: null } });
    home.answer(serverId, route, { select: async input => {
        const request = (input as { request?: { states?: string[]; origin?: string } }).request;
        return { body: { runs: request?.states && !request.states.includes('queued') ? [] : runs,
            acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {} } };
    } });
    routerPush.mockReset();
});
afterEach(async () => {
    await standardCleanup();
    retirePresentationNotice();
    resetWorkflowLibraryReadsForTests();
    retireActiveServerAccountScopeLifetime();
    await home.reset();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

it('History says since when a date waits and for which computer, moves it, and names the new computer', async () => {
    const monday = Date.now() - 2 * DAY;
    runs = [queuedDate(monday)];
    await publishMachines(machine('shop', 'Shop computer', false), machine('studio', 'Studio Mac', true), machine('old', 'Old laptop', false));
    const screen = await renderHistory();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(row)).not.toBeNull());
    expect(screen.getTextContent()).toContain('Waiting for Shop computer');
    expect(screen.getTextContent()).toContain(`Since ${weekday(monday)}`);
    // Its day stands before the words; the schedule it stands under isn't named again.
    expect(screen.getTextContent()).toContain(String(new Date(monday).getDate()));
    expect(screen.getTextContent()).not.toContain('Monthly report');
    // The computer's name is said once.
    expect(screen.getTextContent().split('Shop computer')).toHaveLength(2);

    home.answer(serverId, '/v3/automations/runs/date-1/move', { status: 409, body: { error: 'target_unavailable' } });
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('studio'))).not.toBeNull());
    expect(screen.findHostByTestId(option('shop'))).toBeNull();
    await screen.pressByTestIdAsync(option('studio'));
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('That computer can’t take it. Choose another one.'));
    expect(home.requestsFor('/v3/automations/runs/date-1/move').at(-1)?.input).toEqual({ machineId: 'studio', expectedRevision: 4 });

    home.answer(serverId, '/v3/automations/runs/date-1/move', { select: async () => {
        runs = [queuedDate(monday, { machineId: 'studio', revision: 5 })];
        return { body: { run: { id: 'date-1', automationId: 'report', state: 'queued', revision: 5 } } };
    } });
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('studio'))).not.toBeNull());
    await screen.pressByTestIdAsync(option('studio'));
    await waitForHomeGovernance(() => expect(home.requestsFor('/v3/automations/runs/date-1/move')).toHaveLength(2));
    storage.setState({ automations: { report: { id: 'report', name: 'Monthly report', enabled: true, triggers: [],
        assignments: [{ machineId: 'shop', enabled: true, priority: 0 }] } as never } });
    await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:date-1']); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Works on Studio Mac now'));
    expect(screen.getTextContent()).toContain('Only this one. The next stays on Shop computer');
    expect(screen.findHostByTestId('waiting-occurrence:date-1')).toBeNull();
});

it.each([
    { scope: 'chat', eligible: true, showsSharedMachine: false },
    { scope: null, eligible: true, showsSharedMachine: true },
    { scope: null, eligible: false, showsSharedMachine: false },
    { scope: null, eligible: undefined, showsSharedMachine: false },
] as const)('History shows the admitted Move choices for scope $scope and eligibility $eligible', async ({ scope, eligible, showsSharedMachine }) => {
    runs = [queuedDate(Date.now() - 2 * DAY, { automationScopeSessionId: scope, moveScopeEligible: eligible })];
    await publishMachines(machine('shop', 'Shop computer', false), machine('studio', 'Studio Mac', true), {
        ...machine('shared', 'Shared laptop', true), isShared: true,
        access: { custodian: { accountId: 'account-b', displayName: 'Ben' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
    });
    const screen = await renderHistory();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('waiting-occurrence:date-1:skip')).not.toBeNull());
    const move = 'waiting-occurrence:date-1:move';
    expect(screen.findHostByTestId(move) !== null).toBe(eligible === true);
    if (!eligible) return;
    await screen.pressByTestIdAsync(move);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('studio'))).not.toBeNull());
    expect(screen.findHostByTestId(option('shared')) !== null).toBe(showsSharedMachine);
});

/** The person's saved cloud presets: two the Home starts by itself, on its hours and on the person's own key, and one that waits for their devices. */
async function serveCloudPresets(mode: 'plain' | 'e2ee' = 'plain') {
    const owner = { kind: 'account', accountId: 'account-a' } as const;
    const launch = { provider: { pluginId: 'fixture.compute', localId: 'server' }, schemaVersion: 1, name: 'Box', choices: {} };
    const presets = [
        createPlainManagedMachinePresetFixture({ id: 'office', homeId, revision: 2, name: 'Office cloud', owner, funding: { kind: 'home', size: 'standard' } }),
        createPlainManagedMachinePresetFixture({ id: 'own-key', homeId, revision: 1, name: 'Studio sandbox', owner, launch,
            hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } }),
        createPlainManagedMachinePresetFixture({ id: 'attended', homeId, revision: 1, name: 'Needs my devices', owner, launch }),
    ];
    home.answer(serverId, '/v1/account/encryption', { body: { mode, updatedAt: 0 } });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { managedMachineCreationEnabled: true } }, version: 1 } });
    home.answer(serverId, CLOUD_COMPUTER_OFFER_PATH_V1, { body: {
        sizes: ['standard'], sources: [{ includedMillicredits: 1_000, availableMillicredits: 1_000 }], encryptedStartReady: true } });
    home.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets } });
    home.answer(serverId, '/v1/machines/presets/get', { select: async input => ({ body: { kind: 'found',
        preset: presets.find(preset => preset.id === (input as { presetId?: string }).presetId) ?? presets[0] } }) });
    await act(async () => { storage.getState().applySettingsLocal({ managedMachineCreationEnabled: true }); });
    return { office: `waiting-occurrence:date-1-managed-machine:${homeId}:preset:office:2` };
}

/** The cloud rows arrive outside a press; their handlers follow once React has settled. */
const settleMenu = () => act(async () => {});
const MOVE = '/v3/automations/runs/date-1/move';
const scheduleSet = (facts: object) => ({ workflowTriggerSetsById: { report: { automationId: 'report', revision: 1, enabled: true, triggers: [],
    health: 'available', target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [] } },
    project: { machineId: 'shop', directory: '/shop' }, ...facts } } }) as never;

it('one date moves to a saved cloud computer: a refusal keeps it with the reason, and then it says where it works', async () => {
    const monday = Date.now() - 2 * DAY;
    runs = [queuedDate(monday)];
    const { office } = await serveCloudPresets();
    await publishMachines(machine('shop', 'Shop computer', false));
    storage.setState(scheduleSet({}));
    const screen = await renderHistory();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('waiting-occurrence:date-1:move')).not.toBeNull());
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(office)).not.toBeNull());
    const menu = screen.getTextContent();
    expect(menu).toContain('Cloud computers');
    expect(menu).toContain('Office cloud');
    expect(menu).toContain('Studio sandbox');
    // Only what this date can use: nothing new is made here, and the Home couldn't start the other one alone.
    expect(menu).not.toContain('Needs my devices');
    expect(menu).not.toContain('New cloud computer');
    expect(menu).not.toContain('One-off machine');
    expect(menu).not.toContain('You have no other computer here');

    for (const [reason, sentence] of [
        ['cloud_runs_required', 'This preset can’t start while your devices are off'],
        ['permission_denied', 'A cloud computer can’t take this one'],
    ] as const) {
        home.answer(serverId, MOVE, { status: 422, body: { error: 'target_unavailable', details: { reason } } });
        if (!screen.findHostByTestId(office)) await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(office)).not.toBeNull());
        await settleMenu();
        await screen.pressByTestIdAsync(office);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(sentence));
        expect(screen.getTextContent()).toContain('Waiting for Shop computer');
        expect(screen.findHostByTestId('waiting-occurrence:date-1:skip')).not.toBeNull();
    }

    const refused = home.requestsFor(MOVE).length;
    storage.setState({ automations: { report: { id: 'report', name: 'Monthly report', enabled: true, triggers: [],
        assignments: [{ machineId: 'shop', enabled: true, priority: 0 }] } as never } });
    home.answer(serverId, MOVE, { select: async () => {
        // Nothing holds it until its cloud computer is there.
        runs = [queuedDate(monday, { machineId: null, revision: 5 })];
        return { body: { run: { id: 'date-1', automationId: 'report', state: 'queued', revision: 5 } } };
    } });
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(office)).not.toBeNull());
    await settleMenu();
    await screen.pressByTestIdAsync(office);
    await waitForHomeGovernance(() => expect(home.requestsFor(MOVE)).toHaveLength(refused + 1));
    expect(home.requestsFor(MOVE).at(-1)?.input).toEqual({ presetTarget: { homeId, presetId: 'office' }, expectedRevision: 4 });
    await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:date-1']); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Works on a cloud computer now'));
    expect(screen.getTextContent()).toContain('Only this one. The next stays on Shop computer');
    expect(screen.findHostByTestId('waiting-occurrence:date-1')).toBeNull();
});

const REPORT_STEP = { kind: 'step', id: 'write', prompt: 'Write it', reportFile: { name: 'report.md', mimeType: 'text/markdown' } };
it.each([
    { name: 'an encrypted Account', mode: 'e2ee', scope: null, facts: {}, offered: false },
    { name: 'a date that writes into its Bot’s chat', mode: 'plain', scope: 'bot', facts: {}, offered: false },
    { name: 'a Bot’s date that only brings its report', mode: 'plain', scope: 'bot',
        facts: { target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [REPORT_STEP] } } }, offered: true },
    { name: 'a date that works in a Project', mode: 'plain', scope: null,
        facts: { project: { machineId: 'shop', directory: '/shop', workspaceRefId: 'shop-copy' } }, offered: false },
] as const)('$name is offered a cloud computer: $offered', async ({ mode, scope, facts, offered }) => {
    runs = [queuedDate(Date.now() - 2 * DAY, { automationScopeSessionId: scope, moveScopeEligible: true })];
    const { office } = await serveCloudPresets(mode);
    await publishMachines(machine('shop', 'Shop computer', false), machine('studio', 'Studio Mac', true));
    storage.setState(scheduleSet(facts));
    const screen = await renderHistory();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('waiting-occurrence:date-1:move')).not.toBeNull());
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('studio'))).not.toBeNull());
    if (offered) {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(office)).not.toBeNull());
        // Only the Home's own computers bring a report back to the Bot's chat.
        expect(screen.getTextContent()).not.toContain('Studio sandbox');
    } else {
        // The mode is known by now, so a choice that could come would be there.
        if (mode === 'e2ee') await waitForHomeGovernance(() => expect(home.requestsFor('/v1/account/encryption').length).toBeGreaterThan(0));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
        expect(screen.findHostByTestId(office)).toBeNull();
        expect(screen.getTextContent()).not.toContain('Office cloud');
    }
});

it.each([
    { kind: 'workflow', ref: 'repo:.happier/workflows/report.yaml' },
    { kind: 'inline', definition: { version: 1, inputs: [], blocks: [] } },
] as const)('a Project date can move to a computer with its checkout ($kind)', async target => {
    runs = [queuedDate(Date.now() - 2 * DAY)];
    await publishMachines(machine('shop', 'Shop computer', false), machine('studio', 'Studio Mac', true), machine('desk', 'Desk', true));
    const ref = (id: string, machineId: string) => ({ id, serverId, machineId, rootPath: `/${id}`, projectKey: 'shop-project', createdAtMs: 1 });
    const checkouts = (...workspaceRefs: ReturnType<typeof ref>[]) => storage.setState({ projectAccountRows: {
        scope: { serverId, accountId: 'account-a' }, status: 'ready', coverage: 'complete', workspaceRefs,
        relationships: [], organizations: [], revisionsByPhysicalKey: {} } as never });
    const screen = await renderHistory();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('waiting-occurrence:date-1:move')).not.toBeNull());
    await act(async () => {
        checkouts(ref('shop-copy', 'shop'), ref('desk-copy', 'desk'));
        storage.setState({ workflowTriggerSetsById: { report: { automationId: 'report', revision: 1, enabled: true, triggers: [],
            // What a list says of it while the computer with its file is off.
            health: target.kind === 'inline' ? 'available' : 'source_unavailable', sourceUnavailableCode: 'target_unavailable', target,
            project: { machineId: 'shop', directory: '/shop-copy', workspaceRefId: 'shop-copy' } } } as never });
    });
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('studio'))).not.toBeNull());
    expect(screen.getTextContent()).toContain('Needs a copy first');
    home.answer(serverId, '/v3/automations/runs/date-1/move', { status: 409, body: { error: 'target_unavailable',
        details: { reason: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } } });
    await screen.pressByTestIdAsync(option('studio'));
    expect(home.requestsFor('/v3/automations/runs/date-1/move')).toHaveLength(0);
    // The Home knows better than this device's list.
    await screen.pressByTestIdAsync(option('desk'));
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('That computer doesn’t have this Project'));

    // Only the computer could open an encrypted date and see that its Project is missing.
    runs = [queuedDate(Date.now() - 2 * DAY, { state: 'failed', machineId: 'desk', revision: 6, availability: { cancel: false },
        errorCode: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, finishedAt: new Date().toISOString() })];
    await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:date-1']); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('This Project isn’t on Desk, so nothing ran'));
    expect(screen.findHostByTestId('waiting-occurrence:date-1:skip')).toBeNull();
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:move');
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('desk'))).not.toBeNull());
});

it('History offers no repair while a cloud computer wakes by itself, and reads a stopped date as skipped', async () => {
    runs = [queuedDate(Date.now() - 2 * DAY)];
    await publishMachines(machine('shop', 'Cloud box', false, { state: 'asleep', nativeReady: null, asleepWake: 'onSend' } as never));
    const screen = await renderHistory();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(row)).not.toBeNull());
    expect(screen.findHostByTestId('waiting-occurrence:date-1')).toBeNull();
    expect(screen.getTextContent()).not.toContain('Waiting for');
    await screen.unmount();
    resetWorkflowLibraryReadsForTests();
    storage.setState({ workflowRunsById: {}, workflowRunListWindows: {} });

    const skipped = { ...queuedDate(Date.now() - 2 * DAY, { state: 'cancelled', revision: 5, finishedAt: new Date().toISOString() }), wasTaken: false };
    runs = [skipped];
    const after = await renderHistory();
    await waitForHomeGovernance(() => expect(after.findHostByTestId(row)).not.toBeNull());
    expect(after.getTextContent()).toContain('Skipped');
    expect(after.getTextContent()).not.toContain('Stopped');
});

it('History names a computer that was removed before it took a scheduled date', async () => {
    runs = [{ ...queuedDate(Date.now() - 2 * DAY, { state: 'cancelled', revision: 5, finishedAt: new Date().toISOString(),
        errorCode: WORKFLOW_RUN_MACHINE_ENDED_V1 }), wasTaken: false }];
    const screen = await renderHistory();
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(row)).not.toBeNull());
    expect(screen.getTextContent()).toContain('was stopped or removed before this finished');
    expect(screen.getTextContent()).not.toContain('Skipped');
});

it('a time that has come is said once, by the date that waits for it', async () => {
    runs = [];
    const screen = await renderScreen(<WorkflowTriggerRunHistory automationId="report" triggerId={triggerId} triggerName="Monthly report" nextRunAt={Date.now() - DAY} />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Next run pending'));
    await screen.unmount();
    resetWorkflowLibraryReadsForTests();
    runs = [queuedDate(Date.now() - DAY)];
    await publishMachines(machine('shop', 'Shop computer', false));
    const waits = await renderScreen(<WorkflowTriggerRunHistory automationId="report" triggerId={triggerId} triggerName="Monthly report" nextRunAt={Date.now() - DAY} />);
    await waitForHomeGovernance(() => expect(waits.getTextContent()).toContain('Waiting for Shop computer'));
    expect(waits.getTextContent()).not.toContain('Next run pending');
});

it.each(['account', 'chat Repeat'] as const)('Workflows keeps one next date above its waiting occurrence (%s)', async (scope) => {
    const { WorkflowsWaitingDates } = await import('@/components/workflows/library/WorkflowsWaitingDates');
    const { buildRepeatResultWrite, createRepeatResultForm, findRepeatResultSchedules } =
        await import('@/components/workflows/repeat/repeatResult');
    const { PresentationNoticeHost: Notices } = await import('@/components/sessions/presentation/PresentationNoticeHost');
    const waitsSince = Date.now() - 2 * DAY;
    const next = Date.UTC(new Date().getUTCFullYear() + 1, 4, 4, 9);
    const chat = scope === 'chat Repeat';
    const scopeSessionId = chat ? 'chat' : null;
    runs = [queuedDate(waitsSince, { automationScopeSessionId: scopeSessionId })];
    await publishMachines(machine('shop', 'Shop computer', false));
    const artifact: DecryptedArtifact = { id: 'report', title: 'Monthly report', isDecrypted: true, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const form = createRepeatResultForm({
        result: { artifact, serverId, returnedVersion: 1, returned: { v: 1, at: 1, by: { kind: 'session', id: 'chat' } } },
        timezone: 'UTC',
    });
    const saved = buildRepeatResultWrite({ ...form, then: { ...form.then, prompt: 'Prepare the report' } }, { artifact }, 'chat');
    if (!saved || saved.kind !== 'add' || 'observationOnly' in saved.request) {
        throw new Error('Expected the Repeat form to build an executable schedule');
    }
    const { display, target, trigger, executionTarget, repeatResult } = saved.request;
    if (!display || !target || target.kind !== 'inline') throw new Error('Expected a named Repeat schedule with an inline workflow');
    const set = WorkflowTriggerSetV1Schema.parse({ name: display.name, automationId: 'report', scopeSessionId, revision: 1, enabled: true,
        health: 'available', target, ...(chat ? { context: { executionTarget, repeatResult } } : {}),
        triggers: [{ ...trigger, id: triggerId, revision: 1, nextRunAt: next,
            createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null }] });
    storage.setState({ workflowTriggerSetsById: { report: set } });
    const repeatSchedules = findRepeatResultSchedules([set]);
    const toggle = vi.fn(async () => {});
    const editor = { open: vi.fn(async () => {}), toggle, pending: new Set<string>() } as never;
    const screen = await renderScreen(<><WorkflowsWaitingDates demanded editor={editor} repeatSchedules={repeatSchedules} /><Notices /></>);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('waiting-occurrence:date-1:skip')).not.toBeNull());
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toMatch(/Next: .*4 May|Next: .*May 4/));
    const text = screen.getTextContent();
    expect(text.indexOf('Next: ')).toBeLessThan(text.indexOf('Waiting for Shop computer'));
    expect(text.split('Monthly report')).toHaveLength(2);
    const covered = new Date(waitsSince);
    covered.setUTCDate(0);
    const month = covered.toLocaleDateString('en', { month: 'long', timeZone: 'UTC' });
    expect(text).toContain(`Since ${weekday(waitsSince)}, about ${month}`);
    expect(screen.getTextContent().split('Next: ')).toHaveLength(2);
    expect(screen.findHostByTestId('workflows-home:schedule:report')).not.toBeNull();
    // The Home refuses to move a chat's own date.
    if (!chat) return;
    expect(screen.findHostByTestId('waiting-occurrence:date-1:move')).toBeNull();

    home.answer(serverId, route, { select: async input => {
        if ((input as { operation?: string }).operation === 'cancel') {
            runs = [{ ...queuedDate(waitsSince, { automationScopeSessionId: scopeSessionId, state: 'cancelled', revision: 6, availability: { cancel: false }, finishedAt: new Date().toISOString() }), wasTaken: false }];
            return { body: { intent: 'cancelled' } };
        }
        return { body: { runs, acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {} } };
    } });
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:skip');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Skipped. The next one is on'));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('workflow-run-row:date-1')).toBeNull());
    expect(screen.findHostByTestId('workflows-home:schedule:report')).not.toBeNull();
});

const undoSkipPath = '/v3/automations/runs/date-1/undo-skip';

/** Skips the waiting date in History, as the App's one notice stands over it. */
async function skipInHistory(monday: number, says = 'This one is left out', scheduled?: Readonly<{ scheduleExpr: string; nextRunAt: number; botId?: string }>) {
    const scope = scheduled?.botId ? { automationScopeSessionId: scheduled.botId } : {};
    runs = [queuedDate(monday, scope)];
    await publishMachines(machine('shop', 'Shop computer', false), machine('studio', 'Studio Mac', true));
    home.answer(serverId, route, { select: async input => {
        if ((input as { operation?: string }).operation === 'cancel') {
            runs = [{ ...queuedDate(monday, { ...scope, state: 'cancelled', revision: 6, availability: { cancel: false }, finishedAt: new Date().toISOString() }), wasTaken: false }];
            return { body: { intent: 'cancelled' } };
        }
        return { body: { runs, acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {} } };
    } });
    const screen = await renderScreen(<><WorkflowTriggerRunHistory automationId="report" triggerId={triggerId} triggerName="Monthly report" /><PresentationNoticeHost /></>);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('waiting-occurrence:date-1:skip')).not.toBeNull());
    if (scheduled) await act(async () => { storage.setState({ workflowTriggerSetsById: { report: { automationId: 'report', revision: 1, enabled: true, health: 'available',
        triggers: [{ kind: 'schedule', id: triggerId, revision: 1, enabled: true, nextRunAt: scheduled.nextRunAt,
            schedule: { kind: 'cron', scheduleExpr: scheduled.scheduleExpr, everyMs: null, timezone: 'UTC' } }] } } as never }); });
    await screen.pressByTestIdAsync('waiting-occurrence:date-1:skip');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(says));
    expect(screen.getTextContent()).toContain('Skipped');
    expect(screen.findHostByTestId('waiting-occurrence:date-1')).toBeNull();
    return screen;
}

it('a skipped date is left out with Undo, which brings its row back as it was', async () => {
    const monday = Date.now() - 2 * DAY;
    const screen = await skipInHistory(monday);
    home.answer(serverId, undoSkipPath, { select: async () => {
        runs = [queuedDate(monday, { revision: 7 })];
        return { body: { run: { id: 'date-1', automationId: 'report', state: 'queued', revision: 7 } } };
    } });
    await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
    await waitForHomeGovernance(() => expect(home.requestsFor(undoSkipPath)).toHaveLength(1));
    // The skip was the Home's own change, so Undo names the revision that came after it.
    expect(home.requestsFor(undoSkipPath)[0]?.input).toEqual({ expectedRevision: 6 });
    await act(async () => { publishHomeAccountChange(serverId, ['workflow-run:date-1']); });
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('waiting-occurrence:date-1:skip')).not.toBeNull());
    expect(screen.getTextContent()).toContain(`Since ${weekday(monday)}`);
    expect(screen.getTextContent()).not.toContain('Skipped');
    expect(screen.getTextContent()).not.toContain('This one is left out');
});

it('a skipped date of a monthly report is named by the month it was about', async () => {
    const monday = Date.now() - 2 * DAY;
    const due = new Date(monday);
    const about = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth() - 1, 1)).toLocaleDateString('en', { month: 'long', timeZone: 'UTC' });
    await skipInHistory(monday, `${about} is left out`, { scheduleExpr: '0 9 * * 1#1', nextRunAt: Date.now() + 20 * DAY });
});

it('a skipped date of a Bot says when its next one is', async () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(8, 0, 0, 0);
    await skipInHistory(Date.now() - 2 * DAY, 'Skipped. The next one is tomorrow at ', { scheduleExpr: '0 8 * * *', nextRunAt: tomorrow.getTime(), botId: 'bot' });
});

it.each([
    { error: 'currentness_conflict', now: { state: 'running', revision: 8 }, says: 'A computer has already taken this one.', row: 'Running' },
    { error: 'currentness_conflict', now: { state: 'queued', revision: 7 }, says: 'This one changed somewhere else.', row: 'Waiting for Shop computer' },
    { error: 'automation_rearm_required', now: null, says: 'Its schedule has to be set up again first.', row: 'Skipped' },
    { error: 'automation_later_occurrence_taken', now: null, says: 'This date stays skipped because a computer already took a later one.', row: 'Skipped' },
    { error: 'target_unavailable', now: { state: 'cancelled', revision: 7, wasTaken: false }, says: 'was stopped or removed before this finished', row: 'Skipped' },
] as const)('an Undo refused with $error says why and shows the date as it is now ($row)', async ({ error, now, says, row: word }) => {
    const monday = Date.now() - 2 * DAY;
    const screen = await skipInHistory(monday);
    home.answer(serverId, undoSkipPath, { select: async () => {
        if (now) runs = [queuedDate(monday, now)];
        return { status: 409, body: { error } };
    } });
    await screen.pressByTestIdAsync('current-session-presentation-notice-undo');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(says));
    expect(screen.getTextContent()).toContain(word);
    if (error === 'target_unavailable') expect(screen.getTextContent()).not.toContain('Choose another one');
});

it('Home names the Bot whose date waits, once and with the same words, and opens it', async () => {
    const oldest = Date.now() - 3 * DAY;
    runs = [queuedDate(Date.now() - DAY, { id: 'date-2', automationScopeSessionId: 'bot' }), queuedDate(oldest, { automationScopeSessionId: 'bot' }),
        queuedDate(oldest, { id: 'date-3', automationScopeSessionId: 'awake', machineId: 'studio' })];
    await publishMachines(machine('shop', 'Shop computer', false), machine('studio', 'Studio Mac', true));
    const bot = createSessionFixture({ id: 'bot', serverId, metadata: { path: '/shop', host: 'shop', name: 'Ada', machineId: 'shop', bot: { kind: 'bot' } } as never });
    storage.setState({ sessionListRowsByServerId: { [serverId]: { bot } } });
    vi.stubGlobal('ImageData', class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} });
    const release = presentReadyHome();
    // Home's first section without its composer: what stands under it there.
    const section = findHomeHubBuiltinSection('start')!.render({} as never) as React.ReactElement<{ children: React.ReactNode }>;
    const under = React.Children.toArray(section.props.children).filter(child => !(React.isValidElement(child) && child.type === HubComposerSection));
    const screen = await renderScreen(<>{under}</>, { createNodeMock: node => node.type === 'canvas' ? { getContext: () => ({ putImageData() {} }) } : null });
    try {
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('home.waiting-dates.bot')).not.toBeNull());
        const text = screen.getTextContent();
        expect(text).toContain('Ada');
        expect(text.split('Waiting since ')).toHaveLength(2);
        expect(text).toContain(`Waiting since ${weekday(oldest)}`);
        // Which computer it is stands where the row opens.
        expect(text).not.toContain('Shop computer');
        await screen.pressByTestIdAsync('home.waiting-dates.bot');
        expect(routerPush).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ id: 'bot', view: 'history' }) }));
    } finally { release(); vi.unstubAllGlobals(); }
});

it.each([
    { count: 5, cursors: [undefined] },
    { count: 200, cursors: [undefined, 'after-newer-99'] },
])('Home and the Bot keep the oldest waiting date with $count queued dates', async ({ count, cursors }) => {
    const { HomeWaitingDates } = await import('@/components/hub/HomeWaitingDates');
    const { useWaitingDates } = await import('./useWaitingDates');
    const now = Date.now();
    const newer = Array.from({ length: count - 1 }, (_, index) => {
        const at = now - DAY - index * 60_000;
        return queuedDate(at, { id: `newer-${index}`, createdAt: new Date(at).toISOString() }, 'other-schedule');
    });
    const oldest = now - 3 * DAY;
    const botDate = queuedDate(oldest, { id: 'old-bot-date', createdAt: new Date(oldest).toISOString(), automationScopeSessionId: 'bot' });
    const records = [...newer, botDate];
    home.answer(serverId, route, { select: async input => {
        const request = (input as { request?: { cursor?: string; limit?: number } }).request;
        const offset = request?.cursor === undefined ? 0
            : records.findIndex(date => `after-${date.id}` === request.cursor) + 1;
        // A short response page exercises the server continuation even without a viewport limit.
        const page = records.slice(offset, offset + Math.min(request?.limit ?? 100, 100));
        const last = page.at(-1);
        return { body: { runs: page, acceptedEnvelopesByRunId: {}, keyCensusByRunId: {}, rootProgressByRunId: {},
            ...(offset + page.length < records.length && last ? { nextCursor: `after-${last.id}` } : {}) } };
    } });
    await publishMachines(machine('shop', 'Shop computer', false));
    const release = presentReadyHome();
    try {
        const screen = await renderScreen(<HomeWaitingDates />);
        const bot = await renderHook(() => useWaitingDates({ demanded: true, sessionId: 'bot' }));
        // A visible newer date proves the first page loaded through the real Home consumer.
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('home.waiting-dates.other-schedule')).not.toBeNull());
        await waitForHomeGovernance(() => expect({
            home: screen.findHostByTestId('home.waiting-dates.bot') !== null,
            bot: bot.getCurrent().dates.map(date => date.row.id),
        }).toEqual({ home: true, bot: ['old-bot-date'] }));
        expect(home.requestsFor(route).map(({ input }) =>
            (input as { request?: { cursor?: string } }).request?.cursor)).toEqual(cursors);
    } finally { release(); }
});
