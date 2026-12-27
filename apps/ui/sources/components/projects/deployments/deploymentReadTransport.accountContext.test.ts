import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    createDeploymentEnvironmentDetailV1,
    createDeploymentReceiptDetailV1,
    createDeploymentTargetLinkHeaderV1,
} from '@happier-dev/deployments/testing/v1';
import {
    createDeploymentEnvironmentHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
} from '@happier-dev/deployment-protocol/v1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const actionAccountContext = await import('@/sync/ops/actions/actionAccountContext');
const { createDeploymentReadTransport } = await import('./deploymentReadTransport');

function createControllableLifetime(scope: ServerAccountScope) {
    let current = true;
    const listeners = new Set<() => void>();
    const lifetime: ServerAccountScopeLifetime = {
        scope,
        isCurrent: () => current,
        onRetire: (cancel) => {
            if (!current) {
                cancel();
                return { dispose() {} };
            }
            listeners.add(cancel);
            return {
                dispose() {
                    listeners.delete(cancel);
                },
            };
        },
    };
    const retire = () => {
        if (!current) return;
        current = false;
        for (const listener of [...listeners]) listener();
        listeners.clear();
    };
    return { lifetime, retire };
}

describe('deploymentReadTransport account context lifecycle (PATTERN-HIT #4)', () => {
    beforeEach(async () => {
        await homes.reset();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        standardCleanup();
    });

    it('acquires LazyActionAccountContext at most once across 5 reads on the same lifetime and disposes cleanly on retirement', async () => {
        const serverId = await homes.addHome({
            name: 'Shared context reads',
            serverUrl: 'https://shared-deployment-context.test',
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
        });
        const scope = { serverId, accountId: 'account-owner' };
        const detail = createDeploymentEnvironmentDetailV1();
        const targetLink = detail.targetLinks[0]!.targetLink;

        const writer = await actionAccountContext.captureLazyActionAccountContext(serverId);
        try {
            await writer.createArtifactDocument({
                artifactId: targetLink.contentArtifactId,
                header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Own server' },
                body: JSON.stringify(detail.targetLinks[0]!.content),
            });
        } finally {
            writer.dispose();
        }

        const disposeSpy = vi.fn();
        const originalCapture = actionAccountContext.captureLazyActionAccountContext;
        const captureSpy = vi.spyOn(actionAccountContext, 'captureLazyActionAccountContext').mockImplementation(async (...args) => {
            const ctx = await originalCapture(...args);
            const originalDispose = ctx.dispose;
            return {
                ...ctx,
                dispose: () => {
                    disposeSpy();
                    originalDispose();
                },
            };
        });

        const { lifetime, retire } = createControllableLifetime(scope);
        const transport = createDeploymentReadTransport(lifetime);

        for (let i = 0; i < 5; i += 1) {
            const result = await transport.readTargetLinks(scope, [targetLink], { signal: new AbortController().signal });
            expect(result.ok).toBe(true);
        }

        expect(captureSpy).toHaveBeenCalledTimes(1);
        expect(disposeSpy).toHaveBeenCalledTimes(0);

        retire();
        expect(disposeSpy).toHaveBeenCalledTimes(1);

        // Idempotent retirement must not double-dispose.
        retire();
        expect(disposeSpy).toHaveBeenCalledTimes(1);
    });

    it('shares one transport-owned LazyActionAccountContext across 5 distinct transport methods (not 5x)', async () => {
        const serverId = await homes.addHome({
            name: 'Five mixed transport reads',
            serverUrl: 'https://five-mixed-deployment-context.test',
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
        });
        const scope = { serverId, accountId: 'account-owner' };
        const environment = createDeploymentEnvironmentHeaderV1({
            id: 'env-1',
            serverId,
            contentArtifactId: 'art-env-1',
            runtimeTargetLinkId: 'link-1',
        });
        const detail = createDeploymentEnvironmentDetailV1({
            environment,
            targetLinks: [{
                targetLink: createDeploymentTargetLinkHeaderV1({
                    id: 'link-1',
                    environmentId: environment.id,
                    targetKind: 'ownServer',
                }),
            }],
        });
        const receiptFixture = createDeploymentReceiptDetailV1();
        const receipt = {
            ...receiptFixture.deployment,
            id: 'dep-1',
            environmentId: environment.id,
            contentArtifactId: 'art-rec-1',
        };
        const domain = DeploymentDomainHeaderV1Schema.parse({
            v: 1,
            id: 'dom-1',
            environmentId: environment.id,
            targetLinkId: 'link-1',
            revision: 1,
            state: 'active',
            contentArtifactId: 'art-dom-1',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: 'account-owner',
            createdAtMs: 1,
            updatedAtMs: 1,
            placements: [],
        });

        const writer = await actionAccountContext.captureLazyActionAccountContext(serverId);
        try {
            await writer.createArtifactDocument({
                artifactId: environment.contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
                body: JSON.stringify(detail.content),
            });
            await writer.createArtifactDocument({
                artifactId: receipt.contentArtifactId,
                header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Build' },
                body: JSON.stringify(receiptFixture.content),
            });
            if (!domain.contentArtifactId) throw new Error('Expected a Domain content artifact');
            await writer.createArtifactDocument({
                artifactId: domain.contentArtifactId,
                header: { kind: 'deployment-domain.v1', title: 'app.example.test' },
                body: JSON.stringify({ hostname: 'app.example.test', target: { kind: 'service', service: 'web' } }),
            });
        } finally {
            writer.dispose();
        }

        homes.answer(serverId, '/v1/deployments/environments', {
            body: { ok: true, items: [environment], nextCursor: null, coverage: 'complete' },
        });
        homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, {
            body: { ok: true, environment, targetLinks: detail.targetLinks.map(entry => entry.targetLink) },
        });
        homes.answer(serverId, `/v1/deployments/environments/${environment.id}/domains`, {
            body: { ok: true, environmentId: environment.id, revision: 1, domains: [domain], nextCursor: null },
        });
        homes.answer(serverId, `/v1/deployments/environments/${environment.id}/deployments`, {
            body: { ok: true, items: [receipt], nextCursor: null },
        });
        homes.answer(serverId, `/v1/deployments/receipts/${receipt.id}`, {
            body: { ok: true, deployment: receipt, cancellable: false },
        });

        const readSignals = new Set<AbortSignal>();
        const originalCapture = actionAccountContext.captureLazyActionAccountContext;
        let transportOwnedCaptures = 0;
        const transportDisposes = vi.fn();
        const captureSpy = vi.spyOn(actionAccountContext, 'captureLazyActionAccountContext').mockImplementation(async (id, signal, ...rest) => {
            const ctx = await originalCapture(id, signal, ...rest);
            // defaultActionExecutor passes the per-read options.signal; deploymentReadTransport uses its lifetime retire signal.
            if (signal !== undefined && !readSignals.has(signal)) {
                transportOwnedCaptures += 1;
                const originalDispose = ctx.dispose;
                return {
                    ...ctx,
                    dispose: () => {
                        transportDisposes();
                        originalDispose();
                    },
                };
            }
            return ctx;
        });

        const { lifetime, retire } = createControllableLifetime(scope);
        const transport = createDeploymentReadTransport(lifetime);
        const nextOptions = () => {
            const signal = new AbortController().signal;
            readSignals.add(signal);
            return { signal };
        };

        const r1 = await transport.listEnvironments(scope, {}, nextOptions());
        const r2 = await transport.readEnvironment(scope, environment.id, nextOptions());
        const r3 = await transport.listDomains!(scope, environment.id, {}, nextOptions());
        const r4 = await transport.listHistory(scope, environment.id, {}, nextOptions());
        const r5 = await transport.readReceipt(scope, environment.id, receipt.id, nextOptions());

        expect(r1.ok).toBe(true);
        expect(r2.ok).toBe(true);
        expect(r3.ok).toBe(true);
        expect(r4.ok).toBe(true);
        expect(r5.ok).toBe(true);
        // 5 execute() calls (5 action captures) + 1 shared transport capture = 6 total (down from 10).
        expect(transportOwnedCaptures).toBe(1);
        expect(captureSpy).toHaveBeenCalledTimes(6);
        expect(transportDisposes).toHaveBeenCalledTimes(0);

        retire();
        expect(transportDisposes).toHaveBeenCalledTimes(1);
    });

    it('coalesces concurrent reads onto one capture and isolates per-read aborts from other callers', async () => {
        const serverId = await homes.addHome({
            name: 'Concurrent reads',
            serverUrl: 'https://concurrent-deployment-context.test',
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
        });
        const scope = { serverId, accountId: 'account-owner' };

        const gate = createDeferred<void>();
        const originalCapture = actionAccountContext.captureLazyActionAccountContext;
        const captureSpy = vi.spyOn(actionAccountContext, 'captureLazyActionAccountContext').mockImplementation(async (...args) => {
            await gate.promise;
            return originalCapture(...args);
        });

        const { lifetime, retire } = createControllableLifetime(scope);
        const transport = createDeploymentReadTransport(lifetime);
        const abortingCaller = new AbortController();

        const read1 = transport.readTargetLinks(scope, [], { signal: abortingCaller.signal });
        const read2 = transport.readTargetLinks(scope, [], { signal: new AbortController().signal });
        const read3 = transport.readTargetLinks(scope, [], { signal: new AbortController().signal });

        expect(captureSpy).toHaveBeenCalledTimes(1);
        abortingCaller.abort();
        expect(await read1).toMatchObject({ ok: false, failure: { code: 'cancelled' } });

        gate.resolve();
        expect(await read2).toMatchObject({ ok: true, value: [] });
        expect(await read3).toMatchObject({ ok: true, value: [] });
        expect(await transport.readTargetLinks(scope, [], { signal: new AbortController().signal }))
            .toMatchObject({ ok: true, value: [] });
        expect(captureSpy).toHaveBeenCalledTimes(1);

        retire();
    });

    it('recovers cleanly when an initial capture rejects without poisoning subsequent reads', async () => {
        const serverId = await homes.addHome({
            name: 'Capture recovery',
            serverUrl: 'https://recovery-deployment-context.test',
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
        });
        const scope = { serverId, accountId: 'account-owner' };

        const originalCapture = actionAccountContext.captureLazyActionAccountContext;
        let attempts = 0;
        const captureSpy = vi.spyOn(actionAccountContext, 'captureLazyActionAccountContext').mockImplementation(async (...args) => {
            attempts += 1;
            if (attempts === 1) throw Object.assign(new Error('temporary_capture_failure'), { code: 'temporary_capture_failure' });
            return originalCapture(...args);
        });

        const { lifetime, retire } = createControllableLifetime(scope);
        const transport = createDeploymentReadTransport(lifetime);

        const failed = await transport.readTargetLinks(scope, [], { signal: new AbortController().signal });
        expect(failed).toMatchObject({ ok: false, failure: { code: 'temporary_capture_failure' } });

        const recovered = await transport.readTargetLinks(scope, [], { signal: new AbortController().signal });
        expect(recovered).toMatchObject({ ok: true, value: [] });
        expect(captureSpy).toHaveBeenCalledTimes(2);

        retire();
    });

    it('acquires 0 transport-owned account contexts for methods that do not use account (readActivity, listEnvironmentHeaders, observeDomainHealth)', async () => {
        const serverId = await homes.addHome({
            name: 'Metadata-only reads',
            serverUrl: 'https://metadata-only-deployment-context.test',
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
        });
        const scope = { serverId, accountId: 'account-owner' };
        const environment = createDeploymentEnvironmentHeaderV1({
            id: 'env-meta',
            serverId,
            contentArtifactId: 'art-meta',
            runtimeTargetLinkId: 'link-meta',
        });
        const domain = DeploymentDomainHeaderV1Schema.parse({
            v: 1,
            id: 'dom-meta',
            environmentId: environment.id,
            targetLinkId: 'link-meta',
            revision: 1,
            state: 'active',
            contentArtifactId: 'art-dom-meta',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: 'account-owner',
            createdAtMs: 1,
            updatedAtMs: 1,
            placements: [],
        });

        homes.answer(serverId, '/v1/deployments/environments', {
            select: (_input, request) => {
                const projection = new URL(request.url).searchParams.get('projection');
                if (projection === 'activity') {
                    return {
                        body: {
                            ok: true,
                            items: [],
                            nextCursor: null,
                            activity: { running: false, failed: false, attentionCount: 0, environmentCount: 1 },
                        },
                    };
                }
                return {
                    body: { ok: true, items: [environment], nextCursor: null, coverage: 'complete' },
                };
            },
        });
        homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, {
            body: { ok: true, environment, targetLinks: [] },
        });

        const readSignals = new Set<AbortSignal>();
        const originalCapture = actionAccountContext.captureLazyActionAccountContext;
        let transportOwnedCaptures = 0;
        const captureSpy = vi.spyOn(actionAccountContext, 'captureLazyActionAccountContext').mockImplementation(async (id, signal, ...rest) => {
            if (signal !== undefined && !readSignals.has(signal)) {
                transportOwnedCaptures += 1;
            }
            return originalCapture(id, signal, ...rest);
        });

        const { lifetime, retire } = createControllableLifetime(scope);
        const transport = createDeploymentReadTransport(lifetime);
        const nextOptions = () => {
            const signal = new AbortController().signal;
            readSignals.add(signal);
            return { signal };
        };

        const headers = await transport.listEnvironmentHeaders(scope, {}, nextOptions());
        expect(headers).toMatchObject({ ok: true, value: { items: [environment] } });

        const activity = await transport.readActivity!(scope, nextOptions());
        expect(activity).toMatchObject({ ok: true, value: { running: false, failed: false } });

        const metadataRequestsBefore = homes.requests.filter(r => r.path.split('?')[0] === `/v1/deployments/environments/${environment.id}`).length;
        const domainSignal = new AbortController().signal;
        readSignals.add(domainSignal);
        const stop = transport.observeDomainHealth!(
            scope,
            environment.id,
            [{ domain, title: 'meta.test', content: { hostname: 'meta.test', target: { kind: 'service', service: 'web' } } as never }],
            () => {},
            { signal: domainSignal },
        );
        try {
            await vi.waitFor(() => {
                const count = homes.requests.filter(r => r.path.split('?')[0] === `/v1/deployments/environments/${environment.id}`).length;
                expect(count).toBeGreaterThan(metadataRequestsBefore);
            });
        } finally {
            stop();
        }

        // 0 transport-owned captures across all 3 metadata-only methods (only the 3 underlying action executions captured).
        expect(transportOwnedCaptures).toBe(0);
        expect(captureSpy).toHaveBeenCalledTimes(3);
        retire();
    });
});
