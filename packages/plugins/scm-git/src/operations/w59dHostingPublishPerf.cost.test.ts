import { describe, expect, it } from 'vitest';
import type {
    HostingProviderRepositoryPublishingCapability,
    ScmHostingProviderRef,
} from '@happier-dev/plugin-sdk/scm/hosting';
import type { ScmBackendContext } from '../types.js';
import { createGitHostingRepositoryPublishOperation } from './hostingRepositoryPublishOperations.js';

function createConcurrencyTracker() {
    let inFlight = 0;
    let maxInFlight = 0;
    const wait = () => new Promise<void>((resolve) => setImmediate(resolve));
    return {
        get maxInFlight() {
            return maxInFlight;
        },
        async track<T>(fn: () => Promise<T>): Promise<T> {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            try {
                await wait();
                return await fn();
            } finally {
                inFlight -= 1;
            }
        },
    };
}

describe('W59-D scm-git hosting publish targets performance cost contract', () => {
    it('describePublishTargets queries multiple hosting providers concurrently while preserving exact provider order', async () => {
        const tracker = createConcurrencyTracker();
        const providers: ScmHostingProviderRef[] = Array.from({ length: 4 }, (_, i) => ({
            id: `provider-${i}`,
            kind: 'github',
            displayName: `Provider ${i}`,
            baseUrl: `https://forge-${i}.example.com`,
            urlSafety: { allowedSchemes: ['https:'] },
        }));

        const publishingById = new Map<string, HostingProviderRepositoryPublishingCapability>(
            providers.map((provider, i) => [
                provider.id,
                {
                    async describePublishTargets() {
                        return tracker.track(async () => ({
                            auth: { status: 'authenticated' as const, provider },
                            targets: [{
                                id: `target-${i}`,
                                provider,
                                owner: `org-${i}`,
                                ownerType: 'organization' as const,
                                displayName: `Org ${i}`,
                                defaultVisibility: 'private' as const,
                                allowedVisibilities: ['private' as const, 'public' as const],
                            }],
                        }));
                    },
                    async createRepository() {
                        throw new Error('not used');
                    },
                },
            ]),
        );

        const registry = {
            listDeployments: () => providers,
            getRepositoryPublishing: (id: string) => publishingById.get(id),
        };

        const op = createGitHostingRepositoryPublishOperation({
            registry: registry as unknown as NonNullable<Parameters<typeof createGitHostingRepositoryPublishOperation>[0]>['registry'],
            runtimeServices: {},
            readSnapshot: async () => null,
        });

        const context: ScmBackendContext = {
            cwd: '/workspace/my-repo',
            projectKey: 'machine:/workspace/my-repo',
            detection: { isRepo: true, rootPath: '/workspace/my-repo', mode: '.git' },
        };

        const response = await op.describePublishTargets({ context, request: {} });
        expect(response.success).toBe(true);
        if (!response.success) throw new Error('expected success');
        expect(response.targets.map((t) => t.id)).toEqual(['target-0', 'target-1', 'target-2', 'target-3']);
        // On HEAD: serial for-loop yields maxInFlight = 1; after: Promise.all yields maxInFlight = 4.
        expect(tracker.maxInFlight).toBe(4);
    });
});
