import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import * as React from 'react';
import { act, renderHook, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol';
import { ExternalActionRequestEnvelopeV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, type HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { useMachineServiceLogsResource } from './useMachineServiceLogsResource';

// Only Home HTTP/credentials are replaced. Original Action admission and Resource continuation remain real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let serverId: string;
beforeEach(async () => {
    await homes.reset();
    serverId = await homes.addHome({ name: 'Native logs', serverUrl: 'https://native-log-resource.test',
        serverIdentityId: 'srv_native_logs_resource', accountId: 'account', currentAccount: true, active: false });
});
afterEach(async () => { standardCleanup(); await homes.reset(); });

describe('native Machine logs Resource demand', () => {
    it('retains no stores or Account callbacks for a render that never mounts', async () => {
        const callbacks = new Set<() => void>();
        const accountLifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'account' },
            isCurrent: () => true, onRetire(callback) {
                callbacks.add(callback);
                return { dispose() { callbacks.delete(callback); } };
            } };
        const pending = new Promise<never>(() => {});
        const hook = await renderHook(() => {
            useMachineServiceLogsResource({ accountLifetime, active: true, follow: true, reference: {
                hostRead: 'machines.services.logs', input: { serverId, machineId: 'machine', serviceId: 'worker' },
                expectedGeneration: 'generation', sourceRevision: 'native-worker',
            } });
            throw pending;
        }, { wrapper: ({ children }) => React.createElement(React.Suspense, { fallback: null }, children) });
        expect(callbacks.size).toBe(0);
        expect(homes.requests).toHaveLength(0);
        await hook.unmount();
    });

    it.each(['runtime', 'build'] as const)('%s keeps hidden work at zero and retains one bounded page until an explicit source change', async kind => {
        let reference: Extract<PluginUiHostReadReferenceV1, { hostRead: 'machines.services.logs' | 'deployments.logs' }> = kind === 'build' ? {
            hostRead: 'deployments.logs', input: { serverId, machineId: 'machine', installationId: 'installation',
                environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'target', kind: 'build', ref: 'build', tail: true },
            sourceRevision: 'native-worker',
        } : {
            hostRead: 'machines.services.logs', input: { serverId, machineId: 'machine', serviceId: 'worker' },
            expectedGeneration: 'generation', sourceRevision: 'native-worker',
        };
        const retirementCallbacks = new Set<() => void>();
        let current = true;
        const accountLifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'account' },
            isCurrent: () => current, onRetire: callback => {
                retirementCallbacks.add(callback);
                return { dispose() { retirementCallbacks.delete(callback); } };
            } };
        const page: ManagedServiceNativeLogResultV1 = { kind: 'page', page: {
            sourceRevision: 'native-worker', text: 'visible output', nextCursor: null, truncated: false } };
        let value: ManagedServiceNativeLogResultV1 = page;
        const content = () => {
            const bytes = Buffer.from(JSON.stringify(value));
            return { bytesBase64: bytes.toString('base64'), digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
        };
        const methods: string[] = [];
        const row = { ...createPlainMachineRowFixture({ id: 'machine', accountId: 'account' }), installationId: 'installation' };
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => row).json(),
        }) });
        const actionId = kind === 'build' ? 'deployments.logs.read' : 'machines.services.logs.read';
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            return { body: { v: 1, token: 'home-native-resource-proof', binding: {
                serverIdentityId: 'srv_native_logs_resource', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
                actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'machine' },
                machineId: 'machine', installationId: 'installation', custodianAccountId: 'account', accountEncryptionMode: 'plain',
                ...(kind === 'build' ? { deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, reference.input) } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        let deliver: (() => void) | undefined;
        homes.answer(serverId, actionPath, { select: async (body, request) => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            const continuation = envelope.resourceContinuation;
            if (!continuation) throw new Error('Expected the original logs Resource continuation');
            methods.push(continuation.method);
            const reply = (result: unknown): HomeDomainAnswer => ({ body: {
                v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result },
            } });
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)
                return reply({ ok: true, resource: reference, contentType: 'application/json', ...content() });
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN)
                return reply({ ok: true, subscriptionId: continuation.params.subscriptionId, digest: content().digest });
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE) return reply({ ok: true, closed: true });
            const subscriptionId = continuation.params.subscriptionId;
            return new Promise<HomeDomainAnswer>(resolve => {
                deliver = () => resolve(reply({ ok: true, status: 'event', event: {
                    version: 1, kind: 'invalidated', subscriptionId, digest: content().digest,
                } }));
                const abort = () => resolve(reply({ ok: true, status: 'idle' }));
                request.signal?.addEventListener('abort', abort, { once: true });
                if (request.signal?.aborted) abort();
            });
        } });
        const hook = await renderHook((props: { active: boolean; follow: boolean }) => useMachineServiceLogsResource({
            reference, accountLifetime, ...props,
        }), { initialProps: { active: false, follow: true } });
        expect(methods).toEqual([]);
        await hook.rerender({ active: true, follow: false });
        await flushHookEffects();
        expect(hook.getCurrent().value).toEqual(page);
        expect(methods).toEqual([RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ]);
        const shared = await renderHook(() => useMachineServiceLogsResource({
            reference, accountLifetime, active: true, follow: false,
        }));
        expect(shared.getCurrent().value).toBe(hook.getCurrent().value);
        expect(methods).toEqual([RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ]);
        await shared.unmount();
        expect(hook.getCurrent().value).toEqual(page);
        await hook.rerender({ active: true, follow: true });
        await flushHookEffects();
        expect(methods).toContain(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN);
        expect(methods).toContain(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT);
        value = { kind: 'unavailable', reason: 'unavailable' };
        deliver?.();
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ value, lastGoodPage: page }));
        value = { kind: 'source-changed', sourceRevision: 'replacement-source' };
        await vi.waitFor(() => expect(methods.filter(method => method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT).length).toBeGreaterThan(1));
        deliver?.();
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ value }));
        expect(hook.getCurrent()).not.toHaveProperty('lastGoodPage', page);
        await hook.rerender({ active: false, follow: true });
        await flushHookEffects();
        expect(methods.at(-1)).toBe(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE);
        const hiddenMethods = [...methods];
        await hook.rerender({ active: false, follow: true });
        expect(methods).toEqual(hiddenMethods);
        expect(hook.getCurrent().value).toEqual(value);
        await hook.unmount();

        // Visiting more sources must not turn Account lifetime into a history of stores.
        value = page;
        const visitedHook = await renderHook(nextReference => useMachineServiceLogsResource({
            reference: nextReference, accountLifetime, active: true, follow: false,
        }), { initialProps: reference });
        for (let visited = 0; visited < 8; visited++) {
            const sourceRevision = `native-worker-${visited}`;
            reference = { ...reference, sourceRevision };
            value = { kind: 'page', page: { ...page.page, sourceRevision } };
            await visitedHook.rerender(reference);
            await act(async () => {
                await vi.waitFor(() => expect(visitedHook.getCurrent().value, JSON.stringify(visitedHook.getCurrent())).toEqual(value));
            });
        }
        // One callback per retained store: only the current reference can remain.
        expect(retirementCallbacks.size).toBe(1);
        await visitedHook.unmount();
        expect(retirementCallbacks.size).toBe(0);
        const reopened = await renderHook(() => useMachineServiceLogsResource({
            reference, accountLifetime, active: true, follow: false,
        }));
        await act(async () => { await vi.waitFor(() => expect(reopened.getCurrent().value).toEqual(value)); });
        await act(async () => {
            current = false;
            for (const retire of [...retirementCallbacks]) retire();
        });
        expect(reopened.getCurrent().value).toBeUndefined();
        expect(retirementCallbacks.size).toBe(0);
        await reopened.unmount();
        expect(retirementCallbacks.size).toBe(0);
    });

    it.each(['valid', 'absent', 'wrong-bytes'] as const)('uses an admitted Live Services baseline when valid (%s)', async baseline => {
        const { createMachineServiceResourceEntry } = await import('./useMachineServiceResource');
        const transport = await import('@/sync/api/externalActionAccountTransport');
        const accountLifetime: ServerAccountScopeLifetime = {
            scope: { serverId, accountId: 'account' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const reference: Extract<PluginUiHostReadReferenceV1, { hostRead: 'machines.services.list' }> = {
            hostRead: 'machines.services.list',
            input: { serverId, machineId: 'machine' },
        };
        let resolveOpen!: () => void;
        const openGate = new Promise<void>(resolve => { resolveOpen = resolve; });
        const methods: string[] = [];
        const snapshot1 = Buffer.from(JSON.stringify({ kind: 'snapshot', services: [] }));
        const digest1 = `sha256:${createHash('sha256').update(snapshot1).digest('hex')}`;
        const snapshot2 = Buffer.from(JSON.stringify({ kind: 'snapshot', services: [{ serviceId: 'web', name: 'Web', state: 'running', readiness: 'not_reported', endpoint: null }] }));
        const digest2 = `sha256:${createHash('sha256').update(snapshot2).digest('hex')}`;
        let disconnect: (() => void) | undefined;
        let openCount = 0;
        let pushPages: ((bytes: Buffer, digest: `sha256:${string}`) => void) | undefined;
        const original = vi.spyOn(transport, 'executeOriginalAccountMachineAction').mockImplementation(async request => {
            const continuation = request.resourceContinuation;
            if (!continuation) throw new Error('Expected resource continuation');
            methods.push(continuation.method);
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                return { ok: true, result: { ok: true, resource: reference, contentType: 'application/json',
                    bytesBase64: snapshot1.toString('base64'), digest: digest1 } };
            }
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
                const subscriptionId = continuation.params.subscriptionId;
                await openGate;
                const isReconnect = ++openCount > 1;
                const opened = { ok: true as const, subscriptionId, digest: digest1 };
                if (baseline !== 'absent') request.onHostResourceFrame?.({
                    ok: true, status: 'event',
                    event: { version: 1, kind: 'pages', subscriptionId,
                        pages: [{ contentType: 'application/json', bytesBase64: (isReconnect || baseline === 'valid' ? snapshot1 : snapshot2).toString('base64'), digest: opened.digest }] },
                });
                request.onHostResourceFrame?.(opened);
                pushPages = (bytes, digest) => request.onHostResourceFrame?.({
                    ok: true, status: 'event',
                    event: { version: 1, kind: 'pages', subscriptionId, pages: [{ contentType: 'application/json', bytesBase64: bytes.toString('base64'), digest }] },
                });
                const signal = request.signal!;
                if (!signal.aborted) await new Promise<void>(resolve => {
                    const finish = () => { signal.removeEventListener('abort', finish); resolve(); };
                    disconnect = finish;
                    signal.addEventListener('abort', finish, { once: true });
                });
                if (!signal.aborted) throw new Error('test socket disconnected');
                return { ok: true, result: opened };
            }
            return { ok: true, result: { ok: true, closed: true } };
        });
        const { entry } = createMachineServiceResourceEntry({ accountLifetime, reference });
        const unsubscribe = entry.subscribe(() => {}, true);
        try {
            await vi.waitFor(() => expect(methods).toContain(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN));
            // While watch open is still in flight, no parallel eager read should have fired.
            expect(methods).not.toContain(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ);
            resolveOpen();
            await vi.waitFor(() => expect(entry.getSnapshot()).toMatchObject({ digest: digest1, freshness: 'fresh' }));
            const expectedReads = baseline === 'valid' ? 0 : 1;
            expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(expectedReads);
            await vi.waitFor(() => expect(pushPages).toBeDefined());
            pushPages!(snapshot2, digest2);
            await vi.waitFor(() => expect(entry.getSnapshot().digest).toBe(digest2));
            expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(expectedReads);
            if (baseline === 'valid') {
                disconnect!();
                await vi.waitFor(() => expect(openCount).toBe(2));
                // The new admission matches the initial bytes and diverges from the last pushed page.
                await vi.waitFor(() => expect(entry.getSnapshot().digest).toBe(digest1));
                expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(1);
            }
        } finally {
            unsubscribe();
            original.mockRestore();
        }
    });

    it.each([
        { seed: 'matching', initialReads: 0 },
        { seed: 'changed', initialReads: 1 },
        { seed: 'absent', initialReads: 1 },
        { seed: 'revoked', initialReads: 0 },
    ] as const)('requires fresh admission for an already-read build tail ($seed)', async ({ seed, initialReads }) => {
        const transport = await import('@/sync/api/externalActionAccountTransport');
        const reference: Extract<PluginUiHostReadReferenceV1, { hostRead: 'deployments.logs' }> = {
            hostRead: 'deployments.logs',
            input: {
                serverId, machineId: 'machine', installationId: 'installation',
                environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'target',
                kind: 'build', ref: 'build', tail: true,
            },
            sourceRevision: 'build-rev-1',
        };
        const accountLifetime: ServerAccountScopeLifetime = {
            scope: { serverId, accountId: 'account' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const encode = (pageValue: ManagedServiceNativeLogResultV1) => {
            const bytes = Buffer.from(JSON.stringify(pageValue));
            return {
                contentType: 'application/json',
                bytesBase64: bytes.toString('base64'),
                digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` as `sha256:${string}`,
            };
        };
        const initialPage: ManagedServiceNativeLogResultV1 = {
            kind: 'page',
            page: { sourceRevision: 'build-rev-1', text: 'line1\n', nextCursor: { sourceRevision: 'build-rev-1', token: '6' }, truncated: false },
        };
        const updatedPage: ManagedServiceNativeLogResultV1 = {
            kind: 'page',
            page: { sourceRevision: 'build-rev-1', text: 'line1\nline2\n', nextCursor: { sourceRevision: 'build-rev-1', token: '12' }, truncated: false },
        };
        const resyncedPage: ManagedServiceNativeLogResultV1 = {
            kind: 'page',
            page: { sourceRevision: 'build-rev-1', text: 'line1\nline2\nline3\n', nextCursor: { sourceRevision: 'build-rev-1', token: '18' }, truncated: false },
        };
        let currentPage: ManagedServiceNativeLogResultV1 = initialPage;
        const methods: string[] = [];
        let deliverInvalidated: ((digest: `sha256:${string}`) => void) | undefined;
        const original = vi.spyOn(transport, 'executeOriginalAccountMachineAction').mockImplementation(async request => {
            const continuation = request.resourceContinuation;
            if (!continuation) throw new Error('Expected resource continuation');
            methods.push(continuation.method);
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                return { ok: true, result: { ok: true, resource: reference, ...encode(currentPage) } };
            }
            if (continuation.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
                if (seed === 'revoked') return { ok: false, errorCode: 'credential_scope_denied', error: 'Denied' };
                const subscriptionId = continuation.params.subscriptionId;
                const opened = { ok: true as const, subscriptionId, digest: encode(currentPage).digest };
                request.onHostResourceFrame?.(opened);
                deliverInvalidated = digest => request.onHostResourceFrame?.({
                    ok: true, status: 'event',
                    event: { version: 1, kind: 'invalidated', subscriptionId, digest },
                });
                const signal = request.signal!;
                if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
                return { ok: true, result: opened };
            }
            return { ok: true, result: { ok: true, closed: true } };
        });
        const initialBuildPage = seed === 'absent' ? undefined : seed === 'changed' ? updatedPage : initialPage;
        const hook = await renderHook((props: { follow: boolean }) => {
            const input = { reference, accountLifetime, active: true, initialBuildPage, ...props };
            return useMachineServiceLogsResource(input);
        }, { initialProps: { follow: true } });
        try {
            if (seed === 'revoked') {
                await vi.waitFor(() => expect(hook.getCurrent().error?.code).toBe('credential_scope_denied'));
                expect(hook.getCurrent().value).toBeUndefined();
                expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(initialReads);
                return;
            }
            await vi.waitFor(() => expect(hook.getCurrent().value).toEqual(initialPage));
            await vi.waitFor(() => expect(deliverInvalidated).toBeDefined());
            expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN)).toHaveLength(1);
            expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(initialReads);
            currentPage = updatedPage;
            await act(async () => { deliverInvalidated!(encode(updatedPage).digest); });
            await vi.waitFor(() => expect(hook.getCurrent().value).toEqual(updatedPage));
            expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(initialReads + 1);
            await hook.rerender({ follow: false });
            await flushHookEffects();
            const readsBeforeResync = methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ).length;
            expect(readsBeforeResync).toBe(initialReads + 2);
            currentPage = resyncedPage;
            await hook.rerender({ follow: true });
            await flushHookEffects();
            await vi.waitFor(() => expect(hook.getCurrent().value).toEqual(resyncedPage));
            expect(methods.filter(m => m === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(readsBeforeResync + 1);
        } finally {
            await hook.unmount();
            original.mockRestore();
        }
    });
});
