// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createResource } from './resource.js';
import { useResource } from './resourceHooks.js';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import type { WorkbenchChange, WorkbenchClient, WorkbenchLocation } from './models.js';
import { workbenchTargetKey, createWorkbenchInstance } from './workbench.js';
import { useDatabaseAccess, useDatabaseRelations, useDatabaseSchemaRelations, useDatabaseTableStats, useWorkbenchDraft, WorkbenchProvider } from './hooks.js';

// These hooks run without a mounted plugin surface. The composed surface suite exercises real host activity.
vi.mock(import('@happier-dev/plugin-ui/hostApi'), async importOriginal => ({
    ...await importOriginal(),
    usePluginSurfaceActivity: () => ({ active: true }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const descriptor = createDatabaseDescriptorV1Fixture();
const targetKey = workbenchTargetKey(descriptor.target);
const relation = { schema: 'public', name: 'items' };
const location: WorkbenchLocation = { targetKey, relation, mode: 'data', sort: [], columns: [], page: { rows: 40, offset: 0 }, fkTrail: [] };
function workbench(operation?: WorkbenchClient['operation'], access?: WorkbenchClient['access']) {
    const unexpected = async (): Promise<never> => { throw new Error('Draft intents do not execute database operations'); };
    const client: WorkbenchClient = { targets: unexpected, operation: operation ?? unexpected, access: access ?? unexpected,
        subscribeOwnWrites: () => () => {}, navigate: async () => {}, openRoot: async () => {}, setUnsavedChanges: async () => {},
        presentDeviceStorageError(error) { throw error; }, saveExport: async () => { throw new Error('Nothing is saved as a file here'); } };
    return createWorkbenchInstance({ client, scope: { kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
        workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' } }, location, selectedTarget: descriptor,
        cataloguePageRows: 40, statementRanges: () => [], consoleStorage: () => ({ read: async () => null, write: async () => {} }) });
}

it('defers invalidated reads while a retained consumer is hidden', async () => {
    let reads = 0;
    const resource = createResource(async () => ++reads);
    function Probe({ active }: { active: boolean }) {
        const snapshot = useResource(resource, { demand: active });
        return createElement('div', {}, snapshot.data);
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (active: boolean) => act(async () => root.render(createElement(Probe, { active })));
    try {
        await render(true);
        expect(container.textContent).toBe('1');
        await render(false);
        await act(async () => resource.invalidate());
        expect(reads).toBe(1);
        expect(container.textContent).toBe('1');
        await render(true);
        expect(reads).toBe(2);
        expect(container.textContent).toBe('2');
    } finally { await act(async () => root.unmount()); }
});

it('publishes the current access answer to observers without admitting another access read', async () => {
    let reads = 0;
    const instance = workbench(undefined, async () => {
        reads++;
        return { access: { canRead: true, canWrite: reads > 1 }, setBy: 'machine', agentAccess: 'read' };
    });
    function Probe({ demand }: { demand: boolean }) {
        const access = useDatabaseAccess(targetKey, demand);
        return createElement('div', {}, String(access.canWrite));
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (demand: boolean) => act(async () => root.render(createElement(WorkbenchProvider,
        { instance }, createElement(Probe, { demand }))));
    try {
        await render(true);
        expect(container.textContent).toBe('false');
        await render(false);
        await act(async () => instance.access(targetKey).invalidate());
        expect(reads).toBe(1);
        await act(async () => { await instance.access(targetKey).demand(); });
        expect(reads).toBe(2);
        expect(container.textContent).toBe('true');
    } finally { await act(async () => root.unmount()); instance.close(); }
});

it('uses descriptor.access at rest without demanding host viewer access until Access opens (NEON-DBW-UI-HUNT-1208 UI-6)', async () => {
    const { PluginUiHostPresentationScope } = await import('@happier-dev/plugin-ui/advanced');
    const { projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
    const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
    const { createWorkbenchInstance, workbenchTargetKey } = await import('./workbench.js');
    const envTarget = {
        kind: 'deployment_service' as const,
        environment: { serverId: 'srv-1', projectSourceId: 'src-1', environmentId: 'env-1' },
        deploymentId: 'dep-1', targetLinkId: 'link-1', serviceId: 'postgres', database: 'main',
    };
    const envDescriptor = {
        ...descriptor,
        target: envTarget,
        access: { canRead: true, canWrite: false, reason: 'database_not_an_editor' as const },
    };
    const envTargetKey = workbenchTargetKey(envTarget);
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected database action'); };
    const client: WorkbenchClient = {
        targets: unexpected,
        operation: unexpected,
        access: async () => ({ access: { canRead: true, canWrite: true }, setBy: 'environment', serverId: 'srv-1', environmentId: 'env-1', expectedRevision: 1 }),
        subscribeOwnWrites: () => () => {},
        navigate: async () => {},
        openRoot: async () => {},
        setUnsavedChanges: async () => {},
        presentDeviceStorageError(error) { throw error; },
        saveExport: async () => { throw new Error('Nothing is saved as a file here'); },
    };
    const instance = createWorkbenchInstance({
        client,
        scope: { kind: 'environment', environment: { serverId: 'srv-1', projectSourceId: 'src-1', environmentId: 'env-1' } },
        location: { ...location, targetKey: envTargetKey },
        selectedTarget: envDescriptor,
        cataloguePageRows: 40,
        statementRanges: () => [],
        consoleStorage: () => ({ read: async () => null, write: async () => {} }),
    });
    const demandedCalls: Array<boolean | undefined> = [];
    let observed: ReturnType<typeof useDatabaseAccess> | undefined;
    function Probe({ open }: { open: boolean }) {
        observed = useDatabaseAccess(envTargetKey, open);
        return null;
    }
    const presentationHost = {
        renderCodeBlock: () => null,
        renderIcon: () => null,
        renderMarkdown: () => null,
        renderPopover: () => null,
        databaseWorkbench: {
            activityResource: () => { throw new Error('Unexpected Activity demand'); },
            lastLook: () => { throw new Error('Unexpected Last Look demand'); },
            useEnvironmentViewerAccess(_target: unknown, demanded?: boolean) {
                demandedCalls.push(demanded);
                return demanded ? { canRead: true, canWrite: true } : undefined;
            },
        },
    };
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (open: boolean) => act(async () => root.render(createElement(
        PluginUiHostPresentationScope,
        { environment: projectHappierUiEnvironment(createSurfaceContextFixture()), presentationHost },
        createElement(WorkbenchProvider, { instance, targetKey: envTargetKey }, createElement(Probe, { open })),
    )));
    try {
        await render(false);
        expect(demandedCalls.every(d => d === false)).toBe(true);
        expect(observed?.summary).toEqual({ canRead: true, canWrite: false, reason: 'database_not_an_editor' });
        expect(observed?.canWrite).toBe(false);

        await render(true);
        expect(demandedCalls.at(-1)).toBe(true);
        expect(observed?.summary).toEqual({ canRead: true, canWrite: true });
        expect(observed?.canWrite).toBe(true);
    } finally { await act(async () => root.unmount()); instance.close(); }
});

it('reviews, counts, discards and applies only the selected relation transaction while retaining other drafts', async () => {
    const instance = workbench();
    const change: WorkbenchChange = { targetKey, relation, rowKey: 'row', label: 'Selected row', change: { kind: 'delete',
        key: [{ column: 'id', value: { type: 'integer', value: '1' } }] } };
    const otherDrafts = [
        { ...change, targetKey: 'another-target', label: 'Other target' },
        { ...change, relation: { schema: 'public', name: 'other' }, label: 'Other relation' },
        { ...change, relation: { ...relation, database: 'other' }, label: 'Other database' },
    ];
    for (const value of [change, ...otherDrafts]) instance.drafts.stage(instance.draftKey(value), value);
    let draft: ReturnType<typeof useWorkbenchDraft> | undefined;
    function Probe() { draft = useWorkbenchDraft(instance); return null; }
    const root = createRoot(document.createElement('div'));
    try {
        await act(async () => root.render(createElement(Probe)));
        expect(draft!.counts).toEqual({ edits: 0, inserts: 0, removals: 1 });
        const review = draft!.review();
        expect(review).toMatchObject({ groups: [{ relation, rows: [{ label: 'Selected row', rowKey: 'row' }] }],
            input: { operation: 'edits.apply', target: descriptor.target, relation, changes: [change.change] } });
        const prepared = await draft!.apply(relation).controller.prepare({ signal: new AbortController().signal });
        expect(prepared?.input).toEqual(review.input);
        await act(async () => draft!.discard());
        expect(instance.drafts.changes()).toEqual(otherDrafts);
        expect(draft!.counts).toEqual({ edits: 0, inserts: 0, removals: 0 });
        expect(draft!.review()).toEqual({ groups: [], input: null });
        await act(async () => instance.navigate({ relation: otherDrafts[1]!.relation }));
        expect(draft!.counts).toEqual({ edits: 0, inserts: 0, removals: 1 });
        expect(draft!.review().groups).toEqual([{ relation: otherDrafts[1]!.relation, rows: [expect.objectContaining({ label: 'Other relation' })] }]);
    } finally { await act(async () => root.unmount()); instance.close(); }
});

it('exposes only the demanded schema page continuation and reuses held pages when revisited', async () => {
    const afterPage = { schema: 'public', name: 'first_table' };
    const calls: (typeof afterPage | undefined)[] = [];
    const instance = workbench(async input => {
        if (input.operation !== 'relations.list') throw new Error('Only the opened schema is read');
        calls.push(input.page.after);
        return { ok: true, operation: 'relations.list',
            relations: [{ relation: { schema: 'public', name: input.page.after ? 'later_table' : 'first_table' }, kind: 'table', estimatedRows: '9007199254740993', size: { bytes: '1024', tableBytes: '768', indexBytes: '256', measurement: 'database_bytes' } }],
            completeness: input.page.after ? { complete: true } : { complete: false, reason: 'page',
                continuation: { kind: 'catalog', operation: 'relations.list', target: descriptor.target, schema: 'public', after: afterPage } } };
    });
    let page: ReturnType<typeof useDatabaseSchemaRelations> | undefined;
    function Probe(props: { after?: typeof afterPage }) { page = useDatabaseSchemaRelations(targetKey, 'public', props); return null; }
    const root = createRoot(document.createElement('div'));
    const render = async (after?: typeof afterPage) => act(async () => root.render(createElement(WorkbenchProvider, { instance }, createElement(Probe, { after }))));
    try {
        await render();
        expect(page!.relations.map(value => value.name)).toEqual(['first_table']);
        expect(page!.relations[0]).toMatchObject({ approxRows: '9007199254740993', size: { bytes: '1024', tableBytes: '768', indexBytes: '256' } });
        expect(page!.nextPageAfter).toEqual(afterPage);
        expect(calls).toEqual([undefined]);
        await act(async () => page!.nextPage!());
        expect(page!.relations.map(value => value.name)).toEqual(['later_table']);
        expect(page!.nextPageAfter).toBeUndefined();
        await act(async () => page!.previousPage!());
        expect(page!.relations.map(value => value.name)).toEqual(['first_table']);
        expect(calls).toEqual([undefined, afterPage]);
    } finally { await act(async () => root.unmount()); instance.close(); }
});

it('retains the Tables stats projection through unrelated parent renders', async () => {
    let reads = 0;
    const instance = workbench(async input => {
        if (input.operation !== 'stats.read' || input.request.group !== 'tables') throw new Error('Only Tables stats are read');
        reads++;
        return { ok: true, operation: 'stats.read', observation: {
            v: 1, observedAtMs: 1, engineId: 'postgresql', scope: { database: 'billing_dev' },
            intervalBasis: { bindingKey: 'binding', databaseIdentity: 'billing_dev', selectionKey: 'tables' },
            group: 'tables', status: 'unavailable', reason: 'visibility_restricted',
        } };
    });
    const projections = new Set<ReturnType<typeof useDatabaseTableStats>>();
    function Probe({ revision }: { revision: number }) {
        const stats = useDatabaseTableStats(targetKey, 'public', 40);
        if (stats.status === 'ready') projections.add(stats);
        return createElement('div', {}, revision);
    }
    const root = createRoot(document.createElement('div'));
    const render = (revision: number) => act(async () => root.render(createElement(WorkbenchProvider,
        { instance }, createElement(Probe, { revision }))));
    try {
        await render(0);
        await render(1);
        expect(reads).toBe(1);
        expect(projections.size).toBe(1);
    } finally { await act(async () => root.unmount()); instance.close(); }
});

it('pages schemas only on intent and reuses a previous catalogue page', async () => {
    const calls: (string | undefined)[] = [];
    const instance = workbench(async input => {
        if (input.operation !== 'schemas.list') throw new Error('Only schemas are read');
        calls.push(input.page.after);
        return { ok: true, operation: 'schemas.list', schemas: [{ name: input.page.after ? 'later_schema' : 'public' }],
            completeness: input.page.after ? { complete: true } : { complete: false, reason: 'page',
                continuation: { kind: 'catalog', operation: 'schemas.list', target: descriptor.target, after: 'next-schema' } } };
    });
    let page: ReturnType<typeof useDatabaseRelations> | undefined;
    function Probe() { page = useDatabaseRelations(targetKey); return null; }
    const root = createRoot(document.createElement('div'));
    try {
        await act(async () => root.render(createElement(WorkbenchProvider, { instance }, createElement(Probe))));
        expect(page!.schemas.map(value => value.name)).toEqual(['public']);
        expect(calls).toEqual([undefined]);
        await act(async () => page!.nextPage!());
        expect(page!.schemas.map(value => value.name)).toEqual(['later_schema']);
        expect(page!.nextPage).toBeUndefined();
        await act(async () => page!.previousPage!());
        expect(page!.schemas.map(value => value.name)).toEqual(['public']);
        expect(calls).toEqual([undefined, 'next-schema']);
    } finally { await act(async () => root.unmount()); instance.close(); }
});

it('exposes view definitions from the same demanded Structure and does not acquire a second read', async () => {
    let reads = 0;
    const instance = workbench(async input => {
        if (input.operation !== 'relation.structure') throw new Error('Only Structure is demanded');
        reads++;
        return { ok: true, operation: 'relation.structure', structure: { relation, kind: 'view', columns: [], primaryKey: [], foreignKeys: [], indexes: [], capabilities: [], viewDefinition: 'SELECT 1 AS id' } };
    });
    let structure: ReturnType<typeof import('./hooks.js').useStructure> | undefined;
    const { useStructure } = await import('./hooks.js');
    let renders = 0;
    function Probe() { renders++; structure = useStructure(relation); return null; }
    const root = createRoot(document.createElement('div'));
    try {
        await act(async () => root.render(createElement(WorkbenchProvider, { instance }, createElement(Probe))));
        expect(structure!.viewDefinition).toBe('SELECT 1 AS id');
        expect(reads).toBe(1);
        const settledRenders = renders;
        await act(async () => instance.navigate({ sort: [{ column: 'id', direction: 'asc' }] }));
        expect({ renders: renders - settledRenders, reads }).toEqual({ renders: 0, reads: 1 });
    } finally { await act(async () => root.unmount()); instance.close(); }
});
