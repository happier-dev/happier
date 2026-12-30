import { describe, expect, it, vi } from 'vitest';
import type { CapturedDatabaseFindingV1, OpenServiceDatabaseFindingPublication } from '@happier-dev/database-protocol';

import { getDaemonServiceDatabaseFindingPublisher, installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';

import { bindServiceDatabaseFindingPublication } from './requesterMachineServicePublication';

type Transport = Parameters<typeof bindServiceDatabaseFindingPublication>[0];
const request = { kind: 'open', authorizationToken: 'signed-start', requestId: 'start-1' } as OpenServiceDatabaseFindingPublication;
const finding = { observation: { evidenceIdentity: 'finding-1' } } as CapturedDatabaseFindingV1;

function socketBoundary() {
    const service = new AbortController();
    const connections = new Set<() => void>();
    const disconnections = new Set<() => void>();
    let connected = true;
    const send = vi.fn<Transport['send']>(async command =>
        command.kind === 'open' ? { kind: 'opened', id: 'report-1' } : { kind: 'reported' });
    const transport: Transport = {
        request, send, serviceSignal: service.signal, isConnected: () => connected,
        subscribe(connect, disconnect) {
            connections.add(connect);
            disconnections.add(disconnect);
            return () => { connections.delete(connect); disconnections.delete(disconnect); };
        },
    };
    return {
        service, send, transport,
        disconnect() { connected = false; for (const listener of disconnections) listener(); },
        connect() { connected = true; for (const listener of connections) listener(); },
    };
}

describe('borrowed Service finding publication', () => {
    it('opens the Service report on the current Machine socket using the checkout’s authenticated Home identity', async () => {
        const socket = socketBoundary();
        const homeId = 'home-identity';
        const binding = {
            serverId: 'local-profile',
            resolveServiceFindingHomeIdentity: () => homeId,
            transport: async () => { throw new Error('ordinary admission is not this report'); },
            openServiceDatabaseFinding: (start: typeof request, signal: AbortSignal) =>
                bindServiceDatabaseFindingPublication({ ...socket.transport, request: start, serviceSignal: signal }),
        };
        const release = installDaemonMachineAdmissionTransport(binding);
        try {
            expect(getDaemonServiceDatabaseFindingPublisher('another-home')).toBeUndefined();
            const open = getDaemonServiceDatabaseFindingPublisher(homeId);
            const report = await open?.(request, socket.service.signal);
            expect(await report?.(finding)).toEqual({ kind: 'reported' });
        } finally {
            socket.service.abort();
            release();
        }
    });
    it('reopens with the same Start proof after a lost acknowledgment and a new connection', async () => {
        const socket = socketBoundary();
        const report = await bindServiceDatabaseFindingPublication(socket.transport);
        expect(report).toBeDefined();
        await expect(report!(finding)).resolves.toEqual({ kind: 'reported' });
        socket.send.mockResolvedValueOnce(undefined);
        await expect(report!(finding)).resolves.toEqual({ kind: 'rejected' });
        socket.disconnect();
        await expect(report!(finding)).resolves.toEqual({ kind: 'rejected' });
        socket.send.mockResolvedValueOnce({ kind: 'opened', id: 'new-home-report' });
        socket.connect();
        await Promise.resolve();
        await expect(report!(finding)).resolves.toEqual({ kind: 'reported' });
        expect(socket.send.mock.calls.at(-2)).toEqual([request]);
        expect(socket.send.mock.calls.at(-1)).toEqual([{ kind: 'report', id: 'new-home-report', finding }]);
    });

    it('retains the proof when the first open gets no acknowledgment', async () => {
        const socket = socketBoundary();
        socket.send.mockResolvedValueOnce(undefined);
        const report = await bindServiceDatabaseFindingPublication(socket.transport);
        const initial = await report?.(finding);
        expect(initial).toEqual({ kind: 'rejected' });
        socket.disconnect();
        socket.connect();
        await Promise.resolve();
        await expect(report!(finding)).resolves.toEqual({ kind: 'reported' });
        expect(socket.send.mock.calls.filter(([command]) => command.kind === 'open')).toEqual([[request], [request]]);
    });

    it.each(['stop', 'exit', 'refused open', 'closed report'] as const)('drops the proof on %s', async reason => {
        const socket = socketBoundary();
        const report = await bindServiceDatabaseFindingPublication(socket.transport);
        expect(report).toBeDefined();
        if (reason === 'stop') socket.service.abort();
        else if (reason === 'exit') {
            socket.disconnect();
            socket.service.abort();
        } else if (reason === 'refused open') {
            socket.disconnect();
            socket.send.mockResolvedValueOnce({ kind: 'rejected' });
            socket.connect();
            await Promise.resolve();
        } else {
            socket.send.mockResolvedValueOnce({ kind: 'closed' });
            await expect(report!(finding)).resolves.toEqual({ kind: 'closed' });
        }
        expect(report?.signal.aborted).toBe(true);
        const calls = socket.send.mock.calls.length;
        socket.disconnect();
        socket.connect();
        await expect(report!(finding)).resolves.toEqual({ kind: 'closed' });
        expect(socket.send).toHaveBeenCalledTimes(calls);
    });
});
