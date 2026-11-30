import { describe, expect, it, vi } from 'vitest';
import { createOwnServerDeploymentReads } from './ownServerDeploymentReads';

vi.mock('@/daemon/identity/store', () => ({
    readInstallationIdentityIfExistsSync: () => ({ installationId: 'inst-1', publicKey: 'pk', privateKey: 'sk' }),
}));

vi.mock('./paths', () => ({
    resolveOwnServerDeploymentIdentityForHost: async () => ({
        homeServerIdentityId: 'home-1',
        environmentInstanceId: 'env-inst-1',
        deploymentRoot: '/tmp/deploy',
    }),
}));

vi.mock('@/plugins/runtime/reload/runtimeLease', () => ({
    tryAcquireAuthoritativePluginRuntimeRegistryLease: () => ({
        registry: {
            projectManagedServices: {
                resolveEnvironmentService: () => ({
                    deploymentId: 'dep-1',
                    isCurrent: () => true,
                    retirementSignal: new AbortController().signal,
                    release: { assertCurrent: async () => {} },
                    readNativeRuntimeFacts: () => ({ freshness: 'current', observedAt: 123_456 }),
                    snapshot: () => ({ nativePhase: 'running', readiness: 'ready' }),
                }),
            },
        },
        release: async () => {},
    }),
}));

describe('ownServerDeploymentReads performance (A4)', () => {
    it('projects deployments.health.read from readRetentionHeaders without opening receipt content', async () => {
        const readReceipt = vi.fn(async () => {
            throw new Error('deployments.health.read must not open full receipt content');
        });
        const readEnvironmentMetadata = vi.fn(async () => {
            throw new Error('deployments.health.read should use readRetentionHeaders directly');
        });
        const readRetentionHeaders = vi.fn(async () => ({
            environment: {
                id: 'env-1',
                revision: 5,
                capabilities: { read: true, manage: true },
            },
            deployment: {
                id: 'dep-1',
                environmentId: 'env-1',
                targetLinkId: 'link-1',
                revision: 7,
                state: 'succeeded',
            },
            link: {
                id: 'link-1',
                targetKind: 'ownServer',
                members: [{ machineId: 'm-1', installationId: 'inst-1' }],
            },
        }));

        const reads = createOwnServerDeploymentReads({
            serverId: 'srv-1',
            machineId: 'm-1',
            readReceipt: readReceipt as any,
            readRetentionHeaders: readRetentionHeaders as any,
            readEnvironmentMetadata: readEnvironmentMetadata as any,
            assertCurrent: async () => {},
        });

        const result = await reads('deployments.health.read', {
            serverId: 'srv-1',
            environmentId: 'env-1',
            deploymentId: 'dep-1',
            targetLinkId: 'link-1',
            machineId: 'm-1',
            installationId: 'inst-1',
            service: {
                kind: 'deployment',
                machineId: 'm-1',
                environmentId: 'env-1',
                environmentInstanceId: 'env-inst-1',
                serviceId: 'env-inst-1/web',
                composeService: 'web',
            },
        }, { surface: 'cli', authority: 'present_user' } as any);

        expect(result).toMatchObject({
            ok: true,
            freshness: 'current',
            health: 'healthy',
            evidence: [
                { source: 'receipt', observedAtMs: null, revision: '7' },
                { source: 'native', observedAtMs: 123_456 },
            ],
        });
        expect(readRetentionHeaders).toHaveBeenCalledTimes(1);
        expect(readReceipt).not.toHaveBeenCalled();
        expect(readEnvironmentMetadata).not.toHaveBeenCalled();
    });
});
