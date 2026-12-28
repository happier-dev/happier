// @vitest-environment jsdom
import { act, cloneElement, type ReactElement } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { SessionId } from '@happier-dev/plugin-sdk/sessions';
import type { SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageEntryRefV1,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';

import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import { TriageListEntriesInputV1Schema } from '../actions/listEntriesProtocol.js';
import { listTriagePinnedEntries, setTriageEntryPinned } from '../actions/userMarks.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
    TriageSetEntryPinnedInputV1Schema,
} from '../actions/userMarksProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE, CORPUS_USER_MARKS_INDEX_ID } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import { linkEntryToSession } from '../sessions/entrySessionLinks.js';
import { readTestkitSourceSessionLinks } from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1 } from '../actions/sessionLinksProtocol.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { TRIAGE_LIST_DEFAULT_LENS_V1 } from '../projection/listWindow.js';
import { projectTriageListWindow, refreshTriageListWindow } from './window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';
import { pressToolbarMenuItem } from './shell/toolbarMenus.test-support.js';
import { renderSurface as renderShellSurface } from './surface.js';

/**
 * Pin and Unpin, driven through the real mounted vertical.
 *
 * Nothing between the reader and the Collection is stood in for: the surface
 * invokes the published Actions through the SDK's own mounted Host API client,
 * which reach the real Action owners, which delegate to the real `setPinned`
 * writer and the real marks query over a real Account Collection with real
 * identity derivation. Only the Collection store, the host's admitted-source
 * view and the fixture source itself are replaced.
 *
 * The point of these cases is that a pin outlives the thing that rendered it. A
 * projection is mount-scoped and disposable; a pin is Account state a user
 * placed deliberately and cannot recover from any provider if we drop it.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';

function entryRef(entryId: string): TriageEntryRefV1 {
    return { source: SOURCE, kindId: 'pull-request', collisionScope: 'example/repository', entryId };
}

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: SOURCE, sourceInstanceId: INSTANCE },
        binding: {
            purpose: 'triage-source',
            account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'account-1' },
        },
        localInstanceKey: 'example/repository',
        configuration: { v: 1, token: 'routing-token' },
        locator: { v: 1, displayLabel: 'example/repository' },
    });
}

function instanceRow(): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: `a${'0'.repeat(42)}`,
        sourceQualifiedId: `${SOURCE.pluginId}/${SOURCE.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1,
        configured: configuredInstance(),
    };
}

function createHarness(options: Readonly<{ withRowFacts?: boolean; entryIds?: readonly string[]; task?: boolean }> = {}) {
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow()));

    const scanHandle = { role: 'scan' };
    const admitted = [{
        contributor: {
            pluginId: SOURCE.pluginId,
            contributionId: SOURCE.localId,
            occurrenceId: 'generation-1',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
        },
        protocol: {
            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
            version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
        },
        descriptor: {
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request', ...(options.task ? { task: true } : {}) }],
        },
        operations: { listInstances: {}, scan: scanHandle, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1];

    const state = { marksUnreachable: false, includeEntry: true, scanGate: null as Promise<void> | null,
        failEntryId: null as string | null, pinReads: 0, notifications: [] as string[] };

    const executeScan: TriageAdmittedOperationExecutorV1 = async () => {
        await state.scanGate;
        return ({
            kind: 'complete',
            observations: state.includeEntry ? (options.entryIds ?? ['17']).map(entryId => ({
                kind: 'present',
                localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId },
                locator: testkitLocator(),
                snapshot: testkitSnapshot({ title: entryId === '17' ? 'Replace the duplicated normalizer' : `Entry ${entryId}`,
                    ...(options.withRowFacts ? { facts: [{ id: 'checks', label: 'Checks', importance: 'primary',
                        value: { kind: 'status', value: 'Checks passing', tone: 'success' } }] } : {}),
                }),
                viewer: testkitViewer(options.task ? { involvement: ['assignee'] } : {}),
                sourceUpdatedAtMs: 3_000,
            })) : [],
            evidence: { kind: 'walkFinished' },
        } satisfies TriageScanResultV1);
    };

    async function executeAction(request: Readonly<{ action: unknown; input: unknown }>) {
        const action = String(request.action);
        if (action === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
            return await readTestkitSourceSessionLinks(request.input, { collections, contributions: admitted });
        }
        const marksAction = action === TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1
            || action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1;
        if (marksAction && state.marksUnreachable) {
            throw new Error('The account store is unreachable.');
        }
        if (action === TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1) {
            const parsed = TriageSetEntryPinnedInputV1Schema.parse(request.input);
            if (parsed.entryRef.entryId === state.failEntryId) throw new PluginError({ code: 'denied',
                details: { requestId: 'pin-refusal-18' } });
            return await setTriageEntryPinned(
                parsed,
                { collections, nowMs: () => 2_000 },
            );
        }
        if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
            state.pinReads += 1;
            return await listTriagePinnedEntries(
                TriageListPinnedEntriesInputV1Schema.parse(request.input),
                { collections, nowMs: () => 2_000 },
            );
        }
        return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
            sourceInstances: collections.sourceInstances,
            readSourceSnapshot: async () => ({ contributions: admitted }),
            executeScan,
            nowMs: () => Date.now(),
        });
    }

    const byCollectionId = new Map<string, unknown>([
        ['source-instances', collections.sourceInstances], ['session-links', collections.sessionLinks],
        ['user-marks', collections.userMarks],
    ]);
    // Account Collections and KV are the storage boundary; domain readers and writers stay real.
    const dataClient = options.withRowFacts ? {
        collection(definition: Readonly<{ id: string }>) {
            const collection = byCollectionId.get(definition.id);
            if (collection === undefined) throw new Error(`Unknown collection ${definition.id}`);
            return collection;
        },
        async openCollectionQuery() { throw new Error('No declared UI query is opened by this surface.'); },
        async watchAccountData() { return { dispose() {} }; },
        accountKv: createTestkitAccountKv().kv,
    } as unknown as PluginUiDataClient : undefined;

    return {
        collections,
        control,
        executeAction,
        state,
        dataClient,
        targetedContributions: {
            target: { pluginId: 'happier.triage', occurrenceId: 'generation-1',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' } },
            points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocols: [{
                protocol: admitted[0]!.protocol,
                contributions: admitted.map((source) => ({ ...source, operations: [], surfaces: [] })),
            }] }],
        },
        ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
    };
}

type Harness = ReturnType<typeof createHarness>;

async function seedPin(harness: Harness, ref: TriageEntryRefV1, display: Readonly<{
    title: string;
    scopeLabel: string;
}>): Promise<void> {
    // Seeded through the real Action, so the pin under test is addressed by the
    // same derivation a press would use rather than by a hand-written row id.
    await harness.executeAction({
        action: TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
        input: { v: 1, pinned: true, entryRef: ref, displayAtMark: display },
    });
}

const mounted: PluginUiTestkit[] = [];

async function mountShell(harness: Harness, tasks = false): Promise<PluginUiTestkit> {
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-184', mountNonce: 'fixture-mount-184' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: renderShellSurface,
            surfaceContext: createSurfaceContextFixture({ targetedContributions: harness.targetedContributions,
                ...(tasks ? { mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'tasks' }, container: 'appPage' } } : {}),
            }),
            adapter: {
                async mount(input) {
                    return await createPluginUiRnwSemanticSurfaceAdapter({
                        ephemeralSharedScope: harness.ephemeralSharedScope,
                        // The row menu presents inline, so a test opens it the way a reader does.
                        overlays: true,
                    }).mount({
                        ...input,
                        surface: (context) => harness.dataClient === undefined ? input.surface(context) : cloneElement(
                            input.surface(context) as ReactElement<{ dataClient?: PluginUiDataClient }>,
                            { dataClient: harness.dataClient },
                        ),
                    });
                },
            },
            handlers: {
                notify: ({ message }) => { harness.state.notifications.push(message); },
                presentActionFailure: async ({ failure }) => ({ reason: 'Pin was refused', nextStep: null,
                    technicalDetails: [
                        { key: 'code', label: 'Code', value: failure.errorCode },
                        ...(failure.requestId === undefined ? [] : [{ key: 'requestId', label: 'Request ID', value: failure.requestId }]),
                    ] }),
                publishCurrentUiContext: () => undefined,
                executeAction: async ({ action, input }) => await harness.executeAction({ action, input }),
                readSession: ({ sessionId }) => ({
                    sessionId, lifecycle: 'active', runtime: 'working', operational: 'working',
                    workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' }, pendingPermissions: [],
                } satisfies SessionStateV1),
                // Selection is route-owned. This harness is testing Pin/Unpin,
                // so acknowledge the canonical location rather than exercising
                // the separate host-refusal recovery path.
                replacePageLocation: ({ subPath }) => subPath,
            },
        });
    });
    mounted.push(fixture);
    await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, harness.ephemeralSharedScope);
    });
    return fixture;
}

async function liveMarkCount(harness: Harness): Promise<number> {
    const page = await harness.collections.userMarks.query({
        index: CORPUS_USER_MARKS_INDEX_ID.byPinned,
        prefix: [true],
        order: 'asc',
    });
    return page.rows.length;
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

/** Unpin a row the way a reader does: open its one row menu, then press Unpin. */
async function unpinFromRowMenu(shell: PluginUiTestkit, title: string): Promise<void> {
    await act(async () => {
        await shell.press(await shell.getByRole('button', { name: `More actions for ${title}` }));
    });
    await act(async () => {
        await shell.press(await shell.getByRole('menuitem', { name: 'Unpin' }));
    });
}

describe('the mounted Pin/Unpin affordance', () => {
    it.each(['Pin', 'Unpin'] as const)('%s runs on the keyboard selection through one bar and clears successful rows', async verb => {
        const harness = createHarness({ entryIds: ['17', '18', '19'] });
        if (verb === 'Unpin') {
            for (const id of ['17', '18']) await seedPin(harness, entryRef(id), {
                title: id === '17' ? 'Replace the duplicated normalizer' : `Entry ${id}`,
                scopeLabel: 'example/repository',
            });
        }
        const shell = await mountShell(harness);
        const selectTwo = async () => {
            const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="grid"] [role="row"]'))
                .filter(row => row.closest('[data-testid^="triage-entry-drag:"]'));
            const primary = rows[0]!.querySelector<HTMLElement>('[role="gridcell"] [role="button"]')!;
            await act(async () => { primary.focus(); });
            await act(async () => { primary.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })); });
            await act(async () => { primary.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true })); });
            expect(document.querySelectorAll('[data-testid="triage-bulk-action-bar"]')).toHaveLength(1);
            expect(document.body.textContent).toContain('2 selected');
        };
        await selectTwo();
        const reads = harness.state.pinReads;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: `${verb} selected` })); });
        await vi.waitFor(async () => { expect(await liveMarkCount(harness)).toBe(verb === 'Pin' ? 2 : 0); });
        expect(harness.state.pinReads - reads).toBe(1);
        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).toBeNull();
        await selectTwo();
        const opposite = verb === 'Pin' ? 'Unpin' : 'Pin';
        await act(async () => { await shell.press(await shell.getByRole('button', { name: `${opposite} selected` })); });
        await vi.waitFor(async () => { expect(await liveMarkCount(harness)).toBe(verb === 'Pin' ? 0 : 2); });
        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).toBeNull();
    });

    it('keeps only refused rows selected and presents their typed cause beside the entry name', async () => {
        const harness = createHarness({ entryIds: ['17', '18', '19'] });
        const shell = await mountShell(harness);
        harness.state.failEntryId = '18';
        const mode = document.querySelector<HTMLElement>('[data-testid="happier-list-selection-mode"]')!;
        await act(async () => { mode.click(); });
        for (const row of document.querySelectorAll<HTMLElement>('[role="grid"] [role="row"]')) {
            if (row.closest('[data-testid^="triage-entry-drag:"]')) {
                await act(async () => { row.querySelector<HTMLElement>('[role="gridcell"] [role="button"]')!.click(); });
            }
        }
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pin selected' })); });
        await vi.waitFor(async () => { expect(await liveMarkCount(harness)).toBe(2); });
        expect(document.body.textContent).toContain('1 selected');
        expect(harness.state.notifications.join('\n')).toContain('Entry 18');
        expect(harness.state.notifications.join('\n')).toContain('denied');
        expect(harness.state.notifications.join('\n')).toContain('pin-refusal-18');
        harness.state.failEntryId = null;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Pin selected' })); });
        await vi.waitFor(async () => { expect(await liveMarkCount(harness)).toBe(3); });
        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).toBeNull();
    });

    it('unpins selected entries hidden by search, including a pin with no materialized source row', async () => {
        const harness = createHarness({ entryIds: ['17', '18', '19'] });
        for (const id of ['17', '99']) await seedPin(harness, entryRef(id), {
            title: `Retained ${id}`, scopeLabel: 'example/repository',
        });
        const shell = await mountShell(harness);
        await act(async () => { document.querySelector<HTMLElement>('[data-testid="happier-list-selection-mode"]')!.click(); });
        const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="grid"] [role="row"]'))
            .filter(row => row.textContent?.includes('Retained 99') || row.textContent?.includes('Replace the duplicated normalizer'));
        expect(rows).toHaveLength(2);
        for (const row of rows) await act(async () => { row.querySelector<HTMLElement>('[role="gridcell"] [role="button"]')!.click(); });
        expect(document.body.textContent).toContain('2 selected');
        await act(async () => { await shell.updatePageLocation('q,Entry%2019'); });
        expect(document.body.textContent).toContain('2 selected');
        expect(document.querySelectorAll('[role="grid"] [role="row"][aria-selected="true"]')).toHaveLength(0);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Unpin selected' })); });
        await vi.waitFor(async () => { expect(await liveMarkCount(harness)).toBe(0); });
        expect(document.querySelector('[data-testid="triage-bulk-action-bar"]')).toBeNull();
    });

    it('retains a pinned row, source kind, Session activity and signal while a manual refresh is still reading', async () => {
        const harness = createHarness({ withRowFacts: true });
        await seedPin(harness, entryRef('17'), {
            title: 'Replace the duplicated normalizer', scopeLabel: 'example/repository',
        });
        expect((await linkEntryToSession({ collections: harness.collections, entryRef: entryRef('17'),
            display: { locator: testkitLocator(), scopeLabel: 'example/repository' },
            sessionId: 'refresh-facts-session' as SessionId, nowMs: Date.now() })).status).toBe('linked');
        const shell = await mountShell(harness);
        const assertFacts = async () => {
            await expect(shell.getByRole('row', { name: 'Pinned' })).resolves.toBeDefined();
            const row = document.querySelector('[data-testid^="triage-entry-row:"]');
            const description = row?.querySelector('[id^="happier-list-item-description-"]');
            expect(description?.textContent).toContain('Pull request');
            expect(description?.textContent).toContain('Working');
            expect(description?.textContent).toContain('Checks passing');
            expect(await shell.getAllByRole('button', {
                name: 'More actions for Replace the duplicated normalizer',
            })).toHaveLength(1);
        };
        await assertFacts();
        let finishScan!: () => void;
        harness.state.scanGate = new Promise<void>((resolve) => { finishScan = resolve; });
        let refreshing!: Promise<void>;
        try {
            await act(async () => {
                refreshing = refreshTriageListWindow('manual', shell.context.hostApi, harness.ephemeralSharedScope);
            });
            await expect(shell.getByText('Refreshing')).resolves.toBeDefined();
            await assertFacts();
        } finally {
            await act(async () => { finishScan(); await refreshing; });
        }
        await assertFacts();
    });

    it('marks a pinned task in its Board column and clears the mark after Unpin', async () => {
        const harness = createHarness({ task: true });
        const title = 'Replace the duplicated normalizer';
        await seedPin(harness, entryRef('17'), { title, scopeLabel: 'example/repository' });
        const shell = await mountShell(harness, true);
        await pressToolbarMenuItem(shell, 'View', 'menuitemradio', 'Board');
        const readColumn = () => [...document.querySelectorAll<HTMLElement>('[data-testid*=":column:"]')]
            .find(column => column.textContent?.includes(title));
        const column = readColumn();
        expect(column).toBeDefined();
        expect(column?.getAttribute('data-testid')).not.toContain(':column:pinned');
        expect(column?.querySelector('[data-testid="triage-row-pin-mark"]')).toBeTruthy();
        await unpinFromRowMenu(shell, title);
        expect(await liveMarkCount(harness)).toBe(0);
        expect(readColumn()?.getAttribute('data-testid')).toBe(column?.getAttribute('data-testid'));
        expect(readColumn()?.querySelector('[data-testid="triage-row-pin-mark"]')).toBeNull();
    });

    it('lists a pinned entry once, under Pinned rather than its lane', async () => {
        const harness = createHarness();
        await seedPin(harness, entryRef('17'), {
            title: 'Replace the duplicated normalizer',
            scopeLabel: 'example/repository',
        });
        const shell = await mountShell(harness);

        await expect(shell.getByText('Pinned')).resolves.toEqual({ content: 'Pinned' });
        // One entry is one row. The only walked entry was lifted into Pinned, so
        // the Open lane has nothing left and its header is gone with it — a
        // pinned entry that also appeared under Open would read as two pins for
        // one thing, and would collide on the List's own row key.
        //
        // The query is the grid section header's own row role rather than a sweep for
        // the word: the filter rail's State facet offers an **Open** option
        // (`core/SURFACE.md` §6), so a text sweep now proves nothing about
        // sections at all.
        await expect(shell.queryByRole('row', { name: 'Open' })).resolves.toBeUndefined();
        await expect(shell.getByRole('row', { name: 'Pinned' })).resolves.toBeDefined();
        // A materialized pinned row offers its one Pin/Unpin operation through
        // the shared secondary-action owner, not a nested per-row control.
        expect(await shell.getAllByRole('button', {
            name: 'More actions for Replace the duplicated normalizer',
        })).toHaveLength(1);
    });

    it('keeps a pinned entry this mount never materialized, and unpins it from its own bytes', async () => {
        const harness = createHarness();
        await seedPin(harness, entryRef('404'), {
            title: 'A change this device has not read',
            scopeLabel: 'example/other',
        });
        const shell = await mountShell(harness);

        // The pass returned only entry 17, so this pin has no projection at all.
        // Dropping it would strand durable intent the reader could not remove.
        await expect(shell.getByText('A change this device has not read'))
            .resolves.toEqual({ content: 'A change this device has not read' });
        await expect(shell.getByText('· Open to read details')).resolves.toBeDefined();

        // The pin is removed from the row's one menu, like every other row: no inline control sits beside it.
        await expect(shell.queryByRole('button', { name: 'Unpin A change this device has not read' })).resolves.toBeUndefined();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'More actions for A change this device has not read' }));
        });
        await expect(shell.queryByRole('menuitem', { name: 'Pin' })).resolves.toBeUndefined();
        await act(async () => {
            await shell.press(await shell.getByRole('menuitem', { name: 'Unpin' }));
        });

        // Settled at the writer, not optimistically in this mount.
        expect(await liveMarkCount(harness)).toBe(0);
        await expect(shell.queryByText('A change this device has not read')).resolves.toBeUndefined();
        await expect(shell.queryByRole('button', { name: 'More actions for A change this device has not read' }))
            .resolves.toBeUndefined();
        // The row leaving is the confirmation; a settled pin leaves no lingering line in the page header.
        await expect(shell.queryByText('Unpinned')).resolves.toBeUndefined();
    });

    it('renders one pin for an entry the reader pinned from another device', async () => {
        const harness = createHarness();
        // Two devices pinned the same entry with different renderings. If the
        // reference were not the mark's whole address, this would be two rows.
        await seedPin(harness, entryRef('17'), {
            title: 'Replace the duplicated normalizer',
            scopeLabel: 'example/repository',
        });
        await seedPin(harness, { ...entryRef('17') }, {
            title: 'Replace the duplicated normalizer (updated)',
            scopeLabel: 'example/repository',
        });

        const shell = await mountShell(harness);

        expect(await liveMarkCount(harness)).toBe(1);
        expect(await shell.getAllByRole('button', {
            name: 'More actions for Replace the duplicated normalizer',
        })).toHaveLength(1);
        // The first device's rendering is the one the mark kept, and the pinned
        // section shows exactly one row for it.
        await expect(shell.queryByText('Replace the duplicated normalizer (updated)'))
            .resolves.toBeUndefined();
    });

    it('pins and unpins the selected materialized entry from its visible detail header', async () => {
        const harness = createHarness();
        const shell = await mountShell(harness);

        await act(async () => {
            await shell.press(await shell.getByRole('button', {
                name: 'Replace the duplicated normalizer',
            }));
        });

        await act(async () => {
            await shell.press(await shell.getByRole('button', {
                name: 'Pin Replace the duplicated normalizer',
            }));
        });
        const marks = await harness.collections.userMarks.query({
            index: CORPUS_USER_MARKS_INDEX_ID.byPinned,
            prefix: [true],
            order: 'asc',
        });
        expect(marks.rows.map(row => row.value)).toEqual([expect.objectContaining({
            entryRef: entryRef('17'),
            displayAtMark: { title: 'Replace the duplicated normalizer', scopeLabel: 'example/repository' },
        })]);

        await act(async () => {
            await shell.press(await shell.getByRole('button', {
                name: 'Unpin Replace the duplicated normalizer',
            }));
        });
        expect(await liveMarkCount(harness)).toBe(0);
    });

    it('keeps direct Pin available when the selected entry leaves the current window', async () => {
        const harness = createHarness();
        const shell = await mountShell(harness);
        await act(async () => {
            await shell.press(await shell.getByRole('button', {
                name: 'Replace the duplicated normalizer',
            }));
        });

        harness.state.includeEntry = false;
        await act(async () => {
            await refreshTriageListWindow('manual', shell.context.hostApi, harness.ephemeralSharedScope);
        });
        const current = projectTriageListWindow(TRIAGE_LIST_DEFAULT_LENS_V1, shell.context.hostApi, harness.ephemeralSharedScope);
        expect(current?.rows.map(row => row.entryRef)).toEqual([]);

        await act(async () => {
            await shell.press(await shell.getByRole('button', {
                name: 'Pin Replace the duplicated normalizer',
            }));
        });
        expect(await liveMarkCount(harness)).toBe(1);
    });

    it('says pins are unavailable rather than showing a control that does nothing', async () => {
        const harness = createHarness();
        harness.state.marksUnreachable = true;
        const shell = await mountShell(harness);

        // A Pin the surface accepted but never wrote would be intent the reader
        // believes is safe and that no provider can hand back, so the honest
        // answer is that it cannot be changed right now. The source rows are
        // untouched: an unreachable account store is not a failed scan.
        // Said once, as the page's calm account notice, not as a separate card.
        // This harness answers no saved-views read either, so the one notice
        // names both things the unreachable Account blocks.
        await expect(shell.getByText('Happier cannot reach your account right now, so pins and saved views cannot be changed.'))
            .resolves.toEqual({ content: 'Happier cannot reach your account right now, so pins and saved views cannot be changed.' });
        await expect(shell.getByText('Replace the duplicated normalizer'))
            .resolves.toEqual({ content: 'Replace the duplicated normalizer' });
        await expect(shell.queryByText('Showing the last known list')).resolves.toBeUndefined();
    });

    it('says pins are unavailable when the WRITE is refused, not just the read', async () => {
        // The read path was already covered; the write path was not, and it is the
        // branch that now carries traffic: `setPinned` stopped reporting every
        // Collections failure as `conflict`, so a store that is unreachable at
        // press time reaches the unavailable branch instead of telling the reader
        // to retry a write retrying cannot fix.
        const harness = createHarness();
        // An UNWALKED pin: its row menu is the only place it can be unpinned
        // (a walked row also offers it in the detail header).
        await seedPin(harness, entryRef('404'), {
            title: 'A change this device has not read',
            scopeLabel: 'example/other',
        });
        const shell = await mountShell(harness);

        // The initial read SUCCEEDED — that is what makes this the write path.
        await expect(shell.queryByText('Happier cannot reach your account right now, so pins and saved views cannot be changed.')).resolves.toBeUndefined();

        harness.state.marksUnreachable = true;
        await unpinFromRowMenu(shell, 'A change this device has not read');

        // Said once, as the page's calm account notice, not as a separate card.
        // This harness answers no saved-views read either, so the one notice
        // names both things the unreachable Account blocks.
        await expect(shell.getByText('Happier cannot reach your account right now, so pins and saved views cannot be changed.'))
            .resolves.toEqual({ content: 'Happier cannot reach your account right now, so pins and saved views cannot be changed.' });
        // HONEST LIMIT OF THIS ASSERTION: it proves the write rejection REACHES the
        // unavailable branch, which was previously untested. It does NOT prove the
        // reason is translated — this branch used to render a raw English constant
        // whose text is identical to the English catalogue entry, so the assertion
        // passes either way. This harness exposes no locale knob; proving the
        // catalogue lookup would need one. Do not read this test as i18n coverage.
    });

});
