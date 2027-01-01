// @vitest-environment jsdom
import { act, cloneElement, isValidElement, Profiler, type ReactNode } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import { TriageListEntriesInputV1Schema } from '../actions/listEntriesProtocol.js';
import { TriageMountedUiInputV1Schema } from '../actions/mountedUiProtocol.js';
import { TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1 } from '../actions/tasksProtocol.js';
import { listTriagePinnedEntries } from '../actions/userMarks.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
} from '../actions/userMarksProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { readTriageListWindowReadOwner, refreshTriageListWindow } from './window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';
import { filterFacetOption } from './shell/toolbarMenus.test-support.js';
import { buildTriageRouteSubPathV1, parseTriageRouteSubPathV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } from './navigation/location.js';
import { renderSurface as renderShellSurface } from './surface.js';
import { invokeTriageMountedUiAction } from './mountedActions.js';

/**
 * The lens controls a reader can actually reach.
 *
 * A shareable location carries a query and all five facets, and the window
 * applies every one of them. So a reader can arrive — from a copied link, from
 * their own earlier session, or from system Back — at a list narrowed by a
 * constraint the surface never names. These cases fail if the query or an
 * active Type/Scope facet is applied with no control on screen to see it or
 * take it off again.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const SCOPE = 'example/repository';

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: SOURCE, sourceInstanceId: INSTANCE },
        binding: {
            purpose: 'triage-source',
            account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'account-1' },
        },
        localInstanceKey: SCOPE,
        configuration: { v: 1, token: 'routing-token' },
        locator: { v: 1, displayLabel: SCOPE },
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

function createHarness() {
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow()));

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
            kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }],
        },
        operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1];

    const executeScan: TriageAdmittedOperationExecutorV1 = async () => ({
        kind: 'complete',
        observations: [{
            kind: 'present',
            localRef: { kindId: 'pull-request', collisionScope: SCOPE, entryId: '17' },
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: 'Replace the duplicated normalizer' }),
            viewer: testkitViewer(),
            sourceUpdatedAtMs: 3_000,
        }],
        evidence: { kind: 'walkFinished' },
    } satisfies TriageScanResultV1);

    async function executeAction(request: Readonly<{ action: unknown; input: unknown }>) {
        if (String(request.action) === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
            return await listTriagePinnedEntries(
                TriageListPinnedEntriesInputV1Schema.parse(request.input),
                { collections, nowMs: () => 2_000 },
            );
        }
        return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
            sourceInstances: collections.sourceInstances,
            readSourceSnapshot: async () => ({ contributions: admitted }),
            executeScan,
            taskOnly: request.action === TRIAGE_TASKS_LIST_ACTION_LOCAL_ID_V1,
            nowMs: () => Date.now(),
        });
    }

    return { executeAction };
}

const mounted: PluginUiTestkit[] = [];

async function mountShell(
    subPath?: string,
    onCommit?: () => void,
    retainLocation?: string,
    reply?: (written: string) => Promise<string>,
): Promise<Readonly<{
    shell: PluginUiTestkit;
    locations: readonly string[];
    views: readonly (string | undefined)[];
    readListWindow: () => ReturnType<typeof readTriageListWindowReadOwner>;
    chooseTasks: () => ReturnType<typeof invokeTriageMountedUiAction>;
}>> {
    const harness = createHarness();
    const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
    const locations: string[] = [];
    const views: (string | undefined)[] = [];
    let tasks: ReturnType<typeof TriageMountedUiInputV1Schema.parse> | undefined;
    let fixture!: PluginUiTestkit;
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-177', mountNonce: 'fixture-mount-177' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: onCommit === undefined ? renderShellSurface : context => {
                const entry = renderShellSurface({ ...context, activity: { active: true } });
                if (!isValidElement<{ children: ReactNode }>(entry)) throw new Error('Missing surface entry');
                // Keep the host entry outermost so the adapter can install its real shared scope.
                return cloneElement(entry, {}, <Profiler id="triage" onRender={onCommit}>{entry.props.children}</Profiler>);
            },
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true }),
            ...(subPath === undefined ? {} : { subPath }),
            handlers: {
                publishCurrentUiContext: ({ enrichment }) => {
                    const command = enrichment?.commands?.find(entry => entry.title === 'Tasks')?.command;
                    if (command?.kind === 'executeAction') tasks = TriageMountedUiInputV1Schema.parse(command.input);
                },
                executeAction: async ({ action, input }) => await harness.executeAction({ action, input }),
                replacePageLocation: ({ subPath: written, view }) => {
                    locations.push(written);
                    views.push(view);
                    return reply?.(written) ?? (written === '' ? retainLocation ?? written : written);
                },
            },
        });
    });
    mounted.push(fixture);
    await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
    });
    return {
        shell: fixture,
        locations,
        views,
        readListWindow: () => readTriageListWindowReadOwner(fixture.context.hostApi, ephemeralSharedScope),
        chooseTasks: () => {
            if (tasks === undefined) throw new Error('Missing mounted Tasks command');
            return invokeTriageMountedUiAction(ephemeralSharedScope, tasks.mountId, tasks.operation, new AbortController().signal);
        },
    };
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('typing in the list search', () => {
    function field(): HTMLInputElement {
        const input = document.querySelector('[data-testid="triage-search"]');
        if (!(input instanceof HTMLInputElement)) throw new Error('Missing list search input');
        return input;
    }

    function edit(input: HTMLInputElement, value: string) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }

    it.each([
        { start: '', edits: ['b', 'bl', 'bla', 'blan', 'blank'] },
        { start: 'blank', edits: ['blan', 'bla', 'bl', 'b', ''] },
    ])('keeps every edit through earlier acknowledgments and location publications (starting at "$start")', async ({ start, edits }) => {
        const initial = start === '' ? '' : `q,${start}`;
        const replies = new Map<string, () => void>();
        const { shell, locations } = await mountShell(initial, undefined, undefined, written => {
            if (written === initial) return Promise.resolve(written);
            return new Promise(resolve => { replies.set(written, () => resolve(written)); });
        });
        const input = field();
        expect(input.value).toBe(start);
        const type = async (value: string) => {
            await act(async () => { edit(input, value); });
            expect(input.value).toBe(value);
        };

        await type(edits[0]!);
        for (const [index, previous] of edits.entries()) {
            const written = locations.at(-1)!;
            expect(parseTriageRouteSubPathV1(written).query).toBe(previous);
            if (index + 1 < edits.length) await type(edits[index + 1]!);
            const latest = edits[Math.min(index + 1, edits.length - 1)];
            const acknowledge = replies.get(written);
            if (acknowledge === undefined) throw new Error(`No host request for ${written}`);
            await act(async () => { acknowledge(); });
            expect(input.value).toBe(latest);
            await act(async () => { await shell.updatePageLocation(written); });
            expect(input.value).toBe(latest);
        }
        expect(parseTriageRouteSubPathV1(locations.at(-1)).query).toBe(edits.at(-1));

        await act(async () => { await shell.updatePageLocation(initial); });
        expect(input.value).toBe(start);
        await act(async () => { await shell.updatePageLocation(locations.at(-1)!); });
        expect(input.value).toBe(edits.at(-1));
        await act(async () => { await shell.updatePageLocation('q,normalizer'); });
        expect(input.value).toBe('normalizer');
    });

    it.each([
        { view: 'PRs & Issues', subPath: 'q,opening' },
        { view: 'Tasks', subPath: 'tasks,mine/q,opening' },
    ])('never restores the old query in $view when the host accepts an edit', async ({ subPath }) => {
        const committed: string[] = [];
        const { locations } = await mountShell(subPath, () => {
            const input = document.querySelector('[data-testid="triage-search"]');
            if (input instanceof HTMLInputElement) committed.push(input.value);
        });
        const input = field();
        // Let React schedule urgent input rendering and the list transition as it
        // does in the app. act() flushes both together and can hide a rollback.
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
        try {
            for (const letter of ' offer') {
                committed.length = 0;
                const next = input.value + letter;
                edit(input, next);
                await vi.waitFor(() => {
                    expect(parseTriageRouteSubPathV1(locations.at(-1)).query).toBe(next);
                    expect(committed.at(-1)).toBe(next);
                });
                expect([...new Set(committed)]).toEqual([next]);
                expect(input.value).toBe(next);
            }
        } finally {
            vi.unstubAllGlobals();
        }
        expect(parseTriageRouteSubPathV1(locations.at(-1)).query).toBe('opening offer');
    });
});

describe('the page view under a slow host location write', () => {
    // Live READY240: the host answers each replacement, then publishes the location later; presses land between
    // those two events in any order. Each schedule is [press, ...events] steps; the page must settle on the last press.
    it.each([
        ['ack, echo between every press', 'T a e P a e T a e P a e'],
        ['echo before ack', 'T e a P e a T e a P e a'],
        ['next press before the echo', 'T a P e a T e a P e a e'],
        ['older echo after the newer ack', 'T a P a T e a e P a e e'],
        ['echoes all late', 'T a P a T a P a e e e e'],
        ['acks and echoes all late', 'T P T P a e a e a e a e'],
        ['older echo arrives after a newer press is acked', 'T a e P a T a e P e a e'],
        ['A → B → A is followed by browser Back', 'T a e P T P a e a e b'],
    ])('settles the last view chosen when the host answers %s (QB-82)', async (_name, schedule) => {
        const harness = createHarness();
        const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
        const acks: Array<Readonly<{ subPath: string; settle: () => void }>> = [];
        const echoes: string[] = [];
        let hostAt = '';
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'fixture-instance-182b', mountNonce: 'fixture-mount-182b' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: renderShellSurface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true }),
                handlers: {
                    publishCurrentUiContext: () => undefined,
                    executeAction: async ({ action, input }) => await harness.executeAction({ action, input }),
                    replacePageLocation: ({ subPath }) => new Promise<string>((resolve) => {
                        echoes.push(subPath);
                        acks.push({ subPath, settle: () => resolve(subPath) });
                    }),
                },
            });
        });
        mounted.push(fixture);
        await act(async () => {
            await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
        });
        // The opening publication settles before the reader acts.
        for (let step = 0; step < 4 && (acks.length > 0 || echoes.length > 0); step += 1) {
            await act(async () => { acks.shift()?.settle(); for (let turn = 0; turn < 4; turn += 1) await Promise.resolve(); });
            const echo = echoes.shift();
            if (echo !== undefined) { hostAt = echo; await act(async () => { await fixture.updatePageLocation(echo); }); }
        }
        let last = '';
        for (const token of schedule.split(' ')) {
            if (token === 'T' || token === 'P') {
                last = token === 'T' ? 'Tasks' : 'PRs & Issues';
                await act(async () => { await fixture.press(await fixture.getByRole('radio', { name: last })); });
            } else if (token === 'b') {
                await expect(fixture.getByRole('radio', { name: last, state: { checked: true } })).resolves.toBeTruthy();
                expect(hostAt).toBe('');
                last = 'Tasks';
                hostAt = 'tasks,mine';
                await act(async () => { await fixture.updatePageLocation(hostAt); });
            } else if (token === 'a') {
                await act(async () => { acks.shift()?.settle(); for (let turn = 0; turn < 4; turn += 1) await Promise.resolve(); });
            } else {
                const echo = echoes.shift();
                if (echo !== undefined) { hostAt = echo; await act(async () => { await fixture.updatePageLocation(echo); }); }
            }
        }
        // Drain whatever the page still writes, answering each write then publishing it.
        for (let step = 0; step < 12 && (acks.length > 0 || echoes.length > 0); step += 1) {
            await act(async () => { acks.shift()?.settle(); for (let turn = 0; turn < 4; turn += 1) await Promise.resolve(); });
            const echo = echoes.shift();
            if (echo !== undefined) { hostAt = echo; await act(async () => { await fixture.updatePageLocation(echo); }); }
        }
        await expect(fixture.getByRole('radio', { name: last, state: { checked: true } })).resolves.toBeTruthy();
        expect(hostAt.startsWith('tasks,')).toBe(last === 'Tasks');
    });

    it('settles the last view chosen while an earlier view write is still in flight (QB-82)', async () => {
        // Live c3e5a241bcda: Tasks, PRs & Issues, Tasks, PRs & Issues 60 ms apart left the page on Tasks in 2 of 5
        // runs. A choice equal to the last settled location wrote nothing while the opposite write was still queued,
        // so the queued older choice landed after it.
        const harness = createHarness();
        const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
        const writes: Array<Readonly<{ subPath: string; settle: () => void }>> = [];
        const landed: string[] = [];
        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'fixture-instance-182', mountNonce: 'fixture-mount-182' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: renderShellSurface,
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true }),
                handlers: {
                    publishCurrentUiContext: () => undefined,
                    executeAction: async ({ action, input }) => await harness.executeAction({ action, input }),
                    replacePageLocation: ({ subPath }) => new Promise<string>((resolve) => {
                        writes.push({ subPath, settle: () => { landed.push(subPath); resolve(subPath); } });
                    }),
                },
            });
        });
        mounted.push(fixture);
        await act(async () => {
            await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
        });
        const choose = async (name: string) => {
            await act(async () => { await fixture.press(await fixture.getByRole('radio', { name })); });
        };
        for (const name of ['Tasks', 'PRs & Issues', 'Tasks', 'PRs & Issues']) await choose(name);
        for (let step = 0; step < 8 && writes.length > 0; step += 1) {
            await act(async () => { writes.shift()!.settle(); await Promise.resolve(); });
        }
        expect(landed.at(-1)).not.toMatch(/^tasks,/);
        await expect(fixture.getByRole('radio', { name: 'PRs & Issues', state: { checked: true } })).resolves.toBeTruthy();
    });
});

describe('the PRs & Issues lens controls', () => {
    it('does no extra render or host write for ten requests for the selected view', async () => {
        let commits = 0;
        const { shell, chooseTasks, locations, readListWindow } = await mountShell('', () => { commits += 1; });
        const issuesWindow = readListWindow();
        const initialCommits = commits;
        await act(async () => { await expect(chooseTasks()).resolves.toEqual({ status: 'applied' }); });
        await expect(shell.getByRole('radio', { name: 'Tasks', state: { checked: true } })).resolves.toBeDefined();
        expect(commits).toBeGreaterThan(initialCommits);

        // Route acknowledgement can precede the Tasks roster read. This fixture has no task sources.
        const tasksWindow = readListWindow();
        expect(tasksWindow).not.toBe(issuesWindow);
        await vi.waitFor(() => {
            expect(tasksWindow?.getSnapshot()).toMatchObject({ pending: 'idle', configuredSourcesReady: true });
        });
        const before = commits;
        const writes = locations.length;
        expect(writes).toBe(2);
        for (let press = 0; press < 10; press += 1) {
            await act(async () => { await expect(chooseTasks()).resolves.toEqual({ status: 'applied' }); });
        }
        expect(commits - before).toBe(0);
        expect(locations).toHaveLength(writes);
    });

    it('clears and restores Type without dropping Source, Scope, State or Attention', async () => {
        const filters = {
            sources: [{ source: SOURCE }],
            types: [{ source: SOURCE, kindId: 'pull-request' }],
            scopes: [{ source: SOURCE, collisionScope: SCOPE }],
            states: ['open'],
            attention: ['none'],
        } as const;
        const { shell, locations } = await mountShell(buildTriageRouteSubPathV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, filters }));
        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();

        const active = await filterFacetOption(shell, 'Type', { name: 'pull-request', state: { checked: true } });
        await act(async () => { await shell.press(active); });
        expect(parseTriageRouteSubPathV1(locations.at(-1)).filters).toEqual({ ...filters, types: [] });
        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();

        const inactive = await filterFacetOption(shell, 'Type', { name: 'pull-request', state: { checked: false } });
        await act(async () => { await shell.press(inactive); });
        expect(parseTriageRouteSubPathV1(locations.at(-1)).filters).toEqual(filters);
    });

    it('publishes the cold Tasks route and view once without rewriting on re-render', async () => {
        const subPath = 'tasks,mine/q,normalizer';
        const { shell, locations, views } = await mountShell(subPath);

        expect(locations).toEqual([subPath]);
        expect(views).toEqual(['tasks']);
        await act(async () => {
            await shell.updateSurface(createSurfaceContextFixture({ textScale: 1.25 }));
        });
        await act(async () => {
            await shell.updateSurface(createSurfaceContextFixture({ textScale: 1 }));
        });
        expect(locations).toEqual([subPath]);
        expect(views).toEqual(['tasks']);
    });

    it('shows the route-carried query in a search control the reader can see', async () => {
        const { shell } = await mountShell('q,normalizer');

        // The window applies this query, so without the control a reader lands
        // on a narrowed list whose only cause is invisible.
        const search = await shell.getByRole('textbox');
        expect(search.value).toBe('normalizer');
        // The control names itself; the exact sentence is the catalog's.
        expect(search.label).toBeTruthy();
    });

    it('offers the search control on an unnarrowed page too', async () => {
        const { shell, locations, readListWindow } = await mountShell();

        const search = await shell.getByRole('textbox');
        expect(search.value).toBe('');
        await expect(shell.getByText('Replace the duplicated normalizer')).resolves.toBeDefined();

        await act(async () => {
            const input = document.querySelector('input[aria-label="Search PRs & Issues"]');
            if (!(input instanceof HTMLInputElement)) throw new Error('Missing PRs & Issues search input');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'no matching issue');
            input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        });
        expect(parseTriageRouteSubPathV1(locations.at(-1)).query).toBe('no matching issue');
        expect(readListWindow()?.getSnapshot().window?.rows).toHaveLength(0);
    });

    it('shows an active Type facet and lets one press take it off', async () => {
        const { shell, locations } = await mountShell(
            `ft,${SOURCE.pluginId},${SOURCE.localId},pull-request`,
        );

        const active = await filterFacetOption(shell, 'Type', {
            name: 'pull-request',
            state: { checked: true },
        });
        const before = locations.length;

        await act(async () => { await shell.press(active); });

        // Deselecting writes the location the reader is now looking at, and it
        // no longer carries the Type constraint.
        const written = locations.slice(before);
        expect(written.length).toBeGreaterThan(0);
        expect(written[written.length - 1]).not.toContain('ft,');
    });

    it('shows an active Scope facet the route carried', async () => {
        const { shell, locations } = await mountShell(
            `fp,${SOURCE.pluginId},${SOURCE.localId},${encodeURIComponent(SCOPE)}`,
        );

        const active = await filterFacetOption(shell, 'Scope', { name: SCOPE, state: { checked: true } });
        await act(async () => { await shell.press(active); });
        expect(parseTriageRouteSubPathV1(locations.at(-1)).filters.scopes).toEqual([]);
    });
});
