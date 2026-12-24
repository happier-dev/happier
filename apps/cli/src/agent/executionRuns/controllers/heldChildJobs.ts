import { mkdtemp, rmdir } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { logger } from '@/ui/logger';

export type HeldChildJobTerminal = Readonly<{
    id: string;
    status: 'succeeded' | 'failed' | 'cancelled';
    log: string;
}>;

export type ExecutionRunHeldChildJobs = ReturnType<typeof createExecutionRunHeldChildJobs>;

/** An occurrence-local endpoint for this OS user's managed children. Nothing is retained across host exit. */
export function createExecutionRunHeldChildJobs(occurrenceId: string) {
    const jobs = new Map<string, HeldChildJobTerminal | null | 'delivered'>();
    let changed = Promise.withResolvers<void>();
    let closed = false;
    let listener: Server | undefined;
    let environment: Promise<Readonly<Record<string, string>>> | undefined;

    function notify(): void {
        changed.resolve();
        changed = Promise.withResolvers<void>();
    }

    async function open(): Promise<Readonly<Record<string, string>>> {
        if (closed) return {};
        let directory: string;
        try {
            directory = await mkdtemp(join(tmpdir(), 'happier-run-'));
        } catch {
            logger.warnLocalFile('[Execution Run] Managed child job registration unavailable', { occurrenceId });
            return {};
        }
        const socket = join(directory, 'child.sock');
        const removeDirectory = () => rmdir(directory).catch(() => undefined);
        if (closed) {
            await removeDirectory();
            return {};
        }
        const server = createServer((request, response) => {
            const id = request.headers['x-happier-child-job-id'];
            if (closed || request.method !== 'POST' || typeof id !== 'string' || id.length === 0) {
                response.writeHead(closed ? 410 : 400).end();
                return;
            }
            if (request.url === '/register') {
                if (!jobs.has(id)) jobs.set(id, null);
                response.writeHead(204).end();
                return;
            }
            const status = request.headers['x-happier-child-job-status'];
            const log = request.headers['x-happier-child-job-log'];
            if (request.url !== '/terminal' || typeof log !== 'string' || !log
                || (status !== 'succeeded' && status !== 'failed' && status !== 'cancelled')) {
                response.writeHead(400).end();
                return;
            }
            if (jobs.get(id) === null) {
                jobs.set(id, { id, status, log });
                logger.infoFile('[Execution Run] Managed child job released', { occurrenceId, id, status });
                notify();
            }
            response.writeHead(204).end();
        });
        listener = server;
        server.once('close', () => {
            void removeDirectory();
        });
        try {
            await new Promise<void>((resolve, reject) => {
                server.once('error', reject);
                server.listen(socket, () => {
                    server.off('error', reject);
                    resolve();
                });
            });
        } catch {
            listener = undefined;
            await removeDirectory();
            logger.warnLocalFile('[Execution Run] Managed child job registration unavailable', { occurrenceId });
            return {};
        }
        if (closed) {
            server.close();
            return {};
        }
        server.unref();
        return { HAPPIER_RUN_CHILD_JOB_SOCKET: socket };
    }

    return {
        prepareEnvironment: () => (environment ??= open()),
        /** A job still works, or its end was not told to the Agent yet: the Run goes on with another turn. */
        hasUnfinished: () => [...jobs.values()].some(job => job !== 'delivered'),
        async nextTerminal(): Promise<HeldChildJobTerminal | null> {
            while (!closed) {
                let pending = false;
                for (const [id, terminal] of jobs) {
                    if (terminal === 'delivered') continue;
                    if (terminal === null) {
                        pending = true;
                        continue;
                    }
                    jobs.set(id, 'delivered');
                    return terminal;
                }
                if (!pending) return null;
                await changed.promise;
            }
            return null;
        },
        close(): void {
            if (closed) return;
            closed = true;
            jobs.clear();
            notify();
            if (listener?.listening) {
                listener.close();
            }
        },
    };
}
