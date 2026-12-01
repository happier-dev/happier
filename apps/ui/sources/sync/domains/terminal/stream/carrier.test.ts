import { beforeEach, describe, expect, it, vi } from 'vitest';

const machineTerminalStreamReadBytesMock = vi.hoisted(() => vi.fn());
const machineTerminalStreamAcknowledgeMock = vi.hoisted(() => vi.fn());
const machineTerminalStreamSendInputMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops/machineTerminal', () => ({
    machineTerminalStreamAcknowledge: machineTerminalStreamAcknowledgeMock,
    machineTerminalStreamReadBytes: machineTerminalStreamReadBytesMock,
    machineTerminalStreamSendInput: machineTerminalStreamSendInputMock,
}));

describe('machine RPC terminal stream carrier', () => {
    beforeEach(() => {
        machineTerminalStreamReadBytesMock.mockReset();
        machineTerminalStreamAcknowledgeMock.mockReset();
        machineTerminalStreamSendInputMock.mockReset();
    });

    it('uses the byte-stream RPC for byte-offset reads', async () => {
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

    it('retries once without controlCursor and retains strict predecessor-daemon request mode', async () => {
        machineTerminalStreamReadBytesMock.mockImplementation(async (
            _machineId: string,
            request: Readonly<{ terminalId: string; byteOffset: number; controlCursor?: number }>,
        ) => {
            if (request.controlCursor !== undefined) {
                return {
                    ok: false,
                    code: 'terminal_invalid_request',
                    message: 'terminal_invalid_request',
                };
            }
            return {
                ok: true,
                terminalId: request.terminalId,
                frames: [],
                nextByteOffset: request.byteOffset,
                availableByteOffset: request.byteOffset,
                droppedBeforeByteOffset: request.byteOffset,
                done: false,
            };
        });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');
        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });
        const read = (byteOffset: number) => carrier.read({
            terminalId: 'term-1',
            cursor: { mode: 'byte-offset' as const, value: byteOffset },
            maxBytes: 64,
            maxFrames: 4,
        });

        await expect(read(0)).resolves.toEqual(expect.objectContaining({
            ok: true,
            mode: 'byte-offset',
            nextCursor: 0,
        }));
        await expect(read(8)).resolves.toEqual(expect.objectContaining({
            ok: true,
            mode: 'byte-offset',
            nextCursor: 8,
        }));

        expect(machineTerminalStreamReadBytesMock).toHaveBeenCalledTimes(4);
        expect(machineTerminalStreamReadBytesMock.mock.calls[0]?.[1]).toHaveProperty('holdForOutput', true);
        expect(machineTerminalStreamReadBytesMock.mock.calls[1]?.[1]).not.toHaveProperty('holdForOutput');
        expect(machineTerminalStreamReadBytesMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
            terminalId: 'term-1',
            controlCursor: 0,
        }));
        expect(machineTerminalStreamReadBytesMock.mock.calls[1]?.[1]).toHaveProperty('controlCursor', 0);
        expect(machineTerminalStreamReadBytesMock.mock.calls[2]?.[1]).not.toHaveProperty('controlCursor');
        expect(machineTerminalStreamReadBytesMock.mock.calls[3]?.[1]).not.toHaveProperty('controlCursor');
    });

    it('routes acknowledgements and input events through TERM-2 stream RPC', async () => {
        machineTerminalStreamAcknowledgeMock.mockResolvedValueOnce({ ok: true });
        machineTerminalStreamSendInputMock.mockResolvedValueOnce({ ok: true });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');

        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1', timeoutMs: 2000 });
        await carrier.acknowledge({
            terminalId: 'term-1',
            rendererId: 'renderer-a',
            surfaceEpoch: 2,
            ackedByteOffset: 24,
            creditBytes: 1024,
        });
        await carrier.sendInput('term-1', { t: 'paste', text: 'hello', bracketed: true });

        expect(machineTerminalStreamAcknowledgeMock).toHaveBeenCalledWith(
            'machine-1',
            {
                terminalId: 'term-1',
                rendererId: 'renderer-a',
                surfaceEpoch: 2,
                ackedByteOffset: 24,
                creditBytes: 1024,
            },
            { serverId: undefined, timeoutMs: 2000 },
        );
        expect(machineTerminalStreamSendInputMock).toHaveBeenCalledWith(
            'machine-1',
            { terminalId: 'term-1', event: { t: 'paste', text: 'hello', bracketed: true } },
            { serverId: undefined, timeoutMs: 2000 },
        );
    });

    it('classifies a structured terminal_not_found ACK response for obsolete-delivery suppression', async () => {
        machineTerminalStreamAcknowledgeMock.mockResolvedValue({
            ok: false,
            code: 'terminal_not_found',
            message: 'terminal_not_found',
        });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');
        const { createTerminalRendererAckDelivery } = await import('./ackDelivery');
        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });
        const onDiagnostic = vi.fn();
        const delivery = createTerminalRendererAckDelivery({
            send: carrier.acknowledge,
            onDiagnostic,
        });

        delivery.enqueue({
            terminalId: 'term-missing',
            rendererId: 'renderer-a',
            surfaceEpoch: 2,
            ackedByteOffset: 24,
            creditBytes: 1024,
        });

        await vi.waitFor(() => {
            expect(onDiagnostic).toHaveBeenCalledWith({
                kind: 'delivery-suppressed',
                errorCode: 'terminal_not_found',
            });
        });
        delivery.enqueue({
            terminalId: 'term-missing',
            rendererId: 'renderer-a',
            surfaceEpoch: 2,
            ackedByteOffset: 48,
            creditBytes: 1024,
        });
        await Promise.resolve();

        expect(machineTerminalStreamAcknowledgeMock).toHaveBeenCalledTimes(1);
        delivery.dispose();
    });

    it('classifies a structured transient ACK response for bounded delivery retry', async () => {
        vi.useFakeTimers();
        machineTerminalStreamAcknowledgeMock
            .mockResolvedValueOnce({
                ok: false,
                code: 'terminal_ack_temporarily_unavailable',
                message: 'retry later',
            })
            .mockResolvedValueOnce({ ok: true });
        const { createMachineRpcTerminalStreamCarrier } = await import('./carrier');
        const { createTerminalRendererAckDelivery } = await import('./ackDelivery');
        const carrier = createMachineRpcTerminalStreamCarrier({ machineId: 'machine-1' });
        const onDiagnostic = vi.fn();
        const delivery = createTerminalRendererAckDelivery({
            send: carrier.acknowledge,
            onDiagnostic,
        });

        try {
            delivery.enqueue({
                terminalId: 'term-1',
                rendererId: 'renderer-a',
                surfaceEpoch: 2,
                ackedByteOffset: 24,
                creditBytes: 1024,
            });
            await vi.advanceTimersByTimeAsync(0);

            expect(onDiagnostic).toHaveBeenCalledWith({
                kind: 'retry-scheduled',
                errorCode: 'terminal_ack_temporarily_unavailable',
                retryAttempt: 1,
            });
            expect(machineTerminalStreamAcknowledgeMock).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(250);

            expect(machineTerminalStreamAcknowledgeMock).toHaveBeenCalledTimes(2);
            expect(onDiagnostic).not.toHaveBeenCalledWith(expect.objectContaining({
                kind: 'delivery-abandoned',
            }));
        } finally {
            delivery.dispose();
            vi.useRealTimers();
        }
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
