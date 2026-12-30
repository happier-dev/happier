import { readFile } from 'node:fs/promises';
import { createContext, Script } from 'node:vm';

import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import ts from 'typescript';
import { DEFAULT_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol';
import {
    PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1,
    PLUGIN_UI_HOST_API_BASE_VERSION_V1,
    PLUGIN_UI_HOST_API_VERSION_V1,
    PLUGIN_UI_HOST_METHODS_V1,
    PluginUiHostApiWireEnvelopeV1Schema,
    PluginUiTargetedContributionsV1Schema,
    type PluginUiActionControlRequestV1,
    type PluginUiActionControlEventV1,
} from '@happier-dev/protocol/plugins/ui';
import {
    PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
    PluginUiHostApiWireEnvelopeV1Schema as PluginUiHostApiClientWireEnvelopeV1Schema,
} from '@happier-dev/protocol/plugins/ui/client';

import { isPluginError, PluginError } from '../errors.js';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';
import type { PluginDiagnosticData } from '../diagnostics.js';
import { definePlugin } from '../definePlugin.js';
import type { ComposerContentHandleV1, ComposerSnapshotV1, OpenConnectedAccountsResult } from '../ui/hostApi.js';
import {
    createPluginUiTestkit,
    createSurfaceContextFixture,
    PluginUiSemanticRoleSchema,
    readPluginUiTestkitTargetedSurfaceAdmission,
    SURFACE_CONTEXT_THEME_FIXTURE,
    type PluginUiTestkitReadOpenableContentInput,
    type PluginUiSemanticAdapterNode,
    type PluginUiSemanticSurfaceAdapter,
    type PluginUiSemanticSurfaceMount,
    type PluginUiTestkitMountAvailability,
    type PluginUiTestkitStatOpenableContentInput,
} from './index.js';

type AuthorSurface = Readonly<{ kind: 'author-surface' }>;
type SemanticMountInput = Parameters<PluginUiSemanticSurfaceAdapter<AuthorSurface>['mount']>[0];
type SemanticContext = SemanticMountInput['context'];
type SemanticInvokeInput = Parameters<PluginUiSemanticSurfaceMount['invoke']>[0];

const identity = {
    instanceId: 'fixture-instance',
    mountNonce: 'fixture-mount',
} as const;

const initialSurface = createSurfaceContextFixture();
const firstDigest = `sha256:${'1'.repeat(64)}`;
const secondDigest = `sha256:${'2'.repeat(64)}`;

it('delivers an openable file invalidation through the hosted client until the subscription is disposed', async () => {
    const ref = { kind: 'workspaceFile', handle: 'opaque-file' } as const;
    const release = vi.fn();
    let invalidate: () => void = () => { throw new Error('watch was not established'); };
    const fixture = await createPluginUiTestkit({
        identity,
        authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' },
        surfaceContext: initialSurface,
        adapter: createSemanticAdapter().adapter,
        handlers: {
            watchOpenableContent: ({ ref: observed, publish }) => {
                expect(observed).toEqual(ref);
                invalidate = publish;
                return { dispose: release };
            },
        },
    });
    try {
        expect(fixture.context.hostApi.version().methods).toContain('watchOpenableContent');
        const observed = vi.fn();
        const subscription = await fixture.context.hostApi.watchOpenableContent(ref, observed);
        invalidate();
        expect(observed).toHaveBeenCalledTimes(1);
        subscription.dispose();
        expect(release).toHaveBeenCalledTimes(1);
        invalidate();
        expect(observed).toHaveBeenCalledTimes(1);
    } finally {
        await fixture.retire('openable-content-test-complete');
    }
});

it('round-trips Artifact presence through the negotiated hosted client and retires the watch', async () => {
    const release = vi.fn();
    const location = { kind: 'artifact' as const, artifactId: 'design-a' };
    const withdrawal = { v: 1 as const, artifactId: location.artifactId, state: 'withdrawn' as const, observedAt: 1, viewers: [] };
    let update: (() => void) | undefined;
    const fixture = await createPluginUiTestkit({
        identity,
        authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' },
        surfaceContext: initialSurface,
        adapter: createSemanticAdapter().adapter,
        handlers: {
            watchPresence: ({ request, publish }) => {
                expect(request.location).toEqual(location);
                update = () => publish(withdrawal);
                return { dispose: release };
            },
        },
    });
    try {
        const observed = vi.fn();
        const subscription = await fixture.context.hostApi.watchPresence(location, observed);
        update?.();
        expect(observed).toHaveBeenCalledWith(withdrawal);
        subscription.dispose();
        expect(release).toHaveBeenCalledTimes(1);
        update?.();
        expect(observed).toHaveBeenCalledTimes(1);
    } finally {
        await fixture.retire('presence-test-complete');
    }
});

it('delivers Current UI Action results through the negotiated fixture until disposal', async () => {
    const event = { action: 'demo/apply', input: { value: 1 }, result: { saved: true } };
    const release = vi.fn();
    let publishResult: (() => void) | undefined;
    const options = {
        identity,
        authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' } satisfies AuthorSurface,
        surfaceContext: initialSurface,
        adapter: createSemanticAdapter().adapter,
    };
    const fixture = await createPluginUiTestkit({ ...options, handlers: {
        watchCurrentUiAction: ({ publish }) => {
            publishResult = () => publish(event);
            return { dispose: release };
        },
    } });
    const unsupported = await createPluginUiTestkit(options);
    try {
        const api = fixture.context.hostApi;
        const unsupportedApi = unsupported.context.hostApi;
        const observed = vi.fn();
        expect(api.version().methods).toContain('watchCurrentUiAction');
        expect(unsupportedApi.version().methods).not.toContain('watchCurrentUiAction');
        if (!api.watchCurrentUiAction || !unsupportedApi.watchCurrentUiAction) throw new Error('Missing fixture client method');
        await expect(unsupportedApi.watchCurrentUiAction(observed)).rejects.toMatchObject({ code: 'unsupported_method' });
        const subscription = await api.watchCurrentUiAction(observed);
        publishResult?.();
        expect(observed.mock.calls).toEqual([[event]]);
        subscription.dispose();
        publishResult?.();
        expect(observed.mock.calls).toEqual([[event]]);
        expect(release).toHaveBeenCalledOnce();
    } finally {
        await Promise.all([fixture.retire('test-complete'), unsupported.retire('test-complete')]);
    }
});

it('round-trips device drafts through the negotiated fixture transport and refuses absent support', async () => {
    const values = new Map<string, import('../identity.js').JsonValue>();
    const options = { identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' as const }, surfaceContext: initialSurface,
        adapter: createSemanticAdapter().adapter };
    const fixture = await createPluginUiTestkit({ ...options, handlers: { deviceState(request) {
        if (request.operation === 'write') values.set(request.key, request.value);
        if (request.operation === 'remove') values.delete(request.key);
        return { status: 'ready', value: values.get(request.key) ?? null };
    } } });
    try {
        expect(fixture.context.hostApi.version().apiVersion).toBe(PLUGIN_UI_HOST_API_VERSION_V1);
        expect(fixture.context.hostApi.version().methods).toContain('deviceState');
        const value = { sql: 'select $1', history: [{ sql: 'select 1' }] };
        await expect(fixture.context.hostApi.deviceState({ operation: 'read', key: 'draft' })).resolves.toEqual({ status: 'ready', value: null });
        await fixture.context.hostApi.deviceState({ operation: 'write', key: 'draft', value });
        await expect(fixture.context.hostApi.deviceState({ operation: 'read', key: 'draft' })).resolves.toEqual({ status: 'ready', value });
        await fixture.context.hostApi.deviceState({ operation: 'remove', key: 'draft' });
        await expect(fixture.context.hostApi.deviceState({ operation: 'read', key: 'draft' })).resolves.toEqual({ status: 'ready', value: null });
    } finally { await fixture.dispose(); }
    for (const apiRange of [undefined, '1.0.0', '1.1.0']) {
        const unsupported = await createPluginUiTestkit({ ...options, ...(apiRange ? { apiRange, handlers: {
            deviceState: () => ({ status: 'ready' as const, value: null }),
        } } : {}) });
        try {
            expect(unsupported.context.hostApi.version().methods).not.toContain('deviceState');
            await expect(unsupported.context.hostApi.deviceState({ operation: 'read', key: 'draft' }))
                .rejects.toMatchObject({ code: 'unsupported_method' });
        } finally { await unsupported.dispose(); }
    }
});


it('presents Action failures through the installed fixture host and SDK transport', async () => {
    const failure = { ok: false as const, errorCode: 'unavailable', requestId: 'request-42', details: { retryable: true } };
    const presentation = { reason: 'Service unavailable', nextStep: 'Try again', technicalDetails: [
        { key: 'requestId', label: 'Request ID', value: 'request-42' },
    ] };
    const received: unknown[] = [];
    const fixture = await createPluginUiTestkit({ identity,
        authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' }, surface: { kind: 'author-surface' },
        surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: { presentActionFailure: async (input: Readonly<{ failure: unknown; signal: AbortSignal }>) => {
            received.push(input.failure);
            return presentation;
        } },
    });
    try {
        expect(fixture.context.hostApi.version().methods).toContain('presentActionFailure');
        await expect(fixture.context.hostApi.presentActionFailure!(failure)).resolves.toEqual(presentation);
        expect(received).toEqual([failure]);
        await expect(fixture.context.hostApi.presentActionFailure!({ ...failure, details: { invalid: () => undefined } }))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        expect(received).toEqual([failure]);
    } finally { await fixture.dispose(); }
});

it('returns Connect account references through the real fixture host and SDK client', async () => {
    let result: OpenConnectedAccountsResult = { kind: 'selected', account: {
        service: { pluginId: 'com.acme.source', localId: 'account' }, accountId: 'work',
    } };
    const fixture = await createPluginUiTestkit({ identity,
        authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' }, surface: { kind: 'author-surface' },
        surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: { openConnectedAccounts: async () => result },
    });
    try {
        await expect(fixture.context.hostApi.openConnectedAccounts()).resolves.toEqual(result);
        result = { kind: 'dismissed' };
        await expect(fixture.context.hostApi.openConnectedAccounts()).resolves.toEqual(result);
        result = undefined;
        await expect(fixture.context.hostApi.openConnectedAccounts()).resolves.toBeUndefined();
    } finally { await fixture.dispose(); }
});

it('advertises typed resource opening only with its installed host boundary', async () => {
    const received: unknown[] = [];
    const anchors: unknown[] = [];
    const create = (installed: boolean) => createPluginUiTestkit({ identity,
        authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' }, surface: { kind: 'author-surface' },
        surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: installed ? { openResource: async (input: Readonly<{ resource: unknown; anchor?: unknown; signal: AbortSignal }>) => {
            received.push(input.resource);
            if (input.anchor) anchors.push(input.anchor);
        } } : {},
    });
    const resource = { kind: 'ciRun' as const, url: 'https://forge.example/acme/repo/actions/runs/42' };
    const absent = await create(false);
    try {
        expect(absent.context.hostApi.version().methods).not.toContain('openResource');
        await expect(absent.context.hostApi.openResource(resource)).rejects.toMatchObject({ code: 'unsupported_method' });
    } finally { await absent.dispose(); }
    const installed = await create(true);
    try {
        await installed.context.hostApi.openResource(resource);
        expect(received).toEqual([resource]);
        await expect(installed.context.hostApi.openResource({ ...resource, kind: 'repository' } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        expect(received).toEqual([resource]);
        // The opening control rides beside the intent; a DOMRect's prototype getters arrive as plain numbers.
        class Rect { get x() { return 900; } get y() { return 12; } get width() { return 72; } get height() { return 32; } }
        const share = { kind: 'artifact' as const, artifactId: 'work', presentation: 'share' as const };
        await installed.context.hostApi.openResource(share, { anchor: { rect: new Rect(), viewport: { width: 1180, height: 760 } } });
        expect(received).toEqual([resource, share]);
        expect(anchors).toEqual([{ rect: { x: 900, y: 12, width: 72, height: 32 }, viewport: { width: 1180, height: 760 } }]);
    } finally { await installed.dispose(); }
});

it('routes a host Action control through its installed testkit boundary and retires event delivery', async () => {
    let publish: ((event: PluginUiActionControlEventV1) => void) | undefined;
    let hostSignal: AbortSignal | undefined;
    let releases = 0;
    const requests: PluginUiActionControlRequestV1[] = [];
    const execution = { ok: false as const, errorCode: 'action_outcome_unknown', error: 'Acceptance unknown', details: { operationId: 'original' } };
    const fixture = await createPluginUiTestkit({ identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' }, surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: { actionControl(input: Readonly<{ request: PluginUiActionControlRequestV1;
            publish(event: PluginUiActionControlEventV1): void; signal: AbortSignal }>) {
            requests.push(input.request);
            if (input.request.kind === 'bind') {
                publish = input.publish; hostSignal = input.signal;
                return { dispose() { releases += 1; } };
            }
            if (input.request.kind === 'prepared') input.publish({ kind: 'settled', requestId: input.request.requestId, execution });
        } },
    });
    const prepare = vi.fn(() => ({ input: { freshlyReviewed: true } }));
    const onSettled = vi.fn();
    try {
        const control = await fixture.context.hostApi.actionControl({ action: 'projects.compute.exec', presentation: { title: 'Run' } }, { prepare, onSettled });
        expect(fixture.context.hostApi.version().methods).toContain('actionControl');
        expect(prepare).not.toHaveBeenCalled();
        publish?.({ kind: 'prepare', requestId: 'physical-press' });
        await vi.waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith(execution));
        expect(requests).toContainEqual(expect.objectContaining({ kind: 'prepared', requestId: 'physical-press',
            preparation: { input: { freshlyReviewed: true } } }));
        await control.update({ title: 'Run again', disabled: true });
        expect(requests.at(-1)).toMatchObject({ kind: 'update', presentation: { title: 'Run again', disabled: true } });
        await control.dispose();
        await vi.waitFor(() => expect(releases).toBe(1));
        expect(hostSignal?.aborted).toBe(true);
        publish?.({ kind: 'prepare', requestId: 'late-press' });
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(onSettled).toHaveBeenCalledTimes(1);
    } finally { await fixture.dispose(); }
    expect(releases).toBe(1);
});

it('aborts testkit Action preparation on retirement and never forwards late input', async () => {
    let publish: ((event: PluginUiActionControlEventV1) => void) | undefined;
    let finish: ((value: { input: string }) => void) | undefined;
    let preparationSignal: AbortSignal | undefined;
    const requests: PluginUiActionControlRequestV1[] = [];
    const fixture = await createPluginUiTestkit({ identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' }, surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: { actionControl(input: Readonly<{ request: PluginUiActionControlRequestV1;
            publish(event: PluginUiActionControlEventV1): void; signal: AbortSignal }>) {
            requests.push(input.request); publish = input.publish;
        } },
    });
    const control = await fixture.context.hostApi.actionControl({ action: 'projects.compute.exec', presentation: { title: 'Run' } }, {
        prepare(options) { preparationSignal = options.signal; return new Promise<{ input: string }>(resolve => { finish = resolve; }); }, onSettled() {},
    });
    publish?.({ kind: 'prepare', requestId: 'pending-press' });
    expect(preparationSignal?.aborted).toBe(false);
    await fixture.dispose();
    expect(preparationSignal?.aborted).toBe(true);
    finish?.({ input: 'late' });
    await Promise.resolve();
    expect(requests.map(request => request.kind)).toEqual(['bind']);
    await control.dispose();
});

it('retires a late Action control admission exactly once after caller cancellation', async () => {
    let finish: ((value: { dispose(): void }) => void) | undefined;
    let hostSignal: AbortSignal | undefined;
    let releases = 0;
    const fixture = await createPluginUiTestkit({ identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' }, surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: { actionControl(input: Readonly<{ request: PluginUiActionControlRequestV1;
            publish(event: PluginUiActionControlEventV1): void; signal: AbortSignal }>) {
            hostSignal = input.signal;
            return new Promise<{ dispose(): void }>(resolve => { finish = resolve; });
        } },
    });
    const cancellation = new AbortController();
    try {
        const pending = fixture.context.hostApi.actionControl({ action: 'projects.compute.exec', presentation: { title: 'Run' } }, {
            prepare: () => null, onSettled() {},
        }, { signal: cancellation.signal });
        await vi.waitFor(() => expect(hostSignal).toBeDefined());
        cancellation.abort();
        await expect(pending).rejects.toMatchObject({ code: 'aborted' });
        expect(hostSignal?.aborted).toBe(true);
        finish?.({ dispose() { releases += 1; } });
        await vi.waitFor(() => expect(releases).toBe(1));
    } finally { await fixture.dispose(); }
    expect(releases).toBe(1);
});

it('delivers page declarations and withdrawal through the installed host transport', async () => {
    const declarations: unknown[] = [];
    const fixture = await createPluginUiTestkit({ identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' }, surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: { setPageNavigation: ({ navigation }) => { declarations.push(navigation); } },
    });
    try {
        const descriptor = { pageKind: { pluginId: 'com.acme.fixture', localId: 'entry' }, value: 'overview',
            items: [{ value: 'overview', title: 'Overview', kind: 'page' as const, phonePlacement: 'bar' as const }] };
        expect(fixture.context.hostApi.version().methods).toContain('setPageNavigation');
        await fixture.context.hostApi.setPageNavigation(descriptor);
        await fixture.context.hostApi.setPageNavigation(null);
        expect(declarations).toEqual([descriptor, null]);
    } finally { await fixture.dispose(); }
});

it('refuses a dirty declaration when the mounted host has no page guard', async () => {
    const fixture = await createPluginUiTestkit({ identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' }, surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter });
    try {
        expect(fixture.context.hostApi.version().methods).not.toContain('setUnsavedChanges');
        expect(fixture.context.hostApi.version().methods).not.toContain('setPageNavigation');
        await expect(fixture.context.hostApi.setPageNavigation(null)).rejects.toMatchObject({ code: 'unsupported_method' });
        await expect(fixture.context.hostApi.setUnsavedChanges(true)).rejects.toMatchObject({ code: 'unsupported_method' });
    } finally { await fixture.dispose(); }
});

it('carries exact-purpose authority retirement through the external UI testkit without resource bytes or a credential digest', async () => {
    const authority = { readAuthority: { consumer: { pluginId: 'com.acme.fixture', localId: 'read-ci' }, purpose: 'github', input: {} } };
    let watchedSignal: AbortSignal | undefined;
    const fixture = await createPluginUiTestkit({ identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
        surface: { kind: 'author-surface' }, surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
        handlers: { watchResource: ({ resource, signal }) => {
            expect(resource).toEqual(authority); watchedSignal = signal; return {};
        } },
    });
    try {
        const events: unknown[] = [];
        const subscription = await fixture.context.hostApi.watchResource(authority, event => events.push(event));
        expect(subscription).not.toHaveProperty('admittedDigest');
        fixture.retireReadAuthority({ readAuthority: { ...authority.readAuthority, purpose: 'unrelated' } });
        expect(events).toEqual([]);
        fixture.retireReadAuthority(authority);
        expect(events).toEqual([expect.objectContaining({ kind: 'error', code: 'expired_resource' })]);
        expect(watchedSignal?.aborted).toBe(true);
        fixture.retireReadAuthority(authority);
        expect(events).toHaveLength(1);
        await subscription.dispose();
    } finally { await fixture.dispose(); }
});

function targetedSurfaceAdmissionFixture(input: Readonly<{
    targetGeneration?: string;
    contributorPluginId?: string;
    contributorGeneration?: string;
}> = {}) {
    const targetGeneration = input.targetGeneration ?? 'target-generation-a';
    const contributorPluginId = input.contributorPluginId ?? 'com.acme.external-contributor';
    const contributorGeneration = input.contributorGeneration ?? 'contributor-generation-a';
    const targetSourceCustody = {
        kind: 'development' as const,
        registeredRootId: 'target-root',
    };
    const contributorSourceCustody = {
        kind: 'development' as const,
        registeredRootId: 'contributor-root',
    };
    const point = { pointId: 'sources', protocol: { id: 'review-sources', version: 1 } } as const;
    const contributor = {
        pluginId: contributorPluginId,
        contributionId: 'review-source',
        occurrenceId: contributorGeneration,
        sourceCustody: contributorSourceCustody,
    } as const;
    return {
        target: {
            pluginId: 'com.acme.target',
            occurrenceId: targetGeneration,
            sourceCustody: targetSourceCustody,
        },
        surface: {
            point,
            contributor,
            role: 'detail',
            presentation: 'content',
        },
        mount: {
            kind: 'targetedSurface',
            target: {
                pluginId: 'com.acme.target',
                occurrenceId: targetGeneration,
                sourceCustody: targetSourceCustody,
            },
            point,
            contributor,
            role: 'detail',
            presentation: 'content',
            inputSchema: {
                $schema: 'http://json-schema.org/draft-07/schema#',
                type: 'object',
                properties: { entryId: { type: 'string', minLength: 1 } },
                required: ['entryId'],
                additionalProperties: false,
            },
            rendererChain: [{ pluginId: contributorPluginId, localId: 'review-detail' }],
            selectedRenderer: {
                identity: { pluginId: contributorPluginId, localId: 'review-detail' },
                renderer: {
                    kind: 'declarative',
                    contributionId: 'review-detail',
                    model: {
                        identity: {
                            pluginId: contributorPluginId,
                            localId: 'review-detail',
                            qualifiedId: `${contributorPluginId}/review-detail`,
                            occurrenceId: contributorGeneration,
                        },
                        visible: true,
                        requiredHostMethods: [],
                        declarativeInventory: {
                            actions: [],
                            destinations: [],
                            settings: [],
                            uiQueries: [],
                        },
                        root: {
                            kind: 'text',
                            path: 'root',
                            order: 0,
                            text: 'External review detail',
                        },
                    },
                },
                availability: { state: 'available', reason: 'available', diagnostics: [] },
            },
            executionOrigin: {
                serverIdentityId: 'srv_external',
                materializationRef: {
                    machineId: 'machine-external',
                    materializationId: `materialization-${contributorGeneration}`,
                    pluginId: contributorPluginId,
                },
            },
            resourceCapability: { readable: true, dynamic: true },
            contributorTargetedContributions: {
                target: {
                    pluginId: contributorPluginId,
                    occurrenceId: contributorGeneration,
                    sourceCustody: contributorSourceCustody,
                },
                points: [],
            },
        },
    } as const;
}

function targetedSurfaceContributorManifest(
    pluginId: string,
    rendererId = 'review-detail',
    text = 'External review detail',
) {
    return definePlugin({
        id: pluginId,
        version: '1.0.0',
        ui: {
            renderers: [{
                id: rendererId,
                kind: 'declarative',
                root: { kind: 'text', text },
            }],
        },
    }).manifest;
}

function createSemanticAdapter() {
    const mounts: SemanticMountInput[] = [];
    const updates: SemanticContext[] = [];
    const invokes: SemanticInvokeInput[] = [];
    let revision = 1;
    let disposals = 0;

    const adapter: PluginUiSemanticSurfaceAdapter<AuthorSurface> = {
        async mount(input) {
            mounts.push(input);
            return {
                async snapshot() {
                    return {
                        revision,
                        nodes: [{
                            handle: 'save-review',
                            role: 'button',
                            name: 'Save review',
                            state: { disabled: false },
                            actions: ['press'] as const,
                        }],
                    };
                },
                async update(context) {
                    updates.push(context);
                    revision += 1;
                },
                async invoke(input) {
                    invokes.push(input);
                },
                async dispose() {
                    disposals += 1;
                },
            };
        },
    };

    return Object.freeze({
        adapter,
        mounts,
        updates,
        invokes,
        advanceRevision: () => { revision += 1; },
        disposalCount: () => disposals,
    });
}

function createMutableSemanticAdapter(initialNodes: readonly PluginUiSemanticAdapterNode[]) {
    let nodes = initialNodes;
    const invokes: SemanticInvokeInput[] = [];
    const adapter: PluginUiSemanticSurfaceAdapter<AuthorSurface> = {
        async mount() {
            return {
                async snapshot() {
                    return { revision: 1, nodes };
                },
                async update() {},
                async invoke(input) {
                    invokes.push(input);
                },
                async dispose() {},
            };
        },
    };
    return Object.freeze({
        adapter,
        invokes,
        setNodes(next: readonly PluginUiSemanticAdapterNode[]) {
            nodes = next;
        },
    });
}

describe('readPluginUiTestkitTargetedSurfaceAdmission', () => {
    it('preserves embedded role data larger than a navigation input while rejecting malformed JSON', () => {
        const fixture = targetedSurfaceAdmissionFixture();
        const read = (launchInput: unknown) => readPluginUiTestkitTargetedSurfaceAdmission({
            mounts: [fixture.mount], target: fixture.target, surface: fixture.surface,
            launchInput, contributorManifest: targetedSurfaceContributorManifest(fixture.surface.contributor.pluginId),
        });
        const input = { entryId: 'Complete typed source content.\n'.repeat(1_000) };
        expect(read(input)?.input).toEqual(input);
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        for (const malformed of [cyclic, new Date(), { entryId: Number.NaN }]) expect(read(malformed)).toBeNull();
    });

    it('projects one exact strict cold admission and changes only its lifecycle key across generations', () => {
        const first = targetedSurfaceAdmissionFixture();
        const admission = readPluginUiTestkitTargetedSurfaceAdmission({
            mounts: [first.mount],
            target: first.target,
            surface: first.surface,
            launchInput: { entryId: 'review-42' },
            instanceKey: 'review-42',
            contributorManifest: targetedSurfaceContributorManifest(first.surface.contributor.pluginId),
        });

        expect(admission).toEqual(expect.objectContaining({
            target: first.target,
            contributor: first.surface.contributor,
            input: { entryId: 'review-42' },
            content: { kind: 'declarativeText', text: 'External review detail' },
        }));
        for (const privateName of [
            'rendererChain',
            'executionOrigin',
            'resourceCapability',
            'contributorTargetedContributions',
            'artifactProjection',
            'selectedRenderer',
            'trustTier',
            'source',
        ]) {
            expect(admission).not.toHaveProperty(privateName);
        }

        const replacement = targetedSurfaceAdmissionFixture({
            targetGeneration: 'target-generation-b',
            contributorGeneration: 'contributor-generation-b',
        });
        const replacementAdmission = readPluginUiTestkitTargetedSurfaceAdmission({
            mounts: [replacement.mount],
            target: replacement.target,
            surface: replacement.surface,
            launchInput: { entryId: 'review-42' },
            instanceKey: 'review-42',
            contributorManifest: targetedSurfaceContributorManifest(replacement.surface.contributor.pluginId),
        });
        expect(replacementAdmission?.instanceKey).toBe(admission?.instanceKey);
        expect(replacementAdmission?.key).not.toBe(admission?.key);
    });

    it('fails closed on stale, ambiguous, unavailable, invalid-input, and invented source-specific admission', () => {
        const fixture = targetedSurfaceAdmissionFixture();
        const read = (overrides: Readonly<{
            mounts?: unknown;
            target?: unknown;
            launchInput?: unknown;
        }> = {}) => readPluginUiTestkitTargetedSurfaceAdmission({
            mounts: overrides.mounts ?? [fixture.mount],
            target: (overrides.target ?? fixture.target) as typeof fixture.target,
            surface: fixture.surface,
            launchInput: overrides.launchInput ?? { entryId: 'review-42' },
            contributorManifest: targetedSurfaceContributorManifest(fixture.surface.contributor.pluginId),
        });

        expect(read({ target: { ...fixture.target, occurrenceId: 'stale-target' } })).toBeNull();
        expect(read({ mounts: [fixture.mount, fixture.mount] })).toBeNull();
        expect(read({ launchInput: { entryId: '' } })).toBeNull();
        expect(read({
            mounts: [{
                ...fixture.mount,
                selectedRenderer: {
                    ...fixture.mount.selectedRenderer,
                    availability: { state: 'fallback', reason: 'not-ready', diagnostics: [] },
                },
            }],
        })).toBeNull();
        expect(read({ mounts: [{ ...fixture.mount, source: 'bundled' }] })).toBeNull();
        expect(read({ mounts: [{ ...fixture.mount, trustTier: 'firstParty' }] })).toBeNull();
        expect(readPluginUiTestkitTargetedSurfaceAdmission({
            mounts: [fixture.mount],
            target: fixture.target,
            surface: fixture.surface,
            launchInput: { entryId: 'review-42' },
            contributorManifest: targetedSurfaceContributorManifest(
                fixture.surface.contributor.pluginId,
                'renamed-review-detail',
            ),
        })).toBeNull();
    });

    it('admits built-in-shaped and external contributor identities through the same source-neutral contract', () => {
        const readFixture = (fixture: ReturnType<typeof targetedSurfaceAdmissionFixture>) => (
            readPluginUiTestkitTargetedSurfaceAdmission({
                mounts: [fixture.mount],
                target: fixture.target,
                surface: fixture.surface,
                launchInput: { entryId: 'review-42' },
                contributorManifest: targetedSurfaceContributorManifest(fixture.surface.contributor.pluginId),
            })
        );
        const bundled = readFixture(targetedSurfaceAdmissionFixture({
            contributorPluginId: 'happier.bundled-contributor',
        }));
        const external = readFixture(targetedSurfaceAdmissionFixture({
            contributorPluginId: 'com.acme.external-contributor',
        }));

        expect(bundled).not.toBeNull();
        expect(external).not.toBeNull();
        expect(Object.keys(bundled ?? {}).sort()).toEqual(Object.keys(external ?? {}).sort());
    });

    it('returns the canonical Protocol parser output rather than the raw AJV input', () => {
        const fixture = targetedSurfaceAdmissionFixture();
        const admission = readPluginUiTestkitTargetedSurfaceAdmission({
            mounts: [{
                ...fixture.mount,
                inputSchema: {
                    ...fixture.mount.inputSchema,
                    additionalProperties: true,
                },
            }],
            target: fixture.target,
            surface: fixture.surface,
            launchInput: { entryId: 'review-42', unknown: 'drop-me' },
            contributorManifest: targetedSurfaceContributorManifest(fixture.surface.contributor.pluginId),
        });

        expect(admission?.input).toEqual({ entryId: 'review-42' });
    });
});

describe('createPluginUiTestkit', () => {
    it.each([true, false])('round-trips real Action refusal evidence through the host serializer (notStarted=%s)', async marked => {
        const fixture = await createPluginUiTestkit({ identity,
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' }, surface: { kind: 'author-surface' },
            surfaceContext: initialSurface, adapter: createSemanticAdapter().adapter,
            handlers: { executeAction: () => { throw marked
                ? createPluginActionHandlerNotStartedError({ code: 'permission_denied' })
                : new PluginError({ code: 'permission_denied' }); } },
        });
        try {
            let thrown: unknown;
            try { await fixture.context.hostApi.executeAction('discussion.read', { discussionId: 'discussion-1', throughSeq: 0 }); }
            catch (error) { thrown = error; }
            expect(thrown).toMatchObject({ code: 'permission_denied' });
            if (marked) expect(thrown).toMatchObject({ actionHandlerInvocation: 'notStarted', data: { actionHandlerInvocation: 'notStarted' } });
            else expect(thrown).not.toHaveProperty('actionHandlerInvocation');
        } finally { await fixture.dispose(); }
    });

    it('serves typed unavailable Machine names until an exact fixture read is provided', async () => {
        const options = { identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' as const }, surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter };
        const request = { serverId: 'home', machineId: 'machine' };
        const unavailable = await createPluginUiTestkit(options);
        try {
            await expect(unavailable.context.hostApi.readMachineDisplayName(request)).resolves.toEqual({ status: 'unavailable' });
        } finally { await unavailable.dispose(); }
        const available = await createPluginUiTestkit({ ...options, handlers: {
            readMachineDisplayName: ({ request: target }) => target.serverId === request.serverId && target.machineId === request.machineId
                ? { status: 'ready', displayName: 'Studio' } : { status: 'unavailable' },
        } });
        try {
            await expect(available.context.hostApi.readMachineDisplayName(request)).resolves.toEqual({ status: 'ready', displayName: 'Studio' });
        } finally { await available.dispose(); }
    });
    it('keeps public UI testkit option signatures independently nameable', async () => {
        const sourceText = await readFile(new URL('./uiHost.ts', import.meta.url), 'utf8');
        const sourceFile = ts.createSourceFile(
            'uiHost.ts',
            sourceText,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TS,
        );
        const exportedAlias = (name: string): ts.TypeAliasDeclaration => {
            const declaration = sourceFile.statements.find((statement) => (
                ts.isTypeAliasDeclaration(statement) && statement.name.text === name
            ));
            if (!declaration || !ts.isTypeAliasDeclaration(declaration)) {
                throw new Error(`Expected ${name} to be declared as a type alias`);
            }
            return declaration;
        };

        expect(exportedAlias('PluginUiTestkitOptions').type.getText(sourceFile))
            .not.toContain('PluginUiTestkitOptionsBase');
        expect(exportedAlias('PluginUiTestkitMountOptions').type.getText(sourceFile))
            .not.toContain('PluginUiTestkitOptionsBase');
        expect(sourceText).not.toContain('PluginUiTestkitFactory');
    });

    it('requires every canonical Host API method to have an explicit fixture handler policy', async () => {
        const sourceText = await readFile(new URL('./uiHost.ts', import.meta.url), 'utf8');
        const sourceFile = ts.createSourceFile(
            'uiHost.ts',
            sourceText,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TS,
        );
        let policy: ts.VariableDeclaration | undefined;
        const findPolicy = (node: ts.Node): void => {
            if (ts.isVariableDeclaration(node) && node.name.getText(sourceFile) === 'hostMethodPolicies') {
                policy = node;
            }
            ts.forEachChild(node, findPolicy);
        };
        findPolicy(sourceFile);

        expect(policy).toBeDefined();
        if (!policy?.initializer || !ts.isSatisfiesExpression(policy.initializer)) {
            throw new Error('Expected hostMethodPolicies to use a typed exhaustive census.');
        }
        const policyObject = ts.isAsExpression(policy.initializer.expression)
            ? policy.initializer.expression.expression
            : policy.initializer.expression;
        if (!ts.isObjectLiteralExpression(policyObject)) {
            throw new Error('Expected hostMethodPolicies to be an object literal.');
        }

        expect(policy.initializer.type.getText(sourceFile))
            .toBe('Readonly<Record<(typeof PLUGIN_UI_HOST_METHODS_V1)[number], PluginUiTestkitHostMethodPolicy>>');
        expect(policyObject.properties.map((property) => property.name?.getText(sourceFile)).sort())
            .toEqual([...PLUGIN_UI_HOST_METHODS_V1].sort());

        const probeFileName = 'fixture-host-method-policy-probe.ts';
        const probeSource = [
            'type Readonly<T> = { readonly [TKey in keyof T]: T[TKey] };',
            'type Record<TKeys extends string, TValue> = { [TKey in TKeys]: TValue };',
            "type CanonicalMethod = 'context' | 'newCanonicalMethod';",
            "type FixtureHostMethodPolicy = 'fixture' | 'executeAction';",
            "const policies = { context: 'fixture' } satisfies Readonly<Record<CanonicalMethod, FixtureHostMethodPolicy>>;",
        ].join('\n');
        const options: ts.CompilerOptions = { noEmit: true, noLib: true, strict: true };
        const compilerHost = ts.createCompilerHost(options);
        compilerHost.getSourceFile = (fileName, languageVersion) => (
            fileName === probeFileName
                ? ts.createSourceFile(fileName, probeSource, languageVersion, true, ts.ScriptKind.TS)
                : undefined
        );
        compilerHost.fileExists = (fileName) => fileName === probeFileName;
        compilerHost.readFile = (fileName) => fileName === probeFileName ? probeSource : undefined;
        const diagnostics = ts.createProgram({
            rootNames: [probeFileName],
            options,
            host: compilerHost,
        }).getSemanticDiagnostics();

        expect(diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')))
            .toEqual(expect.arrayContaining([expect.stringContaining('newCanonicalMethod')]));
    });

    it('offers exact input reveal only with its installed host boundary and keeps opaque lookup IDs', async () => {
        const revealSessionInput = vi.fn(async () => undefined);
        const options = { identity, authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' as const }, surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter };
        const fixture = await createPluginUiTestkit({ ...options, handlers: { revealSessionInput } });
        try {
            const request = { sessionId: 'exact-session', localId: '  opaque/input  ' };
            await fixture.context.hostApi.revealSessionInput(request);
            expect(revealSessionInput).toHaveBeenCalledWith({ request, signal: expect.any(AbortSignal) });
        } finally { await fixture.dispose(); }
        const unsupported = await createPluginUiTestkit(options);
        try {
            expect(unsupported.context.hostApi.version().methods).not.toContain('revealSessionInput');
            await expect(unsupported.context.hostApi.revealSessionInput({ sessionId: 'exact-session', localId: 'exact-input' }))
                .rejects.toMatchObject({ code: 'unsupported_method' });
        } finally { await unsupported.dispose(); }
    });

    it('accepts the browser-safe client negotiation envelope at the fixture ingress', () => {
        const clientEnvelope = PluginUiHostApiClientWireEnvelopeV1Schema.parse({
            wireVersion: PLUGIN_UI_HOST_API_WIRE_VERSION_V1,
            kind: 'negotiate',
            identity,
            apiRange: PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1,
        });

        expect(PluginUiHostApiWireEnvelopeV1Schema.safeParse(clientEnvelope).success).toBe(true);
    });

    it('accepts every Protocol-compatible host API range and refuses an incompatible major', async () => {
        for (const apiRange of ['^1', '>=1.0.0 <2.0.0']) {
            const fixture = await createPluginUiTestkit({
                identity: { instanceId: 'fixture-instance-5', mountNonce: 'fixture-mount-5' },
                authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
                surface: { kind: 'author-surface' },
                surfaceContext: initialSurface,
                adapter: createSemanticAdapter().adapter,
                apiRange,
            });
            expect(fixture.context.hostApi.version().apiVersion).toBe(PLUGIN_UI_HOST_API_BASE_VERSION_V1);
            await fixture.dispose();
        }

        await expect(createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-6', mountNonce: 'fixture-mount-6' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            apiRange: '^2.0.0',
        })).rejects.toMatchObject({ code: 'incompatible_api_version' });
    });

    it('keeps parsed openable-content handler requests normalized at the public boundary', () => {
        expectTypeOf<PluginUiTestkitReadOpenableContentInput['request']['maxBytes']>()
            .toEqualTypeOf<number>();
    });

    it('publishes the one strict surface-context fixture through the testing boundary', () => {
        expect(createSurfaceContextFixture().theme).toBe(SURFACE_CONTEXT_THEME_FIXTURE);
    });

    it('carries one strict ephemeral-input completion through the real SDK client boundary', async () => {
        const settleEphemeralInput = vi.fn(async () => undefined);
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-7', mountNonce: 'fixture-mount-7' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: { settleEphemeralInput },
        });

        await expect(fixture.context.hostApi.settleEphemeralInput({
            kind: 'completed',
            input: { repository: 'happier-dev/happier' },
        })).resolves.toBeUndefined();
        expect(settleEphemeralInput).toHaveBeenCalledExactlyOnceWith({
            settlement: {
                kind: 'completed',
                input: { repository: 'happier-dev/happier' },
            },
            signal: expect.any(AbortSignal),
        });
        await fixture.dispose();
    });

    it('returns an exact host-provided mount refusal without invoking the semantic adapter', async () => {
        const refusals: readonly PluginUiTestkitMountAvailability[] = [
            {
                state: 'fallback',
                reason: 'destination_platform_unavailable',
                diagnostics: ['destination_platform_unavailable'],
            },
            {
                state: 'blocked',
                reason: 'compatibility_feature_disabled',
                diagnostics: ['compatibility_feature_disabled'],
            },
            {
                state: 'fallback',
                reason: 'renderer_unavailable',
                diagnostics: ['renderer_unavailable'],
            },
            {
                state: 'fallback',
                reason: 'hosted_web_frame_adapter_unavailable',
                diagnostics: ['hosted_web_frame_adapter_unavailable'],
            },
        ];

        for (const availability of refusals) {
            const semantic = createSemanticAdapter();
            const result = await createPluginUiTestkit({
                identity: { instanceId: 'fixture-instance-8', mountNonce: 'fixture-mount-8' },
                authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
                surface: { kind: 'author-surface' },
                surfaceContext: initialSurface,
                adapter: semantic.adapter,
                mount: { availability },
            });

            expect(result).toEqual({ kind: 'refused', availability });
            expect(semantic.mounts).toEqual([]);
        }
    });

    it('returns a mounted result only when the supplied host availability permits it', async () => {
        const semantic = createSemanticAdapter();
        const result = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-9', mountNonce: 'fixture-mount-9' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
            mount: {
                availability: {
                    state: 'available',
                    reason: 'renderer_available',
                    diagnostics: ['renderer_available'],
                },
            },
        });

        expect(result.kind).toBe('mounted');
        if (result.kind !== 'mounted') throw new Error('The available host fact must admit the semantic surface.');
        expect(result.fixture.context).toMatchObject({ surface: initialSurface, activity: { active: true } });
        expect(semantic.mounts).toHaveLength(1);
        await result.fixture.dispose();
    });

    it('rejects malformed availability facts instead of treating a fixture-local refusal as host admission', async () => {
        const semantic = createSemanticAdapter();

        await expect(createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-10', mountNonce: 'fixture-mount-10' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
            mount: {
                availability: {
                    state: 'fallback',
                    reason: '',
                    diagnostics: [],
                },
            },
        })).rejects.toThrow();

        expect(semantic.mounts).toEqual([]);
    });

    it('projects the one initial Host API 1.0.0 fixture with an exact empty target snapshot', async () => {
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-11', mountNonce: 'fixture-mount-11' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: { selectActionInput: async () => ({ kind: 'cancelled' }) },
        });
        expect(fixture.context.hostApi.version().apiVersion).toBe(PLUGIN_UI_HOST_API_VERSION_V1);
        expect(fixture.context.hostApi.version().methods).toContain('selectActionInput');
        const targetedContributions = PluginUiTargetedContributionsV1Schema.parse(
            createSurfaceContextFixture().targetedContributions,
        );
        expect(targetedContributions.target).toEqual({
            pluginId: 'com.acme.fixture',
            occurrenceId: 'target-occurrence-a',
            sourceCustody: { kind: 'development', registeredRootId: 'fixture-target-root' },
        });
        expect(targetedContributions.points).toEqual([]);
        await fixture.dispose();
    });

    it('routes every installed Composer Host API method through the canonical testkit transport', async () => {
        const composer = { kind: 'session', sessionId: 'session-1' } as const;
        const mediaHandle: ComposerContentHandleV1 = {
            v: 1,
            id: 'staged-image-1',
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            owner: { pluginId: 'com.acme.fixture', localId: 'image' },
            mediaKind: 'image',
            mimeType: 'image/png',
            name: 'hero.png',
            sizeBytes: 2,
            sha256: 'a'.repeat(64),
        };
        const snapshot: ComposerSnapshotV1 = {
            revision: 3,
            ref: composer,
            text: 'Investigate the failure',
            references: [],
            attachments: [],
            layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        const calls: string[] = [];
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-12', mountNonce: 'fixture-mount-12' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                activeComposer: async ({ signal }) => {
                    expect(signal.aborted).toBe(false);
                    calls.push('active');
                    return composer;
                },
                readComposer: async ({ ref, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(ref).toEqual(composer);
                    calls.push('read');
                    return { status: 'ready', snapshot };
                },
                watchComposer: async ({ ref, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(ref).toEqual(composer);
                    calls.push('watch');
                },
                applyComposer: async ({ ref, transaction, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(ref).toEqual(composer);
                    expect(transaction).toEqual({
                        expectedRevision: 3,
                        operations: [{ kind: 'text.clear' }],
                    });
                    calls.push('apply');
                    return { status: 'applied', revision: 4 };
                },
                focusComposer: async ({ ref, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(ref).toEqual(composer);
                    calls.push('focus');
                    return { status: 'focused' };
                },
                setComposerDecorations: async ({ ref, key, decorations, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(ref).toEqual(composer);
                    expect(key).toBe('acme.diagnostics');
                    expect(decorations).toBeNull();
                    calls.push('decorations');
                    return { status: 'set' };
                },
                acquireComposerInputLock: async ({ ref, request, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(ref).toEqual(composer);
                    expect(request).toEqual({ reason: 'Checking the selected issue', mode: 'submit' });
                    calls.push('lock');
                },
                pickComposerMedia: async ({ ref, request, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(ref).toEqual(composer);
                    expect(request).toEqual({ attachmentLocalId: 'image', kinds: ['image'] });
                    calls.push('pick');
                    return mediaHandle;
                },
                inspectComposerContent: async ({ handle, request, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(handle).toEqual(mediaHandle);
                    expect(request).toEqual({ offset: 0, maxBytes: 2 });
                    calls.push('inspect');
                    return { offset: 0, bytes: new Uint8Array([0x89, 0x50]), eof: true };
                },
                releaseComposerContent: async ({ handle, signal }) => {
                    expect(signal.aborted).toBe(false);
                    expect(handle).toEqual(mediaHandle);
                    calls.push('release');
                },
            },
        });

        expect(fixture.context.hostApi.version().methods).toEqual(expect.arrayContaining([
            'activeComposer',
            'readComposer',
            'watchComposer',
            'applyComposer',
            'focusComposer',
            'setComposerDecorations',
            'acquireComposerInputLock',
            'pickComposerMedia',
            'inspectComposerContent',
            'releaseComposerContent',
        ]));
        await expect(fixture.context.hostApi.activeComposer()).resolves.toEqual(composer);
        await expect(fixture.context.hostApi.readComposer(composer)).resolves.toEqual({ status: 'ready', snapshot });
        const observation = await fixture.context.hostApi.watchComposer(composer, () => undefined);
        await expect(fixture.context.hostApi.applyComposer(composer, {
            expectedRevision: 3,
            operations: [{ kind: 'text.clear' }],
        })).resolves.toEqual({ status: 'applied', revision: 4 });
        await expect(fixture.context.hostApi.focusComposer(composer)).resolves.toEqual({ status: 'focused' });
        await expect(fixture.context.hostApi.setComposerDecorations(
            composer,
            'acme.diagnostics',
            null,
        )).resolves.toEqual({ status: 'set' });
        const lock = await fixture.context.hostApi.acquireComposerInputLock(composer, {
            reason: 'Checking the selected issue',
            mode: 'submit',
        });
        await expect(fixture.context.hostApi.pickComposerMedia(composer, {
            attachmentLocalId: 'image',
            kinds: ['image'],
        })).resolves.toEqual(mediaHandle);
        await expect(fixture.context.hostApi.inspectComposerContent(mediaHandle, {
            offset: 0,
            maxBytes: 2,
        })).resolves.toEqual({ offset: 0, bytes: new Uint8Array([0x89, 0x50]), eof: true });
        await expect(fixture.context.hostApi.releaseComposerContent(mediaHandle)).resolves.toBeUndefined();

        observation.dispose();
        lock.dispose();
        expect(calls).toEqual([
            'active',
            'read',
            'watch',
            'apply',
            'focus',
            'decorations',
            'lock',
            'pick',
            'inspect',
            'release',
        ]);
        await fixture.dispose();
    });

    it('delivers schema-checked Composer snapshots and retires every established Composer resource', async () => {
        const composer = { kind: 'session', sessionId: 'session-lifecycle' } as const;
        const initialSnapshot: ComposerSnapshotV1 = {
            revision: 1,
            ref: composer,
            text: 'Initial draft',
            references: [],
            attachments: [],
            layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        const updatedSnapshot: ComposerSnapshotV1 = {
            ...initialSnapshot,
            revision: 2,
            text: 'Updated draft',
        };
        const releases: string[] = [];
        let watchSignal: AbortSignal | undefined;
        let lockSignal: AbortSignal | undefined;
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-13', mountNonce: 'fixture-mount-13' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                watchComposer: ({ signal }) => {
                    watchSignal = signal;
                    return { dispose: () => { releases.push('watch'); } };
                },
                acquireComposerInputLock: ({ signal }) => {
                    lockSignal = signal;
                    return { dispose: () => { releases.push('lock'); } };
                },
            },
        });
        const observedRevisions: number[] = [];
        const observation = await fixture.context.hostApi.watchComposer(composer, (snapshot) => {
            observedRevisions.push(snapshot.revision);
        });
        const lock = await fixture.context.hostApi.acquireComposerInputLock(composer, {
            reason: 'Keep the current draft stable',
            mode: 'submit',
        });

        fixture.emitComposerSnapshot(composer, updatedSnapshot);
        expect(observedRevisions).toEqual([2]);
        expect(() => fixture.emitComposerSnapshot(composer, {
            ...updatedSnapshot,
            revision: -1,
        })).toThrow();

        observation.dispose();
        expect(watchSignal?.aborted).toBe(true);
        expect(releases).toEqual(['watch']);
        fixture.emitComposerSnapshot(composer, {
            ...updatedSnapshot,
            revision: 3,
        });
        expect(observedRevisions).toEqual([2]);

        await fixture.retire('composer-lifecycle-replaced');
        expect(lockSignal?.aborted).toBe(true);
        expect(releases).toEqual(['watch', 'lock']);
        lock.dispose();
    });

    it('cancels a Composer resource before a late establishment can leak its release', async () => {
        const composer = { kind: 'session', sessionId: 'session-cancelled-observation' } as const;
        let handlerStarted!: () => void;
        const started = new Promise<void>((resolve) => { handlerStarted = resolve; });
        let releaseObserved!: () => void;
        const released = new Promise<void>((resolve) => { releaseObserved = resolve; });
        let observedSignal: AbortSignal | undefined;
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-14', mountNonce: 'fixture-mount-14' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                watchComposer: ({ signal }) => {
                    observedSignal = signal;
                    handlerStarted();
                    return new Promise((resolve) => {
                        signal.addEventListener('abort', () => {
                            resolve({ dispose: releaseObserved });
                        }, { once: true });
                    });
                },
            },
        });
        const cancellation = new AbortController();
        const pending = fixture.context.hostApi.watchComposer(composer, () => undefined, {
            signal: cancellation.signal,
        });
        await started;
        cancellation.abort();

        await expect(pending).rejects.toMatchObject({ code: 'aborted' });
        await released;
        expect(observedSignal?.aborted).toBe(true);
        await fixture.dispose();
    });

    it('preserves one strict host-selected portable selection through the public testkit', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'com.acme.provider',
                contributionId: 'github-connection',
                occurrenceId: 'provider-generation-a',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
            },
            role: 'setup',
            action: { pluginId: 'com.acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const targeted = PluginUiTargetedContributionsV1Schema.parse(initialSurface.targetedContributions);
        const result = {
            kind: 'submitted' as const,
            action: operation.action,
            input: { repository: 'happier-dev/happier' },
            selection: {
                target: {
                    pluginId: targeted.target.pluginId,
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'target-root' },
                },
                point: operation.point,
                contributor: {
                    pluginId: operation.contributor.pluginId,
                    contributionId: operation.contributor.contributionId,
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
                },
            },
            connectedAccount: { kind: 'none' as const },
            presentation: {
                connectedAccountLabel: null,
                machineDisplayName: 'Development Mac',
            },
        };
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-15', mountNonce: 'fixture-mount-15' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                selectActionInput: async () => result,
            },
        });

        await expect(fixture.context.hostApi.selectActionInput({ operation })).resolves.toEqual(result);
        await fixture.dispose();
    });

    it('projects the literal no-invoke Session draft through the public testkit', async () => {
        const serverStartDraft = {
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: { kind: 'path' as const, path: '/workspace' },
            agentTarget: {
                kind: 'agent' as const,
                identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
        };
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-16', mountNonce: 'fixture-mount-16' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                selectActionInput: async () => ({
                    kind: 'serverStartDraft' as const,
                    draft: serverStartDraft,
                }),
            },
        });

        const selected = await fixture.context.hostApi.selectActionInput({
            hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
            draft: { directory: '/workspace' },
        });
        expect(selected).toEqual({ kind: 'serverStartDraft', draft: serverStartDraft });
        expect('action' in selected).toBe(false);
        await fixture.dispose();
    });

    it('routes the dedicated New Session seed through the public testkit', async () => {
        const controller = new AbortController();
        const openNewSession = vi.fn(async ({ request, signal }) => {
            expect(request).toEqual({ prompt: 'Repair CI' });
            expect(signal.aborted).toBe(false);
        });
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-17', mountNonce: 'fixture-mount-17' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: { openNewSession },
        });

        await expect(fixture.context.hostApi.openNewSession(
            { prompt: 'Repair CI' },
            { signal: controller.signal },
        )).resolves.toBeUndefined();
        expect(openNewSession).toHaveBeenCalledOnce();
        await fixture.dispose();
    });

    it('lets an external plugin open the existing Event editor only when the host installs it', async () => {
        const seed = { eventRef: { pluginId: 'com.acme.source', localId: 'review' }, monitoringMachineId: 'machine',
            connectedAccount: { service: { pluginId: 'com.acme.source', localId: 'account' }, accountId: 'work' },
            setupInput: { repository: 'acme/widgets' } };
        const opened = vi.fn();
        const createFixture = (installed: boolean) => createPluginUiTestkit({
            identity, authorPlugin: { id: 'com.acme.external', version: '1.0.0' },
            surface: { kind: 'author-surface' }, surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: installed ? { openAutomationEvent: async ({ request }) => { opened(request); } } : {},
        });
        const unavailable = await createFixture(false);
        await expect(unavailable.context.hostApi.openAutomationEvent(seed)).rejects.toMatchObject({ code: 'unsupported_method' });
        expect(opened).not.toHaveBeenCalled();
        await unavailable.dispose();
        const available = await createFixture(true);
        await expect(available.context.hostApi.openAutomationEvent(seed)).resolves.toBeUndefined();
        expect(opened).toHaveBeenCalledExactlyOnceWith(seed);
        await available.dispose();
    });

    it('routes canonical Connected Accounts navigation through the supplied host boundary', async () => {
        const controller = new AbortController();
        const openConnectedAccounts = vi.fn(async ({ request, signal }) => {
            expect(request).toEqual({
                service: { pluginId: 'happier.scm.github', localId: 'github-account' },
                accountId: 'github:work',
            });
            expect(signal.aborted).toBe(false);
        });
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-18', mountNonce: 'fixture-mount-18' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: { openConnectedAccounts },
        });

        await expect(fixture.context.hostApi.openConnectedAccounts({
            service: { pluginId: 'happier.scm.github', localId: 'github-account' },
            accountId: 'github:work',
        }, { signal: controller.signal })).resolves.toBeUndefined();
        expect(openConnectedAccounts).toHaveBeenCalledOnce();
        await fixture.dispose();
    });

    it('lets an external author carry one exact selected preparation into openNewSession', async () => {
        const operation = {
            point: { pointId: 'review-sources', protocol: { id: 'review-sources', version: 1 } },
            contributor: {
                pluginId: 'com.acme.scm',
                contributionId: 'github',
                occurrenceId: 'scm-generation-1',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'scm-root' },
            },
            role: 'prepareReviewWorkspace',
            action: { pluginId: 'com.acme.scm', localId: 'prepare-review-workspace' },
        } as const;
        const targeted = PluginUiTargetedContributionsV1Schema.parse(initialSurface.targetedContributions);
        const result = {
            kind: 'submitted' as const,
            action: operation.action,
            input: { repository: 'acme/widgets' },
            selection: {
                target: {
                    pluginId: targeted.target.pluginId,
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'target-root' },
                },
                point: operation.point,
                contributor: {
                    pluginId: operation.contributor.pluginId,
                    contributionId: operation.contributor.contributionId,
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'scm-root' },
                },
            },
            connectedAccount: { kind: 'none' as const },
            presentation: {
                connectedAccountLabel: null,
                machineDisplayName: 'Development Mac',
            },
        };
        const opened = vi.fn(async () => undefined);
        const watched = vi.fn(async () => ({ digest: firstDigest }));
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-19', mountNonce: 'fixture-mount-19' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                selectActionInput: async () => result,
                openNewSession: opened,
                watchResource: watched,
            },
        });

        const abandonedLifetime = new AbortController();
        const abandoned = await fixture.context.hostApi.selectActionInput(
            { operation },
            { signal: abandonedLifetime.signal },
        );
        if (abandoned.kind !== 'submitted') throw new Error('expected submitted preparation');
        abandonedLifetime.abort('selection_abandoned');
        await expect(fixture.context.hostApi.openNewSession(
            { checkoutIntent: 'preparedReviewWorkspace' },
            { preparedReviewWorkspace: { operation, result: abandoned } },
        )).rejects.toMatchObject({ code: 'invalid_payload' });

        const selected = await fixture.context.hostApi.selectActionInput({ operation });
        expect(selected.kind).toBe('submitted');
        if (selected.kind !== 'submitted') throw new Error('expected submitted preparation');
        const sourceResource = { pluginId: 'com.acme.scm', localId: 'changes' } as const;
        const sourceWatch = await fixture.context.hostApi.watchResource(sourceResource, () => undefined, {
            input: selected.input, selectedActionInput: { operation, result: structuredClone(selected) },
        });
        expect(watched).toHaveBeenCalledWith(expect.objectContaining({
            resource: sourceResource, input: selected.input, selectedActionInput: { operation, result: selected },
        }));
        await expect(fixture.context.hostApi.watchResource(sourceResource, () => undefined, {
            selectedActionInput: { operation, result: { ...selected, input: { repository: 'tampered' } } },
        })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(watched).toHaveBeenCalledOnce();
        sourceWatch.dispose();
        await expect(fixture.context.hostApi.openNewSession(
            { checkoutIntent: 'preparedReviewWorkspace', prompt: 'Counterfeit the preparation' },
            {
                preparedReviewWorkspace: {
                    operation,
                    result: {
                        ...selected,
                        input: { repository: 'attacker/replacement' },
                    },
                },
            },
        )).rejects.toMatchObject({ code: 'invalid_payload' });
        await fixture.context.hostApi.openNewSession(
            { checkoutIntent: 'preparedReviewWorkspace', prompt: 'Review this pull request' },
            { preparedReviewWorkspace: { operation, result: selected } },
        );
        expect(opened).toHaveBeenCalledWith(expect.objectContaining({
            request: {
                checkoutIntent: 'preparedReviewWorkspace',
                prompt: 'Review this pull request',
            },
            preparedReviewWorkspace: { operation, result },
            consumePreparedReviewWorkspace: true,
        }));
        await expect(fixture.context.hostApi.openNewSession(
            { checkoutIntent: 'preparedReviewWorkspace', prompt: 'Replay the preparation' },
            { preparedReviewWorkspace: { operation, result: selected } },
        )).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(opened).toHaveBeenCalledOnce();
        await fixture.dispose();
    });

    it('does not advertise semantic roles that no public producer can emit', () => {
        expect(PluginUiSemanticRoleSchema.safeParse('option').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('form').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('grid').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('gridcell').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('radiogroup').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('row').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('columnheader').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('separator').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('tabpanel').success).toBe(true);
        expect(PluginUiSemanticRoleSchema.safeParse('combobox').success).toBe(false);
        expect(PluginUiSemanticRoleSchema.safeParse('text').success).toBe(false);
    });

    it('routes a mount-bound current-UI enrichment replacement and clear through one host boundary', async () => {
        const semantic = createSemanticAdapter();
        const published: unknown[] = [];
        let resolveFirst!: () => void;
        let resolveSecond!: () => void;
        const firstDelivered = new Promise<void>((resolve) => { resolveFirst = resolve; });
        const secondDelivered = new Promise<void>((resolve) => { resolveSecond = resolve; });

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-20', mountNonce: 'fixture-mount-20' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
            handlers: {
                publishCurrentUiContext: ({ enrichment }) => {
                    published.push(enrichment);
                    if (published.length === 1) resolveFirst();
                    if (published.length === 2) resolveSecond();
                },
            },
        });

        fixture.context.hostApi.publishCurrentUiContext({
            entity: { kind: 'review', label: 'PR #42' },
            commands: [{
                title: 'Open review',
                command: { kind: 'openSurface', destination: 'review-detail' },
            }],
        });
        await firstDelivered;
        fixture.context.hostApi.publishCurrentUiContext(null);
        await secondDelivered;

        expect(published).toEqual([
            {
                entity: { kind: 'review', label: 'PR #42' },
                commands: [{
                    title: 'Open review',
                    command: { kind: 'openSurface', destination: 'review-detail' },
                }],
            },
            null,
        ]);
        await fixture.dispose();
    });

    it('mounts a strict public context and routes real public host operations through supplied boundaries', async () => {
        const semantic = createSemanticAdapter();
        const resourceInputs: unknown[] = [];
        let resource = {
            contentType: 'application/json',
            digest: firstDigest,
            bytes: new Uint8Array([1, 2, 3]),
        };
        const calls: string[] = [];
        const openSurfaceOptions: unknown[] = [];
        let resolveDiagnostic!: () => void;
        let deliveredDiagnostic: PluginDiagnosticData | undefined;
        const diagnosticDelivered = new Promise<void>((resolve) => { resolveDiagnostic = resolve; });

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-21', mountNonce: 'fixture-mount-21' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            launchInput: { reviewId: 'review-7' },
            subPath: 'reviews/current',
            adapter: semantic.adapter,
            handlers: {
                executeAction: async (request) => {
                    const { action, input, signal } = request;
                    calls.push(`action:${typeof action === 'string' ? action : action.localId}`);
                    expect(signal.aborted).toBe(false);
                    expect(Object.hasOwn(request, 'input')).toBe(true);
                    return input === undefined ? 'omitted' : { accepted: input };
                },
                selectActionInput: async ({ request, signal }) => {
                    if (!('operation' in request)) throw new Error('expected targeted Action request');
                    calls.push(`select:${request.operation.action.localId}`);
                    expect(signal.aborted).toBe(false);
                    return { kind: 'cancelled' };
                },
                readResource: async ({ resource: requested, input }) => {
                    calls.push(`resource:${typeof requested === 'string' ? requested : 'hostRead' in requested ? requested.hostRead : requested.localId}`);
                    resourceInputs.push(input);
                    return resource;
                },
                watchResource: ({ resource: requested, signal }) => {
                    calls.push(`watch:${typeof requested === 'string' ? requested : 'hostRead' in requested ? requested.hostRead
                        : 'readAuthority' in requested ? requested.readAuthority.consumer.localId : requested.localId}`);
                    expect(signal.aborted).toBe(false);
                    return { digest: firstDigest };
                },
                openSurface: async ({ view, input, subPath, instanceKey, presentation, ...options }) => {
                    openSurfaceOptions.push(options);
                    calls.push(`open:${typeof view === 'string' ? view : view.localId}:${subPath ?? ''}:${instanceKey ?? ''}:${presentation ?? ''}:${JSON.stringify(input)}`);
                },
                setUnsavedChanges: async ({ isDirty }) => {
                    calls.push(`dirty:${isDirty}`);
                },
                replacePageLocation: async ({ subPath, backLocation, preserveUnsavedChanges, view }) => {
                    calls.push(`replace:${subPath}:${backLocation ?? ''}:${preserveUnsavedChanges}:${view ?? ''}`);
                    return subPath;
                },
                notify: async ({ message }) => { calls.push(`notify:${message}`); },
                confirm: async ({ message }) => {
                    calls.push(`confirm:${message}`);
                    return true;
                },
                diagnostic: ({ data }) => {
                    calls.push(`diagnostic:${data.code}`);
                    deliveredDiagnostic = data;
                    resolveDiagnostic();
                },
                readClipboard: async () => 'copied review',
                writeClipboard: async ({ value }) => { calls.push(`clipboard:${value}`); },
                openExternalLink: async ({ url }) => { calls.push(`external:${url}`); },
            },
        });

        expect(fixture.context.plugin).toEqual({ id: 'com.acme.fixture', version: '1.0.0' });
        expect(fixture.context.surface).toEqual(initialSurface);
        expect(fixture.context).not.toHaveProperty('view');
        expect(fixture.context.launchInput).toEqual({ reviewId: 'review-7' });
        expect(fixture.context.subPath).toBe('reviews/current');
        expect(fixture.context.signal.aborted).toBe(false);
        expect(semantic.mounts).toHaveLength(1);
        expect(semantic.mounts[0]?.context).toBe(fixture.context);
        expect(semantic.mounts[0]?.signal).toBe(fixture.context.signal);

        await expect(fixture.context.hostApi.executeAction('save-review', { reviewId: 'review-7' }))
            .resolves.toEqual({ accepted: { reviewId: 'review-7' } });
        await expect(fixture.context.hostApi.executeAction('save-review'))
            .resolves.toBe('omitted');
        await expect(fixture.context.hostApi.selectActionInput({
            operation: {
                point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
                contributor: {
                    pluginId: 'com.acme.provider',
                    contributionId: 'provider',
                    occurrenceId: 'provider-generation-a',
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
                },
                role: 'setup',
                action: { pluginId: 'com.acme.provider', localId: 'setup' },
            },
        })).resolves.toEqual({ kind: 'cancelled' });
        await expect(fixture.context.hostApi.readResource('review', { input: { reviewId: 'review-7' } }))
            .resolves.toMatchObject({ contentType: 'application/json', digest: firstDigest, bytes: new Uint8Array([1, 2, 3]) });
        expect(resourceInputs).toEqual([{ reviewId: 'review-7' }]);
        await fixture.context.hostApi.openSurface('review-detail', { reviewId: 'review-7' }, {
            subPath: 'details',
            backLocation: '',
            instanceKey: 'review-7',
        });
        await fixture.context.hostApi.openSurface('review-detail', { reviewId: 'review-8' }, { presentation: 'window' });
        expect(openSurfaceOptions[0]).toHaveProperty('backLocation', '');
        expect(openSurfaceOptions[1]).not.toHaveProperty('backLocation');
        await fixture.context.hostApi.setUnsavedChanges(true);
        await fixture.context.hostApi.setUnsavedChanges(false);
        expect(calls).toContain('dirty:true');
        expect(calls).toContain('dirty:false');
        await expect(fixture.context.hostApi.replacePageLocation('/details/7/', {
            backLocation: '/details/',
            preserveUnsavedChanges: true,
            view: 'review-detail',
        })).resolves.toEqual({ subPath: 'details/7' });
        await fixture.context.hostApi.notify('Review saved');
        await expect(fixture.context.hostApi.confirm('Publish review?')).resolves.toBe(true);
        fixture.context.hostApi.diagnostic({
            code: 'fixture.ready',
            severity: 'info',
            remediation: { kind: 'openUrl', url: 'https://example.test/help' },
        });
        await diagnosticDelivered;
        expect(deliveredDiagnostic).toMatchObject({
            remediation: { kind: 'openUrl', url: 'https://example.test/help' },
        });
        await expect(fixture.context.hostApi.readClipboard()).resolves.toBe('copied review');
        await fixture.context.hostApi.writeClipboard('review link');
        await fixture.context.hostApi.openExternalLink('https://example.test/reviews/7');
        expect(calls).toContain('replace:details/7:details:true:review-detail');

        const contextUpdates: string[] = [];
        const contextSubscription = await fixture.context.hostApi.watchContext((context) => {
            contextUpdates.push(context.locale);
        });
        const resourceEvents: string[] = [];
        const resourceSubscription = await fixture.context.hostApi.watchResource('review', (event) => {
            if (event.kind === 'invalidated') resourceEvents.push(`${event.kind}:${event.digest}`);
        });
        const target = await fixture.getByRole('button', { name: 'Save review', state: { disabled: false } });
        expect(target).toEqual({ role: 'button', name: 'Save review', state: { disabled: false } });
        expect(target).not.toHaveProperty('handle');
        expect(target).not.toHaveProperty('revision');
        const invocationClock = vi.spyOn(Date, 'now').mockReturnValue(1_777_777_777_777);
        await fixture.press(target);
        invocationClock.mockRestore();
        expect(semantic.invokes).toEqual([{
            revision: 1,
            handle: 'save-review',
            action: 'press',
            invokedAtMs: 1_777_777_777_777,
            target: { role: 'button', name: 'Save review', state: { disabled: false } },
        }]);

        const updatedSurface = { ...initialSurface, locale: 'de-CH' as const };
        await fixture.updateSurface(updatedSurface);
        expect(semantic.updates).toHaveLength(1);
        expect(semantic.updates[0]?.surface).toEqual(updatedSurface);
        expect(contextUpdates).toEqual(['de-CH']);
        await expect(fixture.context.hostApi.context()).resolves.toEqual(updatedSurface);
        await expect(fixture.press(target)).rejects.toMatchObject({ code: 'stale_surface' });

        resource = { contentType: 'application/json', digest: secondDigest, bytes: new Uint8Array([4, 5, 6]) };
        fixture.invalidateResource('review', secondDigest);
        expect(resourceEvents).toEqual([`invalidated:${secondDigest}`]);
        await expect(fixture.context.hostApi.readResource('review'))
            .resolves.toMatchObject({ digest: secondDigest, bytes: new Uint8Array([4, 5, 6]) });

        contextSubscription.dispose();
        resourceSubscription.dispose();
        expect(calls).toEqual(expect.arrayContaining([
            'action:save-review',
            'select:setup',
            'resource:review',
            'watch:review',
            'open:review-detail:details:review-7::{"reviewId":"review-7"}',
            'open:review-detail:::window:{"reviewId":"review-8"}',
            'notify:Review saved',
            'confirm:Publish review?',
            'diagnostic:fixture.ready',
            'clipboard:review link',
            'external:https://example.test/reviews/7',
        ]));
    });

    it('accepts cross-realm Uint8Array resource bytes and still rejects other typed arrays', async () => {
        const realmBytes = new Script('new Uint8Array([7, 8, 9])').runInContext(createContext({})) as Uint8Array;
        expect(realmBytes).not.toBeInstanceOf(Uint8Array);
        const resource = {
            contentType: 'application/octet-stream',
            digest: firstDigest,
            bytes: realmBytes,
        };
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-22', mountNonce: 'fixture-mount-22' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                readResource: async ({ resource: requested }) => {
                    if (requested !== 'cross-realm') throw new Error('unexpected resource');
                    return resource;
                },
            },
        });

        await expect(fixture.context.hostApi.readResource('cross-realm'))
            .resolves.toMatchObject({ bytes: new Uint8Array([7, 8, 9]) });

        resource.bytes = new Int8Array([7, 8, 9]) as unknown as Uint8Array;
        await expect(fixture.context.hostApi.readResource('cross-realm'))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        await fixture.dispose();
    });

    it('settles a new page location and re-renders the surface with it', async () => {
        // A full-page surface reads its plugin-local location as an input, and
        // the host changes that input for navigation the page never performed
        // — system Back walking a declared step, a deep link, history movement.
        // A fixture that captured the location once could mount a page at one
        // location and never move it, so no author test could close that loop.
        const semantic = createSemanticAdapter();
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-23', mountNonce: 'fixture-mount-23' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            subPath: 'reviews/current',
            adapter: semantic.adapter,
        });

        try {
            expect(fixture.context.subPath).toBe('reviews/current');

            await fixture.updatePageLocation('/reviews/7/');

            expect(semantic.updates).toHaveLength(1);
            // Normalized by the same owner the request schema uses, so a
            // fixture cannot settle a location the real host would refuse.
            expect(semantic.updates[0]?.subPath).toBe('reviews/7');
            // A location change is not a context change: the surface fact the
            // page was mounted with survives it.
            expect(semantic.updates[0]?.surface).toEqual(initialSurface);
            await expect(fixture.updatePageLocation('../escape'))
                .rejects.toBeInstanceOf(Error);
        } finally {
            await fixture.dispose();
        }
    });

    it('keeps host-read inputs distinct through Resource reads, invalidation and retirement', async () => {
        const reference = { hostRead: 'usage.query' as const, input: { queries: [{ id: 'current' }] } };
        const otherReference = { hostRead: 'usage.query' as const, input: { queries: [{ id: 'comparison' }] } };
        const watchSignals: AbortSignal[] = [];
        const currentDigests: string[] = [];
        const otherDigests: string[] = [];
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-host-read', mountNonce: 'fixture-host-read-mount' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                readResource: ({ resource }) => {
                    expect(resource).toEqual(reference);
                    return { contentType: 'application/json', digest: firstDigest, bytes: new Uint8Array([55]) };
                },
                watchResource: ({ resource, signal }) => {
                    expect([reference, otherReference]).toContainEqual(resource);
                    watchSignals.push(signal);
                    return { digest: firstDigest };
                },
            },
        });
        try {
            await expect(fixture.context.hostApi.readResource(reference)).resolves.toMatchObject({ bytes: new Uint8Array([55]) });
            const current = await fixture.context.hostApi.watchResource(reference, event => {
                if (event.kind === 'invalidated') currentDigests.push(event.digest);
            });
            const other = await fixture.context.hostApi.watchResource(otherReference, event => {
                if (event.kind === 'invalidated') otherDigests.push(event.digest);
            });
            expect(current).toMatchObject({ admittedDigest: firstDigest });
            fixture.invalidateResource({ input: { queries: [{ id: 'current' }] }, hostRead: 'usage.query' }, secondDigest);
            expect(currentDigests).toEqual([secondDigest]);
            expect(otherDigests).toEqual([]);
            other.dispose();
            await fixture.retire('host-read-mount-replaced');
            expect(watchSignals.every(signal => signal.aborted)).toBe(true);
            await expect(fixture.context.hostApi.readResource(reference)).rejects.toMatchObject({ code: 'ui_host_unavailable' });
            await expect(fixture.context.hostApi.watchResource(reference, () => {})).rejects.toMatchObject({ code: 'ui_host_unavailable' });
            current.dispose();
        } finally {
            await fixture.dispose();
        }
    });

    it('returns the exact Resource watch establishment digest through the public testkit', async () => {
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-24', mountNonce: 'fixture-mount-24' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                watchResource: () => ({ digest: firstDigest }),
            },
        });

        try {
            const subscription = await fixture.context.hostApi.watchResource('review', () => undefined);

            expect(subscription).toMatchObject({ admittedDigest: firstDigest });

            subscription.dispose();
        } finally {
            await fixture.dispose();
        }
    });

    it('keeps host Resource invalidations scoped to the Action and canonical input', async () => {
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-host-reads', mountNonce: 'fixture-host-reads' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: { watchResource: () => ({ digest: firstDigest }) },
        });
        const input = { source: { pluginId: 'com.acme.fixture', localId: 'quota' }, accountId: 'account-1' };
        const quotaEvents: string[] = [];
        const usageEvents: string[] = [];
        const otherEvents: string[] = [];
        try {
            await fixture.context.hostApi.watchResource({ hostRead: 'connectedServices.quota.get', input },
                event => { if (event.kind === 'invalidated') quotaEvents.push(event.digest); });
            await fixture.context.hostApi.watchResource({ hostRead: 'usage.query', input },
                event => { if (event.kind === 'invalidated') usageEvents.push(event.digest); });
            await fixture.context.hostApi.watchResource({ hostRead: 'connectedServices.quota.get', input: { ...input, accountId: 'account-2' } },
                event => { if (event.kind === 'invalidated') otherEvents.push(event.digest); });

            fixture.invalidateResource({ hostRead: 'connectedServices.quota.get', input: {
                accountId: 'account-1', source: { localId: 'quota', pluginId: 'com.acme.fixture' },
            } }, secondDigest);

            expect(quotaEvents).toEqual([secondDigest]);
            expect(usageEvents).toEqual([]);
            expect(otherEvents).toEqual([]);
        } finally {
            await fixture.dispose();
        }
    });

    it('preserves a supplied host-boundary refusal without pretending the fixture owns surface admission', async () => {
        let calls = 0;
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-25', mountNonce: 'fixture-mount-25' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
            handlers: {
                openSurface: async ({ view }) => {
                    expect(typeof view === 'string' ? view : view.localId).toBe('review-detail');
                    calls += 1;
                    const refusal = new PluginError({
                        code: 'denied',
                        message: 'The host did not admit the Review details panel.',
                        details: { requestId: 'fixture-request-refusal' },
                        failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null },
                        remediation: { kind: 'openSettings', path: '/settings/accounts' },
                        diagnostics: [{ code: 'destination_not_admitted', severity: 'error' }],
                    });
                    throw refusal;
                },
            },
        });

        try {
            const failure = await fixture.context.hostApi
                .openSurface('review-detail', { reviewId: 'review-7' })
                .catch((error: unknown) => error);
            expect(isPluginError(failure)).toBe(true);
            expect(failure).toMatchObject({
                name: 'PluginError',
                code: 'denied',
                message: 'The host did not admit the Review details panel.',
                details: { requestId: 'fixture-request-refusal' },
                data: { failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null } },
                remediation: { kind: 'openSettings', path: '/settings/accounts' },
                retryable: false,
                diagnostics: [{ code: 'destination_not_admitted', severity: 'error' }],
            });
            expect(calls).toBe(1);
        } finally {
            await fixture.dispose();
        }
    });

    it('keeps all matching list targets and waits for one asynchronously rendered semantic target', async () => {
        const semantic = createMutableSemanticAdapter([
            { handle: 'row-1', role: 'listitem', name: 'First review' },
            { handle: 'row-2', role: 'listitem', name: 'Second review' },
        ]);
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-26', mountNonce: 'fixture-mount-26' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
        });

        await expect(fixture.getAllByRole('listitem')).resolves.toEqual([
            { role: 'listitem', name: 'First review' },
            { role: 'listitem', name: 'Second review' },
        ]);
        await expect(fixture.queryAllByRole('listitem')).resolves.toHaveLength(2);
        await expect(fixture.queryAllByRole('button')).resolves.toEqual([]);

        const rendered = fixture.findByRole('status', { name: 'Reviews loaded' });
        await new Promise<void>((resolve) => { setTimeout(resolve, 20); });
        semantic.setNodes([{ handle: 'loaded-status', role: 'status', name: 'Reviews loaded' }]);
        await expect(rendered).resolves.toEqual({ role: 'status', name: 'Reviews loaded' });

        await fixture.dispose();
    });

    it('retires an awaiting semantic query with its surface generation', async () => {
        const semantic = createMutableSemanticAdapter([]);
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-27', mountNonce: 'fixture-mount-27' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
        });

        const waiting = fixture.findByRole('status', { name: 'Reviews loaded' });
        await fixture.dispose();

        await expect(waiting).rejects.toMatchObject({ code: 'stale_surface' });
    });

    it('does not return a semantic target whose snapshot resolves after retirement', async () => {
        let resolveSnapshot!: (snapshot: Readonly<{
            revision: number;
            nodes: readonly PluginUiSemanticAdapterNode[];
        }>) => void;
        let resolveSnapshotStarted!: () => void;
        const snapshotStarted = new Promise<void>((resolve) => { resolveSnapshotStarted = resolve; });
        const adapter: PluginUiSemanticSurfaceAdapter<AuthorSurface> = {
            async mount() {
                return {
                    snapshot: async () => {
                        resolveSnapshotStarted();
                        return await new Promise((resolve) => { resolveSnapshot = resolve; });
                    },
                    async update() {},
                    async invoke() {},
                    async dispose() {},
                };
            },
        };
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-28', mountNonce: 'fixture-mount-28' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter,
        });

        const pending = fixture.findByRole('button', { name: 'Save review' });
        await snapshotStarted;
        await fixture.dispose();
        resolveSnapshot({
            revision: 1,
            nodes: [{ handle: 'save-review', role: 'button', name: 'Save review', actions: ['press'] }],
        });

        await expect(pending).rejects.toMatchObject({ code: 'stale_surface' });
    });

    it('rejects a retained target when its adapter handle now names different semantics', async () => {
        const semantic = createMutableSemanticAdapter([
            { handle: 'reused-handle', role: 'button', name: 'Retry review', actions: ['press'] },
        ]);
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-29', mountNonce: 'fixture-mount-29' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
        });
        const retained = await fixture.getByRole('button', { name: 'Retry review' });

        semantic.setNodes([
            { handle: 'reused-handle', role: 'button', name: 'Delete review', actions: ['press'] },
        ]);

        await expect(fixture.press(retained)).rejects.toMatchObject({ code: 'stale_surface' });
        expect(semantic.invokes).toEqual([]);
        await fixture.dispose();
    });

    it('advertises and routes optional opaque openable-content boundaries only when installed', async () => {
        const semantic = createSemanticAdapter();
        const reference = { kind: 'workspaceFile', handle: 'mounted_file_1' } as const;
        let observedStat: PluginUiTestkitStatOpenableContentInput | undefined;
        const observedReads: PluginUiTestkitReadOpenableContentInput[] = [];
        let resolveReadCancellation!: () => void;
        const readCancellationStarted = new Promise<void>((resolve) => { resolveReadCancellation = resolve; });
        let readCancellationObserved = false;
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-30', mountNonce: 'fixture-mount-30' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
            handlers: {
                statOpenableContent: async ({ ref, signal }) => {
                    observedStat = { ref, signal };
                    return {
                        status: 'ready',
                        mimeType: 'text/plain',
                        contentClass: 'text',
                        extension: '.txt',
                        sizeBytes: 5,
                        revision: 'revision-1',
                    };
                },
                readOpenableContent: async ({ request, signal }) => {
                    observedReads.push({ request, signal });
                    if (request.expectedRevision === 'revision-cancellation') {
                        resolveReadCancellation();
                        await new Promise<void>((resolve) => {
                            signal.addEventListener('abort', () => {
                                readCancellationObserved = signal.aborted;
                                resolve();
                            }, { once: true });
                        });
                        return { status: 'cancelled' };
                    }
                    return {
                        status: 'ready',
                        content: { kind: 'utf8', text: 'hello' },
                        revision: 'revision-1',
                    };
                },
            },
        });

        expect(fixture.context.hostApi.version().methods).toEqual(expect.arrayContaining([
            'statOpenableContent',
            'readOpenableContent',
        ]));
        await expect(fixture.context.hostApi.statOpenableContent(reference)).resolves.toEqual({
            status: 'ready',
            mimeType: 'text/plain',
            contentClass: 'text',
            extension: '.txt',
            sizeBytes: 5,
            revision: 'revision-1',
        });
        await expect(fixture.context.hostApi.readOpenableContent({
            ref: reference,
            expectedRevision: 'revision-1',
            maxBytes: 64,
        })).resolves.toEqual({
            status: 'ready',
            content: { kind: 'utf8', text: 'hello' },
            revision: 'revision-1',
        });
        await expect(fixture.context.hostApi.readOpenableContent({
            ref: reference,
            expectedRevision: 'revision-1',
        })).resolves.toEqual({
            status: 'ready',
            content: { kind: 'utf8', text: 'hello' },
            revision: 'revision-1',
        });
        expect(observedStat?.ref).toEqual(reference);
        expect(observedStat?.signal.aborted).toBe(false);
        expect(observedReads.map((input) => input.request)).toEqual([
            { ref: reference, expectedRevision: 'revision-1', maxBytes: 64 },
            {
                ref: reference,
                expectedRevision: 'revision-1',
                maxBytes: DEFAULT_OPENABLE_CONTENT_MAX_BYTES_V1,
            },
        ]);
        for (const value of [observedStat, ...observedReads]) {
            if (!value) throw new Error('The installed openable-content handler was not invoked.');
            expect(value.signal.aborted).toBe(false);
            expect(value).not.toHaveProperty('path');
            expect(value).not.toHaveProperty('mount');
            expect(value).not.toHaveProperty('currentness');
        }
        const cancellation = new AbortController();
        const pendingCancellation = fixture.context.hostApi.readOpenableContent({
            ref: reference,
            expectedRevision: 'revision-cancellation',
        }, { signal: cancellation.signal });
        await readCancellationStarted;
        cancellation.abort();
        await expect(pendingCancellation).rejects.toMatchObject({ code: 'aborted' });
        expect(readCancellationObserved).toBe(true);
        await fixture.dispose();

        const absent = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-31', mountNonce: 'fixture-mount-31' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: createSemanticAdapter().adapter,
        });
        expect(absent.context.hostApi.version().methods).not.toEqual(expect.arrayContaining([
            'statOpenableContent',
            'readOpenableContent',
        ]));
        await expect(absent.context.hostApi.statOpenableContent(reference)).rejects.toMatchObject({ code: 'unsupported_method' });
        await expect(absent.context.hostApi.readOpenableContent({
            ref: reference,
            expectedRevision: 'revision-1',
        })).rejects.toMatchObject({ code: 'unsupported_method' });
        await absent.dispose();
    });

    it('propagates cancellation, retires a generation, and disposes the semantic mount exactly once', async () => {
        const semantic = createSemanticAdapter();
        let resolveStarted!: () => void;
        const started = new Promise<void>((resolve) => { resolveStarted = resolve; });

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-32', mountNonce: 'fixture-mount-32' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
            handlers: {
                executeAction: async ({ signal }) => {
                    resolveStarted();
                    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
                    return null;
                },
            },
        });
        const cancellation = new AbortController();
        const pending = fixture.context.hostApi.executeAction('wait-for-review', {}, { signal: cancellation.signal });
        await started;
        cancellation.abort();

        await expect(pending).rejects.toMatchObject({ code: 'aborted' });
        await fixture.retire('replacement_generation');
        expect(fixture.context.signal.aborted).toBe(true);
        await expect(fixture.context.hostApi.context()).rejects.toMatchObject({ code: 'ui_host_unavailable' });
        await Promise.all([fixture.dispose(), fixture.dispose()]);
        expect(semantic.disposalCount()).toBe(1);
    });

    it('rejects a semantic target when the adapter advances its own revision', async () => {
        const semantic = createSemanticAdapter();
        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-33', mountNonce: 'fixture-mount-33' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
        });
        const target = await fixture.getByRole('button', { name: 'Save review' });

        semantic.advanceRevision();

        await expect(fixture.press(target)).rejects.toMatchObject({ code: 'stale_surface' });
        expect(semantic.invokes).toEqual([]);
        await fixture.dispose();
    });

    it('rejects malformed mount contexts through the actual public client and exposes no renderer or host-private state', async () => {
        const semantic = createSemanticAdapter();
        await expect(createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-34', mountNonce: 'fixture-mount-34' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: { ...initialSurface, locale: '' },
            adapter: semantic.adapter,
        })).rejects.toMatchObject({ code: 'invalid_payload' });

        const fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-35', mountNonce: 'fixture-mount-35' },
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            surface: { kind: 'author-surface' },
            surfaceContext: initialSurface,
            adapter: semantic.adapter,
        });
        const found = await fixture.getByRole('button', { name: 'Save review' });
        const queried = await fixture.queryByRole('button', { name: 'Save review' });
        for (const result of [found, queried]) {
            expect(result).toBeDefined();
            for (const privateName of ['handle', 'revision', 'tree', 'nodes', 'renderer']) {
                expect(result).not.toHaveProperty(privateName);
            }
        }
        await expect(fixture.press({ ...found })).rejects.toMatchObject({ code: 'stale_surface' });
        for (const privateName of ['tree', 'nodes', 'transport', 'store', 'artifact', 'cache', 'generation', 'inspect']) {
            expect(fixture).not.toHaveProperty(privateName);
            expect(fixture.context).not.toHaveProperty(privateName);
        }
        await fixture.dispose();
    });
});
