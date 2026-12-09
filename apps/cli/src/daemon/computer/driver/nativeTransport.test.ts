import { describe, expect, it } from 'vitest';
import { native } from './nativeComputerBoundary.testkit';
import { openNativeComputerTransport } from './nativeTransport';

describe('native computer protocol admission', () => {
    it.each(['2024-10-07', '2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'])(
        'accepts a different release when it negotiates supported protocol %s and tools capability', async protocolVersion => {
        native.initialize.mockResolvedValue({
            protocolVersion, capabilities: { tools: {} },
            serverInfo: { name: 'cua-driver', version: '90.4.0' },
        });
        const transport = await openNativeComputerTransport('/managed/cua-driver', ':73');
        try { expect(transport.unavailable()).toBe(false); }
        finally { await transport.close(); }
    });

    it('refuses a required tool missing from the negotiated catalog before invoking it', async () => {
        native.list.mockResolvedValue({ tools: [] });
        await expect(openNativeComputerTransport('/managed/cua-driver', ':73'))
            .rejects.toMatchObject({ code: 'driver_protocol_error', message: expect.stringContaining('check_permissions') });
        expect(native.tools).toEqual([]);
    });

    it('never sends a platform-specific tool call that the driver did not advertise', async () => {
        native.list.mockResolvedValue({ tools: [{ name: 'check_permissions' }] });
        const transport = await openNativeComputerTransport('/managed/cua-driver', ':73');
        try {
            await expect(transport.call('clipboard_read', {}))
                .rejects.toMatchObject({ code: 'driver_protocol_error', message: expect.stringContaining('clipboard_read') });
            expect(native.tools).toEqual([]);
        } finally { await transport.close(); }
    });

    it.each([
        { protocolVersion: 'future', capabilities: { tools: {} } },
        { protocolVersion: '2024-11-05', capabilities: {} },
    ])('refuses an incompatible handshake and closes the process without calling tools', async handshake => {
        native.initialize.mockResolvedValue({ ...handshake, serverInfo: { name: 'cua-driver', version: '0.37.0' } });
        await expect(openNativeComputerTransport('/managed/cua-driver', ':73')).rejects.toMatchObject({ code: 'driver_protocol_error' });
        expect(native.tools).toEqual([]);
        expect(native.instances[0]?.close).toHaveBeenCalledOnce();
    });
});
