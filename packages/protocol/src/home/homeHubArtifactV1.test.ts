import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';
import { createWorkBoardArtifactBoundary } from '../boards/workBoardArtifactV1.testkit.js';
import { createHomeHubArtifactPortV1, buildHomeHubArtifactIdV1, HOME_HUB_ARTIFACT_KIND_V1, type HomeHubArtifactTransportV1 } from './homeHubArtifactV1.js';
import { getHomeHubDefaultLayoutV1, homeHubDefaultWidgetInstanceId, type HomeHubWidgetInput } from './homeHubLayoutV1.js';
import { flattenWidgetLayoutWidgetsV1, type WidgetLayoutItemV1 } from '../widgets/widgetLayoutItemV1.js';
import { createHomeWidgetActionPortV1 } from '../widgets/homeWidgetActionPortV1.js';
import { readBuiltinWidgetDescriptorV1 } from '../widgets/builtinWidgetDescriptorV1.js';
import { resolveConfiguredWidgetInputs } from '../widgets/widgetInputAdmissionV1.js';
import { UsageQuerySchema } from '../inputs/usageQuery.js';

const instances = (layout: Readonly<{ items: readonly WidgetLayoutItemV1[] }>) => flattenWidgetLayoutWidgetsV1(layout.items).map(item => item.instance);
// Copy/edit tests below track the configured installed definition, independently of the Home preset.
const configuredCopies = (layout: Readonly<{ items: readonly WidgetLayoutItemV1[] }>) => instances(layout).filter(instance => instance.definition.kind === 'installed');

const shown: HomeHubWidgetInput = { key: 'acme.checks/summary', surface: { pluginId: 'acme.checks', localId: 'summary' }, homeDefault: 'shown' };
const copy = (id: string, session: string) => ({ v: 1 as const, id, definition: { kind: 'installed' as const, surface: shown.surface }, bindings: { session: { kind: 'value' as const, value: session } } });
const accountId = 'account-one';
function boundary() {
    const b = createWorkBoardArtifactBoundary();
    const transport: HomeHubArtifactTransportV1 = { ...b.transport, create: async input => {
        await b.transport.create(input);
        return { ...b.rows.get(input.artifactId)!, ownerAccountId: accountId };
    }, read: async (id, options) => {
        const row = await b.transport.read(id, options);
        return row ? { ...row, ownerAccountId: accountId } : null;
    } };
    return { ...b, transport };
}

describe('Home Account Artifact semantic edits', () => {
    it('renders a bound Capacity default only for a missing Home and retains it on the first edit', async () => {
        const b = boundary();
        const owner = createHomeHubArtifactPortV1(b.transport, { accountId });
        const initial = await owner.read();
        const capacity = instances(initial).find(instance => instance.definition.kind === 'builtin' && instance.definition.id === 'usage_capacity');
        expect(capacity).toBeDefined();
        if (!capacity) throw new Error('Missing canonical Capacity default');
        const resolved = resolveConfiguredWidgetInputs({ instance: capacity, descriptor: readBuiltinWidgetDescriptorV1(capacity.definition)!,
            providedContext: {}, viewerValues: {} });
        expect(resolved).toMatchObject({ status: 'ready', input: { projects: [], session: null } });
        if (resolved.status !== 'ready') throw new Error('Capacity default inputs are not ready');
        // Capacity consumes query scope; presentation defaults belong to the Usage read schema.
        expect(UsageQuerySchema.parse(resolved.input)).toMatchObject({ projects: [], session: null, metric: 'tokens' });
        expect(Object.values(capacity.bindings).every(binding => binding.kind === 'value')).toBe(true);
        expect((await owner.describe(initial)).sections.some(section => section.kind === 'builtin' && section.id === 'usage')).toBe(false);
        expect(b.rows.size).toBe(0);
        await owner.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true });
        expect(instances(await owner.read())).toContainEqual(capacity);
        expect(b.rows.size).toBe(1);

        const empty = { v: 1, order: [], hidden: [], items: [] };
        const artifactId = buildHomeHubArtifactIdV1(accountId);
        const row = { artifactId, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 }, body: JSON.stringify(empty), revision: { headerVersion: 1, bodyVersion: 1 } };
        b.rows.set(artifactId, row);
        expect(await owner.read()).toEqual(empty);
        expect(instances(await owner.read())).toEqual([]);
        expect(b.rows.get(artifactId)).toBe(row);
    });
    it.each([false, true])('moves to an exact mixed Home position with an explicit outside-group destination (grouped=%s)', async grouped => {
        const b = boundary();
        const owner = createHomeHubArtifactPortV1(b.transport, { accountId });
        const one = copy('one', 'A'); const two = copy('two', 'B');
        await owner.apply({ kind: 'widget_add', instance: one, size: 'small' });
        await owner.apply({ kind: 'widget_add', instance: two, size: 'small', frameStyle: 'card' });
        if (grouped) await owner.apply({ kind: 'group_create', groupId: 'group', instanceIds: ['one', 'two'] });
        const port = createHomeWidgetActionPortV1(owner);
        const surface = { serverId: 'home', accountId, owner: { kind: 'home' } } as const;
        expect(await port.apply(surface, { kind: 'move', instanceId: two.id, nativeIndex: 0, groupId: null }, { surface: 'cli' })).toMatchObject({ ok: true });
        const layout = await owner.read();
        expect(layout.order[0]).toBe(two.id);
        expect(layout.items.find(item => item.kind === 'widget' && item.instance.id === two.id)).toMatchObject({ instance: two, size: 'small', frameStyle: 'card' });
        expect(configuredCopies(layout)).toEqual(expect.arrayContaining([one, two]));
        if (grouped) expect(layout.items.find(item => item.kind === 'group')).toMatchObject({ children: [{ instance: one }] });
    });
    it('leaves a widget where it is when it is moved to the place it already has among the widgets', async () => {
        const b = boundary();
        const surface = { serverId: 'home', accountId, owner: { kind: 'home' } } as const;
        // The preset has a section that is no widget between its widgets.
        const owner = createHomeHubArtifactPortV1(b.transport, { accountId });
        const port = createHomeWidgetActionPortV1(owner);
        const widgets = (await port.read(surface, { surface: 'cli' })).instances.map(({ instance }) => instance.id);
        const order = async () => (await owner.describe(await owner.read())).sections.map(section => section.id);
        const before = await order();
        for (const [toIndex, instanceId] of widgets.entries()) {
            expect(await port.apply(surface, { kind: 'move', instanceId, toIndex }, { surface: 'cli' })).toMatchObject({ ok: true });
            expect(await order()).toEqual(before);
        }
        const last = widgets.at(-1)!;
        expect(await port.apply(surface, { kind: 'move', instanceId: last, toIndex: 0 }, { surface: 'cli' })).toMatchObject({ ok: true });
        expect((await port.read(surface, { surface: 'cli' })).instances.map(({ instance }) => instance.id)).toEqual([last, ...widgets.slice(0, -1)]);
    });
    it.each(['item', 'transfer'] as const)('adds a child through the %s Action adapter while preserving its saved frame and size', async destinationKind => {
        const b = boundary();
        const owner = createHomeHubArtifactPortV1(b.transport, { accountId, builtins: [] });
        const one = copy('one', 'A'); const two = copy('two', 'B');
        await owner.apply({ kind: 'group_add', group: { kind: 'group', id: 'group', width: 'full', frameStyle: 'card', dividers: 'hairline',
            children: [{ kind: 'widget', instance: one, size: 'small' }] } });
        const port = createHomeWidgetActionPortV1(owner);
        const surface = { serverId: 'home', accountId, owner: { kind: 'home' } } as const;
        const context = { surface: 'cli' } as const;
        const destination = destinationKind === 'item' ? { groupId: 'group', toIndex: 0 } : { position: { groupId: 'group', index: 0 } };
        expect(await port.apply(surface, { kind: 'add', instance: two, ...destination,
            presentation: { size: 'tall', frameStyle: 'card' } }, context)).toMatchObject({ ok: true });
        expect((await owner.read()).items.filter(item => item.kind === 'group')).toMatchObject([{ kind: 'group', children: [
            { instance: two, size: 'tall', frameStyle: 'card' }, { instance: one, size: 'small' },
        ] }]);
        const read = await port.read(surface, context);
        expect(read.items?.filter(item => item.kind === 'group')).toMatchObject([{ kind: 'group', children: [{ instance: two, frameStyle: 'card' }, { instance: one }] }]);
        expect(read.instances.filter(item => item.instance.definition.kind === 'installed'))
            .toMatchObject([{ instance: two, size: 'tall', frameStyle: 'plain' }, { instance: one, size: 'small', frameStyle: 'plain' }]);
    });
    it('replays a group creation against concurrent child inputs and retains setup through reload', async () => {
        const b = boundary();
        const other = createHomeHubArtifactPortV1(b.transport, { accountId });
        await other.apply({ kind: 'widget_add', instance: copy('one', 'A'), frameStyle: 'card', size: 'small' });
        await other.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true });
        let competing = true;
        const port = createHomeHubArtifactPortV1({ ...b.transport, update: async input => {
            if (competing) { competing = false; await other.apply({ kind: 'widget_inputs', instanceId: 'one', bindings: copy('one', 'B').bindings }); }
            return b.transport.update(input);
        } }, { accountId });
        await port.apply({ kind: 'group_create', groupId: 'group', instanceIds: ['one'] });
        const reloaded = await other.read();
        expect(reloaded.items.filter(item => item.kind === 'group')).toMatchObject([{ kind: 'group', id: 'group', children: [{ instance: copy('one', 'B'), frameStyle: 'card' }] }]);
        expect(reloaded.hidden).toContain('setup:addPhone');
        const capture = await port.captureWidgetPresentation(reloaded, 'one');
        expect(capture).toMatchObject({ groupId: 'group', nativeIndex: 0, frameStyle: 'card' });
        await other.apply({ kind: 'move', instanceId: 'one', toIndex: 0, groupId: null });
        await expect(port.apply({ kind: 'widget_remove', instanceId: 'one', expectedPresentation: capture }))
            .rejects.toMatchObject({ code: 'widget_placement_changed' });
        expect(configuredCopies(await other.read())).toEqual([copy('one', 'B')]);
    });
    it('guards a standalone source whose child index and presentation survive a concurrent move into a group', async () => {
        const b = boundary();
        const port = createHomeHubArtifactPortV1(b.transport, { accountId, builtins: [] });
        await port.apply({ kind: 'widget_add', instance: copy('one', 'A'), size: 'small', position: { nativeIndex: 0 } });
        const expectedPresentation = await port.captureWidgetPresentation(await port.read(), 'one');
        expect(expectedPresentation).toMatchObject({ nativeIndex: 0, groupId: null });
        await port.apply({ kind: 'group_create', groupId: 'group', instanceIds: ['one'] });
        const groupedPresentation = await port.captureWidgetPresentation(await port.read(), 'one');
        expect(groupedPresentation).toEqual({ ...expectedPresentation, groupId: 'group' });
        await expect(port.apply({ kind: 'widget_remove', instanceId: 'one', expectedPresentation }))
            .rejects.toMatchObject({ code: 'widget_placement_changed' });
    });
    it('describes declared default and stale saved sizes without persisting presentation normalization', async () => {
        const b = boundary();
        const widget: HomeHubWidgetInput = { ...shown, sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' } };
        const port = createHomeHubArtifactPortV1(b.transport, { accountId, readWidgets: () => [widget] });
        expect((await port.describe(await port.read())).sections.find(section => section.id === homeHubDefaultWidgetInstanceId(shown.key)))
            .toMatchObject({ size: 'wide' });
        expect(b.rows.size).toBe(0);

        const id = buildHomeHubArtifactIdV1(accountId);
        const instanceId = homeHubDefaultWidgetInstanceId(shown.key);
        const layout = { ...getHomeHubDefaultLayoutV1(), items: [{ kind: 'widget', instance: { ...copy(instanceId, 'A'), bindings: {} }, size: 'medium', frameStyle: 'plain' }] };
        const row = { artifactId: id, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 },
            body: JSON.stringify(layout), revision: { headerVersion: 1, bodyVersion: 1 } };
        b.rows.set(id, row);
        const read = await port.read();
        expect((await port.describe(read)).sections.find(section => section.kind === 'widget'))
            .toMatchObject({ size: 'wide', frameStyle: 'plain' });
        expect(read).toEqual(layout);
        expect(b.rows.get(id)).toBe(row);
        expect(b.updates).toEqual([]);
    });
    it.each([
        { v: 1, order: ['setup'], hidden: ['setup:addPhone'] },
        { v: 1, order: ['setup'], items: [] },
        { order: ['setup'], hidden: [], obsolete: true },
    ])('normalizes partial stored layouts before projections and semantic edits: %j', async stored => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        b.rows.set(id, { artifactId: id, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 }, body: JSON.stringify(stored), revision: { headerVersion: 1, bodyVersion: 1 } });
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        const layout = await port.read();
        expect(layout).toEqual({ v: 1, items: [], order: stored.order, hidden: 'hidden' in stored ? stored.hidden : [] });
        expect((await port.describe(layout)).sections.find(section => section.id === 'setup')).toMatchObject({ hidden: false });
        expect(b.updates).toEqual([]);
        const edited = (await port.apply({ kind: 'setup_visibility', stepId: 'addMachine', hidden: true })).layout;
        expect(edited.hidden).toContain('setup:addMachine');
        expect(configuredCopies(edited)).toEqual([]);
        expect(await port.read()).toEqual(edited);
    });

    it.each(['corrupt', JSON.stringify(null), JSON.stringify({ v: 1, hidden: 'bad' }), JSON.stringify({ v: 2, order: [] })])('reads invalid layout content as defaults without a mount write: %s', async body => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        const row = { artifactId: id, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 }, body, revision: { headerVersion: 1, bodyVersion: 1 } };
        b.rows.set(id, row);
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        expect(await port.read()).toEqual(getHomeHubDefaultLayoutV1());
        expect(b.rows.get(id)).toBe(row);
        expect(b.updates).toEqual([]);
        expect((await port.apply({ kind: 'reset' })).layout).toEqual(getHomeHubDefaultLayoutV1());
    });

    it('drops nested stored extras, writes canonical content, and retains strict widget inputs', async () => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        const instance = copy('one', 'A');
        const storedInstance = { ...instance, obsolete: true, definition: { ...instance.definition, obsolete: true,
            surface: { ...instance.definition.surface, obsolete: true } }, bindings: {
            session: { ...instance.bindings.session, obsolete: true },
        } };
        const seed = (instances: readonly unknown[]) => b.rows.set(id, {
            artifactId: id, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 },
            body: JSON.stringify({ v: 1, items: instances.map(instance => ({ kind: 'widget', instance, frameStyle: 'plain', obsolete: true })), order: ['one'], obsolete: true }),
            revision: { headerVersion: 1, bodyVersion: 1 },
        });
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        seed([storedInstance]);
        const known = { ...getHomeHubDefaultLayoutV1(), items: [{ kind: 'widget', instance, frameStyle: 'plain' }], order: ['one'] };
        expect(await port.read()).toEqual(known);
        await expect(port.apply({ kind: 'widget_add', instance: storedInstance })).rejects.toBeInstanceOf(z.core.$ZodError);
        expect(b.updates).toEqual([]);
        const edited = (await port.apply({ kind: 'widget_rename', instanceId: 'one', displayName: 'Renamed' })).layout;
        expect(configuredCopies(edited)).toEqual([{ ...instance, displayName: 'Renamed' }]);
        expect(JSON.parse(String(b.rows.get(id)?.body))).toEqual(edited);
        expect(await port.read()).toEqual(edited);
        const { id: _missing, ...withoutIdentity } = storedInstance;
        seed([withoutIdentity]);
        expect(await port.read()).toEqual(getHomeHubDefaultLayoutV1());
        seed([instance, instance]);
        expect(await port.read()).toEqual(getHomeHubDefaultLayoutV1());
    });

    it('projects stable defaults without writes, then materializes them once on the first setup/layout edit', async () => {
        const b = boundary();
        const triage: HomeHubWidgetInput = { key: 'happier.triage/latest', surface: { pluginId: 'happier.triage', localId: 'latest' }, homeDefault: 'shown' };
        const port = createHomeHubArtifactPortV1(b.transport, { accountId, readWidgets: () => [shown, triage] });
        const projected = await port.describe(await port.read());
        // The preset starts with the composer, attention, and Today. Reviews and Get set up follow the widgets.
        expect(projected.sections.map(section => section.id)).toEqual(['start', 'attention',
            'default:builtin:usage_parallel', 'default:builtin:usage_capacity', homeHubDefaultWidgetInstanceId(triage.key),
            homeHubDefaultWidgetInstanceId(shown.key), 'automations', 'default:builtin:your_home', 'default:builtin:local_services_app',
            'default:builtin:usage_daily', 'reviews', 'setup']);
        expect(projected.sections.filter(section => section.kind === 'widget').map(section => section.size)).toEqual(['full', 'medium', 'medium', 'medium', 'small', 'small', 'wide']);
        expect(instances(await port.read()).find(instance => instance.id === 'default:builtin:usage_parallel')?.bindings.style)
            .toEqual({ kind: 'value', value: 'timeline' });
        expect(b.rows.size).toBe(0);
        const first = (await port.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true })).layout;
        expect(configuredCopies(first).map(instance => instance.id)).toEqual([homeHubDefaultWidgetInstanceId(triage.key), homeHubDefaultWidgetInstanceId(shown.key)]);
        const second = (await port.apply({ kind: 'frameStyle', sectionId: configuredCopies(first)[0]!.id, frameStyle: 'plain' })).layout;
        expect(configuredCopies(second)).toHaveLength(2);
        expect(second.hidden).toContain('setup:addPhone');
        expect(b.rows.size).toBe(1);
        const reload = createHomeHubArtifactPortV1(b.transport, { accountId, readWidgets: () => [shown, triage] });
        expect(await reload.read()).toEqual(second);
    });

    it('uses the Usage threshold for absent read, first edit and reset while saved reads need no Usage fact', async () => {
        const b = boundary();
        let showResets = false;
        const readDefaultUsageBasis = () => ({ showResets });
        const port = createHomeHubArtifactPortV1(b.transport, { accountId, readDefaultUsageBasis });
        const resets = homeHubDefaultWidgetInstanceId('builtin:usage_resets');
        expect((await port.read()).order).not.toContain(resets);
        showResets = true;
        expect((await port.read()).order).toContain(resets);
        expect(b.rows.size).toBe(0);
        const first = await port.apply({ kind: 'widget_rename', instanceId: resets, displayName: 'Plan resets' });
        expect(instances(first.layout).find(instance => instance.id === resets)?.displayName).toBe('Plan resets');
        const saved = createHomeHubArtifactPortV1(b.transport, {
            accountId, readDefaultUsageBasis: () => { throw new Error('Saved read acquired Usage'); },
        });
        expect(await saved.read()).toEqual(first.layout);
        const reset = (await port.apply({ kind: 'reset' })).layout;
        expect(instances(reset).find(instance => instance.id === resets)?.displayName).toBeUndefined();
        expect(reset.order).toContain(resets);
    });

    it('replays setup and independently configured copies across competing create and CAS winners', async () => {
        const b = boundary();
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        await Promise.all([
            port.apply({ kind: 'widget_add', instance: copy('one', 'A') }),
            port.apply({ kind: 'widget_add', instance: copy('two', 'B') }),
            port.apply({ kind: 'setup_visibility', stepId: 'addMachine', hidden: true }),
        ]);
        await Promise.all([
            port.apply({ kind: 'widget_inputs', instanceId: 'one', bindings: { session: { kind: 'value', value: 'C' } } }),
            port.apply({ kind: 'widget_size', instanceId: 'two', size: 'full' }),
        ]);
        const layout = await port.read();
        expect(configuredCopies(layout)).toEqual(expect.arrayContaining([copy('one', 'C'), copy('two', 'B')]));
        expect(layout.hidden).toContain('setup:addMachine');
        expect(layout.items.find(item => item.kind === 'widget' && item.instance.id === 'two')).toMatchObject({ size: 'full' });
        expect(b.rows.size).toBe(1);
        await port.apply({ kind: 'widget_remove', instanceId: 'one' });
        expect(configuredCopies(await port.read())).toEqual([copy('two', 'B')]);
    });

    it('rejects guarded removal on the CAS replay winner when another edit changed the instance', async () => {
        const b = boundary();
        const otherClient = createHomeHubArtifactPortV1(b.transport, { accountId });
        const expectedInstance = copy('one', 'A');
        await otherClient.apply({ kind: 'widget_add', instance: expectedInstance });
        await otherClient.apply({ kind: 'widget_add', instance: copy('two', 'B') });
        await otherClient.apply({ kind: 'widget_size', instanceId: 'one', size: 'full' });
        await otherClient.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true });
        let compete = true;
        // The genuine persistence boundary admits another client's write after our read,
        // so the real Artifact port must replay its semantic removal on the new CAS winner.
        const port = createHomeHubArtifactPortV1({ ...b.transport, update: async input => {
            if (compete) {
                compete = false;
                await otherClient.apply({ kind: 'widget_inputs', instanceId: 'one', bindings: copy('one', 'C').bindings });
            }
            return b.transport.update(input);
        } }, { accountId });
        const intent = { kind: 'widget_remove' as const, instanceId: 'one', expectedInstance };
        await expect(port.apply(intent)).rejects.toMatchObject({ code: 'widget_instance_changed' });
        expect(compete).toBe(false);
        const retained = await otherClient.read();
        expect(configuredCopies(retained)).toEqual([copy('one', 'C'), copy('two', 'B')]);
        expect(retained.items.find(item => item.kind === 'widget' && item.instance.id === 'one')).toMatchObject({ size: 'full' });
        expect(retained.hidden).toContain('setup:addPhone');
    });

    it('removes an unchanged guarded instance independent of JSON key order and retains ordinary removal', async () => {
        const b = boundary();
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        const instance = { ...copy('one', 'A'), bindings: { filters: { kind: 'value' as const, value: { a: 1, b: 2 } } } };
        await port.apply({ kind: 'widget_add', instance });
        await port.apply({ kind: 'widget_add', instance: copy('two', 'B') });
        const intent = { kind: 'widget_remove' as const, instanceId: 'one', expectedInstance: {
            ...instance, bindings: { filters: { kind: 'value' as const, value: { b: 2, a: 1 } } },
        } };
        const revision = [...b.rows.values()][0]!.revision;
        await port.apply({ kind: 'widget_inputs', instanceId: 'one', bindings: intent.expectedInstance.bindings });
        expect([...b.rows.values()][0]!.revision).toEqual(revision);
        await port.apply(intent);
        expect(configuredCopies(await port.read())).toEqual([copy('two', 'B')]);
        await port.apply({ kind: 'widget_inputs', instanceId: 'two', bindings: copy('two', 'C').bindings });
        await port.apply({ kind: 'widget_remove', instanceId: 'two' });
        expect(configuredCopies(await port.read())).toEqual([]);
    });

    it.each(['frame', 'order'] as const)('rejects guarded removal after a concurrent %s-only placement edit wins CAS', async edit => {
        const b = boundary();
        const otherClient = createHomeHubArtifactPortV1(b.transport, { accountId });
        const expectedInstance = copy('one', 'A');
        const added = (await otherClient.apply({ kind: 'widget_add', instance: expectedInstance })).layout;
        await otherClient.apply({ kind: 'widget_add', instance: copy('two', 'B') });
        const expectedPresentation = { size: 'medium' as const, frameStyle: null, nativeIndex: added.order.indexOf('one') };
        let compete = true;
        const port = createHomeHubArtifactPortV1({ ...b.transport, update: async input => {
            if (compete) {
                compete = false;
                await otherClient.apply(edit === 'frame'
                    ? { kind: 'frameStyle', sectionId: 'one', frameStyle: 'card' }
                    : { kind: 'move_to', sectionId: 'one', position: { anchorId: 'start', placement: 'before' } });
            }
            return b.transport.update(input);
        } }, { accountId });
        const intent = { kind: 'widget_remove' as const, instanceId: 'one', expectedInstance, expectedPresentation };
        await expect(port.apply(intent)).rejects.toMatchObject({ code: 'widget_placement_changed' });
        expect(compete).toBe(false);
        const retained = await otherClient.read();
        expect(configuredCopies(retained)).toEqual([expectedInstance, copy('two', 'B')]);
        if (edit === 'frame') expect(retained.items.find(item => item.kind === 'widget' && item.instance.id === 'one')).toMatchObject({ frameStyle: 'card' });
        else expect(retained.order.indexOf('one')).toBe(0);
    });

    it('adds size and frame atomically, then removes an unchanged presentation-guarded instance', async () => {
        const b = boundary();
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        const instance = copy('one', 'A');
        const intent = { kind: 'widget_add' as const, instance, size: 'full' as const, frameStyle: 'plain' as const,
            position: { anchorId: 'setup', placement: 'before' as const } };
        const added = (await port.apply(intent)).layout;
        expect(added.items.find(item => item.kind === 'widget' && item.instance.id === 'one')).toMatchObject({ size: 'full', frameStyle: 'plain' });
        expect(added.order.indexOf('one')).toBe(added.order.indexOf('setup') - 1);
        // The committed add already carries presentation; persistence received no later patch.
        expect([...b.rows.values()].map(row => typeof row.body === 'string' ? JSON.parse(row.body).items : null))
            .toEqual([expect.arrayContaining([expect.objectContaining({ instance, size: 'full', frameStyle: 'plain' })])]);
        expect(b.updates).toEqual([]);
        const remove = { kind: 'widget_remove' as const, instanceId: 'one', expectedInstance: instance,
            expectedPresentation: { size: 'full' as const, frameStyle: 'plain' as const, nativeIndex: added.order.indexOf('one') } };
        await port.apply(remove);
        expect(configuredCopies(await port.read())).toEqual([]);
    });

    it('refuses guarded cleanup when a concurrent Artifact visibility edit wins CAS', async () => {
        const b = boundary();
        const otherClient = createHomeHubArtifactPortV1(b.transport, { accountId });
        const instance = copy('one', 'A');
        const added = (await otherClient.apply({ kind: 'widget_add', instance })).layout;
        let compete = true;
        const port = createHomeHubArtifactPortV1({ ...b.transport, update: async input => {
            if (compete) {
                compete = false;
                // A concurrent Account Artifact editor retains the instance but changes
                // its persisted visibility; the real transport supplies the CAS conflict.
                const row = await b.transport.read(input.artifactId);
                if (!row || typeof row.body !== 'string') throw new Error('Expected existing Home Artifact');
                const layout = JSON.parse(row.body);
                await b.transport.update({ artifactId: row.artifactId, expectedRevision: row.revision,
                    header: row.header, body: JSON.stringify({ ...layout, hidden: [...layout.hidden, instance.id] }) });
            }
            return b.transport.update(input);
        } }, { accountId });
        const intent = { kind: 'widget_remove' as const, instanceId: instance.id, expectedInstance: instance,
            expectedPresentation: { size: 'medium' as const, frameStyle: null, nativeIndex: added.order.indexOf(instance.id), hidden: false } };
        await expect(port.apply(intent)).rejects.toMatchObject({ code: 'widget_placement_changed' });
        expect(compete).toBe(false);
        const retained = await otherClient.read();
        expect(configuredCopies(retained)).toEqual([instance]);
        expect(retained.hidden).toContain(instance.id);
        await otherClient.apply({ kind: 'widget_remove', instanceId: instance.id });
        expect(configuredCopies(await otherClient.read())).toEqual([]);
    });

    it('adds and moves at native indices across builtin and unresolved order slots', async () => {
        const b = boundary();
        const artifactId = buildHomeHubArtifactIdV1(accountId);
        b.rows.set(artifactId, { artifactId, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 },
            body: JSON.stringify({ ...getHomeHubDefaultLayoutV1(), order: ['unresolved', 'setup'], items: [{ kind: 'widget', instance: copy('one', 'A') }] }),
            revision: { headerVersion: 1, bodyVersion: 1 } });
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        const added = (await port.apply({ kind: 'widget_add', instance: copy('two', 'B'),
            size: 'full', frameStyle: 'plain', position: { nativeIndex: 1 } })).layout;
        expect(added.order.slice(0, 4)).toEqual(['unresolved', 'two', 'setup', 'start']);
        expect(added.items.find(item => item.kind === 'widget' && item.instance.id === 'two')).toMatchObject({ size: 'full', frameStyle: 'plain' });
        await port.apply({ kind: 'move_to', sectionId: 'one', position: { nativeIndex: 0 } });
        const moved = (await port.apply({ kind: 'move_to', sectionId: 'setup', position: { nativeIndex: 2 } })).layout;
        expect(moved.order.slice(0, 5)).toEqual(['one', 'unresolved', 'setup', 'two', 'start']);
        expect(configuredCopies(moved)).toEqual([copy('one', 'A'), copy('two', 'B')]);
        expect(moved.items.find(item => item.kind === 'widget' && item.instance.id === 'two')).toMatchObject({ size: 'full', frameStyle: 'plain' });
        await expect(port.apply({ kind: 'move_to', sectionId: 'unresolved', position: { nativeIndex: 0 } }))
            .rejects.toMatchObject({ code: 'home_hub_section_not_found' });
        expect((await port.read()).order).toEqual(moved.order);
        await expect(port.apply({ kind: 'move_to', sectionId: 'one',
            position: { nativeIndex: 0, anchorId: 'start', placement: 'before' } }))
            .rejects.toBeInstanceOf(z.core.$ZodError);
    });

    it('guards a default-projected source against the canonical full order without materializing a second copy', async () => {
        const b = boundary();
        const artifactId = buildHomeHubArtifactIdV1(accountId);
        b.rows.set(artifactId, { artifactId, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 },
            body: JSON.stringify({ ...getHomeHubDefaultLayoutV1(), order: ['unresolved'] }), revision: { headerVersion: 1, bodyVersion: 1 } });
        const port = createHomeHubArtifactPortV1(b.transport, { accountId, readWidgets: () => [shown] });
        const sparse = await port.read();
        const projected = await port.describe(sparse);
        const section = projected.sections.find(section => section.id === homeHubDefaultWidgetInstanceId(shown.key));
        if (section?.kind !== 'widget') throw new Error('Expected default-shown widget');
        const expectedPresentation = await port.captureWidgetPresentation(sparse, section.id);
        expect(expectedPresentation).toEqual({ size: 'medium', frameStyle: null, hidden: false, groupId: null,
            nativeIndex: projected.sections.indexOf(section) + 1 });
        expect(sparse.order).toEqual(['unresolved']);
        expect(configuredCopies(sparse)).toEqual([]);
        expect(b.updates).toEqual([]);
        const intent = { kind: 'widget_remove' as const, instanceId: section.id, expectedInstance: section.instance,
            expectedPresentation };
        await port.apply(intent);
        const reloaded = await port.read();
        expect(configuredCopies(reloaded)).toEqual([]);
        expect(reloaded.order).toContain('unresolved');
        expect(reloaded.hidden).toContain(section.id);
        expect((await port.describe(reloaded)).sections.some(candidate => candidate.id === section.id)).toBe(false);
        expect(b.rows.size).toBe(1);
    });

    it('uses distinct valid Artifact UUIDs for Accounts and refuses substituted ownership and unreadable records', async () => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        expect(z.string().check(z.uuid()).parse(id)).toBe(id);
        expect(buildHomeHubArtifactIdV1('account-two')).not.toBe(id);
        b.rows.set(id, { artifactId: id, header: { v: 1, kind: 'another-kind' }, body: JSON.stringify(getHomeHubDefaultLayoutV1()), revision: { headerVersion: 1, bodyVersion: 1 } });
        const port = createHomeHubArtifactPortV1(b.transport, { accountId });
        await expect(port.read()).rejects.toMatchObject({ code: 'invalid_home_hub_record' });
        await expect(port.apply({ kind: 'reset' })).rejects.toMatchObject({ code: 'invalid_home_hub_record' });
        const other = createHomeHubArtifactPortV1({ ...b.transport, read: async () => ({ ...b.rows.get(id)!, ownerAccountId: 'other' }) }, { accountId });
        await expect(other.read()).rejects.toMatchObject({ code: 'home_hub_account_mismatch' });
        expect(b.updates).toEqual([]);
    });

    it('fails closed on transport mode refusal and Account retirement without replacing the stored bytes', async () => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        const row = { artifactId: id, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 }, body: JSON.stringify(getHomeHubDefaultLayoutV1()), revision: { headerVersion: 1, bodyVersion: 1 } };
        b.rows.set(id, row);
        const refused = createHomeHubArtifactPortV1({ ...b.transport, read: async () => { throw Object.assign(new Error('artifact_account_mode_mismatch'), { code: 'artifact_account_mode_mismatch' }); } }, { accountId });
        await expect(refused.read()).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
        await expect(refused.apply({ kind: 'setup_visibility', stepId: 'x', hidden: true })).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
        let current = true;
        const retired = createHomeHubArtifactPortV1({ ...b.transport, read: async (...args) => { const result = await b.transport.read(...args); current = false; return result; } }, { accountId, shouldContinue: () => current });
        await expect(retired.apply({ kind: 'reset' })).rejects.toMatchObject({ code: 'home_hub_scope_retired' });
        expect(b.rows.get(id)).toBe(row);
        expect(b.updates).toEqual([]);
    });

    it('returns the acknowledged first create after Account retirement without a late read or publication', async () => {
        const b = boundary();
        let current = true;
        const published: unknown[] = [];
        const port = createHomeHubArtifactPortV1({ ...b.transport, create: async input => {
            const result = await b.transport.create(input);
            current = false;
            return result;
        } }, { accountId, shouldContinue: () => current, onLayout: layout => { published.push(layout); } });
        const acknowledged = (await port.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true })).layout;
        expect(acknowledged.hidden).toContain('setup:addPhone');
        expect(published).toEqual([]);
        expect(b.reads).toEqual([buildHomeHubArtifactIdV1(accountId)]);
        expect(await createHomeHubArtifactPortV1(b.transport, { accountId }).read()).toEqual(acknowledged);
        await expect(port.apply({ kind: 'reset' })).rejects.toMatchObject({ code: 'home_hub_scope_retired' });
    });

    it('replays against the actual same-id create acknowledgement rather than the attempted content', async () => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        let incumbent = true;
        const port = createHomeHubArtifactPortV1({ ...b.transport, create: async input => {
            if (incumbent) {
                incumbent = false;
                b.rows.set(id, { artifactId: id, header: input.header,
                    body: JSON.stringify({ ...getHomeHubDefaultLayoutV1(), hidden: ['setup:addMachine'] }),
                    revision: { headerVersion: 3, bodyVersion: 4 } });
            }
            return b.transport.create(input);
        } }, { accountId });
        const acknowledged = (await port.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true })).layout;
        expect(acknowledged.hidden).toEqual(expect.arrayContaining(['setup:addMachine', 'setup:addPhone']));
        expect(b.rows.get(id)?.revision).toEqual({ headerVersion: 4, bodyVersion: 5 });
        expect(b.updates).toEqual([id]);
    });

    it('returns the acknowledged update after Account retirement without publishing its late layout', async () => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        b.rows.set(id, { artifactId: id, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 },
            body: JSON.stringify(getHomeHubDefaultLayoutV1()), revision: { headerVersion: 1, bodyVersion: 1 } });
        let current = true;
        const published: unknown[] = [];
        const port = createHomeHubArtifactPortV1({ ...b.transport, update: async input => {
            const result = await b.transport.update(input);
            current = false;
            return result;
        } }, { accountId, shouldContinue: () => current, onLayout: layout => { published.push(layout); } });
        const acknowledged = (await port.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true })).layout;
        expect(acknowledged.hidden).toContain('setup:addPhone');
        expect(published).toEqual([]);
        expect(await createHomeHubArtifactPortV1(b.transport, { accountId }).read()).toEqual(acknowledged);
        await expect(port.apply({ kind: 'reset' })).rejects.toMatchObject({ code: 'home_hub_scope_retired' });
        expect(b.updates).toEqual([id]);
    });

    it('preserves an acknowledged update refusal when the Account retires while awaiting it', async () => {
        const b = boundary();
        const id = buildHomeHubArtifactIdV1(accountId);
        const row = { artifactId: id, header: { v: 1, kind: HOME_HUB_ARTIFACT_KIND_V1 },
            body: JSON.stringify(getHomeHubDefaultLayoutV1()), revision: { headerVersion: 1, bodyVersion: 1 } };
        b.rows.set(id, row);
        let current = true;
        // The Account Artifact transport is the authoritative mode-admission boundary.
        const port = createHomeHubArtifactPortV1({ ...b.transport, update: async () => {
            current = false;
            return { ok: false, errorCode: 'artifact_account_mode_mismatch', error: 'artifact_account_mode_mismatch' };
        } }, { accountId, shouldContinue: () => current });
        await expect(port.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true }))
            .rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
        expect(b.rows.get(id)).toBe(row);
        expect(b.updates).toEqual([]);
    });
});
