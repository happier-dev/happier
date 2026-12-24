import { once } from 'node:events';
import { createServer, connect, type AddressInfo, type Socket } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import type { DatabaseOperationInputV1 } from '@happier-dev/plugin-sdk/database';
import { openPostgresqlConnection } from './postgresql.js';

type Loss = '57P01' | '57P01, socket closed later' | 'EPIPE' | 'ECONNRESET';
const closers: Array<() => void> = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const message = (type: string, body: Buffer = Buffer.alloc(0)) => {
    const length = Buffer.alloc(4);
    length.writeInt32BE(body.length + 4);
    return Buffer.concat([Buffer.from(type), length, body]);
};
const terminated = message('E', Buffer.from('SFATAL\0VFATAL\0C57P01\0Mterminating connection due to administrator command\0\0'));

/** The real driver over a real socket; only the PostgreSQL server is a small one that ends the connection at one statement. */
async function openLosingConnection(lossAt: string, loss: Loss | 'never answers', borrowed?: () => Promise<{ stream: Socket; close: () => Promise<void> }>) {
    const seen: string[] = [];
    let clientSocket!: Socket;
    let reached!: () => void;
    const atStatement = new Promise<void>(resolve => { reached = resolve; });
    const server = createServer(socket => {
        socket.on('error', () => {});
        let pending = Buffer.alloc(0);
        let started = false;
        let sql = '';
        let lost = false;
        socket.on('data', chunk => {
            pending = Buffer.concat([pending, chunk]);
            for (;;) {
                const header = started ? 1 : 0;
                if (pending.length < header + 4) return;
                const size = header + pending.readInt32BE(header);
                if (pending.length < size) return;
                const type = started ? String.fromCharCode(pending[0]!) : 'startup';
                const body = pending.subarray(header + 4, size);
                pending = pending.subarray(size);
                if (type === 'startup') {
                    started = true;
                    socket.write(Buffer.concat([message('R', Buffer.alloc(4)),
                        message('S', Buffer.from('standard_conforming_strings\0on\0')), message('Z', Buffer.from('I'))]));
                } else if (lost) {
                    // The backend already ended: it answers nothing more.
                    continue;
                } else if (type === 'P') {
                    sql = body.subarray(body.indexOf(0) + 1, body.indexOf(0, body.indexOf(0) + 1)).toString();
                    seen.push(sql);
                } else if (type === 'S') {
                    if (sql !== lossAt) {
                        socket.write(Buffer.concat([message('1'), message('2'), message('n'),
                            message('C', Buffer.from(`${sql.startsWith('UPDATE') ? 'UPDATE 1' : sql}\0`)), message('Z', Buffer.from('T'))]));
                        continue;
                    }
                    lost = true;
                    if (loss === 'never answers') { reached(); continue; }
                    if (loss === '57P01') socket.end(terminated);
                    else if (loss === '57P01, socket closed later') { socket.write(terminated); setTimeout(() => socket.end(), 50); }
                    else if (loss === 'ECONNRESET') socket.resetAndDestroy();
                    // The operating system reports a broken pipe on the client's own socket.
                    else clientSocket.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
                }
            }
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    closers.push(() => { clientSocket?.destroy(); server.close(); });
    const connection = await openPostgresqlConnection('postgresql://shop@database.invalid/shop', undefined, {
        openStream: async () => {
            if (clientSocket && borrowed) return borrowed();
            clientSocket = connect((server.address() as AddressInfo).port, '127.0.0.1');
            await once(clientSocket, 'connect');
            return { stream: clientSocket, close: async () => { clientSocket.destroy(); } };
        },
    });
    return { connection, seen, atStatement };
}

const update = "UPDATE orders SET status='shipped' WHERE id=1";
const input = { operation: 'statement.run', mode: 'write', statements: [{ sql: update, parameters: [] }] } as unknown as DatabaseOperationInputV1;
const losses: readonly Loss[] = ['57P01', '57P01, socket closed later', 'EPIPE', 'ECONNRESET'];

it.each(losses)('reports an unknown outcome when the connection is lost during COMMIT (%s)', async loss => {
    const { connection, seen } = await openLosingConnection('COMMIT', loss);
    // The server may have committed: this is never a refusal, whatever the error code looks like.
    expect(await connection.execute(input)).toMatchObject({ ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown' });
    expect(seen.slice(0, 3)).toEqual(['BEGIN', update, 'COMMIT']);
    await connection.close().catch(() => {});
});

it.each(losses)('names the lost connection, not a cancellation, when it is lost before COMMIT (%s)', async loss => {
    const { connection, seen } = await openLosingConnection(update, loss);
    // Nobody canceled: the failure names what the server or the socket said.
    const code = loss.startsWith('57P01') ? '57P01' : loss;
    expect(await connection.execute(input)).toMatchObject({ ok: false, status: 'failed',
        code: loss.startsWith('57P01') ? 'database_engine_error' : 'database_transport_error',
        cause: { code, source: loss.startsWith('57P01') ? 'engine' : 'transport' } });
    expect(seen).not.toContain('COMMIT');
    await connection.close().catch(() => {});
});

const cancelStream = async () => { throw Object.assign(new Error('The tunnel closed'), { code: 'ECONNREFUSED' }); };

it('says a stopped statement may still run when the stop could not be sent, and never a success', async () => {
    const { connection, atStatement } = await openLosingConnection(update, 'never answers', cancelStream);
    const stop = new AbortController();
    const result = connection.execute(input, stop.signal);
    await atStatement;
    stop.abort();
    expect(await result).toMatchObject({ ok: false, status: 'failed', code: 'database_transport_error',
        cause: { code: 'ECONNREFUSED', hint: 'PostgreSQL did not confirm the statement stopped. It may still be running.' } });
    await connection.close().catch(() => {});
});

it('keeps the unknown outcome of a COMMIT when the stop could not be sent', async () => {
    const { connection, atStatement } = await openLosingConnection('COMMIT', 'never answers', cancelStream);
    const stop = new AbortController();
    const result = connection.execute(input, stop.signal);
    await atStatement;
    stop.abort();
    expect(await result).toMatchObject({ ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown' });
    await connection.close().catch(() => {});
});
