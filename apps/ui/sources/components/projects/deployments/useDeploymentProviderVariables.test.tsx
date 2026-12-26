import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import type { DeploymentTargetVariablesReadResultV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

const readObservation = vi.fn();
vi.mock('./deploymentActions', () => ({
    createDeploymentActions: () => ({ readObservation }),
}));

const { useDeploymentProviderVariables } = await import('./useDeploymentProviderVariables');

afterEach(() => {
    standardCleanup();
    readObservation.mockReset();
});

describe('useDeploymentProviderVariables', () => {
    it('accepts post-save provider variables in place, clears loading/failure, and aborts any in-flight refresh', async () => {
        const pending = createDeferred<unknown>();
        let aborted = false;
        readObservation.mockImplementationOnce((_input: unknown, options?: { signal?: AbortSignal }) => {
            options?.signal?.addEventListener('abort', () => { aborted = true; });
            return pending.promise;
        });
        const lifetime = { scope: { serverId: 'srv-1', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        let latest!: ReturnType<typeof useDeploymentProviderVariables>;
        function Probe() {
            latest = useDeploymentProviderVariables({
                lifetime,
                active: true,
                projectSourceId: 'source-1',
                environmentId: 'env-1',
                targetLinkId: 'link-1',
            });
            return null;
        }
        await renderScreen(<Probe />);
        await vi.waitFor(() => expect(readObservation).toHaveBeenCalledTimes(1));
        expect(latest.loading).toBe(true);

        const next: DeploymentTargetVariablesReadResultV1 = {
            v: 1,
            variables: [{ key: 'MODE', providerId: 'env-mode', present: true, secret: false, owned: true, drift: 'current' }],
        };
        await act(async () => { latest.accept(next); });
        expect(aborted).toBe(true);
        expect(latest.loading).toBe(false);
        expect(latest.failure).toBeNull();
        expect(latest.value).toEqual(next);

        // Stale in-flight refresh resolving after accept must not overwrite accepted value.
        await act(async () => {
            pending.resolve({ ok: true, providerVariables: { v: 1, variables: [] } });
            await Promise.resolve();
        });
        expect(latest.value).toEqual(next);
        expect(readObservation).toHaveBeenCalledTimes(1);
    });

    it('ignores stale accept() calls after targetLinkId changes without aborting the new scope refresh', async () => {
        const firstPending = createDeferred<unknown>();
        const secondPending = createDeferred<unknown>();
        let secondAborted = false;
        readObservation
            .mockImplementationOnce(() => firstPending.promise)
            .mockImplementationOnce((_input: unknown, options?: { signal?: AbortSignal }) => {
                options?.signal?.addEventListener('abort', () => { secondAborted = true; });
                return secondPending.promise;
            });
        const lifetime = { scope: { serverId: 'srv-1', accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        let latest!: ReturnType<typeof useDeploymentProviderVariables>;
        function Probe({ targetLinkId }: Readonly<{ targetLinkId: string }>) {
            latest = useDeploymentProviderVariables({
                lifetime,
                active: true,
                projectSourceId: 'source-1',
                environmentId: 'env-1',
                targetLinkId,
            });
            return null;
        }
        const screen = await renderScreen(<Probe targetLinkId="link-1" />);
        await vi.waitFor(() => expect(readObservation).toHaveBeenCalledTimes(1));
        const staleAccept = latest.accept;

        await act(async () => { screen.update(<Probe targetLinkId="link-2" />); });
        await vi.waitFor(() => expect(readObservation).toHaveBeenCalledTimes(2));

        const stalePayload: DeploymentTargetVariablesReadResultV1 = {
            v: 1,
            variables: [{ key: 'STALE', providerId: 'stale-id', present: true, secret: false, owned: true, drift: 'current' }],
        };
        await act(async () => { staleAccept(stalePayload); });
        expect(secondAborted).toBe(false);
        expect(latest.loading).toBe(true);
        expect(latest.value).toBeNull();

        const freshPayload: DeploymentTargetVariablesReadResultV1 = {
            v: 1,
            variables: [{ key: 'FRESH', providerId: 'fresh-id', present: true, secret: false, owned: true, drift: 'current' }],
        };
        await act(async () => {
            secondPending.resolve({ ok: true, providerVariables: freshPayload });
            await Promise.resolve();
        });
        expect(latest.loading).toBe(false);
        expect(latest.value).toEqual(freshPayload);
    });
});
