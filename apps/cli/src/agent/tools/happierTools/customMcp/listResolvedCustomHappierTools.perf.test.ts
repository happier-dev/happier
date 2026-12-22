import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import * as transportModule from './createCustomMcpClientTransport';
import { listResolvedCustomHappierTools } from './listResolvedCustomHappierTools';

describe('listResolvedCustomHappierTools boundary failures', () => {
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
