// @vitest-environment jsdom
import React, { act } from 'react';
import { defineUiSurface, Tabs, Text } from '@happier-dev/plugin-ui';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import {
    type TriageEvidenceCandidateV1,
} from '@happier-dev/triage-sources/ui';
import { TriageDetailPanelNavigationProvider, type TriageDetailPanelNavigationV1 } from '@happier-dev/triage-sources/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/plugin-sdk/actions';
import { POSTHOG_PLUGIN } from '../manifest.js';
import { activate as activateAccount } from '../accountRuntime.js';
import queryIssueEventsPage from '../api/__fixtures__/queryIssueEventsPage.json' with { type: 'json' };
import { POSTHOG_ACTION_IDS, POSTHOG_PLUGIN_ID } from '../posthogContracts.js';
import { POSTHOG_ACTIVITY_WALK_STOPPED_SHORT_V1 } from '../source/detail/issueActivityContract.js';
import { POSTHOG_SAMPLE_WALK_STOPPED_SHORT_V1 } from '../source/detail/issueEventsContract.js';
import { encodePosthogConfiguration } from '../source/instance.js';

import { renderSurface } from './renderSurface.js';
import { SourcePanelActionsFixture, invokeSourcePanelFixtureAction } from '../../../triage/src/ui/sourcePanelActions.test-support.js';
import { createTriageEphemeralSharedScopeFixture } from '../../../triage/src/ui/window/ephemeralSharedScope.test-support.js';

/**
 * What the two paged detail panels say about their own coverage, mounted the way the
 * host mounts them.
 *
 * The reducer cases beside this file prove the state; they cannot prove the sentence.
 * Every defect here was invisible precisely because the panel rendered a settled,
 * confident screen: a walk that stopped short has the same shape as an exhausted one —
 * no continuation, so no Load more — and a page whose every row was unreadable has the
 * same shape as an issue with no recorded changes. In each case the reader was told
 * something the read never established.
 *
 * Both planes are here rather than in two files because the defect is one defect. The
 * Activity plane found it; the sampled plane had it too, spelled as a provider offset
 * that would not move rather than a `next` URL that would not verify.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COLLISION_SCOPE
    = 'posthog:https://eu.posthog.com:00000000-0000-4000-8000-0000000000d1';
const ENTRY_ID = '00000000-0000-4000-8000-000000000001';

const DETAIL_INPUT = TriageDetailSurfaceInputV1Schema.parse({
    v: 1,
    instance: {
        v: 1,
        instance: {
            source: { pluginId: POSTHOG_PLUGIN_ID, localId: 'posthog-error-tracking' },
            sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05',
        },
        binding: {
            purpose: 'posthog-api',
            account: {
                service: { pluginId: POSTHOG_PLUGIN_ID, localId: 'posthog-api' },
                accountId: 'account-1',
            },
        },
        localInstanceKey:
            'posthog-org:https://eu.posthog.com:00000000-0000-4000-8000-0000000000a1',
        configuration: { v: 1, token: 'posthog-configuration-token-v1' },
        locator: { v: 1, displayLabel: 'Acme' },
    },
    observation: {
        entryRef: {
            source: { pluginId: POSTHOG_PLUGIN_ID, localId: 'posthog-error-tracking' },
            kindId: 'error-issue',
            collisionScope: COLLISION_SCOPE,
            entryId: ENTRY_ID,
        },
        observedAtMs: 1_760_000_700_000,
        locator: { v: 1, displayPath: 'Storefront production' },
        snapshot: {
            v: 1,
            title: 'TypeError in checkout summary',
            scopeLabel: 'Storefront production',
            state: { presentation: 'active', nativeLabel: 'Active' },
            facts: [],
        },
        viewer: { involvement: [] },
    },
    linkedSessions: [],
});

const SAMPLED_EVENTS: JsonValue = { kind: 'sampled', events: [], omittedRowCount: 0 };

const SAMPLED_STOPPED_SHORT: JsonValue = {
    kind: 'sampled',
    events: [{ uuid: 'aaaaaaaa-0000-4000-8000-000000000001', exceptions: [] }],
    omittedRowCount: 0,
    incomplete: POSTHOG_SAMPLE_WALK_STOPPED_SHORT_V1,
};

const SAMPLED_UNAVAILABLE: JsonValue = {
    kind: 'unavailable',
    failure: { class: 'permission', code: 'posthog/permission-denied' },
};

const SAMPLED_EVIDENCE: JsonValue = {
    kind: 'sampled',
    events: [{
        uuid: '00000000-0000-4000-8000-0000000000f1',
        providerOffset: 0,
        exceptions: [],
    }],
    omittedRowCount: 0,
    frozenRequest: {
        v: 1,
        issueId: ENTRY_ID,
        from: '2026-07-16T00:00:00.000Z',
        to: '2026-08-15T00:00:00.000Z',
        filterTestAccounts: false,
        onlyAppFrames: false,
        include: ['exception', 'stacktrace', 'navigation', 'correlation'],
        limit: 3,
        offset: 0,
    },
};

function evidenceDetailInput() {
    const encoded = encodePosthogConfiguration({
        v: 1,
        organizationUuid: '00000000-0000-4000-8000-0000000000a1',
        environments: [{
            teamPathId: 4821,
            teamUuid: '00000000-0000-4000-8000-0000000000d1',
            displayName: 'Storefront production',
        }],
        scanWindowPolicy: {
            kind: 'exact',
            from: '2026-07-01T00:00:00.000Z',
            to: '2026-08-15T00:00:00.000Z',
        },
        detailWindowPolicy: {
            kind: 'exact',
            from: '2026-07-16T00:00:00.000Z',
            to: '2026-08-15T00:00:00.000Z',
        },
    });
    if (!encoded.ok) throw new Error('evidence fixture configuration must encode');
    return TriageDetailSurfaceInputV1Schema.parse({
        ...DETAIL_INPUT,
        instance: {
            ...DETAIL_INPUT.instance,
            configuration: { v: 1, token: encoded.token },
        },
    });
}

function activityResult(overrides: Readonly<Record<string, JsonValue>>): JsonValue {
    return {
        kind: 'activity',
        records: [],
        omittedRowCount: 0,
        ...overrides,
    };
}

function createHarness(
    activity: JsonValue,
    /** One result for every page, or a sequence whose last entry repeats. */
    sampled: JsonValue | readonly JsonValue[] = SAMPLED_EVENTS,
    options: Readonly<{
        onExecute?: (localId: string) => void;
        readCodeVariables?: (signal: AbortSignal) => Promise<JsonValue>;
        readSampled?: (signal: AbortSignal, input: JsonValue) => Promise<JsonValue>;
        overview?: JsonValue;
        readOverview?: (signal: AbortSignal) => Promise<JsonValue>;
        ancestorTabs?: boolean;
        launchInput?: typeof DETAIL_INPUT;
        openExternalLink?: (input: Readonly<{ url: string; signal: AbortSignal }>) => void | Promise<void>;
    }> = {},
) {
    let sampledReads = 0;
    let activityReads = 0;
    /** One activity result for every page, or a page sequence whose last entry repeats. */
    const nextActivity = (): JsonValue => {
        if (!Array.isArray(activity)) return activity;
        const page = activity[Math.min(activityReads, activity.length - 1)];
        activityReads += 1;
        if (page === undefined) throw new Error('activity sequence must not be empty');
        return page;
    };
    const nextSampled = (): JsonValue => {
        if (!Array.isArray(sampled)) return sampled as JsonValue;
        const page = sampled[Math.min(sampledReads, sampled.length - 1)];
        sampledReads += 1;
        if (page === undefined) throw new Error('sampled sequence must not be empty');
        return page;
    };
    async function executeAction(
        { action, input, signal }: Readonly<{ action: unknown; input: JsonValue | undefined; signal: AbortSignal }>,
    ): Promise<JsonValue> {
        const { localId } = action as Readonly<{ localId: string }>;
        options.onExecute?.(localId);
        if (localId === POSTHOG_ACTION_IDS.issueActivity) return nextActivity();
        if (localId === POSTHOG_ACTION_IDS.issueEvents) return options.readSampled === undefined
            ? nextSampled() : await options.readSampled(signal, input ?? null);
        if (localId === POSTHOG_ACTION_IDS.codeVariables) {
            if (options.readCodeVariables !== undefined) {
                return await options.readCodeVariables(signal);
            }
            return { kind: 'revealed', variablesText: '{\n  "token": "captured-secret"\n}' };
        }
        // The live entry read is not what these cases are about; the body falls back to
        // the observation it was mounted with when it does not settle.
        if (localId === POSTHOG_ACTION_IDS.nativeOverview) return options.readOverview === undefined
            ? options.overview ?? { kind: 'unreadable-by-design' } : await options.readOverview(signal);
        throw new Error(`unexpected action ${localId}`);
    }
    return { executeAction };
}

const mounted: PluginUiTestkit[] = [];
/** The Triage frame's panel selection, when a case mounts the source inside one. */
let frameNavigation: TriageDetailPanelNavigationV1 | null = null;

function SourceHostTabs({ children }: Readonly<{ children: React.ReactNode }>) {
    const [panel, setPanel] = React.useState('source');
    return <Tabs value={panel} onValueChange={setPanel}>
        <Tabs.Item value="source" title="Source" retention="retain">{children}</Tabs.Item>
        <Tabs.Item value="session" title="Session"><Text value="Session content" /></Tabs.Item>
    </Tabs>;
}

async function mountDetail(
    activity: JsonValue,
    sampled: JsonValue | readonly JsonValue[] = SAMPLED_EVENTS,
    options: Parameters<typeof createHarness>[2] = {},
    panel?: string | (() => string),
): Promise<PluginUiTestkit> {
    const harness = createHarness(activity, sampled, options);
    const scope = createTriageEphemeralSharedScopeFixture();
    const baseInput = options.launchInput ?? DETAIL_INPUT;
    const surface = defineUiSurface((context) => {
        const source = renderSurface(typeof panel === 'function'
            ? { ...context, launchInput: { ...baseInput, panel: panel() } as unknown as JsonValue }
            : context);
        const actions = <SourcePanelActionsFixture scope={scope}>{source}</SourcePanelActionsFixture>;
        const body = frameNavigation === null ? actions
            : <TriageDetailPanelNavigationProvider navigation={frameNavigation}>{actions}</TriageDetailPanelNavigationProvider>;
        return options.ancestorTabs ? <SourceHostTabs>{body}</SourceHostTabs> : body;
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'posthog-detail', mountNonce: 'posthog-detail-mount' },
            authorPlugin: { id: POSTHOG_PLUGIN_ID, version: '0.0.0' },
            surface,
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            launchInput: { ...baseInput, ...(typeof panel === 'string' ? { panel } : {}) } as unknown as JsonValue,
            handlers: {
                ...(options.openExternalLink === undefined ? {} : { openExternalLink: options.openExternalLink }),
                executeAction: async ({ action, input, signal }) => {
                    const localId = typeof action === 'string' ? action : action.localId;
                    return localId.startsWith('ui/')
                        ? await invokeSourcePanelFixtureAction(scope, localId, input, fixture.context, signal)
                        : await harness.executeAction({ action, input, signal });
                },
            },
        });
    });
    mounted.push(fixture);
    return fixture;
}

async function mountDetailWithEvidenceDisclosure(
    sampled: JsonValue = SAMPLED_EVIDENCE,
): Promise<Readonly<{
    page: PluginUiTestkit;
    disclosed: () => TriageEvidenceCandidateV1 | null;
}>> {
    let candidate: TriageEvidenceCandidateV1 | null = null;
    const scope = createTriageEphemeralSharedScopeFixture();
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: {
                instanceId: 'posthog-detail',
                mountNonce: 'posthog-detail-evidence-disclosure',
            },
            authorPlugin: { id: POSTHOG_PLUGIN_ID, version: '0.0.0' },
            surface: defineUiSurface((context) => (
                <SourcePanelActionsFixture scope={scope} disclosure={{
                    available: true,
                    disclose: async (resolve) => {
                        candidate = await resolve(new AbortController().signal);
                        return candidate === null ? { kind: 'cancelled' } : { kind: 'applied' };
                    },
                }}>
                    {renderSurface(context)}
                </SourcePanelActionsFixture>
            )),
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            launchInput: evidenceDetailInput() as unknown as JsonValue,
            handlers: {
                executeAction: async ({ action, input, signal }) => {
                    const localId = typeof action === 'string' ? action : action.localId;
                    if (localId.startsWith('ui/')) return await invokeSourcePanelFixtureAction(scope, localId, input, fixture.context, signal);
                    if (localId === POSTHOG_ACTION_IDS.issueEvents) return sampled;
                    if (localId === POSTHOG_ACTION_IDS.nativeOverview) return { kind: 'unreadable-by-design' };
                    if (localId === POSTHOG_ACTION_IDS.issueActivity) return activityResult({});
                    throw new Error(`unexpected action ${localId}`);
                },
            },
        });
    });
    mounted.push(fixture);
    return { page: fixture, disclosed: () => candidate };
}

async function selectTab(page: PluginUiTestkit, name: string): Promise<void> {
    await act(async () => {
        await page.press(await page.getByRole('tab', { name }));
    });
}

async function mountActivity(activity: JsonValue): Promise<PluginUiTestkit> {
    const page = await mountDetail(activity);
    await selectTab(page, 'Activity');
    return page;
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
    frameNavigation = null;
});

/** The story's one Facts line: its header is the press that unfolds the facts. */
function openFacts(): void {
    const header = document.querySelector<HTMLElement>('[data-testid="posthog-facts.header"] [role="button"], [data-testid="posthog-facts.header"][role="button"]');
    if (header === null) throw new Error('No Facts line to open.');
    header.click();
}

describe('the mounted PostHog Overview', () => {
    it('pauses unfinished root reads while Session hides the source and resumes safely', async () => {
        const overviewSignals: AbortSignal[] = [];
        const sampleSignals: AbortSignal[] = [];
        const overviewSettlers: ((result: JsonValue) => void)[] = [];
        const sampleSettlers: ((result: JsonValue) => void)[] = [];
        const page = await mountDetail(activityResult({}), SAMPLED_EVENTS, {
            ancestorTabs: true,
            readOverview: async (signal) => {
                overviewSignals.push(signal);
                return await new Promise<JsonValue>((resolve) => { overviewSettlers.push(resolve); });
            },
            readSampled: async (signal) => {
                sampleSignals.push(signal);
                return await new Promise<JsonValue>((resolve) => { sampleSettlers.push(resolve); });
            },
        }, 'overview');
        await selectTab(page, 'Session');
        expect(overviewSignals[0]?.aborted).toBe(true);
        expect(sampleSignals[0]?.aborted).toBe(true);
        await selectTab(page, 'Source');
        expect(overviewSignals[1]?.aborted).toBe(false);
        expect(sampleSignals[1]?.aborted).toBe(false);
        await act(async () => {
            sampleSettlers[1]?.({ kind: 'sampled', events: [{
                uuid: 'bbbbbbbb-0000-4000-8000-000000000002',
                exceptions: [{ type: 'ResumedError', value: 'current sample', frames: [] }],
            }], omittedRowCount: 0 });
            sampleSettlers[0]?.(SAMPLED_STOPPED_SHORT);
            overviewSettlers[0]?.({ kind: 'unreadable-by-design' });
            overviewSettlers[1]?.({ kind: 'unreadable-by-design' });
        });
        await expect(page.getByText('ResumedError: current sample')).resolves.toBeDefined();
        await expect(page.queryByText('aaaaaaaa-0000-4000-8000-000000000001')).resolves.toBeUndefined();
    });
    it('retires a pending summary when Activity replaces Overview and resumes on return', async () => {
        let panel = 'overview';
        const overviewSignals: AbortSignal[] = [];
        let settle!: (result: JsonValue) => void;
        const pending = new Promise<JsonValue>((resolve) => { settle = resolve; });
        const page = await mountDetail(activityResult({}), SAMPLED_EVENTS, {
            readOverview: async (signal) => { overviewSignals.push(signal); return await pending; },
        }, () => panel);
        expect(overviewSignals).toHaveLength(1);
        expect(overviewSignals[0]?.aborted).toBe(false);
        panel = 'activity';
        await act(async () => { await page.updateSurface(createSurfaceContextFixture()); });
        expect(overviewSignals).toHaveLength(1);
        expect(overviewSignals[0]?.aborted).toBe(true);
        await act(async () => { settle({
            observation: {
                kind: 'present',
                localRef: { kindId: 'error-issue', collisionScope: COLLISION_SCOPE, entryId: ENTRY_ID },
                locator: { v: 1 },
                snapshot: { ...DETAIL_INPUT.observation.snapshot, facts: [{
                    id: 'posthog/severity', label: 'Severity', importance: 'secondary', value: { kind: 'detailOnly' },
                }] },
                viewer: { involvement: [] },
            },
            severity: 'critical',
        }); await pending; });
        panel = 'overview';
        await act(async () => { await page.updateSurface(createSurfaceContextFixture()); });
        await expect(page.getByText('critical')).resolves.toBeDefined();
        expect(overviewSignals).toHaveLength(2);
    });
    it.each([
        ['overview', [POSTHOG_ACTION_IDS.nativeOverview, POSTHOG_ACTION_IDS.issueEvents]],
        ['activity', [POSTHOG_ACTION_IDS.issueActivity]],
        ['actions', [POSTHOG_ACTION_IDS.nativeOverview]],
        ['occurrences', [POSTHOG_ACTION_IDS.issueEvents]],
        ['stack-trace', [POSTHOG_ACTION_IDS.issueEvents]],
        ['affected-sessions', [POSTHOG_ACTION_IDS.issueEvents]],
    ] as const)('dispatches only the reads consumed by the %s panel', async (panel, expected) => {
        const dispatched: string[] = [];
        await mountDetail(activityResult({}), SAMPLED_EVENTS, {
            onExecute: (id) => { dispatched.push(id); },
        }, panel);
        expect(dispatched.sort()).toEqual([...expected].sort());
    });

    it('renders the host Overview as what happened with one source-owned occurrence sample', async () => {
        const dispatched: string[] = [];
        const page = await mountDetail(activityResult({}), SAMPLED_EVENTS, {
            onExecute: (id) => { dispatched.push(id); },
        }, 'overview');
        await expect(page.getByRole('heading', { name: 'What happened' })).resolves.toBeDefined();
        await expect(page.queryByRole('tab')).resolves.toBeUndefined();
        expect(dispatched.filter((id) => id === POSTHOG_ACTION_IDS.issueEvents)).toHaveLength(1);
    });
    it('shows the sampled occurrence and the spread once, without the observation chrome', async () => {
        const select = vi.fn();
        frameNavigation = { panels: ['overview', 'activity', 'stack-trace'], select };
        const firstSeenMs = Date.now() - 6 * 3_600_000;
        const page = await mountDetail(activityResult({}), {
            kind: 'sampled',
            events: [{
                uuid: '00000000-0000-4000-8000-0000000000f1',
                exceptions: [{
                    type: 'TypeError',
                    value: 'plan is undefined',
                    frames: [
                        { function: 'submitPlan', source: 'onboarding/plan.tsx', line: 88, inApp: true },
                        { function: 'flushWork', source: 'react-dom.js', line: 12, inApp: false },
                    ],
                }],
            }],
            omittedRowCount: 0,
        }, {
            overview: {
                observation: {
                    kind: 'present',
                    localRef: { kindId: 'error-issue', collisionScope: COLLISION_SCOPE, entryId: ENTRY_ID },
                    locator: { v: 1 },
                    snapshot: { ...DETAIL_INPUT.observation.snapshot, facts: [
                        { id: 'posthog/occurrences', label: 'Occurrences in window', importance: 'primary',
                            value: { kind: 'number', value: 96, format: 'compact' } },
                        { id: 'posthog/users', label: 'Users', importance: 'secondary',
                            value: { kind: 'number', value: 57, format: 'compact', approximate: true } },
                        { id: 'posthog/first-seen', label: 'First seen', importance: 'supplementary',
                            value: { kind: 'timestamp', atMs: firstSeenMs, format: 'relative' } },
                        { id: 'posthog/last-seen', label: 'Last seen', importance: 'secondary',
                            value: { kind: 'timestamp', atMs: firstSeenMs + 3 * 3_600_000, format: 'relative' } },
                        { id: 'posthog/severity', label: 'Severity', importance: 'secondary', value: { kind: 'detailOnly' } },
                    ] },
                    viewer: { involvement: [] },
                },
                trend: [
                    { atMs: firstSeenMs, count: 2 },
                    { atMs: firstSeenMs + 3_600_000, count: 9 },
                ],
            },
        }, () => 'overview');

        // ① What happened: the sampled occurrence's exception and its top application frame.
        await expect(page.getByText('TypeError: plan is undefined')).resolves.toBeDefined();
        await expect(page.getByText('submitPlan — onboarding/plan.tsx:88')).resolves.toBeDefined();
        // ② Spread: each count once, as a tile, plus the peak/total volume summary in the window.
        await expect(page.getByRole('heading', { name: 'Spread' })).resolves.toBeDefined();
        await expect(page.getByText('Peak 9 · 11 in configured window')).resolves.toBeDefined();
        await expect(page.getByRole('group', { name: 'Users affected: 57, Users affected · Configured window' })).resolves.toBeDefined();
        const bodyText = document.body.textContent ?? '';
        expect(bodyText.match(/57/gu) ?? []).toHaveLength(1);
        expect(bodyText.match(/96/gu) ?? []).toHaveLength(1);
        // When it first appeared is the chapter's own line (lab c7), not a third headline number.
        await expect(page.getByText('First seen 6 hours ago')).resolves.toBeDefined();
        await expect(page.queryByText('6 hours ago')).resolves.toBeUndefined();
        // The facts and the counts' own caveats are reference, not the story: one Details line holds them, so the
        // chapter's preview never cuts a fact in half.
        await expect(page.queryByText('Last seen')).resolves.toBeUndefined();
        await act(async () => { await page.press(await page.getByRole('button', { name: 'Details' })); });
        await expect(page.getByText('9')).resolves.toBeDefined();
        await act(async () => { openFacts(); });
        await expect(page.getByText('Last seen')).resolves.toBeDefined();
        // The chrome the story removed: no observation metadata, no empty-facts state, no
        // pending-field badges (Severity is answered beside this panel).
        for (const gone of ['Observation', 'Observed', 'No projected facts', 'Read only in the detail plane:']) {
            await expect(page.queryByText(gone)).resolves.toBeUndefined();
        }
        // Stack trace is the frame's own panel: the inline control asks the frame for it.
        await act(async () => { await page.press(await page.getByRole('button', { name: 'Open the stack trace' })); });
        expect(select).toHaveBeenCalledWith('stack-trace');
    });
    it.each([true, false])('shows CRUD severity and distinguishes failed enrichment from missing optional facts (%s)', async (failed) => {
        const page = await mountDetail(activityResult({}), SAMPLED_EVENTS, {
            overview: {
                observation: {
                    kind: 'present',
                    localRef: { kindId: 'error-issue', collisionScope: COLLISION_SCOPE, entryId: ENTRY_ID },
                    locator: { v: 1 },
                    snapshot: { ...DETAIL_INPUT.observation.snapshot, facts: [{
                        id: 'posthog/severity', label: 'Severity', importance: 'secondary', value: { kind: 'detailOnly' },
                    }] },
                    viewer: { involvement: [] },
                },
                severity: 'high',
                ...(failed ? { enrichmentFailure: { class: 'permission', code: 'posthog/permission-denied' } } : {}),
            },
        });
        await expect(page.getByText('high')).resolves.toBeDefined();
        if (failed) {
            await expect(page.getByText('Query enrichment is unavailable')).resolves.toBeDefined();
            await expect(page.getByText('posthog/permission-denied')).resolves.toBeDefined();
        } else {
            await expect(page.getByText('Query enrichment is unavailable')).rejects.toBeDefined();
        }
        await expect(page.getByText('Showing the last observation')).rejects.toBeDefined();
    });
});

describe('the mounted PostHog Activity panel', () => {
    it('renders native field changes as one chronological Activity timeline', async () => {
        const page = await mountDetail(activityResult({ records: [{
            id: '01994b1e-0000-4000-8000-0000000000a2',
            activity: 'updated', isSystem: false, actor: 'Mara', changedFields: ['status'],
            atMs: 1_760_000_600_000,
        }, {
            id: '01994b1e-0000-4000-8000-0000000000a1',
            activity: 'created', isSystem: true, changedFields: [], atMs: 1_760_000_100_000,
        }] }), SAMPLED_EVENTS, {}, 'activity');
        // The shared timeline is the panel: no numbered "Activity" step above it.
        await expect(page.queryByRole('heading', { name: 'Activity' })).resolves.toBeUndefined();
        await expect(page.getByText('updated')).resolves.toBeDefined();
        await expect(page.getByText('status')).resolves.toBeDefined();
        await expect(page.getByText('Mara')).resolves.toBeDefined();
        const text = document.body.textContent ?? '';
        // PostHog lists its log newest first; the timeline reads oldest first.
        expect(text.indexOf('created')).toBeGreaterThanOrEqual(0);
        expect(text.indexOf('created')).toBeLessThan(text.indexOf('updated'));
        await expect(page.queryByRole('tab')).resolves.toBeUndefined();
    });

    it('pages more activity through the timeline continuation into the same stream', async () => {
        const page = await mountDetail([
            activityResult({ records: [{
                id: '01994b1e-0000-4000-8000-0000000000b2',
                activity: 'updated', isSystem: false, actor: 'Mara', changedFields: ['status'],
                atMs: 1_760_000_600_000,
            }], continuation: 'page-2' }),
            activityResult({ records: [{
                id: '01994b1e-0000-4000-8000-0000000000b1',
                activity: 'created', isSystem: true, changedFields: [], atMs: 1_760_000_100_000,
            }] }),
        ], SAMPLED_EVENTS, {}, 'activity');
        await act(async () => {
            await page.press(await page.getByRole('button', { name: 'Load more activity' }));
        });
        await expect(page.getByText('created')).resolves.toBeDefined();
        await expect(page.queryByRole('button', { name: 'Load more activity' })).resolves.toBeUndefined();
        const text = document.body.textContent ?? '';
        expect(text.indexOf('created')).toBeLessThan(text.indexOf('updated'));
    });
    it('says the list stops short when PostHog named a page this build will not follow', async () => {
        const page = await mountActivity(activityResult({
            records: [{
                id: '01994b1e-0000-4000-8000-0000000000a1',
                activity: 'updated',
                isSystem: false,
                changedFields: ['status'],
            }],
            incomplete: POSTHOG_ACTIVITY_WALK_STOPPED_SHORT_V1,
        }));

        // The count on its own reads as the whole of what PostHog recorded, because
        // there is no Load more beside it to suggest otherwise.
        // Calm, not amber: a permanent limit of this list, said once in plain words.
        await expect(page.getByText('PostHog keeps older events this list doesn’t reach.')).resolves.toBeDefined();
        await expect(page.queryByText('Activity records read: 1.')).resolves.toBeUndefined();
    });

    it('claims PostHog recorded nothing only when the page was genuinely empty', async () => {
        const page = await mountActivity(activityResult({}));

        await expect(page.getByText('No recorded activity')).resolves.toBeDefined();
        await expect(page.getByText('PostHog has recorded no changes to this issue.'))
            .resolves.toBeDefined();
    });

    it('does not call a page of unreadable rows an issue with no recorded changes', async () => {
        const page = await mountActivity(activityResult({ omittedRowCount: 3 }));

        // Three rows existed. Saying PostHog recorded no changes is a claim about the
        // provider that this read is in no position to make.
        await expect(page.getByText('No readable activity')).resolves.toBeDefined();
        await expect(page.getByText('3 couldn’t be shown.')).resolves.toBeDefined();
    });
});

describe('the mounted PostHog Occurrences panel', () => {
    it('keeps a sample pending between consumers and aborts when the detail retires', async () => {
        let panel = 'occurrences';
        let pendingSignal: AbortSignal | undefined;
        let settle!: (result: JsonValue) => void;
        const pending = new Promise<JsonValue>((resolve) => { settle = resolve; });
        const page = await mountDetail(activityResult({}), SAMPLED_EVENTS, {
            readSampled: async (signal) => { pendingSignal = signal; return await pending; },
        }, () => panel);
        expect(pendingSignal?.aborted).toBe(false);
        const originalSignal = pendingSignal;
        panel = 'stack-trace';
        await act(async () => { await page.updateSurface(createSurfaceContextFixture()); });
        expect(originalSignal?.aborted).toBe(false);
        expect(pendingSignal).toBe(originalSignal);
        await act(async () => { await page.retire(); });
        expect(originalSignal?.aborted).toBe(true);
        await act(async () => { settle(SAMPLED_STOPPED_SHORT); await pending; });
        expect(document.body.textContent).not.toContain('aaaaaaaa-0000-4000-8000-000000000001');
    });
    it('keeps the second selected UUID and settled pages when the host changes panels', async () => {
        let panel = 'occurrences';
        let reads = 0;
        const page = await mountDetail(activityResult({}), [{
            kind: 'sampled',
            events: [{ uuid: 'aaaaaaaa-0000-4000-8000-000000000001', exceptions: [{ type: 'FirstError', value: 'first occurrence', frames: [] }] }],
            omittedRowCount: 0,
            continuation: 'second-page',
        }, {
            kind: 'sampled',
            events: [{ uuid: 'bbbbbbbb-0000-4000-8000-000000000002', exceptions: [{ type: 'SecondError', value: 'second occurrence', frames: [] }] }],
            omittedRowCount: 0,
        }], { ancestorTabs: true, onExecute: (id) => { if (id === POSTHOG_ACTION_IDS.issueEvents) reads += 1; } }, () => panel);
        await act(async () => { await page.press(await page.getByRole('button', { name: 'Load more sampled occurrences' })); });
        const row = await page.getByRole('option', { name: 'SecondError: second occurrence' });
        await act(async () => { await page.press(row); });
        await selectTab(page, 'Session');
        await selectTab(page, 'Source');
        panel = 'stack-trace';
        await act(async () => { await page.updateSurface(createSurfaceContextFixture()); });
        await expect(page.getByText('SecondError: second occurrence')).resolves.toBeDefined();
        panel = 'activity';
        await act(async () => { await page.updateSurface(createSurfaceContextFixture()); });
        panel = 'occurrences';
        await act(async () => { await page.updateSurface(createSurfaceContextFixture()); });
        await expect(page.getByText('FirstError: first occurrence')).resolves.toBeDefined();
        await expect(page.getByText('SecondError: second occurrence')).resolves.toBeDefined();
        expect((await page.getByRole('option', { name: 'SecondError: second occurrence' })).state).toMatchObject({ selected: true });
        expect(reads).toBe(2);
    });
    it('says the sample stops short when PostHog offered an offset this build refused', async () => {
        const page = await mountDetail(activityResult({}), SAMPLED_STOPPED_SHORT);
        await selectTab(page, 'Occurrences');

        // The standing sample disclosure is about sampling and is always true; it is
        // not this fact, and a reader who has both still needs to be told the walk
        // itself ended early.
        await expect(page.getByText(
            'PostHog offered more of this sample than this build could page, so it stops here.',
        )).resolves.toBeDefined();
    });

    it('says nothing of the kind when the provider itself ended the sample', async () => {
        const page = await mountDetail(activityResult({}), {
            kind: 'sampled',
            events: [{ uuid: 'aaaaaaaa-0000-4000-8000-000000000001', exceptions: [] }],
            omittedRowCount: 0,
        });
        await selectTab(page, 'Occurrences');

        await expect(page.getByText(
            'PostHog offered more of this sample than this build could page, so it stops here.',
        )).rejects.toBeDefined();
    });
});

describe('the mounted PostHog sample coverage across panels', () => {
    it.each([true, false])('distinguishes an omitted provider row from an empty sample (%s)', async (omitRow) => {
        const input = evidenceDetailInput();
        const { binding } = input.instance;
        if (!('account' in binding)) throw new Error('Expected a Connected Account');
        const source = queryIssueEventsPage.results[0]!;
        const oversized = {
            ...source,
            properties: {
                ...source.properties,
                $exception_list: [{
                    type: 'TypeError',
                    value: 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES),
                    stacktrace: { frames: [] },
                }],
            },
        };
        const plugin = await createPluginTestkit({
            manifest: POSTHOG_PLUGIN.manifest,
            module: { activate: POSTHOG_PLUGIN.activate, activateAccount },
            services: {
                connectedAccounts: {
                    async listAccounts() {
                        return { status: 'complete', accounts: [{ account: binding.account, displayName: 'PostHog',
                            state: 'connected', connectedAccountOrigins: ['https://eu.posthog.com'],
                            connectedAccountBases: ['https://eu.posthog.com'] }] };
                    },
                    async materializeListedAccount() { return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' } }; },
                },
                http: {
                    async request(request) {
                        return { status: 200, finalUrl: request.url, headers: { 'content-type': 'application/json' },
                            body: new TextEncoder().encode(JSON.stringify({
                                ...queryIssueEventsPage, results: omitRow ? [oversized] : [], hasMore: false, nextOffset: null,
                            })) };
                    },
                },
            },
        });
        try {
            const page = await mountDetail(activityResult({}), SAMPLED_EVENTS, {
                launchInput: input,
                readSampled: async (signal, request) => {
                    const result = await plugin.invokeAction(POSTHOG_ACTION_IDS.issueEvents, request, { surface: 'ui', signal });
                    if (result === undefined) throw new Error('Missing sampled Action result');
                    return result;
                },
            });
            for (const [tab, empty] of [
                ['Affected sessions', 'No sessions in this sample'],
                ['Stack trace', 'No sampled occurrences'],
                ['Occurrences', 'No sampled occurrences'],
            ]) {
                await selectTab(page, tab!);
                if (omitRow) {
                    await expect(page.getByText('Rows omitted from this sample: 1.')).resolves.toBeDefined();
                    await expect(page.queryByText(empty!)).resolves.toBeUndefined();
                } else {
                    await expect(page.getByText(empty!)).resolves.toBeDefined();
                    await expect(page.queryByText('Rows omitted from this sample: 1.')).resolves.toBeUndefined();
                }
                await expect(page.queryByText('The selected sampled occurrence carried no readable stack frames.')).resolves.toBeUndefined();
            }
        } finally {
            await plugin.dispose();
        }
    });
});

describe('the mounted PostHog sampled panels when the read fails', () => {
    it('clears affected-session rows on leave while retaining the list and rebuilding from the shared sample', async () => {
        const sentinel = 'https://example.invalid/private-session-url';
        let sampledReads = 0;
        const page = await mountDetail(activityResult({}), {
            kind: 'sampled',
            events: [{ uuid: 'aaaaaaaa-0000-4000-8000-000000000001',
                sessionId: 'private-session-id', url: sentinel, exceptions: [] }],
            omittedRowCount: 0,
        }, { onExecute: (id) => { if (id === POSTHOG_ACTION_IDS.issueEvents) sampledReads += 1; } });
        await selectTab(page, 'Affected sessions');
        await expect(page.getByText(sentinel)).resolves.toBeDefined();
        const panel = [...document.querySelectorAll('[role="tabpanel"]')]
            .find((node) => node.textContent?.includes(sentinel));
        expect(panel).toBeDefined();
        const list = panel?.querySelector('[aria-label="PostHog sessions this sample named"]');
        expect(list).toBeTruthy();
        await selectTab(page, 'Overview');
        expect(panel?.isConnected).toBe(true);
        expect(panel?.getAttribute('aria-hidden')).toBe('true');
        expect(panel?.textContent).not.toContain(sentinel);
        expect(panel?.innerHTML).not.toContain('private-session-id');
        expect(panel?.querySelector('[aria-label="PostHog sessions this sample named"]')).toBe(list);
        await selectTab(page, 'Affected sessions');
        await expect(page.getByText(sentinel)).resolves.toBeDefined();
        expect(panel?.querySelector('[aria-label="PostHog sessions this sample named"]')).toBe(list);
        expect(sampledReads).toBe(1);
    });

    it('names the failure in Occurrences instead of leaving the retained rows unexplained', async () => {
        const page = await mountDetail(activityResult({}), [
            {
                kind: 'sampled',
                events: [{ uuid: 'aaaaaaaa-0000-4000-8000-000000000001', exceptions: [] }],
                omittedRowCount: 0,
                continuation: 'sample-page-2',
            },
            SAMPLED_UNAVAILABLE,
        ]);
        await selectTab(page, 'Occurrences');
        await act(async () => {
            await page.press(await page.getByRole('button', {
                name: 'Load more sampled occurrences',
            }));
        });

        // The reader pressed Load more and got nothing. Without the failure beside the
        // rows, the list simply stops looking like it has more — which is the sentence
        // an exhausted sample makes, and this read never established it.
        await expect(page.getByText('Showing the sample read so far')).resolves.toBeDefined();
        await expect(page.getByText('posthog/permission-denied')).resolves.toBeDefined();
    });

    it('says the Stack trace could not be read rather than that the occurrence had no frames', async () => {
        const page = await mountDetail(activityResult({}), SAMPLED_UNAVAILABLE);
        await selectTab(page, 'Stack trace');

        await expect(page.getByText('Sampled occurrences are unavailable')).resolves.toBeDefined();
        await expect(page.getByText('posthog/permission-denied')).resolves.toBeDefined();
        // "No frames in this sample" is a statement about the occurrence. A permission
        // failure is a statement about the read, and only one of them happened.
        await expect(page.getByText('No frames in this sample')).rejects.toBeDefined();
    });

    it('says Affected sessions could not be read rather than that the sample named none', async () => {
        const page = await mountDetail(activityResult({}), SAMPLED_UNAVAILABLE);
        await selectTab(page, 'Affected sessions');

        await expect(page.getByText('Sampled occurrences are unavailable')).resolves.toBeDefined();
        await expect(page.getByText('No sessions in this sample')).rejects.toBeDefined();
    });

    it('says the Overview facts are the last observation when the live read did not answer', async () => {
        // The harness's `get` returns a body this build cannot read, so the live
        // materialization failed. Painting the applied observation with no notice tells
        // the reader these facts are current when the source never confirmed them.
        const page = await mountDetail(activityResult({}));

        await expect(page.getByText('Showing the last observation')).resolves.toBeDefined();
    });
});

describe('the mounted PostHog Affected Sessions panel', () => {
    it('states that a sampled session cannot be opened as a replay from here', async () => {
        const page = await mountDetail(activityResult({}), {
            kind: 'sampled',
            events: [{
                uuid: 'aaaaaaaa-0000-4000-8000-000000000001',
                sessionId: '01J6A9H4R2YQ4Y8B9F7P2Q6N3M',
                exceptions: [],
            }],
            omittedRowCount: 0,
        });
        await selectTab(page, 'Affected sessions');

        // This build has no characterized PostHog replay permalink producer, so every
        // candidate is explicitly unavailable rather than silently actionless. No URL is
        // constructed and no recording-existence probe is made to reach this state.
        await expect(page.getByText('Replay unavailable')).resolves.toBeDefined();
        await expect(page.getByText(
            'This build cannot open a PostHog session replay, and a sampled session is not a recording.',
        )).resolves.toBeDefined();
        await expect(page.getByRole('button', { name: 'Open replay' })).rejects.toBeDefined();
    });

    it('uses a localized row label without exposing the opaque provider session id', async () => {
        const opaqueSessionId = '01J6A9H4R2YQ4Y8B9F7P2Q6N3M';
        const page = await mountDetail(activityResult({}), {
            kind: 'sampled',
            events: [{
                uuid: 'aaaaaaaa-0000-4000-8000-000000000001',
                sessionId: opaqueSessionId,
                exceptions: [],
            }],
            omittedRowCount: 0,
        });
        await selectTab(page, 'Affected sessions');

        await expect(page.getByText('Sampled session')).resolves.toBeDefined();
        await expect(page.getByText('Sampled occurrences: 1')).resolves.toBeDefined();
        await expect(page.getByText(opaqueSessionId)).rejects.toBeDefined();
    });

    it('offers an honest same-origin "Open session in PostHog" link when the environment route resolves', async () => {
        const openedUrls: string[] = [];
        const opaqueSessionId = '01J6A9H4R2YQ4Y8B9F7P2Q6N3M';
        const page = await mountDetail(activityResult({}), {
            kind: 'sampled',
            events: [{
                uuid: 'aaaaaaaa-0000-4000-8000-000000000001',
                sessionId: opaqueSessionId,
                url: 'https://shop.example/checkout/summary',
                exceptions: [],
            }],
            omittedRowCount: 0,
        }, {
            launchInput: evidenceDetailInput(),
            openExternalLink: ({ url }) => { openedUrls.push(url); },
        });
        await selectTab(page, 'Affected sessions');

        await expect(page.getByText(
            'These are the PostHog sessions the sampled occurrences named. A session here is not a claim that a recording exists.',
        )).resolves.toBeDefined();
        await expect(page.queryByText(
            'This build cannot open a PostHog session replay, and a sampled session is not a recording.',
        )).resolves.toBeUndefined();
        await expect(page.queryByText(opaqueSessionId)).resolves.toBeUndefined();

        const openButton = await page.getByRole('button', { name: 'Open session in PostHog' });
        await act(async () => { await page.press(openButton); });

        expect(openedUrls).toEqual([
            `https://eu.posthog.com/project/4821/replay/${opaqueSessionId}`,
        ]);
    });
});

describe('the mounted PostHog selected-evidence control', () => {
    it('discloses the selected occurrence through Triage without receiving Composer authority', async () => {
        const mountedEvidence = await mountDetailWithEvidenceDisclosure();
        await selectTab(mountedEvidence.page, 'Stack trace');

        await act(async () => {
            await mountedEvidence.page.press(await mountedEvidence.page.findByRole('button', {
                name: 'Add selected occurrence to message',
            }));
        });

        expect(mountedEvidence.disclosed()).toMatchObject({
            reference: { pluginId: POSTHOG_PLUGIN_ID, localId: 'posthog-evidence' },
            candidate: {
                label: 'PostHog occurrence 00000000-0000-4000-8000-0000000000f1',
            },
        });
    });

    it('offers no control for a sampled row whose provider position the source did not state', async () => {
        const withoutPosition = {
            ...(SAMPLED_EVIDENCE as Readonly<Record<string, JsonValue>>),
            events: [{ uuid: '00000000-0000-4000-8000-0000000000f1', exceptions: [] }],
        } as JsonValue;
        const mountedEvidence = await mountDetailWithEvidenceDisclosure(withoutPosition);
        await selectTab(mountedEvidence.page, 'Stack trace');

        // Reading the row's position off its list index is exactly the defect this
        // field replaced. With no stated position the source discloses nothing rather
        // than addressing whichever occurrence that index now names.
        await expect(mountedEvidence.page.getByRole('button', {
            name: 'Add selected occurrence to message',
        })).rejects.toBeDefined();
    });
});

describe('the mounted PostHog sensitive code-variable control', () => {
    it('shows a host permission refusal without treating it as declined confirmation', async () => {
        const page = await mountDetail(activityResult({}), SAMPLED_EVIDENCE, {
            readCodeVariables: async () => { throw new PluginError({ code: 'denied' }); },
        });
        await selectTab(page, 'Stack trace');
        await act(async () => {
            await page.press(await page.getByRole('button', { name: 'Reveal captured variables' }));
        });
        await expect(page.getByText('Captured variables are unavailable')).resolves.toBeDefined();
        await expect(page.getByText('denied')).resolves.toBeDefined();
        await act(async () => { await page.press(await page.getByRole('button', { name: 'Details' })); });
        await expect(page.getByText('Code')).resolves.toBeDefined();
    });

    it('keeps reveal available after the host confirmation is cancelled', async () => {
        let attempts = 0;
        const page = await mountDetail(activityResult({}), SAMPLED_EVIDENCE, {
            readCodeVariables: async () => {
                attempts += 1;
                if (attempts === 1) throw new PluginError({ code: 'denied', diagnostics: [
                    { code: 'plugin_action_current_intent_rejected', severity: 'error' },
                ] });
                return { kind: 'revealed', variablesText: 'admitted-second-attempt' };
            },
        });
        await selectTab(page, 'Stack trace');
        await act(async () => {
            await page.press(await page.getByRole('button', { name: 'Reveal captured variables' }));
        });
        await expect(page.getByText('Captured variables are unavailable')).rejects.toBeDefined();
        await act(async () => {
            await page.press(await page.getByRole('button', { name: 'Reveal captured variables' }));
        });
        await expect(page.getByText('admitted-second-attempt')).resolves.toBeDefined();
        expect(attempts).toBe(2);
    });

    it('delegates reveal consent to the host Action and discards every revealed byte when the panel is left', async () => {
        let revealReads = 0;
        const page = await mountDetail(activityResult({}), SAMPLED_EVIDENCE, {
            onExecute: (localId) => {
                if (localId === POSTHOG_ACTION_IDS.codeVariables) revealReads += 1;
            },
        });
        await selectTab(page, 'Stack trace');

        await act(async () => {
            await page.press(await page.getByRole('button', { name: 'Reveal captured variables' }));
            await Promise.resolve();
            await Promise.resolve();
        });
        await expect(page.getByText('Captured variables')).resolves.toBeDefined();
        await expect(page.getByText('{ "token": "captured-secret" }')).resolves.toBeDefined();
        expect(revealReads).toBe(1);

        await selectTab(page, 'Overview');
        await selectTab(page, 'Stack trace');
        await expect(page.getByText('{ "token": "captured-secret" }')).rejects.toBeDefined();
        await expect(page.getByRole('button', { name: 'Reveal captured variables' }))
            .resolves.toBeDefined();
    });

    it('aborts an in-flight reveal and ignores its late bytes after the panel is left', async () => {
        let observedSignal: AbortSignal | undefined;
        let settle!: (value: JsonValue) => void;
        const pending = new Promise<JsonValue>((resolve) => {
            settle = resolve;
        });
        const page = await mountDetail(activityResult({}), SAMPLED_EVIDENCE, {
            readCodeVariables: async (signal) => {
                observedSignal = signal;
                return await pending;
            },
        });
        await selectTab(page, 'Stack trace');
        await act(async () => {
            await page.press(await page.getByRole('button', { name: 'Reveal captured variables' }));
        });
        await expect(page.getByRole('button', { name: 'Revealing captured variables' }))
            .resolves.toBeDefined();

        await selectTab(page, 'Overview');
        expect(observedSignal?.aborted).toBe(true);
        await act(async () => {
            settle({ kind: 'revealed', variablesText: 'late-sensitive-byte' });
            await pending;
            await Promise.resolve();
        });
        await selectTab(page, 'Stack trace');

        await expect(page.getByText('late-sensitive-byte')).rejects.toBeDefined();
        await expect(page.getByRole('button', { name: 'Reveal captured variables' }))
            .resolves.toBeDefined();
    });
});
