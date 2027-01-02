// @vitest-environment jsdom
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageEntryRefV1,
    type TriageScanResultV1,
    type TriageSourceScanObservationV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import { TriageListEntriesInputV1Schema } from '../actions/listEntriesProtocol.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
    TriageSetEntryPinnedInputV1Schema,
    type TriageListPinnedEntriesResultV1,
} from '../actions/userMarksProtocol.js';
import { TRIAGE_TASKS_PAGE_LOCAL_ID_V1 } from '../composer/openEntryDetails.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from '../internalTasks/contribution.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../internalTasks/identity.js';
import type { TaskList } from '../internalTasks/source.js';
import { MAX_TRIAGE_LIST_WINDOW_ROWS_V1 } from '../projection/listWindow.js';
import { buildTriageRouteSubPathV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } from './navigation/location.js';
import { refreshTriageListWindow } from './window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';
import { renderSurface as renderShellSurface } from './surface.js';

/**
 * The continuation row, pressed through the real mounted vertical.
 *
 * The 56-row Action response bound is a transport limit and it stays one. It
 * was also, until now, a PRODUCT limit: the row that closes an unfinished
 * section was written as a statement with no control, so entry 57 could not be
 * reached at all — and the same defect at smaller scale left a reader's own
 * older pins both invisible and, because Unpin is only ever offered on a row,
 * unremovable.
 *
 * These cases press the row a reader would press, which is the wiring no owner
 * test can reach: that the shell hands each section its own copy and its own
 * demand, and that the press arrives at the owner which pages that section.
 *
 * **Why the source puts two entries in Open and the rest in Done.** The mounted
 * virtualizer renders its initial batch and never receives the layout or scroll
 * events that would extend it, so a section whose continuation row sits at
 * position 57 has no mounted row to press. Splitting the walk across the two
 * lanes puts one section's continuation row inside that batch while the walk
 * itself stays exactly what it must be — a full observation budget plus a
 * continuation, which is the only shape that makes the Action return one.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';

/** How many of each page's entries land in the Open lane; the rest are Done. */
const OPEN_PER_PAGE = 2;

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

function observation(input: Readonly<{
    entryId: string;
    title: string;
    sourceUpdatedAtMs: number;
    open: boolean;
}>): TriageSourceScanObservationV1 {
    return {
        kind: 'present',
        localRef: { kindId: 'pull-request', collisionScope: 'example/repository', entryId: input.entryId },
        locator: testkitLocator(),
        snapshot: testkitSnapshot({
            title: input.title,
            state: input.open
                ? { presentation: 'active', nativeLabel: 'Open' }
                : { presentation: 'closed', nativeLabel: 'Closed' },
        }),
        viewer: testkitViewer(),
        sourceUpdatedAtMs: input.sourceUpdatedAtMs,
    };
}

const admittedSources = [{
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
        kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }],
    },
    operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
    surfaces: { detail: {} },
} as unknown as TriageAdmittedSourceV1];

type Harness = Readonly<{
    executeAction: (request: Readonly<{ action: unknown; input: unknown }>) => Promise<unknown>;
    state: {
        sourceUnreachable: boolean;
        repeatMarksCursor: boolean;
        cycleMarksCursor: boolean;
    };
    ephemeralSharedScope: ReturnType<typeof createTriageEphemeralSharedScopeFixture>;
    surfaceContext?: ReturnType<typeof createSurfaceContextFixture>;
}>;

/**
 * A source that fills the Action's whole observation budget on every page,
 * over a real Account Collection and the real scan projection.
 */
function createEntriesHarness(lastPage?: number): Harness {
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow()));
    const state = {
        sourceUnreachable: false,
        repeatMarksCursor: false,
        cycleMarksCursor: false,
    };

    const executeScan: TriageAdmittedOperationExecutorV1 = async (unusedOperation, input) => {
        const scanInput = input as Readonly<{ page: { kind: string; continuation?: { token: string } } }>;
        const page = scanInput.page.kind === 'initial'
            ? 1
            : Number(scanInput.page.continuation?.token ?? '1');
        const observations = Array.from(
            { length: page === lastPage ? OPEN_PER_PAGE + 1 : MAX_TRIAGE_LIST_WINDOW_ROWS_V1 },
            (unused, index) => observation({
                entryId: `p${page}-${index}`,
                title: `Change ${page}.${index}`,
                // Newest-first places appended entries after the ones already listed.
                sourceUpdatedAtMs: 1_000_000 - (page * MAX_TRIAGE_LIST_WINDOW_ROWS_V1 + index),
                open: index < OPEN_PER_PAGE,
            }),
        );
        if (page === lastPage) return { kind: 'complete', observations, evidence: { kind: 'walkFinished' } };
        return {
            kind: 'page',
            observations,
            evidence: { kind: 'partial', reason: 'more-pages' },
            continuation: { v: 1, token: `${page + 1}` },
        } satisfies TriageScanResultV1;
    };

    return {
        state,
        ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
        async executeAction(request) {
            const action = String(request.action);
            if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
                TriageListPinnedEntriesInputV1Schema.parse(request.input);
                return { v: 1, pins: [] } satisfies TriageListPinnedEntriesResultV1;
            }
            if (state.sourceUnreachable) throw new Error('No machine is reachable for these sources.');
            return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
                sourceInstances: collections.sourceInstances,
                readSourceSnapshot: async () => ({ contributions: admittedSources }),
                executeScan,
                nowMs: () => Date.now(),
            });
        },
    };
}

/**
 * The pinned section's own paging, at a page size the mounted virtualizer can
 * actually show a continuation row for.
 *
 * The two mark Actions answer from an in-memory set here, and that is the one
 * stand-in in this file. It is deliberate and bounded: the real Action's cursor
 * paging over the real marks query — a pin past the real page bound, reached and
 * then unpinned — is proved end to end in `ui/marks/pinCommand.test.ts`. What
 * cannot be proved there is the mounted press, and proving it against the real
 * 56-pin page bound would put the row to press outside the batch the
 * virtualizer mounts.
 */
function createPinsHarness(pinCount: number): Harness {
    const PAGE = 2;
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow()));
    const state = {
        sourceUnreachable: false,
        repeatMarksCursor: false,
        cycleMarksCursor: false,
    };
    /** Newest pin first, which is the order the marks index already returns. */
    const pins = Array.from({ length: pinCount }, (unused, index) => ({
        entryRef: entryRef(`${pinCount - 1 - index}`),
        markedAtMs: 1_000 + (pinCount - 1 - index),
        displayAtMark: {
            title: `Pinned change ${pinCount - 1 - index}`,
            scopeLabel: 'example/repository',
        },
    }));

    return {
        state,
        ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
        async executeAction(request) {
            const action = String(request.action);
            if (action === TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1) {
                const input = TriageSetEntryPinnedInputV1Schema.parse(request.input);
                const at = pins.findIndex((pin) => pin.entryRef.entryId === input.entryRef.entryId);
                if (!input.pinned && at >= 0) pins.splice(at, 1);
                return { v: 1, status: input.pinned ? 'pinned' : 'unpinned' };
            }
            if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
                const input = TriageListPinnedEntriesInputV1Schema.parse(request.input);
                const from = input.cursor === undefined ? 0 : Number(input.cursor);
                const to = Math.min(from + PAGE, pins.length);
                const nextCursor = to >= pins.length ? undefined : `${to}`;
                return {
                    v: 1,
                    pins: pins.slice(from, to),
                    ...(nextCursor === undefined
                        ? {}
                        : { nextCursor: input.cursor !== undefined && state.repeatMarksCursor
                            ? input.cursor
                            : state.cycleMarksCursor && input.cursor === '4'
                                ? '2'
                                : nextCursor }),
                } satisfies TriageListPinnedEntriesResultV1;
            }
            // A real configured source with nothing to walk, so the pinned
            // section's continuation row is the only one on screen.
            return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
                sourceInstances: collections.sourceInstances,
                readSourceSnapshot: async () => ({ contributions: admittedSources }),
                executeScan: async () => ({
                    kind: 'complete',
                    observations: [],
                    evidence: { kind: 'walkFinished' },
                } satisfies TriageScanResultV1),
                nowMs: () => Date.now(),
            });
        },
    };
}

const mounted: PluginUiTestkit[] = [];

async function mountShell(harness: Harness, subPath?: string): Promise<PluginUiTestkit> {
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-178', mountNonce: 'fixture-mount-178' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: renderShellSurface,
            surfaceContext: harness.surfaceContext ?? createSurfaceContextFixture(),
            ...(subPath === undefined ? {} : { subPath }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({
                ephemeralSharedScope: harness.ephemeralSharedScope,
                // The row menu presents inline, so a test opens it the way a reader does.
                overlays: true,
            }),
            handlers: {
                publishCurrentUiContext: () => undefined,
                executeAction: async ({ action, input }) => await harness.executeAction({ action, input }),
            },
        });
    });
    mounted.push(fixture);
    await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, harness.ephemeralSharedScope);
    });
    return fixture;
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('the mounted window continuations', () => {
    it('offers to read more for a zero-match lens and reports no matches only after exhaustion', async () => {
        const harness = createEntriesHarness(2);
        const scope = encodeURIComponent('example/repository');
        const shell = await mountShell(harness, `fp,${SOURCE.pluginId},${SOURCE.localId},${scope}/q,unmatched`);

        await expect(shell.getByText('No match yet')).resolves.toBeDefined();
        await expect(shell.queryByText('Nothing matches these filters')).resolves.toBeUndefined();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more' }));
        });

        await expect(shell.getByText('Nothing matches these filters')).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Load more' })).resolves.toBeUndefined();
    });

    it('retains matching rows across continuation and reports complete only when the lane exhausts', async () => {
        const harness = createEntriesHarness(2);
        const shell = await mountShell(harness, buildTriageRouteSubPathV1({
            ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
            filters: {
                ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters,
                scopes: [{ source: SOURCE, collisionScope: 'example/repository' }],
                states: ['open'],
            },
        }));

        // The window is unfinished, so the Collection's footer says so and carries the one control that reads
        // more. It is a control beside the honesty line, never a dead row with no entry behind it.
        await expect(shell.getByRole('button', { name: 'Load more' })).resolves.toBeDefined();
        await expect(shell.queryByRole('row', { name: 'More entries may exist' })).resolves.toBeUndefined();
        await expect(shell.getByText('2 loaded')).resolves.toBeDefined();
        await expect(shell.queryByText('complete')).resolves.toBeUndefined();
        await expect(shell.getByText('Change 1.0')).resolves.toBeDefined();
        await expect(shell.queryByText('Change 1.2')).resolves.toBeUndefined();
        await expect(shell.queryByText('Change 2.0')).resolves.toBeUndefined();

        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more' }));
        });

        await expect(shell.getByText('Change 1.0')).resolves.toBeDefined();
        await expect(shell.getByText('Change 2.0')).resolves.toBeDefined();
        await expect(shell.queryByText('Change 2.2')).resolves.toBeUndefined();
        await expect(shell.getByText('4 loaded')).resolves.toBeDefined();
        await expect(shell.getByText('complete')).resolves.toBeDefined();
        await expect(shell.queryByRole('button', { name: 'Load more' })).resolves.toBeUndefined();
    });

    it('leaves every listed entry on screen when the append fails, and offers a retry', async () => {
        const harness = createEntriesHarness();
        const shell = await mountShell(harness);

        harness.state.sourceUnreachable = true;
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more' }));
        });

        // Not an error over an empty surface: the rows the reader already had
        // are untouched by a page that never arrived, so the honest presentation
        // is the same list plus an offer to try again.
        await expect(shell.getByText('More entries could not be loaded'))
            .resolves.toEqual({ content: 'More entries could not be loaded' });
        await expect(shell.getByText('Change 1.0')).resolves.toEqual({ content: 'Change 1.0' });

        harness.state.sourceUnreachable = false;
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Try again' }));
        });

        await act(async () => {
            await vi.waitFor(async () => {
                // The appended window lands after the rows already listed (the virtualizer mounts only the
                // first of them here), so the footer's own count is what says it arrived.
                await expect(shell.getByText('112 loaded'))
                    .resolves.toEqual({ content: '112 loaded' });
            });
        });
    });

    it('reaches the remaining own Tasks in Ready after retrying a rejected page', async () => {
        const { collections } = createTestkitCorpusCollections();
        const ownTasks: TaskList['todos'] = Array.from({ length: 88 }, (_, index) => ({
            id: 'own-task-' + index, title: 'Own Task ' + index, state: 'unstarted', done: false,
            createdAt: index + 1, updatedAt: index + 1, version: 1,
            readiness: index >= 6 ? { ready: true } : { ready: false, reason: 'blocker_not_terminal' },
        }));
        const ownSource = {
            ...admittedSources[0]!,
            contributor: { ...admittedSources[0]!.contributor, pluginId: INTERNAL_TASK_SOURCE_V1.pluginId,
                contributionId: INTERNAL_TASK_SOURCE_V1.localId },
            descriptor: INTERNAL_TASK_DESCRIPTOR_V1,
        };
        let rejectPage = true;
        const shell = await mountShell({
            state: { sourceUnreachable: false, repeatMarksCursor: false, cycleMarksCursor: false },
            ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
            surfaceContext: createSurfaceContextFixture({
                mount: { kind: 'destination', container: 'appPage',
                    destination: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: TRIAGE_TASKS_PAGE_LOCAL_ID_V1 } },
                accountScope: { serverId: 'home', accountId: 'account' },
                targetedContributions: {
                    target: {
                        pluginId: ownSource.contributor.pluginId,
                        occurrenceId: ownSource.contributor.occurrenceId,
                        sourceCustody: ownSource.contributor.sourceCustody,
                    },
                    points: [{ pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
                        protocols: [{ protocol: ownSource.protocol, contributions: [{
                            contributor: ownSource.contributor, protocol: ownSource.protocol,
                            descriptor: ownSource.descriptor, operations: [], surfaces: [],
                        }] }] }],
                },
            }),
            executeAction: async ({ action, input }) => {
                if (String(action) === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
                    return Promise.resolve({ v: 1, pins: [] } satisfies TriageListPinnedEntriesResultV1);
                }
                const request = TriageListEntriesInputV1Schema.parse(input);
                if (request.resume?.length && rejectPage) throw new Error('Task page transport unavailable');
                return listTriageEntries(request, {
                    sourceInstances: collections.sourceInstances,
                    readSourceSnapshot: async () => ({ contributions: [ownSource] }),
                    executeScan: async () => { throw new Error('No external Task source is configured'); },
                    readInternalTasks: async () => ({
                        status: 'ok', scope: { serverId: 'home', accountId: 'account' },
                        todos: ownTasks, undoneOrder: ownTasks.map(({ id }) => id), completedOrder: [],
                    }),
                    nowMs: Date.now,
                    taskOnly: request.tasks !== undefined,
                });
            },
        }, 'tasks,everyone/fr,unstarted');

        await expect(shell.getByText('50 loaded')).resolves.toBeDefined();
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more' }));
        });
        await expect(shell.getByText('More entries could not be loaded')).resolves.toBeDefined();
        await expect(shell.getByText('50 loaded')).resolves.toBeDefined();

        rejectPage = false;
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Try again' }));
        });
        await expect(shell.getByText('82 loaded')).resolves.toBeDefined();
        await expect(shell.getByText('complete')).resolves.toBeDefined();
    });

    it('reaches a pin past the bounded page, and lets the reader remove it', async () => {
        const harness = createPinsHarness(4);
        const shell = await mountShell(harness);

        // The oldest pin is the one the page bound leaves out, and it is durable
        // intent with no upstream owner to recover it from.
        await expect(shell.queryByText('Pinned change 0')).resolves.toBeUndefined();
        await expect(shell.getByText('More pinned entries exist'))
            .resolves.toEqual({ content: 'More pinned entries exist' });
        await expect(shell.getByText('2 loaded')).resolves.toBeDefined();

        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more pins' }));
        });

        await expect(shell.getByText('Pinned change 0'))
            .resolves.toEqual({ content: 'Pinned change 0' });
        await expect(shell.getByText('4 loaded')).resolves.toBeDefined();

        // Reachable is only half of it. Unpin is only ever offered on a row (its one
        // row menu), so a pin that could not be listed could not be removed either.
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'More actions for Pinned change 0' }));
        });
        await act(async () => {
            await shell.press(await shell.getByRole('menuitem', { name: 'Unpin' }));
        });

        await expect(shell.queryByText('Pinned change 0')).resolves.toBeUndefined();
        await expect(shell.getByText('3 loaded')).resolves.toBeDefined();
        // The write did not fold the section back to its first page: the rest of
        // the pins the reader had loaded are still on screen.
        await expect(shell.getByText('Pinned change 1'))
            .resolves.toEqual({ content: 'Pinned change 1' });
    });

    it('settles a non-advancing pins cursor without dropping the page it answered', async () => {
        const harness = createPinsHarness(6);
        const shell = await mountShell(harness);
        harness.state.repeatMarksCursor = true;

        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more pins' }));
        });

        await expect(shell.getByText('Pinned change 3')).resolves.toBeDefined();
        await expect(shell.getByText('More pins could not be loaded')).resolves.toBeDefined();

        harness.state.repeatMarksCursor = false;
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Try again' }));
        });
        await expect(shell.queryByText('More pins could not be loaded')).resolves.toBeUndefined();
    });

    it('settles a cyclic pins cursor instead of replaying it forever', async () => {
        const harness = createPinsHarness(8);
        const shell = await mountShell(harness);
        harness.state.cycleMarksCursor = true;

        // The first append reaches cursor 4. The second walk is 2 -> 4 -> 2:
        // each individual cursor advances, but the walk has returned to a
        // position it already consumed and can never reach the two older pins.
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more pins' }));
        });
        await act(async () => {
            await shell.press(await shell.getByRole('button', { name: 'Load more pins' }));
        });

        await expect(shell.getByText('Pinned change 2')).resolves.toBeDefined();
        await expect(shell.queryByText('Pinned change 0')).resolves.toBeUndefined();
        await expect(shell.getByText('More pins could not be loaded')).resolves.toBeDefined();
    });
});
