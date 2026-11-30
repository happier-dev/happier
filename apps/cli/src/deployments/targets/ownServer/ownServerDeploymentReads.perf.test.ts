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

vi.mock('./stageLog', () => ({
    readOwnServerDeploymentStageLogs: async () => ({
        kind: 'page',
        page: { sourceRevision: 'rev-1', text: 'stage output\n', nextCursor: null, truncated: false },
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
                    release: { assertCurrent: async () => {}, rootPath: '/tmp/release', manifestFingerprint: 'fp-1', environmentId: 'env-1', deploymentId: 'dep-1' },
                    readNativeRuntimeFacts: () => ({ freshness: 'current', observedAt: 123_456 }),
                    readNativeContainers: () => [],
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

    it('opens headers.deployment directly via openReceipt on failed runtime logs instead of re-fetching receipts.get (2->1)', async () => {
        const readReceipt = vi.fn(async () => {
            throw new Error('failed runtime logs must not call readReceipt (duplicate receipts.get)');
        });
        const readEnvironmentMetadata = vi.fn(async () => {
            throw new Error('failed runtime logs should use readRetentionHeaders');
        });
        const failedDeployment = {
            id: 'dep-failed',
            environmentId: 'env-1',
            targetLinkId: 'link-1',
            revision: 3,
            state: 'failed',
        };
        const readRetentionHeaders = vi.fn(async () => ({
            environment: { id: 'env-1', revision: 5, capabilities: { read: true, manage: true } },
            deployment: failedDeployment,
            link: {
                id: 'link-1',
                targetKind: 'ownServer',
                members: [{ machineId: 'm-1', installationId: 'inst-1' }],
            },
        }));
        const openReceipt = vi.fn(async (deployment: unknown) => ({
            deployment,
            content: { images: [], steps: [], machineResults: [] },
        }));

        const reads = createOwnServerDeploymentReads({
            serverId: 'srv-1',
            machineId: 'm-1',
            readReceipt: readReceipt as any,
            readRetentionHeaders: readRetentionHeaders as any,
            openReceipt: openReceipt as any,
            readEnvironmentMetadata: readEnvironmentMetadata as any,
            assertCurrent: async () => {},
        });

        const result = await reads('deployments.logs.read', {
            serverId: 'srv-1',
            environmentId: 'env-1',
            deploymentId: 'dep-failed',
            targetLinkId: 'link-1',
            machineId: 'm-1',
            installationId: 'inst-1',
            kind: 'runtime',
            service: {
                kind: 'deployment',
                machineId: 'm-1',
                environmentId: 'env-1',
                environmentInstanceId: 'env-inst-1',
                serviceId: 'env-inst-1/web',
                composeService: 'web',
            },
        }, { surface: 'cli', authority: 'present_user' } as any);

        expect(result).toMatchObject({ ok: true, kind: 'runtime', deploymentId: 'dep-failed' });
        expect(readRetentionHeaders).toHaveBeenCalledTimes(1);
        expect(openReceipt).toHaveBeenCalledTimes(1);
        expect(openReceipt).toHaveBeenCalledWith(failedDeployment, expect.anything());
        expect(readReceipt).not.toHaveBeenCalled();
    });

    it('uses readRetentionHeaders + openReceipt on deployments.logs.read (kind: build) and deployments.drift.read', async () => {
        const readReceipt = vi.fn(async () => {
            throw new Error('build logs and drift reads must use readRetentionHeaders + openReceipt');
        });
        const readEnvironmentMetadata = vi.fn(async () => {
            throw new Error('build logs and drift reads must not call sequential readEnvironmentMetadata');
        });
        const deployment = {
            id: 'dep-1',
            environmentId: 'env-1',
            targetLinkId: 'link-1',
            revision: 7,
            state: 'succeeded',
        };
        const readRetentionHeaders = vi.fn(async () => ({
            environment: { id: 'env-1', revision: 5, capabilities: { read: true, manage: true } },
            deployment,
            link: {
                id: 'link-1',
                targetKind: 'ownServer',
                activeDeploymentId: 'dep-1',
                members: [{ machineId: 'm-1', installationId: 'inst-1' }],
            },
        }));
        const openReceipt = vi.fn(async (header: unknown) => ({
            deployment: header,
            content: { images: [], steps: [], machineResults: [] },
        }));

        const reads = createOwnServerDeploymentReads({
            serverId: 'srv-1',
            machineId: 'm-1',
            readReceipt: readReceipt as any,
            readRetentionHeaders: readRetentionHeaders as any,
            openReceipt: openReceipt as any,
            readEnvironmentMetadata: readEnvironmentMetadata as any,
            assertCurrent: async () => {},
        });

        const buildLogs = await reads('deployments.logs.read', {
            serverId: 'srv-1',
            environmentId: 'env-1',
            deploymentId: 'dep-1',
            targetLinkId: 'link-1',
            machineId: 'm-1',
            installationId: 'inst-1',
            kind: 'build',
        }, { surface: 'cli', authority: 'present_user' } as any);
        expect(buildLogs).toMatchObject({ ok: true, kind: 'build' });

        const drift = await reads('deployments.drift.read', {
            serverId: 'srv-1',
            environmentId: 'env-1',
            deploymentId: 'dep-1',
            targetLinkId: 'link-1',
            machineId: 'm-1',
            installationId: 'inst-1',
            expectedRevision: 5,
            service: {
                kind: 'deployment',
                machineId: 'm-1',
                environmentId: 'env-1',
                environmentInstanceId: 'env-inst-1',
                serviceId: 'env-inst-1/web',
                composeService: 'web',
            },
        }, { surface: 'cli', authority: 'present_user' } as any);
        expect(drift).toMatchObject({ ok: true, revision: 5 });

        expect(readRetentionHeaders).toHaveBeenCalledTimes(2);
        expect(openReceipt).toHaveBeenCalledTimes(2);
        expect(readReceipt).not.toHaveBeenCalled();
        expect(readEnvironmentMetadata).not.toHaveBeenCalled();
    });
});
