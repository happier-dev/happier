import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '../actions/actionExecutor.js';
import { createHomeHubArtifactPortV1 } from '../home/homeHubArtifactV1.js';
import { createWidgetActionInputResolverV1 } from './widgetActionInputResolverV1.js';
import { admitWidgetCatalogueOffersV1 } from './widgetPublicProfileAdmissionV1.js';
import { createWorkBoardArtifactBoundary } from '../boards/workBoardArtifactV1.testkit.js';
import { createWidgetDefinitionArtifactPortV1, type WidgetDefinitionArtifactTransportV1 } from './widgetDefinitionArtifactV1.js';
import { WidgetDefinitionV1Schema, type WidgetDefinitionV1 } from './widgetDefinitionV1.js';
import { PUBLIC_PROFILE_LAYOUT_PRESET_IDS_V1 } from './publicProfileWidgetPresetsV1.js';
import { compileWidgetAreaPublicProfileLayoutV1 } from './widgetPublicSnapshotPreparationV1.js';
import { WidgetPublicSnapshotPresentationV1Schema } from './widgetPublicSnapshotV1.js';
import { createWidgetAreaActionPortV1, createWidgetSurfaceArtifactPortV1, WidgetAreaLayoutV1Schema, type WidgetAreaLayoutV1 } from './widgetSurfaceArtifactV1.js';

const presentation = WidgetPublicSnapshotPresentationV1Schema.parse({ kind: 'declarative', document: { version: 1,
    root: { kind: 'metric', label: 'Active days', data: { kind: 'value', value: { kind: 'public_profile' } },
        value: { path: ['snapshot', 'facts', 'activeDays'], type: 'number' } } } });
const definition = (): WidgetDefinitionV1 => WidgetDefinitionV1Schema.parse({ v: 1, id: 'shared-days', name: 'Days',
    sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, inputs: { fields: [] },
    inputSchema: { type: 'object', additionalProperties: false }, publicPresentation: presentation,
    body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Private live body' } } },
    provenance: { source: { kind: 'authored' } } });
const area = (): WidgetAreaLayoutV1 => WidgetAreaLayoutV1Schema.parse({ v: 1,
    surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'corePage', pageId: 'public-profile', area: 'main', layoutId: PUBLIC_PROFILE_LAYOUT_PRESET_IDS_V1[0] } },
    items: [{ kind: 'group', id: 'group', title: 'Shared facts', width: 'full', frameStyle: 'plain', dividers: 'none',
        children: [{ kind: 'widget', instance: { v: 1, id: 'days', definition: { kind: 'artifact', artifactId: 'shared-days' }, bindings: {} } }] }] });

describe('public widget snapshot preparation', () => {
    it.each(['html', 'builtin'] as const)('adds an offered %s snapshot without inheriting egress and refuses an explicit override', async kind => {
        const scope = { serverId: 'home', accountId: 'owner' };
        const boundary = createWorkBoardArtifactBoundary();
        const transport = boundary.forAccount(scope.accountId);
        const definitions = createWidgetDefinitionArtifactPortV1({ ...boundary.transport, ...transport }, scope);
        const { publicPresentation, ...original } = definition();
        const snapshot = kind === 'html' ? publicPresentation : undefined;
        const saved = await definitions.create(WidgetDefinitionV1Schema.parse({ ...original,
            ...(snapshot ? { publicPresentation: snapshot } : {}),
            body: kind === 'html' ?
                { kind: 'html', requestedCapabilities: { networkOrigins: ['https://cdn.example.com'] },
                    source: { v: 1, entrypoint: 'index.html', files: { 'index.html': { mime: 'text/html', contentBase64: 'PGgxPkhlbGxvPC9oMT4=' } } } }
                : { kind: 'builtin', id: 'usage_rhythm' },
            ...(kind === 'builtin' ? { networkOverride: { network: 'none' } } : {}),
        }));
        const surface = area().surface;
        const ref = { kind: 'artifact' as const, artifactId: saved.id };
        const offers = admitWidgetCatalogueOffersV1([{ ...saved, authoredDefinition: saved }], surface, () => ref).offers(null);
        expect(offers).toHaveLength(1);
        const layout = createWidgetSurfaceArtifactPortV1(transport, { surface, isCurrent: () => true });
        const executor = createActionExecutor({ widgetAccountScope: () => scope, widgetDefinitionArtifacts: definitions,
            widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => layout) },
            widgetInputs: createWidgetActionInputResolverV1({
                readDescriptor: async () => ({ ...saved, authoredDefinition: saved }),
                readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), resolveOptions: async () => [],
                validateValue: async () => ({ status: 'valid' }),
            }),
        });
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: scope.serverId };
        const instance = { v: 1, id: 'days-added', definition: ref, bindings: {} };
        expect(await executor.execute('widgets.item.add', { surface, instance: { ...instance,
            networkOverride: kind === 'html' ? { networkOrigins: ['https://cdn.example.com'] } : { network: 'none' } } }, context))
            .toMatchObject({ ok: false, errorCode: 'widget_inputs_invalid',
                details: { fields: [{ reasonCode: 'widget_public_profile_input_forbidden' }] } });
        expect(await executor.execute('widgets.item.add', { surface, instance }, context))
            .toMatchObject({ ok: true, result: { instance } });
        const reopened = await layout.read();
        expect(reopened.items.find(item => item.kind === 'widget' && item.instance.id === instance.id))
            .toMatchObject({ instance });
        expect(reopened.items.find(item => item.kind === 'widget' && item.instance.id === instance.id))
            .not.toHaveProperty('instance.networkOverride');
        const compiled = await compileWidgetAreaPublicProfileLayoutV1(reopened, {
            resolveDefinition: () => definitions.get(saved.id), resolveInstalledView: () => null,
        });
        expect(compiled.items.find(item => item.id === instance.id)).toMatchObject({
            presentation: kind === 'html' ? presentation
                : { kind: 'usage', widgetId: 'usage_rhythm', inputs: { style: 'sky' } },
        });
    });


    it('captures authored egress when a Public Profile snapshot moves to executable Home', async () => {
        const { surface } = area();
        const boundary = createWorkBoardArtifactBoundary();
        const transport = boundary.forAccount(surface.accountId);
        const definitions = createWidgetDefinitionArtifactPortV1({ ...boundary.transport, ...transport }, surface);
        const saved = await definitions.create(WidgetDefinitionV1Schema.parse({ ...definition(),
            networkOverride: { network: 'none' },
            body: { kind: 'html', source: { v: 1, entrypoint: 'index.html',
                files: { 'index.html': { mime: 'text/html', contentBase64: 'PGgxPkhlbGxvPC9oMT4=' } } } },
        }));
        const from = createWidgetSurfaceArtifactPortV1(transport, { surface, isCurrent: () => true });
        const homeHubArtifacts = createHomeHubArtifactPortV1(transport, { accountId: surface.accountId });
        const instance = { v: 1 as const, id: 'moved-days', definition: { kind: 'artifact' as const, artifactId: saved.id }, bindings: {} };
        const executor = createActionExecutor({ widgetAccountScope: () => surface, widgetDefinitionArtifacts: definitions,
            homeHubArtifacts, widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => from) },
            widgetInputs: createWidgetActionInputResolverV1({
                readDescriptor: async () => ({ ...saved, authoredDefinition: saved }),
                readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), resolveOptions: async () => [],
                validateValue: async () => ({ status: 'valid' }),
            }),
        });
        const originalItems = (await from.read()).items;
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: surface.serverId };
        expect(await executor.execute('widgets.item.add', { surface, instance }, context)).toMatchObject({ ok: true });
        expect(await executor.execute('widgets.item.move', { ref: { surface, instanceId: instance.id },
            to: { surface: { serverId: surface.serverId, accountId: surface.accountId, owner: { kind: 'home' } }, index: 0 },
        }, context)).toMatchObject({ ok: true, result: { status: 'moved' } });
        await definitions.update(saved.id, { networkOverride: { network: 'open' } });
        expect((await homeHubArtifacts.read()).items).toContainEqual(expect.objectContaining({
            instance: { ...instance, networkOverride: { network: 'none' } },
        }));
        expect((await from.read()).items).toEqual(originalItems);
    });

    it('copies an authored Artifact declaration and leaves the reviewed edition independent of later edits and deletion', async () => {
        const boundary = createWorkBoardArtifactBoundary();
        const transport: WidgetDefinitionArtifactTransportV1 = { ...boundary.transport,
            read: async (id, options) => { const row = await boundary.transport.read(id, options); return row ? { ...row, ownerAccountId: 'owner' } : null; },
            list: async options => { const page = await boundary.transport.list(options); return { ...page,
                items: page.items.map(row => ({ ...row, ownerAccountId: 'owner' })) }; },
        };
        const port = createWidgetDefinitionArtifactPortV1(transport, { accountId: 'owner' });
        await port.create(definition());
        expect(await port.list()).toMatchObject([{ publicPresentation: presentation }]);
        const sources = { resolveDefinition: (ref: { artifactId: string }) => port.get(ref.artifactId), resolveInstalledView: () => null };
        const copied = await compileWidgetAreaPublicProfileLayoutV1(area(), sources);
        expect(copied).toEqual({ v: 1, items: [{ kind: 'group', id: 'group', title: 'Shared facts', width: 'full',
            frameStyle: 'plain', dividers: 'none', children: [{ kind: 'widget', id: 'days', title: 'Days', size: 'medium',
                frameStyle: 'plain', presentation }] }] });
        expect(JSON.stringify(copied)).not.toContain('Private live body');
        await port.update('shared-days', { publicPresentation: null });
        expect(await port.get('shared-days')).not.toHaveProperty('publicPresentation');
        await expect(compileWidgetAreaPublicProfileLayoutV1(area(), sources)).rejects.toMatchObject({
            code: 'widget_public_presentation_unavailable', instanceId: 'days' });
        await port.delete('shared-days');
        expect(copied.items[0]).toMatchObject({ children: [{ presentation }] });
    });

    it('leaves a built-in without a name of its own for the page to name, and copies the name a person gave', async () => {
        const named = (id: string, displayName?: string) => ({ kind: 'widget' as const, instance: { v: 1 as const, id,
            definition: { kind: 'builtin' as const, id: 'usage_daily' }, bindings: {}, ...(displayName ? { displayName } : {}) } });
        const compiled = await compileWidgetAreaPublicProfileLayoutV1({ ...area(), items: [named('default'), named('own', 'My days')] },
            { resolveDefinition: () => null, resolveInstalledView: () => null });
        expect(compiled.items.map(item => item.title)).toEqual([undefined, 'My days']);
    });

    it('copies builtin presentation choices and refuses private pins, group contexts and unsupported bodies', async () => {
        const layout = area();
        const group = layout.items[0];
        if (group.kind !== 'group') throw new Error('Expected group');
        const child = group.children[0];
        child.instance.definition = { kind: 'builtin', id: 'usage_rhythm' };
        child.instance.bindings = { style: { kind: 'value', value: 'sky' }, colourBy: { kind: 'value', value: 'intensity' } };
        const sources = { resolveDefinition: () => null, resolveInstalledView: () => null };
        expect(await compileWidgetAreaPublicProfileLayoutV1(layout, sources)).toMatchObject({ items: [{ children: [{
            presentation: { kind: 'usage', widgetId: 'usage_rhythm', inputs: { style: 'sky', colourBy: 'intensity' } } }] }] });
        for (const invalid of ['privateBinding', 'groupContext', 'unsupported'] as const) {
            const current = WidgetAreaLayoutV1Schema.parse(layout);
            const item = current.items[0];
            if (item.kind !== 'group') throw new Error('Expected group');
            if (invalid === 'privateBinding') item.children[0].instance.bindings.query = { kind: 'context', slot: 'query' };
            if (invalid === 'groupContext') item.context = { style: { kind: 'value', value: 'sky' } };
            if (invalid === 'unsupported') item.children[0].instance.definition = { kind: 'builtin', id: 'usage_score' };
            await expect(compileWidgetAreaPublicProfileLayoutV1(current, sources)).rejects.toMatchObject({
                code: 'widget_public_presentation_unavailable', instanceId: 'days' });
        }
    });

    it.each(['half', 'full'] as const)('checks a snapshot group with %s width before writing and can compile valid placement', async width => {
        const { createActionExecutor } = await import('../actions/actionExecutor.js');
        const { createWidgetActionInputResolverV1 } = await import('./widgetActionInputResolverV1.js');
        const { createWidgetAreaActionPortV1, createWidgetSurfaceArtifactPortV1 } = await import('./widgetSurfaceArtifactV1.js');
        const { surface } = area();
        const scope = { serverId: surface.serverId, accountId: surface.accountId };
        const boundary = createWorkBoardArtifactBoundary();
        const transport = boundary.forAccount(scope.accountId);
        const layout = createWidgetSurfaceArtifactPortV1(transport, { surface, isCurrent: () => true });
        const saved = WidgetDefinitionV1Schema.parse({ ...definition(), sizeDeclaration: { sizes: ['full'], defaultSize: 'full' } });
        const definitions = createWidgetDefinitionArtifactPortV1({ ...boundary.transport, ...transport }, scope);
        await definitions.create(saved);
        const executor = createActionExecutor({ widgetAccountScope: () => scope, widgetDefinitionArtifacts: definitions,
            widgetSurfaceActions: { corePage: createWidgetAreaActionPortV1(() => layout) },
            widgetInputs: createWidgetActionInputResolverV1({
                readDescriptor: async () => ({ ...saved, authoredDefinition: saved }),
                readContext: async () => ({}), readViewerValues: async () => ({ values: {} }), resolveOptions: async () => [],
                validateValue: async () => ({ status: 'valid' }),
            }),
        });
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: scope.serverId };
        const instance = { v: 1, id: 'full-width-days', definition: { kind: 'artifact', artifactId: saved.id }, bindings: {} };
        const input = { surface, group: { kind: 'group', id: 'public-facts', width, frameStyle: 'plain', dividers: 'none',
            children: [{ kind: 'widget', instance }] } };
        const rejection = { ok: false, errorCode: 'widget_group_width_no_fit', details: { blockingChildId: instance.id } };
        const before = await layout.readState();
        const prepared = await executor.prepare('widgets.group.add', input, context, { reviewOnly: true });
        expect.soft(prepared).toMatchObject(width === 'half' ? { kind: 'settled', result: rejection } : { kind: 'ready' });
        expect(await layout.readState()).toEqual(before);
        const written = await executor.execute('widgets.group.add', input, context);
        if (width === 'half') {
            expect.soft(written).toMatchObject(rejection);
            expect(await layout.readState()).toEqual(before);
            return;
        }
        expect(written).toMatchObject({ ok: true });
        const reopened = await layout.read();
        expect(reopened.items).toContainEqual(expect.objectContaining({ id: input.group.id, children: [{ kind: 'widget', instance, size: 'full' }] }));
        const compiled = await compileWidgetAreaPublicProfileLayoutV1(reopened, {
            resolveDefinition: ref => definitions.get(ref.artifactId), resolveInstalledView: () => null,
        });
        expect(compiled.items.find(item => item.id === input.group.id)).toMatchObject({
            children: [{ id: instance.id, size: 'full', presentation }],
        });
    });

    it('keeps the public declaration closed and rejects executable and precomputed private data', () => {
        const original = definition();
        for (const invalid of [{ ...presentation, renderer: 'live' },
            { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Private field',
                data: { kind: 'value', value: { kind: 'public_profile' } }, value: { path: ['snapshot', 'facts', 'privateTotal'], type: 'number' } } } },
            { kind: 'declarative', document: { version: 1, root: { kind: 'action', title: 'Run', actionId: 'usage.query' } } },
            { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Private amount',
                data: { kind: 'value', value: { amount: 123456789 } }, value: { path: ['amount'], type: 'number' } } } }]) {
            expect(WidgetDefinitionV1Schema.safeParse({ ...original, publicPresentation: invalid }).success).toBe(false);
        }
    });
});
