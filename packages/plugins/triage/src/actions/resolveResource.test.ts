import { resolveGithubResourceEntry } from '../../../scm-github/src/triage/resourceLinks.js';
import { GITHUB_REPOSITORY_RESPONSE } from '../../../scm-github/src/triage/__fixtures__/githubResponses.js';
import { createStubGithubTransport, createTestGithubApiClient, fixedClock } from '../../../scm-github/src/triage/testkit/githubTriage.test-support.js';
import { expect, it, vi } from 'vitest';
import { definePlugin, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TriageSourcesContributionProtocolV1, type TriageResolveResourceResultV1 } from '@happier-dev/triage-protocol/v1';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../manifest.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, TriageResolveResourceActionResultV1Schema } from './resolveResourceProtocol.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, TriageReadEntryDetailResultV1Schema } from './entryDetailProtocol.js';
import { getActionDefinitionForCatalogSurface, listActionDefinitionsForCatalogSurface, searchActionDefinitionSummaries } from '@happier-dev/protocol/actions/actionCatalog';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1 } from './entrySessionProtocol.js';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { readIndexedBundledDeclarationManifest } from '../../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';

const fixture = createTriageSourceV1Fixture();
const resource = { kind: 'pullRequest' as const, url: 'https://github.com/octo/repo/pull/17' };

async function withSource(mode: 'plain' | 'e2ee', run: (input: Readonly<{
    plugin: PluginTestkit;
    requests: readonly ReturnType<typeof protocol.operations.resolveResource.declaration.input.schema.parse>[];
    seed: (index: number, lifecycle?: 'active' | 'retired', admitted?: boolean, accountId?: string) => void;
    answer: (resolve: (input: ReturnType<typeof protocol.operations.resolveResource.declaration.input.schema.parse>, signal: AbortSignal) => Promise<TriageResolveResourceResultV1>) => void;
}>) => Promise<void>, requiresMachine = false) {
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: mode });
    const configured = fixture.configuredInstance;
    const source = configured.instance.source;
    const requests: ReturnType<typeof protocol.operations.resolveResource.declaration.input.schema.parse>[] = [];
    let resolve = async (_input: ReturnType<typeof protocol.operations.resolveResource.declaration.input.schema.parse>, _signal: AbortSignal): Promise<TriageResolveResourceResultV1> => ({
        kind: 'resolved', localRef: fixture.getInput.localRef,
        locator: fixture.getResult.kind === 'present' ? fixture.getResult.locator : {},
    });
    const definition = definePlugin({ id: source.pluginId, version: '0.0.0', actions: {
        discover: { title: 'Discover', surfaces: protocol.operations.listInstances.declaration.surfaces,
            inputSchema: protocol.operations.listInstances.declaration.input.schema, resultSchema: protocol.operations.listInstances.declaration.resultSchema,
            run: async () => fixture.listInstancesResult },
        scan: { title: 'Scan', surfaces: protocol.operations.scan.declaration.surfaces,
            inputSchema: protocol.operations.scan.declaration.input.schema, resultSchema: protocol.operations.scan.declaration.resultSchema,
            run: async () => { throw new Error('URL resolution must not scan'); } },
        get: { title: 'Get', surfaces: protocol.operations.get.declaration.surfaces,
            inputSchema: protocol.operations.get.declaration.input.schema, resultSchema: protocol.operations.get.declaration.resultSchema,
            run: async () => { throw new Error('URL resolution must not get an invented identity'); } },
        resolve: { title: 'Resolve resource', surfaces: protocol.operations.resolveResource.declaration.surfaces,
            ...(requiresMachine ? { execution: { target: 'daemon' as const } } : {}),
            inputSchema: protocol.operations.resolveResource.declaration.input.schema, resultSchema: protocol.operations.resolveResource.declaration.resultSchema,
            run: async (input, context) => {
                expect(context.surface).toBe('plugin');
                requests.push(input);
                return resolve(input, context.signal);
            } },
    }, ui: { renderers: [{ id: 'detail', kind: 'declarative', root: { kind: 'text', text: 'Source detail' } }] },
    contributesTo: { 'happier.triage': { sources: { [source.localId]: protocol.contribute({ descriptor: fixture.descriptor,
        operations: { listInstances: protocol.operations.listInstances.bind('discover'), scan: protocol.operations.scan.bind('scan'),
            get: protocol.operations.get.bind('get'), resolveResource: protocol.operations.resolveResource.bind('resolve') },
        surfaces: { detail: { renderer: 'detail' } },
    }) } } } });
    const contributor = await createPluginTestkit({
        manifest: definition.manifest, module: definition,
        ...(requiresMachine ? { resolveCurrentPluginMaterializationRef: () => null } : {}),
    });
    let plugin!: PluginTestkit;
    // The SDK fixture owns real admitted handles and dispatch. Supply only the
    // descriptor semantics its host snapshot omits, plus Account persistence.
    const targetedContributions = { observeForSelf: () => ({
        readCurrent: async () => {
            const snapshot = plugin.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
            return { ...snapshot, contributions: snapshot.contributions.map(entry => ({ ...entry, descriptor: fixture.descriptor })) };
        }, dispose: () => {},
    }) } as unknown as PluginServices['targetedContributions'];
    try {
        plugin = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: {
            ...TRIAGE_PLUGIN,
            activateAccount(api) {
                TRIAGE_PLUGIN.activateAccount({ ...api, actions: { register(id, handler, registrationOptions) {
                    api.actions.register(id, (input, context) => handler(input, {
                        ...context, services: { ...context.services, targetedContributions },
                    }), registrationOptions);
                } } });
            },
        }, targetedContributionContributors: [contributor], services: {
                storage: { account: { collection: (definition: { id: string }) => {
                    if (definition.id === 'source-instances') return collections.sourceInstances;
                    if (definition.id === 'session-links') return collections.sessionLinks;
                    if (definition.id === 'user-marks') return collections.userMarks;
                    throw new Error(`Unexpected Collection ${definition.id}`);
                } } } as unknown as PluginServices['storage'],
            } });
        await run({ plugin, requests, answer: next => { resolve = next; }, seed: (index, lifecycle = 'active', admitted = true, accountId) => {
            const instance = { ...configured.instance, sourceInstanceId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
                source: admitted ? source : { pluginId: 'example.unadmitted', localId: 'source' } };
            control.sourceInstances.seed(toCorpusStoredValue({
                instanceTag: String(index).padStart(43, 'a'), sourceQualifiedId: `${instance.source.pluginId}/${instance.source.localId}`,
                lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE[lifecycle], configuredAtMs: index, configured: { ...configured, instance,
                    ...(accountId && 'account' in configured.binding ? { binding: { ...configured.binding,
                        account: { ...configured.binding.account, accountId } } } : {}),
                },
            }));
        } });
    } finally { await plugin?.dispose(); await contributor.dispose(); }
}

const protocol = TriageSourcesContributionProtocolV1;

it.each([
    { query: 'pin issue', localId: TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 },
    { query: 'non-secret configuration', localId: TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 },
])('discovers the existing entry handoff from "$query"', ({ query, localId }) => {
    // Search beside the published provider catalog so provider mutations cannot
    // crowd the exact-entry prerequisite out of the first discovery page.
    const github = PluginManifestV2Schema.parse(readIndexedBundledDeclarationManifest(new URL(
        '../../../../../apps/cli/assets/bundled-plugin-manifests/scm-github.json', import.meta.url,
    )));
    const envelope = getActionDefinitionForCatalogSurface({ id: 'action.spec.search', surface: 'agent' })!;
    const definitions = [PLUGIN_MANIFEST, github].flatMap(manifest => manifest.contributes.actions.filter(action => action.surfaces.includes('agent')).map(action => ({
        ...envelope,
        id: formatQualifiedPluginActionId({ pluginId: manifest.id, localId: action.id }),
        title: resolvePluginLocalizedStringV2Text(action.title),
        description: action.description === undefined ? null : resolvePluginLocalizedStringV2Text(action.description),
    })));
    const results = searchActionDefinitionSummaries([
        ...listActionDefinitionsForCatalogSurface({ surface: 'agent' }), ...definitions,
    ], { query, limit: 10 });
    expect(results.map(action => action.id)).toContain(formatQualifiedPluginActionId({
        pluginId: PLUGIN_MANIFEST.id, localId,
    }));
}, 60_000); // The first case parses the whole Action catalogue and GitHub manifest cold; nothing here waits.

it.each([
    { localId: TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, kinds: { pullRequestForSession: 'Pull request', conversationAmongLinks: 'Links' },
        fields: ['resource', 'configuredOrder', 'reference', 'sessionId', 'links'] },
    { localId: TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1, kinds: { resolvedPullRequestForSession: 'Pull request' },
        fields: ['request', 'sessionId', 'entryRef', 'comparisonSource'] },
])('names every kind $localId can be given and keeps its other fields', ({ localId, kinds, fields }) => {
    const action = PLUGIN_MANIFEST.contributes.actions.find(entry => entry.id === localId);
    const shown = normalizePluginActionInputHintsV2(action?.inputHints, action?.inputSchema ?? undefined)?.fields ?? [];
    const kind = shown.find(field => field.path === 'kind');
    expect(kind?.widget).toBe('select');
    expect(Object.fromEntries((kind?.options ?? []).map(option => [option.value, option.label]))).toEqual(kinds);
    expect(shown.map(field => field.path)).toEqual(expect.arrayContaining(fields));
});

it.each(['plain', 'e2ee'] as const)('resolves a URL through agent admission in a %s Account, without a mounted page', async mode => {
    const action = PLUGIN_MANIFEST.contributes.actions.find(entry => entry.id === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1);
    expect(action, 'the URL read must be declared for agent callers').toBeDefined();
    if (!action) throw new Error('Missing URL resolution Action');
    expect(action.execution.target).toBe('account');
    expect(action.surfaces).toEqual(expect.arrayContaining(['ui', 'agent', 'mcp', 'cli']));
    await withSource(mode, async ({ plugin, seed, requests }) => {
        seed(1);
        const sourceInstance = { ...fixture.configuredInstance.instance, sourceInstanceId: '00000000-0000-4000-8000-000000000001' };
        const resolved = TriageResolveResourceActionResultV1Schema.parse(await plugin.invokeAction(action.id, { v: 1, resource }, { surface: 'agent' }));
        expect(resolved).toEqual({
            kind: 'resolved', sourceInstance,
            entryRef: { source: sourceInstance.source, ...fixture.getInput.localRef },
            locator: fixture.getResult.kind === 'present' ? fixture.getResult.locator : {},
        });
        expect(requests).toEqual([{ v: 1, instance: { ...fixture.configuredInstance, instance: sourceInstance }, resource }]);
        if (resolved.kind !== 'resolved') throw new Error('Expected exact URL resolution');
        const detail = TriageReadEntryDetailResultV1Schema.parse(await plugin.invokeAction(TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, {
            v: 1, entryRef: resolved.entryRef,
            sourceInstanceId: resolved.sourceInstance.sourceInstanceId,
        }, { surface: 'agent' }));
        expect(detail).toMatchObject({ kind: 'read', instance: { ...fixture.configuredInstance, instance: sourceInstance } });
    });
});

it('prefers the enrolled instance only within the configured account and otherwise uses configured order', async () => {
    await withSource('plain', async ({ plugin, seed, requests }) => {
        seed(1);
        seed(2, 'active', true, 'enrolled-account');
        seed(3, 'retired', true, 'retired-account');
        const { instance: { source }, binding } = fixture.configuredInstance;
        if (!('account' in binding)) throw new Error('Expected a connected Account binding');
        const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
        const resolve = (accountId: string) => plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, {
            v: 1, resource, configuredOrder: { source, preferredAccount: { ...binding.account, accountId } },
        }, { surface: 'agent' });
        expect(await resolve('enrolled-account')).toMatchObject({ kind: 'resolved', configured: { instance: { sourceInstanceId: id(2) } } });
        expect(await resolve('retired-account')).toMatchObject({ kind: 'resolved', configured: { instance: { sourceInstanceId: id(1) } } });
        expect(requests.map(request => request.instance.instance.sourceInstanceId)).toEqual([id(2), id(1)]);
    });
});

it('resolves the first accessible conversation in Task link order and sends no GitHub request for a foreign URL', async () => {
    const foreign = 'https://gitlab.example/octo-org/example-app/-/issues/7';
    const inaccessible = 'https://github.com/octo-org/private/issues/7';
    const selected = 'https://github.com/octo-org/example-app/pull/42';
    const later = 'https://github.com/octo-org/other/issues/71';
    const transport = createStubGithubTransport({ respond: request => request.url.endsWith('/repos/octo-org/example-app')
        ? { status: 200, body: GITHUB_REPOSITORY_RESPONSE }
        : { status: 404, body: { message: 'Not Found' } } });
    const client = await createTestGithubApiClient(transport);
    await withSource('plain', async ({ plugin, seed, answer, requests }) => {
        seed(1);
        answer(({ resource }) => resolveGithubResourceEntry(resource, { client, now: fixedClock(1000) }));
        expect(await plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, {
            v: 1, kind: 'conversationAmongLinks',
            links: [{ url: foreign, title: 'Foreign issue' }, { url: inaccessible }, { url: selected }, { url: later }],
        }, { surface: 'agent' })).toMatchObject({
            kind: 'resolved', entryRef: { kindId: 'pull-request', entryId: '42' }, locator: { webUrl: selected },
        });
        expect(requests.map(({ resource }) => resource)).toEqual([
            { kind: 'issue', url: foreign }, { kind: 'pullRequest', url: foreign },
            { kind: 'issue', url: inaccessible }, { kind: 'pullRequest', url: inaccessible },
            { kind: 'issue', url: selected }, { kind: 'pullRequest', url: selected },
        ]);
        expect(transport.requests.map(request => new URL(request.url).pathname)).toEqual([
            '/repos/octo-org/private', '/repos/octo-org/example-app',
        ]);
    });
});

it.each([[[]], [[{ url: 'https://example.test/issue/7' }]]])('reports the existing remedy when no Task link resolves (%j)', async (links) => {
    await withSource('plain', async ({ plugin, seed, answer, requests }) => {
        seed(1);
        answer(async () => ({ kind: 'unavailable', failure: { class: 'unsupportedContract', code: 'other_forge' } }));
        expect(await plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, {
            v: 1, kind: 'conversationAmongLinks', links,
        }, { surface: 'agent' })).toMatchObject({ kind: 'unavailable', code: 'sourceUnavailable', remedy: expect.any(String) });
        expect(requests).toHaveLength(2 * links.length);
    });
});

it.each([0, 1, 4])('walks %s active configured connections once, skipping retired and unadmitted sources', async count => {
    await withSource('plain', async ({ plugin, seed, answer, requests }) => {
        for (let index = 1; index <= count; index++) seed(index);
        seed(90, 'retired');
        seed(91, 'active', false);
        answer(async () => ({ kind: 'unavailable', failure: { class: 'unknown', code: 'provider_unreachable' } }));
        expect(await plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { surface: 'cli' }))
            .toMatchObject({ kind: 'unavailable', code: 'sourceUnavailable', remedy: expect.stringContaining('PRs & Issues') });
        expect(requests).toHaveLength(count);
        expect(new Set(requests.map(value => value.instance.instance.sourceInstanceId)).size).toBe(count);
    });
});

it('returns the same disconnected-source code and remedy to both URL callers', async () => {
    await withSource('plain', async ({ plugin, seed, answer, requests }) => {
        seed(1);
        answer(async () => ({ kind: 'unavailable', failure: { class: 'unknown', code: 'provider_unreachable' } }));
        const unavailable = await plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { surface: 'agent' });
        expect(unavailable).toMatchObject({ kind: 'unavailable', code: 'sourceUnavailable', remedy: expect.stringContaining('PRs & Issues') });
        if (!unavailable || typeof unavailable !== 'object' || !('code' in unavailable) || !('remedy' in unavailable)) {
            throw new Error('Expected a typed resolution refusal');
        }
        await expect(plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, {
            v: 1, kind: 'pullRequestForSession', reference: resource.url, sessionId: 'session-a',
        }, { surface: 'agent' })).rejects.toMatchObject({ code: unavailable.code, message: unavailable.remedy });
        expect(requests.map(request => request.resource)).toEqual([resource, resource]);
    });
});

it('preserves a missing Machine for both URL entry points', async () => {
    await withSource('plain', async ({ plugin, seed, requests }) => {
        seed(1);
        const refusal = { code: 'plugin_action_machine_required' };
        await expect(plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { surface: 'ui' }))
            .rejects.toMatchObject(refusal);
        await expect(plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, {
            v: 1, kind: 'pullRequestForSession', reference: resource.url, sessionId: 'session-a',
        }, { surface: 'ui' })).rejects.toMatchObject(refusal);
        expect(requests).toEqual([]);
    }, true);
});

it('returns the exact provider refusal after an applicable connection declines the URL', async () => {
    await withSource('plain', async ({ plugin, seed, answer, requests }) => {
        seed(1);
        seed(2);
        const failure = { class: 'permission', code: 'provider_private_repository', requestId: 'resolve-91' } as const;
        answer(async () => requests.length === 1
            ? { kind: 'unavailable', failure }
            : { kind: 'unavailable', failure: { class: 'unsupportedContract', code: 'other_forge' } });
        await expect(plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { surface: 'ui' }))
            .rejects.toMatchObject({ code: failure.code, details: failure });
        expect(requests).toHaveLength(2);
    });
});

it('continues after a failed connection and returns the highest-priority exact resolution', async () => {
    await withSource('plain', async ({ plugin, seed, answer, requests }) => {
        for (let index = 1; index <= 4; index++) seed(index);
        answer(async () => {
            if (requests.length === 1) throw new Error('Connection unavailable');
            return { kind: 'resolved', localRef: fixture.getInput.localRef,
                locator: fixture.getResult.kind === 'present' ? fixture.getResult.locator : {} };
        });
        expect(await plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { surface: 'mcp' }))
            .toMatchObject({ kind: 'resolved', sourceInstance: { sourceInstanceId: '00000000-0000-4000-8000-000000000002' } });
        expect(requests.length).toBeGreaterThanOrEqual(2);
    });
});

it('rejects a late provider resolution after cancellation and aborts all in-flight probes', async () => {
    await withSource('plain', async ({ plugin, seed, answer, requests }) => {
        seed(1); seed(2);
        const controller = new AbortController();
        const providerSignals: AbortSignal[] = [];
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        answer(async (_input, signal) => {
            providerSignals.push(signal);
            await held;
            return { kind: 'resolved', localRef: fixture.getInput.localRef,
                locator: fixture.getResult.kind === 'present' ? fixture.getResult.locator : {} };
        });
        const pending = plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { surface: 'agent', signal: controller.signal });
        const rejected = expect(pending).rejects.toMatchObject({ code: 'plugin_action_aborted' });
        await vi.waitFor(() => expect(providerSignals).toHaveLength(2));
        controller.abort();
        expect(providerSignals.every(signal => signal.aborted)).toBe(true);
        release();
        await rejected;
        expect(requests).toHaveLength(2);
    });
});

it('probes active configured connections concurrently, settles on the first resolved probe, and aborts remaining probes', async () => {
    await withSource('plain', async ({ plugin, seed, answer }) => {
        for (let index = 1; index <= 4; index++) seed(index);
        const started: string[] = [];
        const signals = new Map<string, AbortSignal>();
        const gates = new Map<string, () => void>();
        answer(async (input, signal) => {
            const id = input.instance.instance.sourceInstanceId;
            started.push(id);
            signals.set(id, signal);
            await new Promise<void>(resolve => { gates.set(id, resolve); });
            if (id.endsWith('000004')) {
                return {
                    kind: 'resolved',
                    localRef: fixture.getInput.localRef,
                    locator: fixture.getResult.kind === 'present' ? fixture.getResult.locator : {},
                };
            }
            return { kind: 'unavailable', failure: { class: 'unsupportedContract', code: 'other_forge' } };
        });
        try {
            const pending = plugin.invokeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource }, { surface: 'mcp' });
            // All 4 connections must start concurrently before any settles.
            await vi.waitFor(() => expect(started).toHaveLength(4), { timeout: 500 });
            // Releasing #4 settles immediately without waiting on #1, #2, or #3, and aborts them.
            gates.get('00000000-0000-4000-8000-000000000004')?.();
            await expect(pending).resolves.toMatchObject({
                kind: 'resolved',
                sourceInstance: { sourceInstanceId: '00000000-0000-4000-8000-000000000004' },
            });
            expect(signals.get('00000000-0000-4000-8000-000000000001')?.aborted).toBe(true);
            expect(signals.get('00000000-0000-4000-8000-000000000002')?.aborted).toBe(true);
            expect(signals.get('00000000-0000-4000-8000-000000000003')?.aborted).toBe(true);
        } finally {
            for (const release of gates.values()) release();
        }
    });
});

it('settles on the first resolved probe without waiting on slower earlier probes and aborts remaining probes', async () => {
    await withSource('plain', async ({ plugin, seed, answer }) => {
        seed(1);
        seed(2);
        const signals = new Map<string, AbortSignal>();
        let releaseSlow: (() => void) | undefined;
        answer(async (input, signal) => {
            const id = input.instance.instance.sourceInstanceId;
            signals.set(id, signal);
            if (id.endsWith('000001')) {
                await new Promise<void>(resolve => { releaseSlow = resolve; });
                return { kind: 'unavailable', failure: { class: 'unknown', code: 'slow_source' } };
            }
            return {
                kind: 'resolved',
                localRef: fixture.getInput.localRef,
                locator: fixture.getResult.kind === 'present' ? fixture.getResult.locator : {},
            };
        });
        try {
            const resolved = await plugin.invokeAction(
                TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1,
                { v: 1, resource },
                { surface: 'mcp' },
            );
            expect(resolved).toMatchObject({
                kind: 'resolved',
                sourceInstance: { sourceInstanceId: '00000000-0000-4000-8000-000000000002' },
            });
            expect(signals.get('00000000-0000-4000-8000-000000000001')?.aborted).toBe(true);
        } finally {
            releaseSlow?.();
        }
    });
});
