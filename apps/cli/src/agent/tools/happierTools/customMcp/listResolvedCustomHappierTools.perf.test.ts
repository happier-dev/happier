import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import * as transportModule from './createCustomMcpClientTransport';
import { listResolvedCustomHappierTools } from './listResolvedCustomHappierTools';

describe('listResolvedCustomHappierTools boundary failures', () => {
    it('starts independent discovery requests together and preserves server order', async () => {
        const attempted: string[] = [];
        let overlap = 0;
        const result = await listResolvedCustomHappierTools({
            mcpServers: {
                happier: { command: 'happier', args: [] },
                first: { command: 'first', args: [] },
                second: { command: 'second', args: [] },
            },
            prepareTransport: async ({ command }) => {
                attempted.push(command);
                if (command === 'first') {
                    await new Promise<void>((resolve) => setImmediate(resolve));
                    overlap = attempted.length;
                }
                throw new Error(`${command} unavailable`);
            },
        });
        expect(attempted).toEqual(['first', 'second']);
        expect(overlap).toBe(2);
        expect(result).toEqual({ tools: [], warnings: [
            { source: 'first', error: 'first unavailable' },
            { source: 'second', error: 'second unavailable' },
        ] });
    });

    it('re-throws PluginError instead of swallowing it as a warning', async () => {
        const createTransportSpy = vi.spyOn(transportModule, 'createCustomMcpClientTransport').mockRejectedValueOnce(
            new PluginError({ code: 'agent_isolation_unavailable', message: 'isolation failed', retryable: false }),
        );
        try {
            await expect(listResolvedCustomHappierTools({
                mcpServers: {
                    srv_fail: { command: 'srv_fail', args: [] },
                },
            })).rejects.toBeInstanceOf(PluginError);
        } finally {
            createTransportSpy.mockRestore();
        }
    });
});
