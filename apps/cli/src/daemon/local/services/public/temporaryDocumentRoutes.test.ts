import { describe, expect, it, vi } from 'vitest';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createDeferred } from '@/testkit/async/deferred';
import { createLocalServicesDaemonFeatureGate } from '../featureGate';
import type { TemporaryPreviewInput } from './temporaryRoutes';
import { createLocalServicePublicPreviewServerRoutes } from './routes';

const accountId = 'account_owner';
const grantee = 'account_guest';
const machineId = 'machine_1';
const routeUrl = 'https://work.fixture.ts.net';

async function setup(options: { enabled?: boolean; maxTtlMs?: number; audience?: 'tailnet' | 'public' } = {}) {
    const daemon = new AbortController();
    const operation = new AbortController();
    const { promise: settled, resolve: loseConnector } = createDeferred<{ reason: 'connector_exited' }>();
    const stop = vi.fn(async () => ({ reason: 'stopped_by_request' as const }));
    const features = FeaturesResponseSchema.parse({
        features: { localServices: { enabled: true, inventory: { enabled: true }, preview: { enabled: true },
            temporaryPreview: { enabled: options.enabled ?? true } } },
        capabilities: { localServices: { publicPreview: { maxTtlMs: options.maxTtlMs } } },
    });
    const gate = createLocalServicesDaemonFeatureGate({ env: {}, resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    await gate.refresh();
    const handle = { route: { url: routeUrl, audience: options.audience ?? 'tailnet', testOnly: false }, settled, stop };
    const open = vi.fn<TemporaryPreviewInput['open']>(async () => ({ kind: 'ready', handle }));
    const unexpectedHomeRequest = vi.fn(async () => { throw new Error('Unexpected Home request'); });
    const acquire = vi.fn<TemporaryPreviewInput['acquire']>(unexpectedHomeRequest);
    const publishStopped = vi.fn();
    const routes = createLocalServicePublicPreviewServerRoutes({
        token: 'fixture-token', accountId, homeEnabled: () => false,
        http: { post: unexpectedHomeRequest, delete: unexpectedHomeRequest },
        temporary: {
            machineId, signal: daemon.signal, isEnabled: () => gate.isEnabled('localServices.temporaryPreview'),
            readDocumentMaxTtlMs: gate.readTemporaryPreviewMaxTtlMs,
            acquire, open, inspect: async () => ({ kind: 'available' }), publishStopped,
        },
    });
    const publish = (requesterAccountId: string) => routes.publishDocumentListener!({
        requesterAccountId, port: 41901, signal: operation.signal,
    });
    return { routes, publish, daemon, operation, acquire, open, handle, stop, loseConnector, unexpectedHomeRequest, publishStopped };
}

describe('daemon-owned temporary document route', () => {
    it.each([accountId, grantee])('publishes the admitted %s listener without a Home Preview and hides its control target', async requester => {
        const fixture = await setup({ maxTtlMs: 120_000 });
        const before = Date.now();
        const published = await fixture.publish(requester);
        try {
            expect(published.url).toBe(routeUrl);
            expect(published.expiresAt).toBeGreaterThanOrEqual(before + 120_000);
            expect(published.expiresAt).toBeLessThanOrEqual(Date.now() + 120_000);
            expect(fixture.open).toHaveBeenCalledExactlyOnceWith('tailscaleServe',
                expect.objectContaining({ url: 'http://127.0.0.1:41901' }), expect.anything());
            expect(fixture.routes.readNativeRoutes?.(accountId)).toEqual([{ kind: 'restricted' }]);
            expect(fixture.routes.readNativeRoutes?.(grantee)).toEqual([]);
            expect(fixture.routes.readNativeRoutes?.('account_other')).toEqual([]);
            const binding = { machineId, previewId: 'draft' };
            expect((await fixture.routes.getStatus(binding)).exposures).toEqual([]);
            await expect(fixture.routes.copyUrl({ ...binding, exposureId: 'draft' })).rejects.toThrow();
            expect(published.signal.aborted).toBe(false);
        } finally {
            await published.close();
        }
        expect(published.signal.aborted).toBe(true);
        expect(fixture.stop).toHaveBeenCalledOnce();
        expect(fixture.routes.readNativeRoutes?.(accountId)).toEqual([]);
        expect(fixture.unexpectedHomeRequest).not.toHaveBeenCalled();
        expect(fixture.publishStopped).not.toHaveBeenCalled();
    });

    it.each(['document publication', 'Preview creation'] as const)('stops a connector that opens after cancelling %s', async entryPoint => {
        const fixture = await setup({ maxTtlMs: 120_000 });
        const opening = createDeferred<{ originSignal: AbortSignal; startupSignal?: AbortSignal }>();
        const ready = createDeferred();
        const acquiredOrigin = new AbortController();
        fixture.acquire.mockResolvedValueOnce({
            url: 'http://127.0.0.1:41901', signal: acquiredOrigin.signal,
            async close() { acquiredOrigin.abort(); },
        });
        fixture.open.mockImplementationOnce(async (_provider, origin, signal) => {
            opening.resolve({ originSignal: origin.signal, startupSignal: signal });
            await ready.promise;
            return { kind: 'ready', handle: fixture.handle };
        });

        const pending = entryPoint === 'document publication'
            ? fixture.publish(grantee)
            : fixture.routes.createExposure({
                machineId, previewId: 'draft', mode: 'tailnet', temporaryProvider: 'tailscaleServe',
                ttlMs: 120_000, confirmation: { acknowledged: true },
            }, { signal: fixture.operation.signal });
        const { originSignal, startupSignal } = await opening.promise;
        const cancellation = new Error('Cancelled while opening connector');
        const rejection = expect(pending).rejects.toBe(cancellation);
        fixture.operation.abort(cancellation);
        expect(startupSignal?.reason).toBe(cancellation);
        ready.resolve();

        await rejection;
        expect(fixture.stop).toHaveBeenCalledOnce();
        expect(originSignal.aborted).toBe(true);
        expect(fixture.routes.readNativeRoutes?.(accountId)).toEqual([]);
        expect(fixture.routes.readNativeRoutes?.(grantee)).toEqual([]);
        expect(fixture.publishStopped).not.toHaveBeenCalled();
    });

    it.each(['cancel', 'daemon', 'connector exit', 'expires'] as const)('ends the holder lifetime on %s', async event => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            const fixture = await setup({ maxTtlMs: 30_000 });
            const published = await fixture.publish(grantee);
            const { promise: holderEnded, resolve: endHolder } = createDeferred<void>();
            published.signal.addEventListener('abort', () => endHolder(), { once: true });
            switch (event) {
                case 'cancel': fixture.operation.abort(); break;
                case 'daemon': fixture.daemon.abort(); break;
                case 'connector exit': fixture.loseConnector({ reason: 'connector_exited' }); break;
                case 'expires':
                    await vi.advanceTimersByTimeAsync(29_999);
                    expect(published.signal.aborted).toBe(false);
                    await vi.advanceTimersByTimeAsync(1);
                    break;
            }
            await holderEnded;
            await published.close();
            expect(fixture.routes.readNativeRoutes?.(accountId)).toEqual([]);
            expect(fixture.stop).toHaveBeenCalledTimes(event === 'connector exit' ? 0 : 1);
            expect(fixture.unexpectedHomeRequest).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        { enabled: false, maxTtlMs: 120_000 },
        { enabled: true },
    ])('refuses without usable Home policy (%j)', async options => {
        const fixture = await setup(options);
        await expect(fixture.publish(accountId)).rejects.toMatchObject({ rpcErrorCode: 'public_preview_disabled' });
        expect(fixture.open).not.toHaveBeenCalled();
        expect(fixture.unexpectedHomeRequest).not.toHaveBeenCalled();
    });

    it('refuses a public connector and closes it without publishing', async () => {
        const fixture = await setup({ maxTtlMs: 120_000, audience: 'public' });
        await expect(fixture.publish(accountId)).rejects.toMatchObject({ rpcErrorCode: 'provider_not_temporary' });
        expect(fixture.stop).toHaveBeenCalledOnce();
        expect(fixture.routes.readNativeRoutes?.(accountId)).toEqual([]);
        expect(fixture.unexpectedHomeRequest).not.toHaveBeenCalled();
    });
});
