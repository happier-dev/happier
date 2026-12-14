import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { UsageActionInputById, UsageActionResultById, WidgetsActionInputById } from '@happier-dev/plugin-sdk/actions';
import { USAGE_QUERY_INPUT_FIELDS, type PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { PUBLIC_TOOLCHAIN_SCAFFOLD_BINDINGS_V1 } from '@happier-dev/plugin-sdk/ui/build';

/** An external widget consumes the host input type, not a plugin-owned query schema or picker. */
export const manifest = {
    schemaVersion: 2,
    id: 'acme.usage-query',
    version: '1.0.0',
    displayName: 'Usage query authoring example',
    runtime: { apiVersion: Number(PUBLIC_TOOLCHAIN_SCAFFOLD_BINDINGS_V1.toolchain.runtime) as 1 },
    contributes: { ui: {
        views: [{
            id: 'usage', container: 'widget', target: { kind: 'app' }, renderer: 'usage-summary', title: 'Usage',
            sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
            inputs: { fields: USAGE_QUERY_INPUT_FIELDS.map(field => ({ ...field, path: `query.${field.path}` })) },
            // Only the widget's envelope is author-owned; UsageQuery validation stays with the host.
            inputSchema: { type: 'object', properties: { query: { type: 'object' } },
                required: ['query'], additionalProperties: false },
        }],
        renderers: [{ id: 'usage-summary', kind: 'declarative',
            root: { kind: 'status', label: 'Usage', value: 'Waiting for admitted usage.' } }],
    } },
} satisfies PluginManifest;

/** Pin the period and presentation while independently following the current host scope. */
export const bindings = {
    'query.period': { kind: 'value', value: { startMs: 1790812800000, endMs: 1790899200000 } },
    'query.agents': { kind: 'context', slot: 'agents' },
    'query.machines': { kind: 'context', slot: 'machines' },
    'query.projects': { kind: 'context', slot: 'projects' },
    'query.sources': { kind: 'context', slot: 'sources' },
    'query.session': { kind: 'context', slot: 'session' },
    'query.costBasis': { kind: 'context', slot: 'costBasis' },
    'query.metric': { kind: 'value', value: 'cost' },
    'query.breakdown': { kind: 'value', value: ['model'] },
} satisfies WidgetsActionInputById['widgets.item.add']['instance']['bindings'];

/** Invalidation carries no usage bytes; readers use the same admitted host-read reference. */
export function watchUsage(
    host: Pick<PluginUiHostApi, 'watchResource'>,
    query: UsageActionInputById['usage.query']['queries'][number] & JsonValue,
    listener: Parameters<PluginUiHostApi['watchResource']>[1],
    options?: Parameters<PluginUiHostApi['watchResource']>[2],
): ReturnType<PluginUiHostApi['watchResource']> {
    return host.watchResource({ hostRead: 'usage.query', input: { queries: [query] } }, listener, options);
}

/** Join an Action reply's Work allocations to the admitted accounting rows. */
export function readWorkAllocations(slice: UsageActionResultById['usage.query']['results'][number]) {
    const contributions = new Map(slice.accounting?.contributions?.map(row => [row.id, row] as const));
    const join = <T extends { contributionId: string }>(rows: T[] = []) =>
        rows.map(allocation => ({ allocation, contribution: contributions.get(allocation.contributionId) }));
    return {
        sessionDetailOmitted: slice.incomplete?.omittedSections.includes('workSessionDetail') ?? false,
        pullRequests: join(slice.work?.allocations),
        branches: join(slice.work?.branchAllocations),
    };
}
