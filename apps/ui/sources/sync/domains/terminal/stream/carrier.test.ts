import { beforeEach, describe, expect, it, vi } from 'vitest';

const machineTerminalStreamReadBytesMock = vi.hoisted(() => vi.fn());
const machineTerminalStreamSendInputMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops/machineTerminal', () => ({
    machineTerminalStreamReadBytes: machineTerminalStreamReadBytesMock,
    machineTerminalStreamSendInput: machineTerminalStreamSendInputMock,
}));

describe('machine RPC terminal stream carrier', () => {
    beforeEach(() => {
        machineTerminalStreamReadBytesMock.mockReset();
        machineTerminalStreamSendInputMock.mockReset();
    });

    it('carries renderer credit on a direct machine byte-stream read', async () => {
        machineTerminalStreamReadBytesMock.mockResolvedValueOnce({
            ok: true,
            terminalId: 'term-1',
            frames: [{
                t: 'bytes',
                terminalId: 'term-1',
                seq: 1,
                byteOffset: 0,
                byteLength: 3,
                encoding: 'base64',
                data: 'QUJD',
            }],
            nextByteOffset: 3,
            availableByteOffset: 3,
            droppedBeforeByteOffset: 0,
            done: false,
        });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');

        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1', serverId: 'server-a' });
        const result = await carrier.read({
            terminalId: 'term-1',
            cursor: { mode: 'byte-offset', value: 0 },
            maxBytes: 64,
            maxFrames: 4,
            ackedByteOffset: 0,
            creditBytes: 128,
            rendererId: 'renderer-a',
            surfaceEpoch: 2,
        });

        expect(result).toEqual(expect.objectContaining({
            ok: true,
            terminalId: 'term-1',
            mode: 'byte-offset',
            nextCursor: 3,
        }));
        if (!result.ok) throw new Error('expected byte stream read');
        expect(result.frames[0]).toEqual(expect.objectContaining({
            t: 'bytes',
            byteOffset: 0,
            byteLength: 3,
            source: 'byte-stream',
        }));
        expect(machineTerminalStreamReadBytesMock).toHaveBeenCalledWith(
            'machine-1',
            expect.objectContaining({
                terminalId: 'term-1',
                byteOffset: 0,
                maxBytes: 64,
                maxFrames: 4,
                ackedByteOffset: 0,
                creditBytes: 128,
                rendererId: 'renderer-a',
                surfaceEpoch: 2,
            }),
            { serverId: 'server-a', timeoutMs: undefined },
        );
    });

    it('advances and resets the independent control-frame cursor', async () => {
        machineTerminalStreamReadBytesMock
            .mockResolvedValueOnce({
                ok: true,
                terminalId: 'term-1',
                frames: [{
                    t: 'url',
                    terminalId: 'term-1',
                    byteOffset: 0,
                    url: 'https://example.com',
                    kind: 'generic',
                }],
                nextByteOffset: 0,
                availableByteOffset: 0,
                droppedBeforeByteOffset: 0,
                nextControlCursor: 1,
                done: false,
            })
            .mockResolvedValueOnce({
                ok: true,
                terminalId: 'term-1',
                frames: [],
                nextByteOffset: 0,
                availableByteOffset: 0,
                droppedBeforeByteOffset: 0,
                nextControlCursor: 1,
                done: false,
            })
            .mockResolvedValueOnce({
                ok: true,
                terminalId: 'term-2',
                frames: [],
                nextByteOffset: 0,
                availableByteOffset: 0,
                droppedBeforeByteOffset: 0,
                nextControlCursor: 0,
                done: false,
            });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');
        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });
        const read = (terminalId: string) => carrier.read({
            terminalId,
            cursor: { mode: 'byte-offset' as const, value: 0 },
            maxBytes: 64,
            maxFrames: 4,
        });

        await read('term-1');
        await read('term-1');
        await read('term-2');

        expect(machineTerminalStreamReadBytesMock.mock.calls.map((call) => call[1].controlCursor)).toEqual([0, 1, 0]);
    });

    it('sends controlCursor and holdForOutput directly and surfaces terminal_invalid_request without retrying', async () => {
        machineTerminalStreamReadBytesMock.mockResolvedValueOnce({
            ok: false,
            code: 'terminal_invalid_request',
            message: 'terminal_invalid_request',
        });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');
        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });

        await expect(carrier.read({
            terminalId: 'term-1',
            cursor: { mode: 'byte-offset', value: 0 },
            maxBytes: 64,
            maxFrames: 4,
        })).resolves.toEqual(expect.objectContaining({
            ok: false,
            code: 'terminal_invalid_request',
        }));

        expect(machineTerminalStreamReadBytesMock).toHaveBeenCalledTimes(1);
        expect(machineTerminalStreamReadBytesMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
            terminalId: 'term-1',
            controlCursor: 0,
            holdForOutput: true,
        }));
    });

    it('routes typed input through the stream RPC', async () => {
        machineTerminalStreamSendInputMock.mockResolvedValueOnce({ ok: true });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');

        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1', timeoutMs: 2000 });
        await carrier.sendInput('term-1', { t: 'paste', text: 'hello', bracketed: true });

        expect(machineTerminalStreamSendInputMock).toHaveBeenCalledWith(
            'machine-1',
            { terminalId: 'term-1', event: { t: 'paste', text: 'hello', bracketed: true } },
            { serverId: undefined, timeoutMs: 2000 },
        );
    });

    it('does not start a second input send while the previous send is still in flight', async () => {
        let resolveFirst: (() => void) | undefined;
        machineTerminalStreamSendInputMock
            .mockImplementationOnce(() => new Promise((resolve) => {
                resolveFirst = () => resolve({ ok: true });
            }))
            .mockResolvedValueOnce({ ok: true });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');

        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });
        const first = carrier.sendInput('term-1', { t: 'text', text: 'g' });
        await Promise.resolve();
        expect(machineTerminalStreamSendInputMock).toHaveBeenCalledTimes(1);

        const second = carrier.sendInput('term-1', { t: 'text', text: 'it status' });
        await Promise.resolve();
        expect(machineTerminalStreamSendInputMock).toHaveBeenCalledTimes(1);

        expect(resolveFirst).toBeDefined();
        resolveFirst?.();
        await first;
        await second;

        expect(machineTerminalStreamSendInputMock).toHaveBeenNthCalledWith(
            2,
            'machine-1',
            { terminalId: 'term-1', event: { t: 'text', text: 'it status' } },
            { serverId: undefined, timeoutMs: undefined },
        );
    });

    it('continues queued input sends after a transient send failure', async () => {
        let rejectFirst: ((error: Error) => void) | undefined;
        machineTerminalStreamSendInputMock
            .mockImplementationOnce(() => new Promise((_resolve, reject) => {
                rejectFirst = reject;
            }))
            .mockResolvedValueOnce({ ok: true });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');

        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });
        const first = carrier.sendInput('term-1', { t: 'text', text: 'git ' }).catch(() => undefined);
        await Promise.resolve();
        expect(machineTerminalStreamSendInputMock).toHaveBeenCalledTimes(1);

        const second = carrier.sendInput('term-1', { t: 'text', text: 'status' });
        await Promise.resolve();
        expect(machineTerminalStreamSendInputMock).toHaveBeenCalledTimes(1);

        expect(rejectFirst).toBeDefined();
        rejectFirst?.(new Error('transient'));
        await first;
        await second;

        expect(machineTerminalStreamSendInputMock).toHaveBeenNthCalledWith(
            2,
            'machine-1',
            { terminalId: 'term-1', event: { t: 'text', text: 'status' } },
            { serverId: undefined, timeoutMs: undefined },
        );
    });

    it('rejects non-fallback stream input failures instead of treating them as sent', async () => {
        machineTerminalStreamSendInputMock.mockResolvedValueOnce({
            ok: false,
            code: 'terminal_not_found',
            message: 'terminal_not_found',
        });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');

        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });

        await expect(carrier.sendInput('term-missing', { t: 'text', text: 'echo hidden\r' }))
            .rejects.toThrow('terminal_not_found');
    });

    it('prefers structured RPC input error codes over generic transport codes', async () => {
        const { readTerminalStreamInputErrorCode } = await import('./carrier');
        const error = Object.assign(new Error('terminal_not_found'), {
            code: 'ERR_SOCKET_CLOSED',
            rpcErrorCode: 'terminal_not_found',
        });

        expect(readTerminalStreamInputErrorCode(error)).toBe('terminal_not_found');
    });

});
