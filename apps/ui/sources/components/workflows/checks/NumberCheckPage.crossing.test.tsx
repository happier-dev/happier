import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { AutomationIdV1Schema } from '@happier-dev/protocol/automations/automationIdV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, HomeViewCheckLocatorV1Schema, startHomeViewCheckResponsePathV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import type { WorkflowCheckReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, renderScreen } from '@/dev/testkit';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary, createWorkflowAutomationTriggerDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

import { buildScriptCheckMessage, buildScriptCheckWrite } from './scriptCheck';
import { AT_ONCE, defaultCheckSchedule } from './viewCheck';

const DAY = 86_400_000;
const AUTOMATION = 'orders-check';
const TRIGGER = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
const SAME_NAME = { automationId: 'orders-check-too', triggerId: '357f3dfe-be93-439e-ac7f-823c52410253' };
const A = 100 * DAY;
const B = 200 * DAY;

// HTTP, credentials and native rendering are the boundaries; reading, paging and the page stay real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => route.params }));
vi.mock('expo-router', () => router.module);

const account = createProviderSettingsAccountHarness();
afterEach(async () => { router.spies.push.mockClear(); await account.reset(); });

/** One look a day, just after the day it counted is over. */
function look(end: number, value: number, limit: number, title?: string): Readonly<{ runId: string; reading: WorkflowCheckReadingV1 }> {
    return { runId: `look-${end}`, reading: { at: end + 60_000, period: { from: end - DAY, to: end }, value, limits: [limit], outcome: value < limit ? 'crossed' : 'good',
        told: title === undefined ? false : { title, body: `It was ${value}.`, curve: { pointIndex: 1, limit: { value: limit, side: 'below' }, points: [
            { value: 30, periodStart: end - 2 * DAY, periodEnd: end - DAY }, { value, periodStart: end - DAY, periodEnd: end }] } } } };
}

/** Newest first in pages of 50, as the Home hands them out; A lies three pages back, and the oldest page is never needed. */
const LOOKS = Array.from({ length: 201 }, (_, index) => (200 - index) * DAY).map(end =>
    end === B ? look(end, 9, 10, 'Message B') : end === A ? look(end, 12, 15, 'Message A') : look(end, 30, end > A ? 10 : 15)).filter(({ reading }) => reading.period!.from >= DAY);
const PAGE = 50;
const INVESTIGATION = AutomationIdV1Schema.parse('orders-investigation');
const INVESTIGATION_TRIGGER = AutomationTriggerIdSchema.parse('91397ae4-2e96-42f2-a4ef-6dca3f384142');

async function open(params: Record<string, string>, investigation?: Readonly<{
    list: (request: unknown) => Promise<readonly ReturnType<typeof createWorkflowRunSummaryFixture>[]>;
    dispositions?: () => readonly AutomationTriggerDispositionEntryV1[];
    beforePage?: (cursor: string) => Promise<void>;
    startResponse?: (input: unknown) => void;
    readRun?: (request: unknown) => Promise<Awaited<ReturnType<typeof createWorkflowRunListStorageFixture>>>;
}>, withoutChart?: WorkflowDefinitionV1) {
    const home = createWorkflowAutomationHttpBoundary();
    for (const check of [{ automationId: AUTOMATION, triggerId: TRIGGER }, SAME_NAME]) {
        const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: check.automationId, revision: 1, triggerId: check.triggerId });
        home.rows.set(check.automationId, AutomationDefinitionDetailSchema.parse({ ...definition, enabled: true, name: 'Orders', assignments: [],
            hostedDataViewArtifactId: 'orders-view', observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: {
                condition: { kind: 'threshold', threshold: 10, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
                    series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
                destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16', endpoint: { kind: 'direct', audience: 'direct', id: '12345' } } } } }));
    }
    if (withoutChart) home.rows.set(AUTOMATION, createWorkflowAutomationDetailFixture({ id: AUTOMATION, revision: 1, triggerId: TRIGGER, definition: withoutChart }));
    if (investigation) {
        const definition = createWorkflowAutomationDetailFixture({ id: INVESTIGATION, revision: 1 });
        const trigger = createWorkflowAutomationTriggerDetailFixture(INVESTIGATION, {
            triggerId: INVESTIGATION_TRIGGER,
            trigger: { kind: 'pluginEvent', enabled: true, eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('19397ae4-2e96-42f2-a4ef-6dca3f384142'),
                sourceContractVersion: 1, observationTransport: { kind: 'checkpointedPull' },
                homeViewCheck: HomeViewCheckLocatorV1Schema.parse({ automationId: AUTOMATION, triggerId: TRIGGER, viewId: 'orders-view', viewRevision: 1 }) },
        });
        home.rows.set(INVESTIGATION, AutomationDefinitionDetailSchema.parse({ ...definition, triggers: [trigger] }));
    }
    const readings = investigation ? [look(B + DAY, 60, 10), ...LOOKS] : LOOKS;
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    const pages: string[] = [];
    await account.restore({
        accountId: 'owner-account', currentAccount: true, serverIdentityId: `srv_${'f'.repeat(32)}`, features, waivedActions: [WORKFLOW_TRIGGER_LIST_ACTION_ID],
        httpAnswers: {
            [`GET /v3/automations/${AUTOMATION}`]: { select: async (_body, request) => {
                const response = await home.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the selected Automation');
                return { status: response.status, body: await response.json() };
            } },
            'POST /v3/automations/query': { select: async (body, request) => {
                if ((body as { savedHealthWatchers?: unknown }).savedHealthWatchers) return { status: 200, body: { savedHealthWatchers: [], nextCursor: null } };
                const response = await home.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the Home Automation census');
                return { status: response.status, body: await response.json() };
            } },
            [`POST ${startHomeViewCheckResponsePathV1({ automationId: INVESTIGATION, triggerId: INVESTIGATION_TRIGGER })}`]: {
                select: async input => {
                    if (!investigation?.startResponse) throw new Error('Unexpected response start');
                    investigation.startResponse(input);
                    return { status: 200, body: { kind: 'run', runId: 'response-second' } };
                },
            },
            'POST /v1/artifacts/read': { select: async body => ({ status: 200, body: { items: (body as { artifactIds: readonly string[] }).artifactIds
                .map(artifactId => ({ artifactId, ok: false, status: 404, error: 'artifact_not_found', retryable: false })) } }) },
            [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: async body => {
                if (body && typeof body === 'object' && 'operation' in body && body.operation === 'list') {
                    if (investigation && 'request' in body && body.request && typeof body.request === 'object') {
                        if ('occurrenceKey' in body.request) {
                            const runs = await investigation.list(body.request);
                            const page = await createWorkflowRunListStorageFixture({
                                runs, definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'confirm',
                                    document: { text: 'Continue', references: [], attachments: [] } }] }),
                            });
                            return { status: 200, body: { ...page, triggerDispositions: investigation.dispositions?.() ?? [] } };
                        }
                        if ('runIds' in body.request && investigation.readRun) {
                            return { status: 200, body: await investigation.readRun(body.request) };
                        }
                    }
                    return { status: 404, body: { error: 'not_found' } };
                }
                const { triggerIds, page } = body as { triggerIds: readonly string[]; page?: { cursor?: string } };
                const from = Number(page?.cursor ?? 0);
                if (page) {
                    const cursor = page.cursor ?? 'first';
                    pages.push(cursor);
                    await investigation?.beforePage?.(cursor);
                }
                return { status: 200, body: WorkflowRunReadingsResultV1Schema.parse({
                    readingsByTriggerId: Object.fromEntries(triggerIds.map(id => [id, id === TRIGGER ? readings.slice(from, from + PAGE) : [look(A, 3, 5, 'Message of the other check')]])),
                    ...(page ? { page: triggerIds[0] === TRIGGER && from + PAGE < readings.length ? { nextCursor: String(from + PAGE) } : {} } : {}),
                }) };
            } },
        },
    });
    route.params = { automation: AUTOMATION, trigger: TRIGGER, ...params };
    const { NumberCheckPage } = await import('./NumberCheckPage');
    const screen = await renderScreen(<NumberCheckPage />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('number-check.results')).not.toBeNull());
    const curve = () => screen.root.findAll(node => node.props.testID === 'number-check.crossing.chart' && node.props.curve !== undefined)[0]?.props.curve;
    return { screen, pages, curve, refresh: () => screen.update(<NumberCheckPage />) };
}

it('shows the whole rule of a check whose number no chart shows', async () => {
    const draft = buildScriptCheckWrite({ workspace: { serverId: 'home', workspaceId: 'shop', machineId: 'machine-1', rootPath: '/repo' }, name: 'count-orders',
        expectedReading: { measure: 'orders', unit: 'orders', subject: 'shop' } }, {
        side: 'below', limit: 10, title: 'Too few orders', sendTo: [], when: defaultCheckSchedule('day'), notifyOnMissingUpdates: true,
        care: { ...AT_ONCE, readings: 2 }, message: buildScriptCheckMessage(value => `Only ${value} came in.`, 'Value'),
    }, 'machine-1');
    if (!draft.ready || draft.write.target?.kind !== 'inline') throw new Error('Expected a check of its own');
    const { screen } = await open({}, undefined, draft.write.target.definition);
    try {
        const row = (id: string) => screen.findByTestId(`number-check.${id}`);
        await waitForHomeGovernance(() => expect(row('how-long')).not.toBeNull());
        for (const id of ['limit', 'looks', 'again', 'no-number']) expect(row(id), id).not.toBeNull();
        expect(row('view')).toBeNull();
        expect(screen.getTextContent()).toContain('When no number comes');
    } finally { await screen.unmount(); }
}, 90_000);

it('opens at the crossing of an older alert, and at the newest one from that one’s alert', async () => {
    const older = await open({ crossing: String(A) });
    await waitForHomeGovernance(() => expect(older.screen.findByTestId('number-check.crossing')).not.toBeNull());
    expect(older.curve()).toMatchObject({ pointIndex: 1, limit: { value: 15, side: 'below' }, points: [{ value: 30 }, { value: 12, periodEnd: A }] });
    expect(older.screen.getTextContent()).toContain('Message A');
    expect(older.screen.getTextContent()).not.toContain('Message of the other check');
    // It read back to the crossing and no further.
    expect(older.pages).toEqual(['first', '50', '100']);
    await older.screen.unmount();
    await account.reset();

    const newest = await open({ crossing: String(B) });
    await waitForHomeGovernance(() => expect(newest.screen.findByTestId('number-check.crossing')).not.toBeNull());
    expect(newest.curve()).toMatchObject({ limit: { value: 10, side: 'below' }, points: [{ value: 30 }, { value: 9, periodEnd: B }] });
    expect(newest.screen.getTextContent()).not.toContain('Message A');
    // The row of a result that told leads to the same address.
    await newest.screen.pressByTestIdAsync(`number-check.result.${B + 60_000}`);
    const pushed = new URL(String(router.spies.push.mock.lastCall?.[0]), 'https://app.test');
    expect(Object.fromEntries(pushed.searchParams)).toMatchObject({ automation: AUTOMATION, trigger: TRIGGER, crossing: String(B) });
    await newest.screen.unmount();
}, 90_000);

it('waits for the stored crossing before looking up its refused response', async () => {
    const evidence = createDeferred<void>();
    const list = vi.fn(async () => []);
    const check = await open({ crossing: String(A) }, {
        list,
        beforePage: async cursor => {
            if (cursor === '100') await evidence.promise;
        },
        dispositions: () => [{ v: 1, id: 'older-crossing', automationId: INVESTIGATION, triggerId: INVESTIGATION_TRIGGER,
            observedAt: A, disposition: 'source_unavailable', reasonCode: 'noEnabledAssignment', contentLocked: false }],
    });
    try {
        await waitForHomeGovernance(() => expect(check.pages).toContain('100'));
        expect(check.screen.findByTestId('number-check.crossing-loading')).not.toBeNull();
        expect(check.screen.findByTestId('number-check.crossing-refusal')).toBeNull();
        expect(list).not.toHaveBeenCalled();

        await React.act(async () => { evidence.resolve(); });
        await waitForHomeGovernance(() => {
            expect(check.screen.findByTestId('number-check.crossing')).not.toBeNull();
            expect(check.screen.findByTestId('number-check.crossing-refusal')).not.toBeNull();
        });
        expect(list).toHaveBeenCalledTimes(1);
    } finally { evidence.resolve(); await check.screen.unmount(); }
}, 90_000);

it('opens the report after paging ends without the old stored reading', async () => {
    const evidence = createDeferred<void>();
    const finalPage = String(Math.floor(LOOKS.length / PAGE) * PAGE);
    const report = createWorkflowRunSummaryFixture({
        id: 'report-retained', origin: { kind: 'automation', automationId: INVESTIGATION }, state: 'dispatch_failed',
    });
    const list = vi.fn(async () => [report]);
    const check = await open({ crossing: String(DAY) }, {
        list,
        beforePage: async cursor => {
            if (cursor === finalPage) await evidence.promise;
        },
    });
    try {
        await waitForHomeGovernance(() => expect(check.pages).toContain(finalPage));
        expect(check.screen.findByTestId('number-check.crossing-loading')).not.toBeNull();
        expect(list).not.toHaveBeenCalled();

        await React.act(async () => { evidence.resolve(); });
        await waitForHomeGovernance(() => expect(check.screen.findByTestId('number-check.look')).not.toBeNull());
        expect(check.screen.findByTestId('number-check.crossing')).toBeNull();
        expect(check.screen.findByTestId('number-check.crossing-loading')).toBeNull();
        expect(list).toHaveBeenCalledTimes(1);
        await check.screen.pressByTestIdAsync('number-check.look');
        expect(String(router.spies.push.mock.lastCall?.[0])).toContain('report-retained');
    } finally { evidence.resolve(); await check.screen.unmount(); }
}, 90_000);

it('opens the report of the second drop when the first reply arrives late after recovery', async () => {
    const first = createDeferred<void>();
    const requests: unknown[] = [];
    const result = (crossing: string) => createWorkflowRunSummaryFixture({
        id: `report-${crossing}`, origin: { kind: 'automation', automationId: INVESTIGATION }, state: 'dispatch_failed',
    });
    const check = await open({ crossing: String(A) }, { list: async request => {
        requests.push(request);
        if (requests.length === 1) {
            await first.promise;
            return [result('first')];
        }
        return [result('second')];
    } });
    try {
        await waitForHomeGovernance(() => expect(requests).toHaveLength(1));
        route.params = { ...route.params, crossing: String(B) };
        await check.refresh();
        await waitForHomeGovernance(() => expect(check.screen.findByTestId('number-check.look')).not.toBeNull());
        expect(requests).toEqual([
            expect.objectContaining({ automationId: INVESTIGATION, occurrenceKey: expect.any(String), triggerId: INVESTIGATION_TRIGGER, includeTriggerDispositions: true, limit: 1 }),
            expect.objectContaining({ automationId: INVESTIGATION, occurrenceKey: expect.any(String), triggerId: INVESTIGATION_TRIGGER, includeTriggerDispositions: true, limit: 1 }),
        ]);
        expect(requests[0]).not.toEqual(requests[1]);
        first.resolve();
        await check.refresh();
        await check.screen.pressByTestIdAsync('number-check.look');
        expect(String(router.spies.push.mock.lastCall?.[0])).toContain('report-second');
        expect(requests).toHaveLength(2);
    } finally { first.resolve(); await check.screen.unmount(); }
}, 90_000);

it('finds the companion Run when the Home pushes it to an already open crossing', async () => {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { buildAutomationRunSummaryChangeEntityIdV1 } = await import('@happier-dev/protocol/changes');
    const companion = createWorkflowRunSummaryFixture({
        id: 'report-late', origin: { kind: 'automation', automationId: INVESTIGATION }, state: 'dispatch_failed',
    });
    let appears = false;
    const requests: unknown[] = [];
    const check = await open({ crossing: String(B) }, { list: async request => {
        requests.push(request);
        return appears ? [companion] : [];
    } });
    try {
        await waitForHomeGovernance(() => expect(requests).toHaveLength(1));
        expect(check.screen.findByTestId('number-check.look')).toBeNull();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the opened check’s Account');
        const pushRun = (automationId: string, runId: string) => React.act(async () => {
            publishHomeAccountChange(lifetime.scope.serverId, [buildAutomationRunSummaryChangeEntityIdV1(automationId, runId)], {
                changeKinds: ['automation'], source: 'socket',
            });
        });
        appears = true;
        await pushRun(SAME_NAME.automationId, 'unrelated-run');
        expect(check.screen.findByTestId('number-check.look')).toBeNull();
        expect(requests).toHaveLength(1);
        await pushRun(INVESTIGATION, companion.id);
        await waitForHomeGovernance(() => expect(check.screen.findByTestId('number-check.look')).not.toBeNull());
        await check.screen.pressByTestIdAsync('number-check.look');
        expect(String(router.spies.push.mock.lastCall?.[0])).toContain('report-late');
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual(requests[0]);
    } finally { await check.screen.unmount(); }
}, 90_000);

it('follows the exact improvement Run live on the open check', async () => {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { refreshWorkflowRunById } = await import('@/sync/engine/workflows/refreshWorkflowRun');
    const initial = createWorkflowRunSummaryFixture({
        id: 'orders-improvement', ownerAccountId: 'owner-account', origin: { kind: 'automation', automationId: INVESTIGATION },
        starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
    });
    const settled = createWorkflowRunSummaryFixture({ ...initial, state: 'succeeded', revision: 2, workflowCustodyState: 'settled' });
    const response = await createWorkflowRunListStorageFixture({
        runs: [settled],
        definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'confirm', document: { text: 'Continue', references: [], attachments: [] } }] }),
    });
    const lookups: unknown[] = [];
    const exactRunReads: unknown[] = [];
    const check = await open({ crossing: String(B) }, {
        list: async request => { lookups.push(request); return [initial]; },
        readRun: async request => { exactRunReads.push(request); return response; },
    });
    try {
        await waitForHomeGovernance(() => expect(check.screen.getTextContent()).toContain('An Agent is trying to improve it'));
        expect(lookups).toEqual([expect.objectContaining({ automationId: INVESTIGATION, occurrenceKey: expect.any(String), limit: 1 })]);
        expect(exactRunReads).toEqual([]);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the opened check’s Account');
        await React.act(async () => {
            await refreshWorkflowRunById(initial.id, { accountLifetime: lifetime, fence: lifetime });
        });
        expect(check.screen.getTextContent()).toContain('An Agent tried to improve it');
        expect(check.screen.getTextContent()).not.toContain('An Agent is trying to improve it');
        expect(exactRunReads).toEqual([expect.objectContaining({ runIds: [initial.id] })]);
        expect(lookups).toHaveLength(1);
    } finally { await check.screen.unmount(); }
}, 90_000);

it('shows the refusal for the second crossing without replacing the first running investigation', async () => {
    const run = createWorkflowRunSummaryFixture({
        id: 'report-running', ownerAccountId: 'owner-account', state: 'running',
        origin: { kind: 'automation', automationId: INVESTIGATION }, starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
    });
    let second = false;
    let refused = false;
    const list = vi.fn(async (_request: unknown) => second ? [] : [run]);
    const startResponse = vi.fn();
    const { NumberCheckDetail } = await import('./NumberCheckPage');
    const check = await open({ crossing: String(A) }, {
        list, startResponse,
        dispositions: () => refused && second ? [{ v: 1, id: 'second-crossing', automationId: INVESTIGATION, triggerId: INVESTIGATION_TRIGGER,
            observedAt: B, disposition: 'source_unavailable', reasonCode: 'noEnabledAssignment', contentLocked: false }] : [],
    });
    try {
        await waitForHomeGovernance(() => expect(check.screen.findByTestId('number-check.look')).not.toBeNull());
        second = true;
        route.params = { ...route.params, crossing: String(B) };
        await check.refresh();
        await waitForHomeGovernance(() => expect(list).toHaveBeenCalledTimes(2));
        expect(check.screen.findByTestId('number-check.crossing-refusal')).toBeNull();
        refused = true;
        const { buildAutomationTriggerDispositionChangeEntityIdV1 } = await import('@happier-dev/protocol/changes');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await React.act(async () => {
            publishHomeAccountChange(captureActiveServerAccountScopeLifetime()!.scope.serverId,
                [buildAutomationTriggerDispositionChangeEntityIdV1(INVESTIGATION_TRIGGER)], { changeKinds: ['automation'], source: 'socket' });
        });
        await waitForHomeGovernance(() => expect(check.screen.findByTestId('number-check.crossing-refusal')).not.toBeNull());
        const refusal = check.screen.findByTestId('number-check.crossing-refusal')!;
        const { t } = await import('@/text');
        expect(check.screen.getTextContent(refusal)).toContain(t('workflows.triggers.activity.history.noComputer'));
        expect(check.screen.findByTestId('number-check.look')).toBeNull();
        expect(startResponse).not.toHaveBeenCalled();
        const props = check.screen.root.findByType(NumberCheckDetail).props;
        expect(props.responseRun).toBeUndefined();
        expect(await props.startResponse?.()).toMatchObject({ kind: 'run' });
        expect(startResponse).toHaveBeenCalledWith({ at: B, occurrenceKey: expect.any(String) });
        expect(list.mock.lastCall?.[0]).toMatchObject({ occurrenceKey: startResponse.mock.lastCall?.[0].occurrenceKey });
        second = false;
        route.params = { ...route.params, crossing: String(A) };
        await check.refresh();
        await waitForHomeGovernance(() => expect(check.screen.findByTestId('number-check.look')).not.toBeNull());
        await check.screen.pressByTestIdAsync('number-check.look');
        expect(String(router.spies.push.mock.lastCall?.[0])).toContain(run.id);
        const returned = check.screen.root.findByType(NumberCheckDetail).props;
        expect(returned.responseRun).toBeDefined();
        expect(returned.startResponse).toBeUndefined();
    } finally { await check.screen.unmount(); }
}, 90_000);

it.each([['from Monitoring', {}], ['at a crossing it no longer keeps', { crossing: String(DAY / 2) }]] as const)('shows the check as it stands %s', async (_from, params) => {
    const { screen } = await open(params);
    try {
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('number-check.crossing-loading')).toBeNull();
            expect(screen.getTextContent()).toContain('Message B');
        });
        expect(screen.findByTestId('number-check.crossing')).toBeNull();
    } finally { await screen.unmount(); }
}, 90_000);

it('knows by name whether the computer of a refused response is on', async () => {
    const check = await open({ crossing: String(B) });
    const { useCheckResponseComputer } = await import('./useMetricCheckLooks');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { storage } = await import('@/sync/domains/state/storage');
    const { serverId } = captureActiveServerAccountScopeLifetime()!.scope;
    const publish = (active: boolean) => React.act(async () => storage.getState().applyMachines([createAnsweredMachineFixture({
        id: 'studio', active, activeAt: active ? Date.now() : 1,
        metadata: { displayName: 'Studio Mac', host: 'studio.local', platform: 'darwin', happyCliVersion: '0.0.0-test', happyHomeDir: '/home/.happy', homeDir: '/home' },
    })], true, { sourceServerId: serverId }));
    await publish(false);
    const computer = await renderHook(() => useCheckResponseComputer(serverId, 'studio'));
    const nowhere = await renderHook(() => useCheckResponseComputer(serverId, 'gone'));
    try {
        expect(computer.getCurrent()).toEqual({ name: 'Studio Mac', on: false });
        expect(nowhere.getCurrent()).toBeNull();
        await publish(true);
        expect(computer.getCurrent()).toEqual({ name: 'Studio Mac', on: true });
    } finally { await computer.unmount(); await nowhere.unmount(); await check.screen.unmount(); }
}, 90_000);
