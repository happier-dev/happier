import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { readPluginActionReadObserver } from '@happier-dev/cli-common/plugins/registration/actionInputParser';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';

import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import type { ResolvedContributionRegistry, ResolvedResourceContribution } from '@/plugins/projection/registry/types';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import type { ImmutablePluginGenerationRecord } from '@/plugins/store/registry/generationStore';
import type { HostRuntimeLimitMeasurementSample } from '@/agent/runtime/state/runtimeLimitMeasurement';

import { createTargetActionInvocationRegistry } from '../targetActionRegistry';
import { createUnavailablePluginServicesFactory } from './factory';
import { createDynamicResourceActionBinding } from './resourceActions';
import {
    createStablePluginResourcesOwner,
    type ResolveSessionResourceAccess,
    type StablePluginResourcesOwner,
} from './resources';
import { createStablePluginUiResourceWatchOwner, UI_RESOURCE_WATCH_DELIVERY_LIMITS, type HostResourceWatchError } from './uiResourceWatch';
import { accountSettingsParse } from '@happier-dev/protocol';
import { createDaemonShutdownController } from '@/daemon/lifecycle/shutdown';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

/**
 * The daemon half of the EU-4b invalidation transport.
 *
 * Every case runs the REAL producer (`createStablePluginResourcesOwner`, bound
 * exactly as a plugin receives it) into the REAL delivery owner. No test stub is
 * the only producer in any passing case: the only authored fake is the plugin's
 * own `read`/`observe`, which is the code a plugin genuinely supplies.
 */

const GENERATION = 'registry:eu4b';

const roots: string[] = [];

describe('native host Resource binding', () => {
    it('holds an admitted observer across idle time, publishes a changed digest once and releases it on cancellation', async () => {
        const owner = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null,
        });
        const lifetime = new AbortController();
        const baseline = digest(Buffer.from('initial'));
        const changed = digest(Buffer.from('changed'));
        const admit = vi.fn();
        const send = vi.fn();
        const dispose = vi.fn();
        let publish: (value: string) => void = () => {};
        vi.useFakeTimers();
        try {
            const observing = owner.followHost({
                accountId: 'requester', subscriptionId: 'services', resource: {
                    hostRead: 'machines.services.list', input: { serverId: 'home', machineId: 'machine' },
                },
                async bind(_signal, emit) {
                    admit();
                    publish = emit;
                    return { digest: baseline, dispose };
                },
                signal: lifetime.signal,
                onOpen: async () => {},
                onEvent: async (event) => { send(event); },
            });
            await vi.advanceTimersByTimeAsync(60_000);
            expect(admit).toHaveBeenCalledTimes(1);
            expect(send).toHaveBeenCalledTimes(0);
            publish(changed);
            publish(changed);
            await vi.advanceTimersByTimeAsync(0);
            expect(send.mock.calls).toEqual([[{ version: 1, subscriptionId: 'services', kind: 'invalidated', digest: changed }]]);
            lifetime.abort();
            await observing;
            expect(dispose).toHaveBeenCalledTimes(1);
        } finally {
            lifetime.abort();
            owner.retire();
            vi.useRealTimers();
        }
    });
    it('delivers every finite page to its exact watch with acknowledgement backpressure', async () => {
        const owner = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null,
        });
        const resource = { hostRead: 'machines.services.logs' as const,
            input: { serverId: 'home', machineId: 'machine', serviceId: 'service' },
            expectedGeneration: 'generation', sourceRevision: 'source' };
        const page = (text: string) => {
            const bytes = Buffer.from(JSON.stringify({ kind: 'page', page: {
                sourceRevision: 'source', text, nextCursor: null, truncated: true } }));
            return { contentType: 'application/json', bytesBase64: bytes.toString('base64'), digest: digest(bytes) };
        };
        const pages = [page('first\n'), page('second\n')];
        let emit!: (digest: string, delivered?: typeof pages) => void | Promise<void>;
        let disposed = 0;
        await owner.openHost({ accountId: 'account', subscriptionId: 'pages', resource,
            async bind(_signal, publish) { emit = publish; return { digest: digest(Buffer.from('initial')),
                dispose() { disposed++; } }; } });
        const demand = { hostAccountId: 'account', subscriptionId: 'pages', resource };
        let acknowledged = false;
        const delivered = Promise.resolve(emit(pages[1]!.digest, pages)).then(() => { acknowledged = true; });
        try {
            await Promise.resolve();
            expect(acknowledged).toBe(false);
            expect(await owner.next(demand)).toEqual({ status: 'event', event: {
                version: 1, subscriptionId: 'pages', kind: 'pages', pages } });
            await delivered;
            // Equal text/digest can be a second real log line, unlike an equal invalidation.
            const repeated = Promise.resolve(emit(pages[1]!.digest, [pages[1]!]));
            expect(await owner.next(demand)).toMatchObject({ status: 'event', event: { kind: 'pages', pages: [pages[1]!] } });
            await repeated;
            const pending = Promise.resolve(emit(pages[0]!.digest, [pages[0]!]));
            expect(await owner.close(demand)).toBe(true);
            await pending;
            expect(disposed).toBe(1);
        } finally { owner.retire(); }
    });
    it('releases only the withdrawn requester host watches and retains their terminal signal', async () => {
        const owner = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null,
        });
        const resource = { hostRead: 'machines.services.logs' as const,
            input: { serverId: 'home', machineId: 'machine', serviceId: 'service' },
            expectedGeneration: 'generation', sourceRevision: 'source' };
        const disposed: string[] = [];
        const signals = new Map<string, AbortSignal>();
        try {
            for (const accountId of ['requester', 'custodian']) {
                await owner.openHost({ accountId, subscriptionId: 'logs', resource,
                    async bind(signal) {
                        signals.set(accountId, signal);
                        return { digest: digest(Buffer.from('logs')), async dispose() { disposed.push(accountId); } };
                    } });
            }
            await owner.retireHostAccount('requester');
            expect(disposed).toEqual(['requester']);
            expect(signals.get('requester')?.aborted).toBe(true);
            expect(signals.get('custodian')?.aborted).toBe(false);
            expect(await owner.next({ hostAccountId: 'requester', subscriptionId: 'logs', resource }))
                .toMatchObject({ status: 'event', event: { kind: 'error', code: 'expired_resource' } });
            await owner.retireHostAccount('requester');
            expect(disposed).toEqual(['requester']);
            expect(await owner.close({ hostAccountId: 'custodian', subscriptionId: 'logs', resource })).toBe(true);
            expect(disposed).toEqual(['requester', 'custodian']);
        } finally { owner.retire(); }
    });
    it('distinguishes an unavailable observer from actual read-authority retirement', async () => {
        const owner = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null,
        });
        const resource = { hostRead: 'machines.services.logs' as const,
            input: { serverId: 'home', machineId: 'machine', serviceId: 'service' },
            expectedGeneration: 'generation', sourceRevision: 'source' };
        let end: (error?: HostResourceWatchError) => void = () => {};
        let disposals = 0;
        const request = { hostAccountId: 'account', subscriptionId: 'observer-failure', resource };
        const open = () => owner.openHost({ accountId: request.hostAccountId, subscriptionId: request.subscriptionId, resource,
            async bind(_signal, _emit, finish) {
                end = finish;
                return { digest: digest(Buffer.from('admitted')), dispose() { disposals++; } };
            },
        });
        try {
            await open();
            end({ code: 'unavailable', diagnostics: ['home_unreachable'] });
            expect(await owner.next(request)).toMatchObject({ status: 'event', event: {
                kind: 'error', code: 'unavailable', diagnostics: ['home_unreachable'],
            } });
            expect(disposals).toBe(1);
            await open();
            end();
            expect(await owner.next(request)).toMatchObject({ status: 'event', event: {
                kind: 'error', code: 'expired_resource',
            } });
            expect(disposals).toBe(2);
        } finally { owner.retire(); }
    });
    it('preserves the retired host Watch result when native attachment aborts', async () => {
        const owner = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null,
        });
        const resource = { hostRead: 'machines.services.logs' as const,
            input: { serverId: 'home', machineId: 'machine', serviceId: 'service' },
            expectedGeneration: 'generation', sourceRevision: 'source' };
        try {
            await expect(owner.openHost({ accountId: 'requester', subscriptionId: 'retired-during-bind', resource,
                async bind(signal, _emit, retire) {
                    retire();
                    signal.throwIfAborted();
                    throw new Error('Expected native attachment to stop on retirement');
                },
            })).rejects.toMatchObject({ code: 'service_unavailable' });
        } finally { owner.retire(); }
    });
    it('binds follow and close to the full admitted native reference', async () => {
        const owner = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null,
        });
        const resource = { hostRead: 'machines.services.logs' as const,
            input: { serverId: 'home', machineId: 'machine', serviceId: 'service' },
            expectedGeneration: 'generation', sourceRevision: 'source' };
        let emit: (digest: string) => void = () => {};
        let bindingSignal: AbortSignal | undefined;
        let disposals = 0;
        const opened = { accountId: 'account', subscriptionId: 'native', resource,
            // The existing slot consumes the already-admitted native observer.
            bind: async (signal: AbortSignal, notify: (digest: string) => void) => {
                bindingSignal = signal;
                emit = notify;
                notify(digest(Buffer.from('native')));
                return { digest: digest(Buffer.from('native')), dispose() { disposals++; } };
            } };
        await owner.openHost(opened);
        const substituted = { ...resource, sourceRevision: 'another-source' };
        const wrongClose = { hostAccountId: 'account', subscriptionId: 'native', resource: substituted };
        expect(await owner.close(wrongClose)).toBe(false);
        expect(disposals).toBe(0);
        const exactNext = { hostAccountId: 'account', subscriptionId: 'native', resource,
            waitMs: DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS };
        emit(digest(Buffer.from('native')));
        expect(await owner.next(exactNext)).toEqual({ status: 'idle' });
        emit(digest(Buffer.from('changed')));
        const wrongNext = { hostAccountId: 'account', subscriptionId: 'native', resource: substituted };
        await expect(owner.next(wrongNext)).rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
        expect(await owner.next(exactNext)).toMatchObject({ status: 'event', event: {
            kind: 'invalidated', digest: digest(Buffer.from('changed')),
        } });
        emit(digest(Buffer.from('changed')));
        expect(await owner.next(exactNext)).toEqual({ status: 'idle' });
        emit(digest(Buffer.from('native')));
        expect(await owner.next(exactNext)).toMatchObject({ status: 'event', event: {
            kind: 'invalidated', digest: digest(Buffer.from('native')),
        } });
        expect(await owner.close(exactNext)).toBe(true);
        expect(disposals).toBe(1);
        expect(bindingSignal?.aborted).toBe(true);
        // An observation that differs from the returned admission baseline must
        // survive binding; equality suppression cannot discard this change.
        await owner.openHost({ ...opened, async bind(_signal, notify) {
            notify(digest(Buffer.from('changed-during-bind')));
            return { digest: digest(Buffer.from('native')), dispose() { disposals++; } };
        } });
        expect(await owner.next(exactNext)).toMatchObject({ status: 'event', event: {
            kind: 'invalidated', digest: digest(Buffer.from('changed-during-bind')),
        } });
        expect(await owner.close(exactNext)).toBe(true);
        expect(disposals).toBe(2);
        owner.retire();
    });

    it('ends active host-Account watches as unavailable rather than stale_surface when the daemon retires', async () => {
        const owner = createStablePluginUiResourceWatchOwner({
            isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null,
        });
        const resource = { hostRead: 'machines.services.list' as const, input: { serverId: 'home', machineId: 'machine' } };
        const events: unknown[] = [];
        let opened!: () => void;
        const ready = new Promise<void>(resolve => { opened = resolve; });
        const lifetime = new AbortController();
        const following = owner.followHost({
            accountId: 'requester', subscriptionId: 'services-restart', resource, signal: lifetime.signal,
            async bind() { return { digest: digest(Buffer.from('list-v1')), dispose() {} }; },
            async onOpen() { opened(); },
            async onEvent(event) { events.push(event); },
        });
        await ready;
        owner.retire();
        await following;
        expect(events).toEqual([
            expect.objectContaining({
                kind: 'error',
                code: 'unavailable',
                diagnostics: ['service_transport_unavailable'],
            }),
        ]);
    });
});

afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function digest(bytes: Uint8Array): `sha256:${string}` {
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

function dynamicContribution(
    pluginId: string,
    localId: string,
    scope: 'global' | 'session' | 'surface' = 'global',
): ResolvedResourceContribution {
    return {
        provenance: 'external',
        source: { kind: 'archive' },
        pluginId,
        pluginRootPath: '/tmp/does-not-matter',
        manifestPath: '/tmp/does-not-matter/.happier-plugin/plugin.json',
        daemonEntryPath: null,
        sourceSpec: {
            kind: 'archive',
            locator: `${pluginId}.tgz`,
            trustPolicy: 'prompt',
            installPolicy: 'copy',
        },
        definition: {
            kindVersion: 1,
            id: localId,
            type: 'config',
            source: 'dynamic',
            contentType: 'application/json',
            ...(scope === 'global' ? {} : { scope }),
        },
    } as ResolvedResourceContribution;
}

async function packagedFixture(pluginId: string, localId: string, bytes = Buffer.from('packaged')) {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-ui-watch-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'resources'));
    const relativePath = `resources/${localId}.txt`;
    await writeFile(join(rootPath, relativePath), bytes);
    const contribution = {
        provenance: 'external',
        source: { kind: 'archive' },
        pluginId,
        pluginRootPath: rootPath,
        manifestPath: join(rootPath, '.happier-plugin/plugin.json'),
        daemonEntryPath: null,
        sourceSpec: {
            kind: 'archive',
            locator: `${pluginId}.tgz`,
            trustPolicy: 'prompt',
            installPolicy: 'copy',
        },
        definition: {
            kindVersion: 1,
            id: localId,
            type: 'prompt',
            path: relativePath,
            digest: digest(bytes),
            contentType: 'text/plain',
        },
    } as ResolvedResourceContribution;
    const file: ImmutablePluginGenerationRecord['files'][number] = {
        relativePath,
        byteLength: bytes.byteLength,
    };
    return { rootPath, contribution, file };
}

function registry(
    resources: readonly ResolvedResourceContribution[],
): Pick<ResolvedContributionRegistry, 'resources'> {
    return { resources };
}

type LiveProducer = Readonly<{
    set: (value: string) => void;
    notify: () => void;
    owner: StablePluginResourcesOwner;
}>;

async function createLiveResource(input?: Readonly<{
    packaged?: Awaited<ReturnType<typeof packagedFixture>>;
}>): Promise<LiveProducer> {
    let current = Buffer.from('A');
    let raise: (() => void) | null = null;
    const packaged = input?.packaged;
    const owner = await createStablePluginResourcesOwner({
        registry: registry([
            dynamicContribution('acme.alpha', 'live'),
            ...(packaged ? [packaged.contribution] : []),
        ]),
        generations: packaged
            ? new Map([[
                'acme.alpha',
                {
                    pluginId: 'acme.alpha',
                    immutableGenerationId: 'alpha-1',
                    rootPath: packaged.rootPath,
                    files: [packaged.file],
                },
            ]])
            : new Map(),
        dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-1']]),
        dynamicProducers: [{
            pluginId: 'acme.alpha',
            localId: 'live',
            runtime: {
                read: () => new Uint8Array(current),
                observe: (notify: () => void) => {
                    raise = notify;
                    return { dispose: () => { raise = null; } };
                },
            },
        }],
    });
    return {
        owner,
        set: (value: string) => { current = Buffer.from(value); },
        notify: () => { raise?.(); },
    };
}

function createWatchOwner(
    resources: StablePluginResourcesOwner,
    options?: Readonly<{
        isPluginConsumerCurrent?: (pluginId: string) => boolean;
        record?: (sample: HostRuntimeLimitMeasurementSample) => void;
    }>,
) {
    return createStablePluginUiResourceWatchOwner({
        resources,
        isPluginConsumerCurrent: options?.isPluginConsumerCurrent ?? (() => true),
        readPluginOccurrenceId: () => GENERATION,
        ...(options?.record ? { recordRuntimeLimitMeasurement: options.record } : {}),
    });
}

function deferred<T>(): Readonly<{
    promise: Promise<T>;
    resolve(value: T): void;
}> {
    let resolvePromise!: (value: T) => void;
    const promise = new Promise<T>((resolve) => {
        resolvePromise = resolve;
    });
    return Object.freeze({
        promise,
        resolve(value: T): void { resolvePromise(value); },
    });
}

const CALLER = 'acme.alpha';

describe('daemon plugin UI resource invalidation transport (EU-4b)', () => {
    it.each(['ui', 'agent'] as const)('uses the admitted %s requester when reopening a mounted Resource', async (surface) => {
        const requesterAccountId = 'viewer';
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-viewer', binding: {
            accountId: requesterAccountId, custodianAccountId: 'installed-owner', authentication: { kind: 'account', tokenEpoch: 1 },
            serverIdentityId: 'home', machineId: 'worker', installationId: 'installation', accountEncryptionMode: 'plain',
            actionId: 'action.invoke', requestId: 'view', requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId: 'worker' },
        } });
        const approvalContext: ActionExecutorContext = {
            surface,
            authority: surface === 'agent' ? 'account_automation' : 'present_user',
            ...(surface === 'agent' ? { actionCaller: { kind: 'session', sessionId: 'viewer-session', starterDepth: 0, turnDepth: 0 } } : {}),
            externalActionExecutionAuthorization: authorization,
        };
        // The authored fixture supplies a requester-owned source and its push/expiry events.
        let value = 'first';
        const selectSource = vi.fn((context: PluginInvocationContext) => {
            if (context.requesterAccount?.accountId !== requesterAccountId || context.agentCaller !== (surface === 'agent')) {
                throw new PluginError({ code: 'plugin_action_read_observation_unavailable' });
            }
            return value;
        });
        let sourceChanged: (() => void) | undefined;
        let sourceRetired: (() => void) | undefined;
        const action = { pluginId: CALLER, localId: 'read-source' };
        const plugin = definePlugin({ id: CALLER, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, actions: {
            'read-source': {
                title: 'Read source', scopes: ['global'], surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true,
                run(_input, context) { return selectSource(context); },
                observeRead(_input, invalidate, context) {
                    selectSource(context);
                    sourceChanged = invalidate;
                    sourceRetired = () => invalidate.retire();
                    return { dispose() { sourceChanged = undefined; sourceRetired = undefined; } };
                },
            },
        } });
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: { activate: plugin.activate } });
        const handler = kit.registration('actions', action.localId);
        if (typeof handler !== 'function') throw new Error('Expected the authored View Action');
        const occurrenceId = 'view-occurrence' as PluginRuntimeOccurrenceId;
        const sourceCustody = createManagedPluginSourceCustody('view-generation');
        const actions = createTargetActionInvocationRegistry({
            readMachineLocalDatabaseAgentLevel: async () => undefined,
            actions: [{ ...action, pluginVersion: '1.0.0', occurrenceId, sourceCustody,
                definition: normalizePluginManifestV2(plugin.manifest).contributes.actions[0]!,
                handler, observeRead: readPluginActionReadObserver(handler) }],
            createServices: createUnavailablePluginServicesFactory(), resolveHostBinding: createTargetActionHostBindingResolver(),
            readCurrentPluginOccurrenceId: () => occurrenceId,
            resolveAuthorizationFacts: entry => ({ generation: { targetGeneration: entry.occurrenceId,
                desiredGeneration: entry.occurrenceId, appliedGeneration: entry.occurrenceId },
                resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
        });
        const resourceId = 'view-document';
        const resources = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution(CALLER, resourceId, 'surface')]), generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([[CALLER, occurrenceId]]),
            bindDynamicResourceActions: binding => createDynamicResourceActionBinding({
                binding,
                readCaller: () => ({ kind: 'plugin', pluginId: CALLER, occurrenceId, sourceCustody,
                    contribution: { id: resourceId, qualifiedId: `${CALLER}/resources/${resourceId}` } }),
                async invoke({ action: reference, ...request }) {
                    const result = await actions.invoke({ ...request, ...reference });
                    if (result.status === 'deferred') throw new Error('A safe source read must settle immediately');
                    return result;
                },
            }),
            dynamicProducers: [{ pluginId: CALLER, localId: resourceId, runtime: {
                async read(options) {
                    const result = await options.readAction(action, {});
                    if (!result.ok) throw new PluginError({ code: result.errorCode });
                    return JSON.stringify(result.result);
                },
                observe(notify, options) { return options.observeAction(action, {}, () => notify()); },
            } }],
        });
        const watches = createWatchOwner(resources);
        const lifetime = new AbortController();
        const request = { subscriptionId: 'view-watch', callerPluginId: CALLER, requesterAccountId };
        const open = { ...request, resourceId, requesterContext: { approvalContext },
            context: { kind: 'surface', mountInstanceKey: 'view-mount', launchInput: null } as const };
        try {
            await expect(watches.open({ ...open, requesterAccountId: 'another-person' }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            expect(selectSource).not.toHaveBeenCalled();
            const read = await resources.bindForResource({ pluginId: CALLER, resourceId, requesterAccountId,
                requesterContext: open.requesterContext, context: open.context, signal: lifetime.signal, isOccurrenceCurrent: () => true });
            expect((await read.read(resourceId)).digest).toBe(digest(Buffer.from('"first"')));
            lifetime.abort();

            value = 'reopened';
            expect(await watches.open({ ...open, context: { ...open.context, mountInstanceKey: 'reopened-mount' } }))
                .toMatchObject({ digest: digest(Buffer.from('"reopened"')) });
            value = 'changed';
            sourceChanged?.();
            expect(await watches.next({ ...request, waitMs: DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS }))
                .toMatchObject({ status: 'event', event: { kind: 'invalidated', digest: digest(Buffer.from('"changed"')) } });

            sourceRetired?.();
            await vi.waitFor(() => expect(sourceChanged).toBeUndefined());
            expect(await watches.next({ ...request, waitMs: 1 })).toMatchObject({ status: 'event', event: {
                kind: 'error', code: 'expired_resource', diagnostics: ['plugin_read_authority_retired'],
            } });
        } finally {
            lifetime.abort();
            watches.retire();
            resources.retirePlugin(CALLER);
            actions.dispose();
            await kit.dispose();
        }
    });

    it('delivers authority expiry before a pending replacement read even when no poll was waiting', async () => {
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'account-a' });
        let retireAuthority = () => {};
        let pending: ReturnType<typeof deferred<string>> | undefined;
        const resources = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution(CALLER, 'live')]), generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([[CALLER, 'alpha-1']]),
            bindDynamicResourceActions(binding) {
                return { async readAction() { throw new Error('No native read during observer attachment'); },
                    async observeAction() {
                        // Retain the actual live observer's authority, not the
                        // baseline snapshot read's already-settled lifetime.
                        if (binding.retireObservation) retireAuthority = binding.retireObservation;
                        return { dispose() {} };
                    } };
            },
            dynamicProducers: [{ pluginId: CALLER, localId: 'live', runtime: {
                read() { return pending?.promise ?? 'admitted-native-bytes'; },
                observe(_invalidate, options) {
                    return options.observeAction({ pluginId: CALLER, localId: 'read-ci' }, {}, () => {}, { signal: options.signal });
                },
            } }],
        });
        const watches = createWatchOwner(resources);
        try {
            await watches.open({ subscriptionId: 'authority-watch', callerPluginId: CALLER, resourceId: 'live' });
            pending = deferred<string>();
            retireAuthority();
            expect(await watches.next({ callerPluginId: CALLER, subscriptionId: 'authority-watch', waitMs: 1 }))
                .toMatchObject({ status: 'event', event: { kind: 'error', code: 'expired_resource',
                    diagnostics: ['plugin_read_authority_retired'] } });
            await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'authority-watch', waitMs: 1 }))
                .rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
        } finally {
            pending?.resolve('replacement');
            watches.retire();
            resetActiveAccountSettingsSnapshotForTests();
        }
    });
    it.each(['the whole owner', 'the backing plugin'] as const)('tells an open host view that the Machine is unavailable when the daemon retires %s, not that access ended', async retiring => {
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'account-a' });
        const resources = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution(CALLER, 'live', 'surface')]), generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([[CALLER, GENERATION]]),
            bindDynamicResourceActions: () => ({ async readAction() { throw new Error('unused'); },
                async observeAction() { return { dispose() {} }; } }),
            dynamicProducers: [{ pluginId: CALLER, localId: 'live', runtime: {
                read: () => '{}', observe: () => ({ dispose() {} }),
                createProducer: () => ({ read: () => '{"rows":1}', observe: () => ({ dispose() {} }), dispose() {} }),
            } }],
        });
        const watches = createWatchOwner(resources);
        const processEvents = ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection', 'exit', 'beforeExit'];
        const installed = new Map(processEvents.map(event => [event, new Set(process.listeners(event as 'exit'))]));
        const lifecycle = createDaemonShutdownController({ beforeAccountRetirement: () => {
            if (retiring === 'the backing plugin') watches.retirePlugins([CALLER]);
            watches.retire();
        } });
        const hostResource = { hostRead: 'machines.services.list' as const, input: { serverId: 'home', machineId: 'machine' } };
        try {
            await watches.open({ subscriptionId: 'rows', callerPluginId: CALLER, resourceId: 'live', requesterAccountId: 'requester',
                selectedHostResource: hostResource, context: { kind: 'surface', mountInstanceKey: 'view', launchInput: null } });
            const next = watches.next({ hostAccountId: 'requester', subscriptionId: 'rows', resource: hostResource,
                waitMs: DAEMON_PLUGIN_UI_RESOURCE_WATCH_MIN_WAIT_MS });
            lifecycle.requestShutdown('os-signal');
            await expect(next).resolves.toMatchObject({ status: 'event', event: {
                kind: 'error', code: 'unavailable', diagnostics: ['service_transport_unavailable'] } });
        } finally {
            for (const event of processEvents) {
                for (const listener of process.listeners(event as 'exit')) {
                    if (!installed.get(event)!.has(listener)) process.removeListener(event, listener);
                }
            }
            watches.retire();
            resources.retirePlugin(CALLER);
            resetActiveAccountSettingsSnapshotForTests();
        }
    });

    it('retires only watches owned by changed plugin occurrences', async () => {
        const listeners = new Map<string, () => void>();
        const values = new Map([
            ['acme.alpha', 'alpha-1'],
            ['acme.beta', 'beta-1'],
        ]);
        const owner = await createStablePluginResourcesOwner({
            registry: registry([
                dynamicContribution('acme.alpha', 'live'),
                dynamicContribution('acme.beta', 'live'),
            ]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([
                ['acme.alpha', 'alpha-1'],
                ['acme.beta', 'beta-1'],
            ]),
            dynamicProducers: ['acme.alpha', 'acme.beta'].map((pluginId) => ({
                pluginId,
                localId: 'live',
                runtime: {
                    read: () => new Uint8Array(Buffer.from(values.get(pluginId)!)),
                    observe: (notify: () => void) => {
                        listeners.set(pluginId, notify);
                        return { dispose: () => { listeners.delete(pluginId); } };
                    },
                },
            })),
        });
        const watches = createStablePluginUiResourceWatchOwner({
            resources: owner,
            isPluginConsumerCurrent: () => true,
            readPluginOccurrenceId: (pluginId) => `${pluginId}-occurrence`,
        });

        for (const pluginId of ['acme.alpha', 'acme.beta']) {
            await watches.open({
                subscriptionId: 'surface',
                callerPluginId: pluginId,
                resourceId: 'live',
            });
        }
        const alphaPoll = watches.next({
            subscriptionId: 'surface',
            callerPluginId: 'acme.alpha',
            waitMs: 60_000,
        });
        const betaPoll = watches.next({
            subscriptionId: 'surface',
            callerPluginId: 'acme.beta',
            waitMs: 60_000,
        });

        watches.retirePlugins(['acme.alpha']);
        values.set('acme.beta', 'beta-2');
        listeners.get('acme.beta')?.();

        await expect(alphaPoll).resolves.toMatchObject({
            status: 'event',
            event: { kind: 'error', code: 'stale_surface' },
        });
        await expect(betaPoll).resolves.toMatchObject({
            status: 'event',
            event: { kind: 'invalidated' },
        });
        expect(listeners.has('acme.beta')).toBe(true);
        watches.retire();
    });

    it('establishes a Session watch through one exact contextual Resource binding', async () => {
        const reads: string[] = [];
        const observes: string[] = [];
        const resolveSessionResourceAccess = vi.fn<ResolveSessionResourceAccess>(async (input) => ({
            accountId: input.accountId,
            throughCursor: 2,
            status: 'available',
        }));
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live', 'session')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-1']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read: (options) => {
                        const sessionId = options.context.kind === 'session'
                            ? options.context.sessionId
                            : undefined;
                        if (!sessionId) throw new Error('missing context');
                        reads.push(sessionId);
                        return new Uint8Array(Buffer.from(sessionId));
                    },
                    observe: (_notify, options) => {
                        const sessionId = options.context.kind === 'session'
                            ? options.context.sessionId
                            : undefined;
                        if (!sessionId) throw new Error('missing context');
                        observes.push(sessionId);
                        return { dispose: () => undefined };
                    },
                },
            }],
            resolveSessionResourceAccess,
        });
        owner.applySessionAccessWitness({
            accountId: 'account-a',
            witness: { v: 1, throughCursor: 1, entries: [] },
        });
        const watches = createWatchOwner(owner);
        const open = watches.open as unknown as (params: Readonly<{
            subscriptionId: string;
            callerPluginId: string;
            resourceId: string;
            context: { kind: 'session'; sessionId: string };
        }>) => Promise<Readonly<{ subscriptionId: string; digest: string }>>;

        const opened = await open({
            subscriptionId: 'session-a',
            callerPluginId: CALLER,
            resourceId: 'live',
            context: { kind: 'session', sessionId: 'session-a' },
        });

        expect(opened.digest).toBe(digest(Buffer.from('session-a')));
        expect(reads).toEqual(['session-a']);
        expect(observes).toEqual(['session-a']);
        expect(resolveSessionResourceAccess).toHaveBeenCalledWith({
            accountId: 'account-a',
            sessionId: 'session-a',
            signal: expect.any(AbortSignal),
        });
        watches.retire();
    });

    it('does not start a Session producer when exact server proof denies the watch', async () => {
        const read = vi.fn(() => new Uint8Array(Buffer.from('must-not-run')));
        const observe = vi.fn(() => ({ dispose: () => undefined }));
        const resolveSessionResourceAccess = vi.fn<ResolveSessionResourceAccess>(async (input) => ({
            accountId: input.accountId,
            throughCursor: 2,
            status: 'unavailable',
        }));
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live', 'session')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-1']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: { read, observe },
            }],
            resolveSessionResourceAccess,
        });
        owner.applySessionAccessWitness({
            accountId: 'account-a',
            witness: { v: 1, throughCursor: 1, entries: [] },
        });
        const watches = createWatchOwner(owner);

        await expect(watches.open({
            subscriptionId: 'session-denied',
            callerPluginId: CALLER,
            resourceId: 'live',
            context: { kind: 'session', sessionId: 'session-a' },
        })).rejects.toMatchObject({ code: 'plugin_resource_session_access_unavailable' });

        expect(resolveSessionResourceAccess).toHaveBeenCalledWith({
            accountId: 'account-a',
            sessionId: 'session-a',
            signal: expect.any(AbortSignal),
        });
        expect(read).not.toHaveBeenCalled();
        expect(observe).not.toHaveBeenCalled();
        watches.retire();
    });

    it('does not start a Session producer after the watch becomes stale during exact binding', async () => {
        const read = vi.fn(() => new Uint8Array(Buffer.from('must-not-run')));
        const observe = vi.fn(() => ({ dispose: () => undefined }));
        const admission = deferred<Awaited<ReturnType<ResolveSessionResourceAccess>>>();
        const resolveSessionResourceAccess = vi.fn<ResolveSessionResourceAccess>(() => admission.promise);
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live', 'session')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-1']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: { read, observe },
            }],
            resolveSessionResourceAccess,
        });
        owner.applySessionAccessWitness({
            accountId: 'account-a',
            witness: { v: 1, throughCursor: 1, entries: [] },
        });
        const watches = createWatchOwner(owner);

        const outcome = watches.open({
            subscriptionId: 'session-stale',
            callerPluginId: CALLER,
            resourceId: 'live',
            context: { kind: 'session', sessionId: 'session-a' },
        }).then(
            () => null,
            (error: unknown) => error,
        );
        expect(resolveSessionResourceAccess).toHaveBeenCalledTimes(1);

        watches.retire();
        admission.resolve({ accountId: 'account-a', throughCursor: 2, status: 'available' });

        await expect(outcome).resolves.toMatchObject({ code: 'plugin_generation_stale' });
        expect(read).not.toHaveBeenCalled();
        expect(observe).not.toHaveBeenCalled();
    });

    it('ends a parked Session watch when a newer witness permanently retires its context', async () => {
        const dispose = vi.fn();
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live', 'session')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-1']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read: () => new Uint8Array(Buffer.from('session-a')),
                    observe: () => ({ dispose }),
                },
            }],
            resolveSessionResourceAccess: async (input) => ({
                accountId: input.accountId,
                throughCursor: 1,
                status: 'available',
            }),
        });
        owner.applySessionAccessWitness({
            accountId: 'account-a',
            witness: { v: 1, throughCursor: 1, entries: [] },
        });
        const watches = createWatchOwner(owner);
        try {
            await watches.open({
                subscriptionId: 'session-retired',
                callerPluginId: CALLER,
                resourceId: 'live',
                context: { kind: 'session', sessionId: 'session-a' },
            });

            const parked = watches.next({
                callerPluginId: CALLER,
                subscriptionId: 'session-retired',
                waitMs: 1_000,
            });
            owner.applySessionAccessWitness({
                accountId: 'account-a',
                witness: {
                    v: 1,
                    throughCursor: 2,
                    entries: [{ sessionId: 'session-a', cursor: 2, status: 'unavailable' }],
                },
            });

            await expect(parked).resolves.toMatchObject({
                status: 'event',
                event: { kind: 'error', code: 'unavailable' },
            });
            expect(dispose).toHaveBeenCalledExactlyOnceWith();
            await expect(watches.next({
                callerPluginId: CALLER,
                subscriptionId: 'session-retired',
                waitMs: 1_000,
            })).rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
        } finally {
            watches.retire();
        }
    });

    it('preserves Session unavailability when retirement races the baseline read continuation', async () => {
        const baseline = deferred<Uint8Array>();
        const read = vi.fn(() => baseline.promise);
        const dispose = vi.fn();
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live', 'session')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-1']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read,
                    observe: () => ({ dispose }),
                },
            }],
            resolveSessionResourceAccess: async (input) => ({
                accountId: input.accountId,
                throughCursor: 1,
                status: 'available',
            }),
        });
        owner.applySessionAccessWitness({
            accountId: 'account-a',
            witness: { v: 1, throughCursor: 1, entries: [] },
        });
        // The real Resource owner completes the read first. This narrowly
        // schedules retirement before the UI owner's `await` continuation.
        const resources: StablePluginResourcesOwner = Object.freeze({
            ...owner,
            async bindForResource(params) {
                const bound = await owner.bindForResource(params);
                return Object.freeze({
                    ...bound,
                    async read(
                        id: Parameters<typeof bound.read>[0],
                        options: Parameters<typeof bound.read>[1],
                    ) {
                        const snapshot = await bound.read(id, options);
                        owner.applySessionAccessWitness({
                            accountId: 'account-a',
                            witness: {
                                v: 1,
                                throughCursor: 2,
                                entries: [{ sessionId: 'session-a', cursor: 2, status: 'unavailable' }],
                            },
                        });
                        return snapshot;
                    },
                });
            },
        });
        const watches = createWatchOwner(resources);
        try {
            const opening = watches.open({
                subscriptionId: 'session-baseline-retired',
                callerPluginId: CALLER,
                resourceId: 'live',
                context: { kind: 'session', sessionId: 'session-a' },
            }).then(
                () => null,
                (error: unknown) => error,
            );
            await new Promise<void>((resolve) => { setImmediate(resolve); });
            expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                context: { kind: 'session', sessionId: 'session-a' },
            }));

            baseline.resolve(new Uint8Array(Buffer.from('session-a')));

            await expect(opening).resolves.toMatchObject({
                code: 'plugin_resource_session_access_unavailable',
            });
            expect(dispose).toHaveBeenCalledExactlyOnceWith();
            await expect(watches.next({
                callerPluginId: CALLER,
                subscriptionId: 'session-baseline-retired',
                waitMs: 1_000,
            })).rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
        } finally {
            watches.retire();
        }
    });

    it('delivers a real invalidation to a parked long poll when the resource changes', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);

        const opened = await watches.open({
            subscriptionId: 'sub-1',
            callerPluginId: CALLER,
            resourceId: 'live',
        });
        expect(opened.digest).toBe(digest(Buffer.from('A')));

        // The app is already parked in `next` when the change happens: the event
        // must reach the parked poll, not merely be queued for a later one.
        const parked = watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-1', waitMs: 2_000 });
        live.set('B');
        live.notify();

        await expect(parked).resolves.toEqual({
            status: 'event',
            event: {
                version: 1,
                subscriptionId: 'sub-1',
                kind: 'invalidated',
                digest: digest(Buffer.from('B')),
                diagnostics: undefined,
            },
        });

        expect(watches.close({ callerPluginId: CALLER, subscriptionId: 'sub-1' })).toBe(true);
        watches.retire();
    });

    it('delivers an invalidation raised before the poll arrived', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-2', callerPluginId: CALLER, resourceId: 'live' });

        live.set('B');
        live.notify();
        await new Promise((resolve) => { setTimeout(resolve, 10); });

        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-2', waitMs: 2_000 }))
            .resolves.toMatchObject({
                status: 'event',
                event: { kind: 'invalidated', digest: digest(Buffer.from('B')) },
            });
        watches.retire();
    });

    it('answers a poll with idle when nothing changed within its budget', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-3', callerPluginId: CALLER, resourceId: 'live' });

        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-3', waitMs: 1_000 }))
            .resolves.toEqual({ status: 'idle' });
        watches.retire();
    });

    it('bounds an unbounded producer through the existing broker queue instead of flooding the app', async () => {
        // The negative control the Gate names. The bound is the EXISTING
        // per-subscription broker queue limit, not a second limiter invented
        // here: a producer that outruns the app is refused at the broker.
        const samples: HostRuntimeLimitMeasurementSample[] = [];
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner, { record: (sample) => { samples.push(sample); } });
        await watches.open({ subscriptionId: 'sub-4', callerPluginId: CALLER, resourceId: 'live' });

        const flood = UI_RESOURCE_WATCH_DELIVERY_LIMITS.pendingDeliveriesPerSubscription + 64;
        for (let index = 0; index < flood; index += 1) {
            live.set(`payload-${index}`);
            live.notify();
            // Let the producer settlement and the broker drain run between
            // notifies so each change really reaches the delivery owner.
            await new Promise((resolve) => { setImmediate(resolve); });
            await new Promise((resolve) => { setImmediate(resolve); });
        }

        const queueSamples = samples.flatMap((sample) => (
            sample.family === 'plugin-event-broker' ? [sample] : []
        ));
        expect(queueSamples.length).toBeGreaterThan(0);
        // Admitted depth never exceeds the canonical per-subscription ceiling…
        const admittedHighWater = Math.max(...queueSamples
            .filter((sample) => !sample.backpressured)
            .map((sample) => sample.queuedItems));
        expect(admittedHighWater).toBeLessThanOrEqual(
            UI_RESOURCE_WATCH_DELIVERY_LIMITS.pendingDeliveriesPerSubscription,
        );
        // …because the broker REFUSED the overflow rather than growing for it.
        expect(queueSamples.some((sample) => sample.backpressured)).toBe(true);

        // Bounded, not silenced: the observer still converges, because the event
        // carries no payload and every delivery is a re-read instruction.
        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-4', waitMs: 1_000 }))
            .resolves.toMatchObject({ status: 'event' });
        watches.retire();
    });

    it('refuses to open a watch on a packaged resource in the same plugin', async () => {
        const packaged = await packagedFixture('acme.alpha', 'manual');
        const live = await createLiveResource({ packaged });
        const watches = createWatchOwner(live.owner);

        await expect(watches.open({
            subscriptionId: 'sub-5',
            callerPluginId: CALLER,
            resourceId: 'manual',
        })).rejects.toMatchObject({ code: 'plugin_resource_watch_unavailable' });

        // The dynamic sibling in the SAME plugin still opens, so the refusal is
        // the packaged arm's property and not an owner-wide failure.
        expect((await watches.open({
            subscriptionId: 'sub-5b',
            callerPluginId: CALLER,
            resourceId: 'live',
        })).digest).toBe(digest(Buffer.from('A')));
        watches.retire();
    });

    it('rejects an undeclared resource reference', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await expect(watches.open({
            subscriptionId: 'sub-5c',
            callerPluginId: CALLER,
            resourceId: 'not-declared',
        })).rejects.toMatchObject({ code: 'plugin_resource_not_found' });
        watches.retire();
    });

    it('rejects a poll for a subscription this plugin does not own', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-6', callerPluginId: CALLER, resourceId: 'live' });

        await expect(watches.next({ callerPluginId: 'other.plugin', subscriptionId: 'sub-6', waitMs: 1_000 }))
            .rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
        watches.retire();
    });

    it('releases every parked poll when the occurrenceId retires', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-7', callerPluginId: CALLER, resourceId: 'live' });

        const parked = watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-7', waitMs: 30_000 });
        watches.retire();

        await expect(parked).resolves.toMatchObject({
            status: 'event',
            event: { kind: 'error', code: 'stale_surface' },
        });
        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-7', waitMs: 1_000 }))
            .rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
    });

    it('retires a subscription whose plugin consumer is no longer current', async () => {
        const live = await createLiveResource();
        let current = true;
        const watches = createWatchOwner(live.owner, { isPluginConsumerCurrent: () => current });
        await watches.open({ subscriptionId: 'sub-8', callerPluginId: CALLER, resourceId: 'live' });

        current = false;
        live.set('B');
        live.notify();

        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-8', waitMs: 1_000 }))
            .resolves.toMatchObject({
                status: 'event',
                event: { kind: 'error', code: 'stale_surface' },
            });
        watches.retire();
    });

    it('releases the exact subscription when its transport aborts mid-poll', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-abort', callerPluginId: CALLER, resourceId: 'live' });

        const transport = new AbortController();
        const parked = watches.next({
            callerPluginId: CALLER,
            subscriptionId: 'sub-abort',
            waitMs: 30_000,
            signal: transport.signal,
        });
        transport.abort();
        await expect(parked).resolves.toEqual({ status: 'idle' });

        // The transport that owned this watch is gone and no other call will
        // necessarily arrive, so the exact watch is released now: the producer
        // stops observing and the subscription leaves the map instead of
        // waiting for a later open/next to reclaim it.
        expect(watches.close({ callerPluginId: CALLER, subscriptionId: 'sub-abort' })).toBe(false);
        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-abort' }))
            .rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
        watches.retire();
    });

    it('retains the subscription after an ordinary long-poll timeout', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-timeout', callerPluginId: CALLER, resourceId: 'live' });

        await expect(watches.next({
            callerPluginId: CALLER,
            subscriptionId: 'sub-timeout',
            waitMs: 1,
        })).resolves.toEqual({ status: 'idle' });

        // An idle response is ordinary long-poll rotation, not transport
        // retirement. The next request continues to own the same watch.
        expect(watches.close({ callerPluginId: CALLER, subscriptionId: 'sub-timeout' })).toBe(true);
        watches.retire();
    });

    it('releases the exact subscription when the poll starts with an already-aborted transport', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-pre-abort', callerPluginId: CALLER, resourceId: 'live' });

        const transport = new AbortController();
        transport.abort();
        await expect(watches.next({
            callerPluginId: CALLER,
            subscriptionId: 'sub-pre-abort',
            waitMs: 30_000,
            signal: transport.signal,
        })).resolves.toEqual({ status: 'idle' });

        expect(watches.close({ callerPluginId: CALLER, subscriptionId: 'sub-pre-abort' })).toBe(false);
        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-pre-abort' }))
            .rejects.toMatchObject({ code: 'plugin_resource_subscription_unknown' });
        watches.retire();
    });

    it('replaces the predecessor when the same subscription id re-opens after a reconnect', async () => {
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        await watches.open({ subscriptionId: 'sub-9', callerPluginId: CALLER, resourceId: 'live' });
        const parked = watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-9', waitMs: 30_000 });

        await watches.open({ subscriptionId: 'sub-9', callerPluginId: CALLER, resourceId: 'live' });

        // The predecessor's poll settles instead of hanging forever, so a
        // reconnecting app is never left holding a dead long poll.
        await expect(parked).resolves.toEqual({ status: 'idle' });
        watches.retire();
    });

    it('resynchronizes a reconnecting subscription that missed a change entirely', async () => {
        // The producer never notifies across the gap — the app was simply not
        // subscribed while the bytes changed. Establishment must still converge
        // on last-known-good plus a re-read rather than a silent stale view.
        const live = await createLiveResource();
        const watches = createWatchOwner(live.owner);
        const first = await watches.open({ subscriptionId: 'sub-10', callerPluginId: CALLER, resourceId: 'live' });
        expect(first.digest).toBe(digest(Buffer.from('A')));
        watches.close({ callerPluginId: CALLER, subscriptionId: 'sub-10' });

        live.set('B');

        await watches.open({ subscriptionId: 'sub-10', callerPluginId: CALLER, resourceId: 'live' });
        await expect(watches.next({ callerPluginId: CALLER, subscriptionId: 'sub-10', waitMs: 2_000 }))
            .resolves.toMatchObject({
                status: 'event',
                event: { kind: 'invalidated', digest: digest(Buffer.from('B')) },
            });
        watches.retire();
    });
});
