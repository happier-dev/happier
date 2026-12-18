import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    createRemoteMcpToolsListCatalog,
    listRemoteMcpTools,
    type RemoteMcpToolDescriptor,
} from './remoteMcpToolsListCatalog';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('remoteMcpToolsListCatalog W74 query search cost contract', () => {
    it('avoids per-query O(N) toLowerCase allocations across 600 tools on repeated query searches', async () => {
        const tools: RemoteMcpToolDescriptor[] = Array.from({ length: 600 }, (_, i) => ({
            name: `happier_domain_${i}_action`,
            description: `Execute action number ${i} for Deployment Environment Management`,
            projectInputSchema: () => ({ type: 'object', properties: {} }),
            annotations: { title: `Domain Action ${i}`, readOnlyHint: i % 2 === 0, destructiveHint: false },
        }));
        const catalog = createRemoteMcpToolsListCatalog(tools);
        const warm = await listRemoteMcpTools(catalog, { query: 'action 42', limit: 10 });
        expect(warm).toMatchObject({ ok: true, result: { tools: expect.arrayContaining([
            expect.objectContaining({ name: 'happier_domain_42_action' }),
        ]) } });

        const lowerSpy = vi.spyOn(String.prototype, 'toLowerCase');
        for (let i = 0; i < 20; i += 1) {
            const listed = await listRemoteMcpTools(catalog, { query: `deployment ${i}`, limit: 5 });
            expect(listed).toMatchObject({ ok: true, result: { tools: expect.arrayContaining([
                expect.objectContaining({ name: `happier_domain_${i}_action` }),
            ]) } });
        }

        expect(lowerSpy.mock.calls.length).toBeLessThan(100);
    });
});
