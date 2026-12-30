import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { learnDeployImpact } from './deployLearning.js';
import { removeSite } from './sites.js';

describe('W72 SEO deploy learning & site trigger concurrency cost contracts', () => {
    it('prefetches per-deploy diffs concurrently across deploys in learnDeployImpact', async () => {
        const now = Date.UTC(2026, 6, 15);
        const day = 86_400_000;
        const deploys = Array.from({ length: 6 }, (_, i) => ({
            id: `crawl-${i + 1}`,
            deploymentId: `dep-${i + 1}`,
            observedAt: now - (20 - i) * day,
            servingUrl: 'https://example.com/',
        }));

        let inFlightDiff = 0;
        let maxInFlightDiff = 0;

        const db = {
            query: vi.fn(async (sql: string, params: readonly unknown[] = []) => {
                if (sql.includes('FROM crawls WHERE site_id=?') && sql.includes('deployment_observed_at BETWEEN')) {
                    const lastId = params[4];
                    if (lastId) return [];
                    return deploys.map((d) => ({
                        deployment_observed_at: d.observedAt,
                        id: d.id,
                        value: JSON.stringify(d),
                    }));
                }
                if (sql.includes('FROM cwv_lab_runs')) return [];
                if (sql.includes('FROM search_dimensions') || sql.includes('FROM search_daily')) return [];
                if (sql.includes('FROM crawls') && sql.includes('WHERE site_id=? AND id=?')) {
                    inFlightDiff += 1;
                    maxInFlightDiff = Math.max(maxInFlightDiff, inFlightDiff);
                    await new Promise((resolve) => setTimeout(resolve, 15));
                    inFlightDiff -= 1;
                    return [{
                        id: String(params[1]),
                        state: 'succeeded',
                        truncated: 0,
                        sitemap_status: 'present',
                        pruned_at: null,
                        previous_id: null,
                        previous_truncated: null,
                        previous_sitemap_status: null,
                        previous_pruned_at: null,
                    }];
                }
                return [];
            }),
            execute: vi.fn(async () => ({ changes: 0 })),
            transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
        };

        const site = {
            id: 'site-1',
            displayName: 'Example',
            baseUrl: 'https://example.com',
            serverId: 'srv-1',
            homeMachineId: 'machine-1',
            crawlAfterDeploy: false,
            syncGscDaily: false,
            createdAt: now - 60 * day,
            updatedAt: now - 60 * day,
        };

        const collection = {
            get: vi.fn(async () => ({ rowId: 'site-1', revision: 1, value: site })),
            put: vi.fn(async (value: unknown) => ({ rowId: 'site-1', revision: 2, value })),
            list: vi.fn(async () => ({ rows: [] })),
            query: vi.fn(async () => ({ rows: [] })),
            delete: vi.fn(async () => ({ deleted: true })),
        };

        const context = {
            invokedAtMs: now,
            chosenMachine: { machineId: 'machine-1', installationId: 'inst-1' },
            requesterAccount: { accountId: 'acc-1' },
            signal: new AbortController().signal,
            services: {
                storage: {
                    account: { collection: () => collection },
                    daemon: { database: async () => db },
                },
                actions: {
                    execute: vi.fn(async (actionId: string) => {
                        if (actionId === 'artifact.create') return { artifactId: 'art-1' };
                        return {};
                    }),
                },
            },
        } as unknown as PluginInvocationContext;

        const result = await learnDeployImpact({ siteId: 'site-1' }, context);
        expect(result).toMatchObject({ status: 'written', artifactId: 'art-1' });
        expect(maxInFlightDiff).toBeGreaterThanOrEqual(4);
    });

    it('removes independent site workflow triggers concurrently in removeSite', async () => {
        const now = Date.UTC(2026, 6, 15);
        let inFlightRemove = 0;
        let maxInFlightRemove = 0;

        const site = {
            id: 'site-1',
            displayName: 'Example',
            baseUrl: 'https://example.com',
            serverId: 'srv-1',
            homeMachineId: 'machine-1',
            crawlAfterDeploy: true,
            syncGscDaily: true,
            workflowTriggers: {
                deploy: { automationId: 'auto-deploy', placementKind: 'machine' },
                daily: { automationId: 'auto-daily', placementKind: 'machine' },
            },
            createdAt: now,
            updatedAt: now,
        };

        const collection = {
            get: vi.fn(async () => ({ rowId: 'site-1', revision: 1, value: site })),
            put: vi.fn(async (value: unknown) => ({ rowId: 'site-1', revision: 2, value })),
            delete: vi.fn(async () => ({ deleted: true })),
        };

        const context = {
            signal: new AbortController().signal,
            services: {
                growthPlacement: {
                    read: vi.fn(async () => ({ revision: 1, placement: { kind: 'cloud' } })),
                    eraseSite: vi.fn(async () => ({ ok: true })),
                },
                storage: { account: { collection: () => collection } },
                actions: {
                    execute: vi.fn(async (actionId: string) => {
                        if (actionId === 'workflow.trigger.remove') {
                            inFlightRemove += 1;
                            maxInFlightRemove = Math.max(maxInFlightRemove, inFlightRemove);
                            await new Promise((resolve) => setTimeout(resolve, 15));
                            inFlightRemove -= 1;
                            return { removed: true };
                        }
                        return {};
                    }),
                },
            },
        } as unknown as PluginAccountActionContext;

        const result = await removeSite('site-1', context);
        expect(result).toEqual({ removed: true });
        expect(maxInFlightRemove).toBeGreaterThanOrEqual(2);
    });
});
