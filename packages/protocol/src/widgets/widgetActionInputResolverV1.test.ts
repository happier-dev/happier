import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '../actions/actionExecutor.js';
import { createWorkBoardArtifactBoundary } from '../boards/workBoardArtifactV1.testkit.js';
import { WidgetBindingResolutionV1Schema, WidgetSurfaceReadV1Schema } from './actionsV1.js';
import { createWidgetAreaActionPortV1, createWidgetSurfaceArtifactPortV1 } from './widgetSurfaceArtifactV1.js';
import { createWidgetActionInputResolverV1 } from './widgetActionInputResolverV1.js';
import type { WidgetInstanceRefV1, WidgetInstanceV1 } from './widgetInstanceV1.js';
import { AccountProfileSchema } from '../account/profile.js';
import { resolveWidgetViewerPurposeValuesV1 } from './widgetViewerPurposeV1.js';
import { isWidgetTargetHostableV1, type WidgetInputDescriptorV1 } from './widgetInputAdmissionV1.js';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '../connect/connectedAccountPurposeBindings.js';
import { readBuiltinWidgetDescriptorV1 } from './builtinWidgetDescriptorV1.js';
import { USAGE_SESSION_WIDGET_AREA } from './usageWidgetPresetsV1.js';
import { normalizeUsageQuery, readUsageGroupByOptions } from '../inputs/usageQuery.js';
import { readInputPath } from '../inputs/inputPredicates.js';
import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';

const consumer = { pluginId: 'acme.metrics', localId: 'metrics' };
const service = { pluginId: consumer.pluginId, localId: 'cloud' };
const viewerDescriptor: WidgetInputDescriptorV1 & { resources: typeof consumer[] } = {
    resources: [consumer], connectedAccountPurposeBindings: [{ path: 'connection', purpose: 'read', consumer }],
    inputs: { fields: [{ path: 'connection', title: 'Connection', widget: 'select', required: true, connectedAccountOptions: true },
        { path: 'choice', title: 'Choice', widget: 'select', required: true, optionsSourceId: 'choices' }] },
    inputSchema: { type: 'object', properties: {
        connection: { type: 'object', properties: {
            service: { type: 'object', properties: { pluginId: { type: 'string' }, localId: { type: 'string' } },
                required: ['pluginId', 'localId'], additionalProperties: false },
            accountId: { type: 'string' } }, required: ['service', 'accountId'], additionalProperties: false },
        choice: { type: 'string', minLength: 2 },
    }, required: ['connection', 'choice'], additionalProperties: false },
};

function createUnconnectedViewerWidgetResolver() {
    let descriptor = viewerDescriptor;
    let profile = AccountProfileSchema.parse({ id: 'viewer' });
    let purposeBindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [] };
    let resources = [{ id: consumer.localId, pluginId: consumer.pluginId, resourceKind: 'config' as const, scope: 'global' as const,
        connectedAccountPurposes: [{ purpose: 'read', serviceRefs: [service] }] }];
    const resolver = createWidgetActionInputResolverV1({
        readDescriptor: async () => descriptor, readContext: async () => ({}),
        readViewerValues: async request => resolveWidgetViewerPurposeValuesV1({ instance: request.instance, descriptor,
            profile, purposeBindings, resources, now: 1 }),
        validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [{ value: 'current' }, { value: 'x' }],
    });
    return { resolver, setDescriptor: (value: typeof descriptor) => { descriptor = value; }, removeResource: () => { resources = []; },
        connect: (accountId: string) => {
            const selected = { service, accountId };
            profile = AccountProfileSchema.parse({ id: 'viewer', connectedAccountsV4: [{ ref: selected, status: 'connected', authenticationModeId: 'token',
                configurationReady: true, configurationRevision: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', scopes: [] }] });
            purposeBindings = { v: 1, bindings: [{ purpose: { consumer, purpose: 'read' }, target: { kind: 'account', account: selected } }] };
            return selected;
        } };
}

describe('current Widget field options admission', () => {
    it('admits host-context Project widgets only on Project surfaces without persisting a target input', async () => {
        const descriptor = { target: 'project' as const, inputs: { fields: [] } };
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => descriptor,
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        });
        const instance: WidgetInstanceV1 = { v: 1, id: 'project-status',
            definition: { kind: 'installed', surface: { pluginId: 'acme.project-status', localId: 'status' } }, bindings: {} };
        const project: WidgetInstanceRefV1 = { surface: { serverId: 'home', accountId: 'viewer',
            owner: { kind: 'project', projectId: 'project-a' } }, instanceId: instance.id };
        expect(isWidgetTargetHostableV1(descriptor, project.surface.owner.kind)).toBe(true);
        expect(await resolver.resolve({ ref: project, instance, admission: 'configuration', context: {} }))
            .toEqual({ status: 'ready', input: {} });
        const otherOwners: WidgetInstanceRefV1['surface']['owner'][] = [{ kind: 'home' },
            { kind: 'sessionBoard', sessionId: 'session-a' }, { kind: 'companion', sessionId: 'session-a' },
            { kind: 'workBoard', boardId: 'board-a' }, { kind: 'pluginArea', pluginId: 'acme.page', pageId: 'page', area: 'main' },
            { kind: 'corePage', pageId: 'overview', area: 'main' }];
        for (const owner of otherOwners) {
            expect(isWidgetTargetHostableV1(descriptor, owner.kind), owner.kind).toBe(false);
            expect(await resolver.resolve({ ref: { ...project, surface: { ...project.surface, owner } },
                instance, admission: 'configuration', context: {} })).toMatchObject({ status: 'denied',
                fields: [{ reasonCode: 'widget_target_surface_unsupported' }] });
            expect(isWidgetTargetHostableV1({ inputs: { fields: [] } }, owner.kind)).toBe(true);
        }
    });
    it('admits only snapshot presentation inputs on a public-profile area without private Usage reads', async () => {
        const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'usage_rhythm' })!;
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => descriptor,
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: {
            kind: 'corePage' as const, pageId: 'public-profile', area: 'main', layoutId: 'minimal' } }, instanceId: 'rhythm' },
            instance: { v: 1 as const, id: 'rhythm', definition: { kind: 'builtin' as const, id: 'usage_rhythm' },
                bindings: { style: { kind: 'value' as const, value: 'sky' }, colourBy: { kind: 'value' as const, value: 'intensity' } } }, context: {} };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { style: 'sky', colourBy: 'intensity' } });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: {
            ...request.instance.bindings, metric: { kind: 'value', value: 'cost' },
        } } })).toMatchObject({ status: 'denied', fields: [{ reasonCode: 'widget_public_profile_input_forbidden' }] });
        expect(await resolver.resolve({ ...request, groupBindings: { agents: { kind: 'value', value: ['private-agent'] } } }))
            .toMatchObject({ status: 'denied' });
    });
    it('refuses a private-only widget on the public area even when all private inputs resolve', async () => {
        const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'usage_cost_facts' })!;
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => descriptor, readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        });
        const result = await resolver.resolve({ ref: { surface: { serverId: 'home', accountId: 'viewer', owner: {
            kind: 'corePage', pageId: 'public-profile', area: 'main' } }, instanceId: 'private' },
            instance: { v: 1, id: 'private', definition: { kind: 'builtin', id: 'usage_cost_facts' }, bindings: {} }, context: {} });
        expect(result).toMatchObject({ status: 'denied', fields: [{ reasonCode: 'widget_public_profile_presentation_unavailable' }] });
    });
    it.each(['main', USAGE_SESSION_WIDGET_AREA])('can save Usage %s followers before the page supplies their runtime values', async area => {
        const definition = { kind: 'builtin' as const, id: 'usage_cost_facts' };
        const descriptor = readBuiltinWidgetDescriptorV1(definition)!;
        const bindings = Object.fromEntries(descriptor.inputs!.fields
            .filter(field => field.contextMode === 'follow')
            .map(field => [field.path, { kind: 'context' as const, slot: field.path }]));
        const request = {
            ref: { surface: { serverId: 'home', accountId: 'viewer',
                owner: { kind: 'corePage' as const, pageId: 'usage', area, layoutId: 'qa-cost-facts' } },
            instanceId: 'cost-facts' },
            instance: { v: 1 as const, id: 'cost-facts', definition, bindings },
            context: {},
        };
        let context: Record<string, readonly JsonValue[]> = {};
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => descriptor, readContext: async () => context,
            readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }),
            resolveOptions: async () => ({ status: 'unavailable', reasonCode: 'inventory_unavailable' }),
        });
        expect(await resolver.resolve({ ...request, admission: 'configuration' })).toEqual({ status: 'ready', input: {} });
        expect(await resolver.resolve(request)).toMatchObject({ status: 'selection_required' });
        expect(await resolver.resolve({ ...request, admission: 'configuration',
            instance: { ...request.instance, bindings: { ...bindings, period: { kind: 'context', slot: 'unknown' } } } }))
            .toMatchObject({ status: 'selection_required', fields: [{ path: 'period', reasonCode: 'widget_context_missing' }] });

        const { ref, instance } = request;
        const { surface } = ref;
        const transport = createWorkBoardArtifactBoundary().forAccount(surface.accountId);
        const areaPort = createWidgetAreaActionPortV1(target => createWidgetSurfaceArtifactPortV1(transport, {
            surface: target, presets: [{ id: surface.owner.layoutId, name: 'Usage', items: [] }], isCurrent: () => true,
        }));
        const executor = createActionExecutor({ widgetAccountScope: () => surface, widgetSurfaceActions: { corePage: areaPort },
            widgetInputs: resolver });
        const headless = { surface: 'cli' as const, bypassApprovals: true };
        expect(await executor.execute('widgets.item.add', { surface, instance }, headless)).toMatchObject({ ok: true });
        const saved = WidgetSurfaceReadV1Schema.parse(await areaPort.read(surface, {})).instances
            .find(entry => entry.instance.id === instance.id)?.instance;
        expect(saved?.bindings).toEqual(bindings);
        expect(await executor.execute('widgets.item.inputs.validate', { ref, bindings: saved!.bindings }, headless))
            .toMatchObject({ ok: true, result: { status: 'ready', input: {} } });

        const query = normalizeUsageQuery({ period: { relative: 'today' }, session: area === USAGE_SESSION_WIDGET_AREA ? 'session-a' : null });
        context = Object.fromEntries(Object.keys(bindings).map(path => [path, [StrictJsonValueSchema.parse(readInputPath(query, path))]]));
        expect(await resolver.resolve({ ...request, instance: saved! }))
            .toMatchObject({ status: 'ready', input: { period: query.period, session: query.session } });
    });
    it('admits a scoped own-input patch without a mount, retaining runtime and changed-scope refusals', async () => {
        const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'usage_period_summary' })!;
        const query = normalizeUsageQuery({ metric: 'cost' });
        const bindings = Object.fromEntries(descriptor.inputs!.fields.map(field => [field.path,
            field.contextMode === 'follow' ? { kind: 'context' as const, slot: field.path }
                : { kind: 'value' as const, value: StrictJsonValueSchema.parse(readInputPath(query, field.path)) }]));
        let context: Record<string, readonly JsonValue[]> = {};
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => descriptor, readContext: async () => context,
            readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }),
            resolveOptions: async () => ({ status: 'unavailable', reasonCode: 'inventory_unavailable' }),
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: {
            kind: 'corePage' as const, pageId: 'usage', area: 'main', layoutId: 'overview' } }, instanceId: 'usage' },
            instance: { v: 1 as const, id: 'usage', definition: { kind: 'builtin' as const, id: 'usage_period_summary' }, bindings }, context: {} };
        const configurationPatch = { paths: ['metric'], previousBindings: bindings };
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch }))
            .toEqual({ status: 'ready', input: { metric: 'cost' } });
        expect(await resolver.resolve(request)).toMatchObject({ status: 'selection_required' });
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch: { ...configurationPatch, paths: ['agents'] } }))
            .toMatchObject({ status: 'selection_required', fields: [{ path: 'agents', reasonCode: 'widget_context_missing' }] });
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch,
            instance: { ...request.instance, bindings: { ...bindings, metric: { kind: 'context', slot: 'metric' } } } }))
            .toMatchObject({ status: 'invalid', fields: [{ path: 'metric', reasonCode: 'widget_context_binding_forbidden' }] });
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch,
            instance: { ...request.instance, bindings: { ...bindings, metric: { kind: 'value', value: 'unsupported' } } } }))
            .toMatchObject({ status: 'invalid' });
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch,
            instance: { ...request.instance, bindings: { ...bindings, agents: { kind: 'context', slot: 'another' } } } }))
            .toMatchObject({ status: 'selection_required', fields: [{ path: 'agents', reasonCode: 'widget_context_missing' }] });
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch,
            groupBindings: { period: { kind: 'context', slot: 'absent' } } }))
            .toMatchObject({ status: 'selection_required', fields: [{ path: 'period', reasonCode: 'widget_context_missing' }] });
        context = { agents: [] };
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch }))
            .toMatchObject({ status: 'selection_required', fields: [{ path: 'agents', reasonCode: 'widget_context_missing' }] });
        context = { agents: [[42]] };
        expect(await resolver.resolve({ ...request, admission: 'configuration', configurationPatch }))
            .toMatchObject({ status: 'invalid' });
    });
    it('admits followed Usage scope independently of choices while enforcing own pins and missing context', async () => {
        const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'usage_period_summary' })!;
        const query = normalizeUsageQuery({ agents: ['claude'] });
        const bindings = Object.fromEntries(descriptor.inputs!.fields.map(field => [field.path,
            field.contextMode === 'follow' ? { kind: 'context' as const, slot: field.path }
                : { kind: 'value' as const, value: StrictJsonValueSchema.parse(readInputPath(query, field.path)) }]));
        let context = Object.fromEntries(descriptor.inputs!.fields.filter(field => field.contextMode === 'follow')
            .map(field => [field.path, [StrictJsonValueSchema.parse(readInputPath(query, field.path))]]));
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => descriptor, readContext: async () => context,
            readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }),
            // The genuine host options transport is unavailable; the bound page still owns its value.
            resolveOptions: async field => field.path === 'breakdown' ? readUsageGroupByOptions(query.breakdown)
                : { status: 'unavailable', reasonCode: 'inventory_unavailable' },
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer',
            owner: { kind: 'corePage' as const, pageId: 'usage', area: 'main', layoutId: 'overview' } }, instanceId: 'usage' },
            instance: { v: 1 as const, id: 'usage', definition: { kind: 'builtin' as const, id: 'usage_period_summary' }, bindings }, context: {} };
        expect(await resolver.resolve(request)).toMatchObject({ status: 'ready', input: { agents: ['claude'] } });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: { ...bindings,
            agents: { kind: 'value', value: ['claude'] },
        } } })).toMatchObject({ status: 'unavailable', fields: [{ path: 'agents', reasonCode: 'inventory_unavailable' }] });
        context = { ...context, agents: [[]] };
        expect(await resolver.resolve(request)).toMatchObject({ status: 'ready', input: { agents: [] } });
        context = { ...context, agents: [[42]] };
        expect(await resolver.resolve(request)).toMatchObject({ status: 'invalid' });
        delete context.agents;
        expect(await resolver.resolve(request)).toMatchObject({ status: 'selection_required', fields: [{ path: 'agents', reasonCode: 'widget_context_missing' }] });
    });
    it('admits Session targets on core pages through the same exact target check as Home', async () => {
        let readable = true;
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ sessionInputPath: 'session', inputs: { fields: [
                { path: 'session', title: 'Session', widget: 'json', required: true },
            ] } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => readable ? { status: 'valid' } : { status: 'denied', reasonCode: 'widget_session_access_denied' }, resolveOptions: async () => [],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'corePage' as const, pageId: 'usage', area: 'main' } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: consumer },
                bindings: { session: { kind: 'value' as const, value: { serverId: 'home', sessionId: 'selected' } } } }, context: {} };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { session: { serverId: 'home', sessionId: 'selected' } } });
        expect(await resolver.resolve({ ...request, ref: { ...request.ref, surface: { ...request.ref.surface, owner: { kind: 'home' } } } }))
            .toEqual({ status: 'ready', input: { session: { serverId: 'home', sessionId: 'selected' } } });
        readable = false;
        expect(await resolver.resolve(request)).toMatchObject({ status: 'denied', fields: [{ reasonCode: 'widget_session_access_denied' }] });
    });
    it('follows a Session surface address as a UsageQuery ID while retaining independent pins', async () => {
        const instance: WidgetInstanceV1 = { v: 1, id: 'usage-copy', definition: { kind: 'installed', surface: consumer },
            bindings: {
                'query.session': { kind: 'context', slot: 'session' },
                'query.period': { kind: 'value', value: { relative: 'today' } },
                'query.metric': { kind: 'value', value: 'tokens' },
                sessionAddress: { kind: 'context', slot: 'session' },
            } };
        const address = { serverId: 'home', sessionId: 'session-a' };
        const ref: WidgetInstanceRefV1 = { surface: { serverId: 'home', accountId: 'viewer',
            owner: { kind: 'sessionBoard', sessionId: address.sessionId } }, instanceId: instance.id };
        const descriptor: WidgetInputDescriptorV1 = { inputs: { fields: [
            { path: 'query.session', title: 'Session', widget: 'select', required: true,
                inputType: { hostType: 'usageQuery', field: 'session' }, contextMode: 'follow' },
            { path: 'query.period', title: 'Period', widget: 'select', required: true,
                inputType: { hostType: 'usageQuery', field: 'period' } },
            { path: 'query.metric', title: 'Metric', widget: 'select', required: true, contextMode: 'own' },
            { path: 'sessionAddress', title: 'Session address', widget: 'select', required: true,
                inputType: { hostType: 'session' }, contextMode: 'follow' },
        ] } };
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => descriptor,
            readContext: async () => ({ session: [address] }), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        });
        for (const admission of ['configuration', 'execution'] as const) {
            expect(await resolver.resolve({ ref, instance, context: {}, admission })).toEqual({
                status: 'ready', input: { query: { session: address.sessionId, period: { relative: 'today' }, metric: 'tokens' },
                    sessionAddress: address },
            });
        }
        expect(await resolver.resolve({ ref, instance: { ...instance, bindings: { ...instance.bindings,
            'query.session': { kind: 'value', value: address } } }, context: {} })).toMatchObject({
            status: 'invalid', fields: [{ path: 'query.session', reasonCode: 'input_type_value_invalid' }],
        });
    });
    it('retains declared static options when admitting a host app-read input', async () => {
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'query', title: 'Usage', widget: 'json',
                required: true, inputType: { hostType: 'usageQuery' }, options: [{ value: { metric: 'cost' }, label: 'Cost' }] }] } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }),
            readInputType: async () => { throw new Error('Host values are not plugin identities'); },
            resolveOptions: async () => { throw new Error('Static options need no Resource'); },
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'builtin' as const, id: 'usage' },
                bindings: { query: { kind: 'value' as const, value: { metric: 'tokens' } } } }, context: {} };
        expect(await resolver.resolve(request)).toMatchObject({ status: 'invalid', fields: [{ path: 'query', reasonCode: 'widget_input_option_unavailable' }] });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: {
            query: { kind: 'value', value: { metric: 'cost' } },
        } } })).toEqual({ status: 'ready', input: { query: { metric: 'cost' } } });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: {
            query: { kind: 'value', value: { metric: 'cost', accountId: 'forged' } },
        } } })).toMatchObject({ status: 'invalid', fields: [{ path: 'query', reasonCode: 'input_type_value_invalid' }] });
    });
    it('validates host Workspace values without discovering a plugin type or inventing options', async () => {
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'checkout', title: 'Checkout', widget: 'json',
                required: true, inputType: { hostType: 'workspace' } }] } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }),
            readInputType: async () => { throw new Error('Host values are not plugin identities'); },
            resolveOptions: async () => { throw new Error('Workspace schema does not declare an options inventory'); },
        });
        const checkout = { id: 'checkout', serverId: 'home', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 };
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'project' as const, projectId: 'project' } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'builtin' as const, id: 'project_code' },
                bindings: { checkout: { kind: 'value' as const, value: checkout } } }, context: {} };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { checkout } });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: {
            checkout: { kind: 'value', value: { ...checkout, rootPath: 42 } },
        } } })).toMatchObject({ status: 'invalid', fields: [{ path: 'checkout', reasonCode: 'input_type_value_invalid' }] });
    });
    it('follows group pins before surface context while keeping child pins and exact target admission', async () => {
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'session', title: 'Session', widget: 'json', required: true }] } }),
            readContext: async () => ({ session: [{ serverId: 'home', sessionId: 'surface' }] }),
            readGroupBindings: async () => ({ session: { kind: 'value', value: { serverId: 'home', sessionId: 'group' } } }),
            readViewerValues: async () => ({ values: {} }),
            validateValue: async (_field, value) => typeof value === 'object' && value !== null && !Array.isArray(value) && value.sessionId === 'denied'
                ? { status: 'denied', reasonCode: 'widget_session_access_denied' } : { status: 'valid' },
            resolveOptions: async () => [],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'builtin' as const, id: 'changes' },
                bindings: { session: { kind: 'context' as const, slot: 'session' } } }, context: {} };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { session: { serverId: 'home', sessionId: 'group' } } });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: {
            session: { kind: 'value', value: { serverId: 'home', sessionId: 'child' } },
        } } })).toEqual({ status: 'ready', input: { session: { serverId: 'home', sessionId: 'child' } } });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: {
            session: { kind: 'value', value: { serverId: 'home', sessionId: 'denied' } },
        } } })).toMatchObject({ status: 'denied' });
    });
    it('inherits only a declared viewer purpose and never falls back from a missing group context slot', async () => {
        let group = { connection: { kind: 'viewer' as const, purpose: 'read' } };
        const selected = { service, accountId: 'mine' };
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ ...viewerDescriptor, inputs: { fields: viewerDescriptor.inputs!.fields.filter(field => field.path === 'connection') },
                inputSchema: { type: 'object', properties: { connection: viewerDescriptor.inputSchema!.properties!.connection! }, required: ['connection'], additionalProperties: false } }),
            readContext: async () => ({ connection: [selected] }), readGroupBindings: async () => group,
            readViewerValues: async request => ({ values: request.instance.bindings.connection?.kind === 'viewer' ? { connection: selected } : {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: consumer },
                bindings: { connection: { kind: 'context' as const, slot: 'connection' } } }, context: {}, admission: 'configuration' as const };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: {} });
        group = { connection: { kind: 'viewer', purpose: 'forged' } };
        expect(await resolver.resolve(request)).toMatchObject({ status: 'unavailable', fields: [{ reasonCode: 'widget_viewer_purpose_undeclared' }] });
        const missing = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'session', title: 'Session', widget: 'json', required: true }] } }),
            readContext: async () => ({ session: ['surface'] }), readGroupBindings: async () => ({ session: { kind: 'context', slot: 'missing' } }),
            readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        });
        expect(await missing.resolve({ ...request, instance: { ...request.instance, bindings: { session: { kind: 'context', slot: 'session' } } } }))
            .toMatchObject({ status: 'selection_required', fields: [{ reasonCode: 'widget_context_missing' }] });
    });
    it('refuses an own-context binding before a group can replace it with confidential viewer values', async () => {
        const selected = { service, accountId: 'mine' };
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ ...viewerDescriptor, inputs: { fields: [{ ...viewerDescriptor.inputs!.fields[0]!, contextMode: 'own' }] },
                inputSchema: { type: 'object', properties: { connection: viewerDescriptor.inputSchema!.properties!.connection! },
                    required: ['connection'], additionalProperties: false } }),
            readContext: async () => ({}), readGroupBindings: async () => ({ connection: { kind: 'viewer', purpose: 'read' } }),
            readViewerValues: async request => ({ values: request.instance.bindings.connection?.kind === 'viewer' ? { connection: selected } : {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [{ value: selected }],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: consumer },
                bindings: { connection: { kind: 'context' as const, slot: 'connection' } } }, context: {} };
        expect(await resolver.resolve(request)).toMatchObject({ status: 'invalid', fields: [{ path: 'connection', reasonCode: 'widget_context_binding_forbidden' }] });
        expect(request.instance.bindings.connection).toEqual({ kind: 'context', slot: 'connection' });
    });
    it('admits viewer configuration from its current Resource declaration without an author connection', async () => {
        let resources = [{ id: consumer.localId, pluginId: consumer.pluginId, resourceKind: 'config' as const, scope: 'global' as const,
            connectedAccountPurposes: [{ purpose: 'read', serviceRefs: [service] }] }];
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ ...viewerDescriptor, resourceDeclarations: resources }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [{ value: 'current' }],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'project' as const, projectId: 'project' } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: consumer.pluginId, localId: 'widget' } },
                bindings: { connection: { kind: 'viewer' as const, purpose: 'read' }, choice: { kind: 'value' as const, value: 'current' } } }, context: {} };
        expect(await resolver.resolve({ ...request, admission: 'configuration' })).toEqual({ status: 'ready', input: { choice: 'current' } });
        expect(await resolver.resolve({ ...request, admission: 'execution' })).toMatchObject({ status: 'selection_required' });
        expect(await resolver.resolve({ ...request, admission: 'configuration', instance: { ...request.instance,
            bindings: { ...request.instance.bindings, connection: { kind: 'viewer', purpose: 'forged' } } } }))
            .toMatchObject({ status: 'unavailable', fields: [{ path: 'connection', reasonCode: 'widget_viewer_purpose_undeclared' }] });
        resources = [];
        expect(await resolver.resolve({ ...request, admission: 'configuration' }))
            .toMatchObject({ status: 'unavailable', fields: [{ path: 'connection', reasonCode: 'widget_viewer_purpose_authority_unavailable' }] });
    });
    it('asks the options owner about the picked value so a source need not list its whole inventory', async () => {
        const asked: (readonly JsonValue[])[] = [];
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ ...viewerDescriptor, inputs: { fields: [viewerDescriptor.inputs!.fields[1]!] },
                inputSchema: { type: 'object', properties: { choice: { type: 'string', minLength: 2 } }, required: ['choice'], additionalProperties: false } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }),
            resolveOptions: async (_field, _input, _request, values) => { asked.push(values); return [{ value: 'current' }]; },
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: consumer.pluginId, localId: 'widget' } },
                bindings: { choice: { kind: 'value' as const, value: 'current' } } }, context: {} };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { choice: 'current' } });
        expect(asked).toEqual([['current']]);
    });
    it('admits declared viewer intent without a connection only for configuration, preserving execution and other value admission', async () => {
        const { resolver, removeResource, setDescriptor } = createUnconnectedViewerWidgetResolver();
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'sessionBoard' as const, sessionId: 'shared' } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: consumer.pluginId, localId: 'widget' } },
                bindings: { connection: { kind: 'viewer' as const, purpose: 'read' }, choice: { kind: 'value' as const, value: 'current' } } }, context: {} };
        expect(await resolver.resolve({ ...request, admission: 'configuration' })).toEqual({ status: 'ready', input: { choice: 'current' } });
        expect(await resolver.resolve(request)).toMatchObject({ status: 'selection_required', fields: [{ path: 'connection', reasonCode: 'widget_viewer_connection_missing' }] });
        expect(await resolver.resolve({ ...request, admission: 'configuration', instance: { ...request.instance,
            bindings: { ...request.instance.bindings, choice: { kind: 'value', value: 'stale' } } } }))
            .toMatchObject({ status: 'invalid', fields: [{ path: 'choice', reasonCode: 'widget_input_option_unavailable' }] });
        expect(await resolver.resolve({ ...request, admission: 'configuration', instance: { ...request.instance,
            bindings: { ...request.instance.bindings, choice: { kind: 'value', value: 'x' } } } }))
            .toMatchObject({ status: 'invalid', fields: expect.arrayContaining([{ path: 'choice', status: 'invalid', reasonCode: 'widget_input_schema_invalid' }]) });
        expect(await resolver.resolve({ ...request, admission: 'configuration', instance: { ...request.instance,
            bindings: { ...request.instance.bindings, connection: { kind: 'viewer', purpose: 'forged' } } } }))
            .toMatchObject({ status: 'unavailable', fields: [{ path: 'connection', reasonCode: 'widget_viewer_purpose_undeclared' }] });
        setDescriptor({ ...viewerDescriptor, inputSchema: { ...viewerDescriptor.inputSchema!, properties: {
            ...viewerDescriptor.inputSchema!.properties, connection: { type: 'string' },
        } } });
        expect(await resolver.resolve({ ...request, admission: 'configuration' }))
            .toMatchObject({ status: 'unavailable', fields: [{ path: 'connection', reasonCode: 'widget_viewer_purpose_undeclared' }] });
        setDescriptor(viewerDescriptor);
        removeResource();
        expect(await resolver.resolve({ ...request, admission: 'configuration' }))
            .toMatchObject({ status: 'unavailable', fields: [{ path: 'connection', reasonCode: 'widget_viewer_purpose_undeclared' }] });
    });
    it('defers nested viewer leaves across schema arms without exempting their required siblings', async () => {
        const { resolver, setDescriptor } = createUnconnectedViewerWidgetResolver();
        const connectionSchema = viewerDescriptor.inputSchema!.properties!.connection!;
        const arm = (choice: string) => ({ type: 'object' as const, properties: {
            credentials: { type: 'object' as const, properties: { connection: connectionSchema }, required: ['connection'], additionalProperties: false },
            choice: { type: 'string' as const, const: choice },
        }, required: ['credentials', 'choice'], additionalProperties: false });
        const descriptor = { ...viewerDescriptor, connectedAccountPurposeBindings: [{ path: 'credentials.connection', purpose: 'read', consumer }],
            inputs: { fields: viewerDescriptor.inputs!.fields.map(field => field.path === 'connection' ? { ...field, path: 'credentials.connection' } : field) },
            inputSchema: { oneOf: [arm('current'), arm('other')] } };
        setDescriptor(descriptor);
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'sessionBoard' as const, sessionId: 'shared' } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: consumer.pluginId, localId: 'widget' } },
                bindings: { 'credentials.connection': { kind: 'viewer' as const, purpose: 'read' }, choice: { kind: 'value' as const, value: 'current' } } },
            context: {}, admission: 'configuration' as const };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { choice: 'current' } });
        setDescriptor({ ...descriptor, inputSchema: { ...arm('current'), properties: { ...arm('current').properties,
            credentials: { type: 'object', properties: { connection: connectionSchema, region: { type: 'string' } }, required: ['connection', 'region'], additionalProperties: false },
        } } });
        expect(await resolver.resolve(request)).toEqual({ status: 'invalid', fields: [
            { path: '', status: 'invalid', reasonCode: 'widget_input_schema_invalid' },
        ] });
    });
    it('does not treat empty host purpose facts as admission of a Resource declaration', async () => {
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => viewerDescriptor, readContext: async () => ({}),
            // A host with no available current-viewer profile cannot produce purpose-authority facts.
            readViewerValues: async () => ({ values: {} }), validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [{ value: 'current' }],
        });
        expect(await resolver.resolve({ ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' } }, instanceId: 'copy' },
            instance: { v: 1, id: 'copy', definition: { kind: 'installed', surface: { pluginId: consumer.pluginId, localId: 'widget' } },
                bindings: { connection: { kind: 'viewer', purpose: 'read' }, choice: { kind: 'value', value: 'current' } } }, context: {}, admission: 'configuration' }))
            .toMatchObject({ status: 'unavailable', fields: [{ path: 'connection', reasonCode: 'widget_viewer_purpose_authority_unavailable' }] });
    });
    it('can save viewer intent when exclusive schema arms distinguish future viewer values', async () => {
        const { resolver, setDescriptor, connect } = createUnconnectedViewerWidgetResolver();
        const inputSchema = { oneOf: ['first', 'second'].map(accountId => ({ ...viewerDescriptor.inputSchema!,
            allOf: [{ properties: { connection: { properties: { accountId: { const: accountId } } } } }],
        })) };
        setDescriptor({ ...viewerDescriptor, inputSchema });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'sessionBoard' as const, sessionId: 'shared' } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: consumer.pluginId, localId: 'widget' } },
                bindings: { connection: { kind: 'viewer' as const, purpose: 'read' }, choice: { kind: 'value' as const, value: 'current' } } },
            context: {}, admission: 'configuration' as const };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { choice: 'current' } });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: { ...request.instance.bindings, choice: { kind: 'value', value: 'x' } } } }))
            .toMatchObject({ status: 'invalid', fields: expect.arrayContaining([{ path: 'choice', status: 'invalid', reasonCode: 'widget_input_schema_invalid' }]) });
        const selected = connect('first');
        expect(await resolver.resolve({ ...request, admission: 'execution' })).toEqual({ status: 'ready', input: { connection: selected, choice: 'current' } });
        connect('outside');
        expect(await resolver.resolve({ ...request, admission: 'execution' })).toMatchObject({ status: 'invalid', fields: expect.arrayContaining([
            { path: 'connection', status: 'invalid', reasonCode: 'widget_input_schema_invalid' },
        ]) });
        setDescriptor({ ...viewerDescriptor, inputSchema: { ...viewerDescriptor.inputSchema!, oneOf: [
            { properties: { choice: { const: 'current' } } }, { properties: { choice: { minLength: 7 } } },
        ] } });
        // This union is about a saved literal, so its exclusive contract still rejects overlapping arms.
        const refused = await resolver.resolve(request);
        expect(WidgetBindingResolutionV1Schema.parse(refused)).toEqual({ status: 'invalid', fields: [
            { path: '', status: 'invalid', reasonCode: 'widget_input_schema_invalid' },
        ] });
    });
    it('rechecks a personal connection pin against current options even during configuration', async () => {
        const pin = { service: { pluginId: 'com.acme', localId: 'cloud' }, accountId: 'mine' };
        let available = true;
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'connection', title: 'Connection', widget: 'select', connectedAccountOptions: true }] } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }),
            // The host's current inventory is the boundary; configuration uses the real option admission owner.
            resolveOptions: async () => available ? [{ value: pin }] : [],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: 'com.acme', localId: 'widget' } },
                bindings: { connection: { kind: 'value' as const, value: pin } } }, context: {}, admission: 'configuration' as const };
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { connection: pin } });
        available = false;
        expect(await resolver.resolve(request)).toMatchObject({ status: 'invalid', fields: [{ reasonCode: 'widget_input_option_unavailable' }] });
    });
    it('validates typed pins even when a picker declares no options Resource', async () => {
        const inputType = { pluginId: 'com.acme.inputs', localId: 'repository' };
        const ports = {
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'repository', title: 'Repository', widget: 'select' as const, inputType }] } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' as const }),
            resolveOptions: async () => [],
            readInputType: async () => ({ identity: inputType, occurrenceId: 'current', definition: {
                id: inputType.localId, title: 'Repository', semantic: 'repository', valueSchema: { type: 'object' as const,
                    properties: { repositoryId: { type: 'string' as const } }, required: ['repositoryId'], additionalProperties: false },
            } }),
        };
        const resolver = createWidgetActionInputResolverV1(ports);
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: 'com.acme', localId: 'widget' } },
                bindings: { repository: { kind: 'value' as const, value: { repositoryId: 42 } } } }, context: {} };
        expect(await resolver.resolve(request)).toMatchObject({ status: 'invalid', fields: [{ path: 'repository', reasonCode: 'input_type_value_invalid' }] });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance,
            bindings: { repository: { kind: 'value', value: { repositoryId: 'repo' } } } } }))
            .toEqual({ status: 'ready', input: { repository: { repositoryId: 'repo' } } });
    });
    it('defers viewer values even when connected while still validating unrelated dynamic values', async () => {
        const selected = { service: { pluginId: 'acme.metrics', localId: 'cloud' }, accountId: 'mine' };
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ ...viewerDescriptor, connectedAccountPurposeBindings: [{ path: 'connection', purpose: 'metrics', consumer }] }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: { connection: selected } }),
            validateValue: async (field, _value, request) => field.path === 'connection' && request.admission !== 'configuration'
                ? { status: 'unavailable', reasonCode: 'widget_viewer_purpose_authority_unavailable' } : { status: 'valid' },
            // A private metadata choice has no credential options source. The other source is real current admission.
            resolveOptions: async field => field.path === 'connection'
                ? { status: 'unavailable', reasonCode: 'credential_picker_unavailable' } : [{ value: 'current' }],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: 'acme.metrics', localId: 'widget' } },
                bindings: { connection: { kind: 'viewer' as const, purpose: 'metrics' }, choice: { kind: 'value' as const, value: 'stale' } } }, context: {} };
        expect(await resolver.resolve({ ...request, admission: 'configuration' })).toEqual({ status: 'invalid',
            fields: [{ path: 'choice', status: 'invalid', reasonCode: 'widget_input_option_unavailable' }] });
        expect(await resolver.resolve({ ...request, instance: { ...request.instance, bindings: { ...request.instance.bindings, choice: { kind: 'value', value: 'current' } } }, admission: 'configuration' }))
            .toEqual({ status: 'ready', input: { choice: 'current' } });
        expect(await resolver.resolve(request)).toMatchObject({ fields: expect.arrayContaining([{ path: 'connection', status: 'unavailable', reasonCode: 'widget_viewer_purpose_authority_unavailable' }]) });
    });
    it('uses only the current viewer purpose selection, never an instance override supplied by a caller', async () => {
        const stored = { service: { pluginId: 'acme.metrics', localId: 'cloud' }, accountId: 'old' };
        const chosen = { ...stored, accountId: 'new' };
        let values: Record<string, typeof stored> = { connection: stored };
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'connection', title: 'Connection', widget: 'json', required: true }] },
                inputSchema: { type: 'object', properties: { connection: { type: 'object' } }, required: ['connection'], additionalProperties: false } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values }),
            validateValue: async () => ({ status: 'valid' }), resolveOptions: async () => [],
        });
        const request = { ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' as const } }, instanceId: 'copy' },
            instance: { v: 1 as const, id: 'copy', definition: { kind: 'installed' as const, surface: { pluginId: 'acme.metrics', localId: 'widget' } },
                bindings: { connection: { kind: 'viewer' as const, purpose: 'metrics' } } }, context: {} };
        // A stale JavaScript caller may still supply the removed field; it cannot influence authority.
        const overridden = { ...request, viewerValues: { connection: chosen } };
        const cleared = { ...request, viewerValues: {} };
        expect(await resolver.resolve(overridden)).toEqual({ status: 'ready', input: { connection: stored } });
        expect(await resolver.resolve(cleared)).toEqual({ status: 'ready', input: { connection: stored } });
        expect(await resolver.resolve(request)).toEqual({ status: 'ready', input: { connection: stored } });
        values = {};
        expect(await resolver.resolve(overridden))
            .toMatchObject({ status: 'selection_required', fields: [{ path: 'connection', reasonCode: 'widget_viewer_selection_missing' }] });
    });
    it('denies a hidden bound value before exposing executable input', async () => {
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [
                { path: 'enabled', title: 'Enabled', widget: 'boolean' },
                { path: 'connection', title: 'Connection', widget: 'json', visibleWhen: { op: 'truthy', path: 'enabled' } },
            ] } }),
            readContext: async () => ({}), readViewerValues: async () => ({ values: {} }),
            validateValue: async field => field.path === 'connection'
                ? { status: 'denied', reasonCode: 'connection_access_denied' } : { status: 'valid' },
            resolveOptions: async () => [],
        });
        expect(await resolver.resolve({
            ref: { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' } }, instanceId: 'copy' },
            instance: { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'checks' }, bindings: {
                enabled: { kind: 'value', value: false }, connection: { kind: 'value', value: { service: { pluginId: 'com.acme', localId: 'cloud' }, accountId: 'revoked' } },
            } }, context: {},
        })).toMatchObject({ status: 'denied', fields: [{ path: 'connection', reasonCode: 'connection_access_denied' }] });
    });
    it('rechecks a structured pin and never rebinds it to an available context candidate', async () => {
        const pin = { serverId: 'home', sessionId: 'B' };
        const alternate = { serverId: 'home', sessionId: 'A' };
        let inventory = [pin, alternate];
        const resolver = createWidgetActionInputResolverV1({
            readDescriptor: async () => ({ inputs: { fields: [{ path: 'enabled', title: 'Enabled', widget: 'boolean' },
                { path: 'session', title: 'Session', widget: 'select', required: true, visibleWhen: { op: 'truthy', path: 'enabled' },
                optionsSourceId: 'sessions' }] }, inputSchema: { type: 'object', properties: { enabled: { type: 'boolean' }, session: { type: 'object',
                    properties: { serverId: { type: 'string' }, sessionId: { type: 'string' } }, required: ['serverId', 'sessionId'], additionalProperties: false } },
                    additionalProperties: false } }),
            readContext: async () => ({ session: [alternate] }),
            readViewerValues: async () => ({ values: {} }),
            validateValue: async () => ({ status: 'valid' }),
            // Current host inventory is the external authority boundary; all binder/schema/options logic stays real.
            resolveOptions: async () => inventory.map(value => ({ value })),
        });
        const ref: WidgetInstanceRefV1 = { surface: { serverId: 'home', accountId: 'viewer', owner: { kind: 'home' } }, instanceId: 'copy' };
        const instance: WidgetInstanceV1 = { v: 1, id: 'copy', definition: { kind: 'builtin', id: 'checks' },
            bindings: { enabled: { kind: 'value', value: false }, session: { kind: 'value', value: pin } } };
        expect(await resolver.resolve({ ref, instance: { ...instance, bindings: { enabled: instance.bindings.enabled! } }, context: {} }))
            .toEqual({ status: 'ready', input: { enabled: false } });
        expect(await resolver.resolve({ ref, instance, context: {} })).toEqual({ status: 'ready', input: { enabled: false, session: pin } });
        inventory = [alternate];
        expect(await resolver.resolve({ ref, instance, context: {} })).toMatchObject({ status: 'invalid',
            fields: [{ path: 'session', reasonCode: 'widget_input_option_unavailable' }] });
        expect(instance.bindings.session).toEqual({ kind: 'value', value: pin });
    });
});
