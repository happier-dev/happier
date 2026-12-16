import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { findWizardEnvironment } = await import('./findWizardEnvironment');
const { readDeploymentProjectOwner } = await import('./useDeploymentProject');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

function createLifetime(serverId: string, accountId = 'account-owner'): ServerAccountScopeLifetime {
    const listeners = new Set<() => void>();
    return {
        scope: { serverId, accountId },
        isCurrent: () => true,
        onRetire: listener => {
            listeners.add(listener);
            return { dispose: () => { listeners.delete(listener); } };
        },
    };
}

describe('findWizardEnvironment performance & cancellation contracts (Finding #13)', () => {
    beforeEach(() => homes.reset());
    afterEach(() => standardCleanup());

    it('reuses an already-loaded complete project collection with 0 HTTP reads and 0 artifact decrypts', async () => {
        const serverId = await homes.addHome({
            name: 'Wizard Home',
            serverUrl: 'https://wizard-perf.test',
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
        });
        const projectSourceId = 'source-wizard';
        const machineId = 'machine-1';
        const lifetime = createLifetime(serverId);

        const hostLink = createDeploymentTargetLinkHeaderV1({
            id: 'link-host-1',
            environmentId: 'env-host-1',
            source: { kind: 'host', id: 'own-server' },
            machines: [machineId],
            members: [{ machineId, installationId: 'install-1', state: 'active' }],
        });
        const hostEnv = createDeploymentEnvironmentHeaderV1({
            id: 'env-host-1',
            serverId,
            projectSourceId,
            protection: 'production',
            purpose: 'standard',
            controllerMachineId: machineId,
            runtimeTargetLinkId: hostLink.id,
            contentArtifactId: 'art-host-1',
        });
        const { runtimeTargetLinkId: _draftLink, ...draftEnv } = createDeploymentEnvironmentHeaderV1({
            id: 'env-draft-1',
            serverId,
            projectSourceId,
            protection: 'production',
            purpose: 'standard',
            controllerMachineId: machineId,
            contentArtifactId: 'art-draft-1',
        });
        const { runtimeTargetLinkId: _otherLink, ...otherEnv } = createDeploymentEnvironmentHeaderV1({
            id: 'env-other-1',
            serverId,
            projectSourceId,
            protection: 'nonProduction',
            purpose: 'standard',
            controllerMachineId: machineId,
            contentArtifactId: 'art-other-1',
        });

        const hostDetail = createDeploymentEnvironmentDetailV1({ environment: hostEnv });
        const draftDetail = createDeploymentEnvironmentDetailV1({ environment: draftEnv });
        const otherDetail = createDeploymentEnvironmentDetailV1({ environment: otherEnv });

        const writer = await captureLazyActionAccountContext(serverId);
        try {
            await writer.createArtifactDocument({
                artifactId: hostEnv.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'Production' },
                body: JSON.stringify({ ...hostDetail.content, name: 'Production' }),
            });
            await writer.createArtifactDocument({
                artifactId: draftEnv.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'Cloudflare Prod' },
                body: JSON.stringify({
                    ...draftDetail.content,
                    name: 'Cloudflare Prod',
                    intendedPlatform: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' },
                }),
            });
            await writer.createArtifactDocument({
                artifactId: otherEnv.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'Staging' },
                body: JSON.stringify({ ...otherDetail.content, name: 'Staging' }),
            });
        } finally {
            writer.dispose();
        }

        homes.answer(serverId, '/v1/deployments/environments', {
            body: {
                ok: true,
                items: [hostEnv, draftEnv, otherEnv],
                runtimeTargetLinks: [hostLink],
                nextCursor: null,
                coverage: 'complete',
            },
        });
        homes.answer(serverId, `/v1/deployments/environments/${draftEnv.id}`, {
            body: { ok: true, environment: draftEnv, targetLinks: [] },
        });

        // Pre-load the project's collection through the canonical project owner.
        const owner = readDeploymentProjectOwner(lifetime, projectSourceId);
        const lease = owner.controller.acquireCollection({}, { mounted: true, visible: true, focused: true });
        try {
            await lease.refresh();
            expect(lease.getSnapshot().status).toBe('ready');

            const baselineList = homes.requests.filter(r => new URL(r.path, 'https://x.invalid').pathname === '/v1/deployments/environments').length;
            const baselineGet = homes.requests.filter(r => new URL(r.path, 'https://x.invalid').pathname.startsWith('/v1/deployments/environments/')).length;
            const baselineArtifact = homes.requests.filter(r => {
                const p = new URL(r.path, 'https://x.invalid').pathname;
                return p === '/v1/artifacts/read' || p.startsWith('/v1/artifacts/');
            }).length;

            // 1. Matching linked host environment -> 'open'
            const hostMatch = await findWizardEnvironment(lifetime, {
                projectSourceId,
                name: 'Production',
                protection: 'production',
                machineId,
                platform: null,
            });
            expect(hostMatch).toMatchObject({ kind: 'open', environment: { id: hostEnv.id, name: 'Production' } });

            // 2. Matching unlinked platform draft -> 'name-taken' (using intendedPlatform from loaded collection)
            const draftMatch = await findWizardEnvironment(lifetime, {
                projectSourceId,
                name: 'Cloudflare Prod',
                protection: 'production',
                machineId,
                platform: { pluginId: 'happier.deploy.cloudflare', targetId: 'workers' },
            });
            expect(draftMatch).toMatchObject({ kind: 'name-taken', environment: { id: draftEnv.id, name: 'Cloudflare Prod' } });

            // 3. Non-matching new name -> null
            const noneMatch = await findWizardEnvironment(lifetime, {
                projectSourceId,
                name: 'Brand New Env',
                protection: 'production',
                machineId,
                platform: null,
            });
            expect(noneMatch).toBeNull();

            const listDelta = homes.requests.filter(r => new URL(r.path, 'https://x.invalid').pathname === '/v1/deployments/environments').length - baselineList;
            const getDelta = homes.requests.filter(r => new URL(r.path, 'https://x.invalid').pathname.startsWith('/v1/deployments/environments/')).length - baselineGet;
            const artifactDelta = homes.requests.filter(r => {
                const p = new URL(r.path, 'https://x.invalid').pathname;
                return p === '/v1/artifacts/read' || p.startsWith('/v1/artifacts/');
            }).length - baselineArtifact;

            // Measured contract: 0 extra list calls, 0 extra get calls, 0 extra artifact reads/decrypts.
            expect({ listDelta, getDelta, artifactDelta }).toEqual({ listDelta: 0, getDelta: 0, artifactDelta: 0 });
        } finally {
            lease.release();
        }
    });

    it('stops immediately on pre-aborted and mid-paging AbortSignal', async () => {
        const serverId = await homes.addHome({
            name: 'Wizard Cancel Home',
            serverUrl: 'https://wizard-cancel.test',
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
        });
        const projectSourceId = 'source-cancel';
        const machineId = 'machine-1';
        const lifetime = createLifetime(serverId);

        const { runtimeTargetLinkId: _p1Link, ...page1Env } = createDeploymentEnvironmentHeaderV1({
            id: 'env-p1',
            serverId,
            projectSourceId,
            protection: 'production',
            purpose: 'standard',
            controllerMachineId: machineId,
            contentArtifactId: 'art-p1',
        });
        const { runtimeTargetLinkId: _p2Link, ...page2Env } = createDeploymentEnvironmentHeaderV1({
            id: 'env-p2',
            serverId,
            projectSourceId,
            protection: 'production',
            purpose: 'standard',
            controllerMachineId: machineId,
            contentArtifactId: 'art-p2',
        });
        const writer = await captureLazyActionAccountContext(serverId);
        try {
            await writer.createArtifactDocument({
                artifactId: page1Env.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'Other Page 1' },
                body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment: page1Env }).content),
            });
            await writer.createArtifactDocument({
                artifactId: page2Env.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'Other Page 2' },
                body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment: page2Env }).content),
            });
        } finally {
            writer.dispose();
        }

        const controller = new AbortController();
        let listCalls = 0;
        homes.answer(serverId, 'GET /v1/deployments/environments', {
            select: () => {
                listCalls += 1;
                if (listCalls === 1) {
                    // Abort while page 1 is in flight / completing so page 2 must never be fetched.
                    controller.abort();
                    return {
                        body: { ok: true, items: [page1Env], runtimeTargetLinks: [], nextCursor: 'cursor-page-2', coverage: 'complete' },
                    };
                }
                return {
                    body: { ok: true, items: [page2Env], runtimeTargetLinks: [], nextCursor: null, coverage: 'complete' },
                };
            },
        });

        // 1. Pre-aborted signal makes 0 HTTP calls.
        const preAborted = new AbortController();
        preAborted.abort();
        await expect(findWizardEnvironment(lifetime, {
            projectSourceId,
            name: 'Target',
            protection: 'production',
            machineId,
            platform: null,
        }, { signal: preAborted.signal })).rejects.toMatchObject({ code: 'cancelled' });
        expect(listCalls).toBe(0);

        // 2. Aborting during page 1 stops immediately without fetching page 2.
        await expect(findWizardEnvironment(lifetime, {
            projectSourceId,
            name: 'Target',
            protection: 'production',
            machineId,
            platform: null,
        }, { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' });
        expect(listCalls).toBe(1);
    });
});
