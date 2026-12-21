import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { listScheduled } from './scheduled.js';

describe('Social scheduled-list pagination workflow.trigger.list cost contract', () => {
    it('reuses page 1 workflow.trigger.list across continuation pages (P -> 1)', async () => {
        let triggerListCalls = 0;
        const page1Row = {
            id: 'post-1',
            account: { service: { pluginId: 'happier.social', localId: 'bluesky' }, accountId: 'acct-1' },
            scheduledAt: 1_700_000_000_000,
            parts: [{ text: 'First' }],
            outcome: null,
            automationId: 'auto-1',
        };
        const page2Row = {
            id: 'post-2',
            account: { service: { pluginId: 'happier.social', localId: 'bluesky' }, accountId: 'acct-1' },
            scheduledAt: 1_700_000_060_000,
            parts: [{ text: 'Second' }],
            outcome: null,
            automationId: 'auto-2',
        };
        const sets = [
            { automationId: 'auto-1', enabled: true, triggers: [] },
            { automationId: 'auto-2', enabled: true, triggers: [] },
        ];
        const query = vi.fn(async ({ cursor }: { cursor?: string }) => {
            if (!cursor) {
                return { rows: [{ revision: 1, value: page1Row }], nextCursor: 'local-2' };
            }
            return { rows: [{ revision: 1, value: page2Row }], nextCursor: null };
        });
        const execute = vi.fn(async (actionId: string) => {
            if (actionId === 'workflow.trigger.list') {
                triggerListCalls += 1;
                return { sets };
            }
            throw new Error(`Unexpected action ${actionId}`);
        });
        const context = {
            signal: new AbortController().signal,
            invokedAtMs: 1_700_000_000_000,
            services: {
                actions: { execute },
                storage: { account: { collection: () => ({ query }) } },
            },
        } as unknown as PluginInvocationContext;

        const p1 = await listScheduled({}, context) as { items: unknown[]; nextCursor: string | null; automations?: unknown[] };
        expect(p1.nextCursor).toBe('local-2');
        expect(p1.automations).toEqual(sets);
        expect(triggerListCalls).toBe(1);

        const p2 = await listScheduled({ cursor: p1.nextCursor ?? undefined, skipAutomations: true }, context) as { items: unknown[]; nextCursor: string | null };
        expect(p2.nextCursor).toBe('cloud:');
        expect(triggerListCalls).toBe(1);
    });
});
