import { log } from "../logging/log";

const shutdownHandlers = new Map<string, Array<() => Promise<void>>>();
const shutdownController = new AbortController();
let shutdownPromise: Promise<void> | null = null;
const DEFAULT_SHUTDOWN_DEADLINE_MS = 5_000;

export const shutdownSignal: AbortSignal = shutdownController.signal;

export function onShutdown(name: string, callback: () => Promise<void>): () => void {
    if (shutdownSignal.aborted) {
        // If already shutting down, execute immediately
        callback();
        return () => {};
    }
    
    if (!shutdownHandlers.has(name)) {
        shutdownHandlers.set(name, []);
    }
    const handlers = shutdownHandlers.get(name)!;
    handlers.push(callback);
    
    // Return unsubscribe function
    return () => {
        const index = handlers.indexOf(callback);
        if (index !== -1) {
            handlers.splice(index, 1);
            if (handlers.length === 0) {
                shutdownHandlers.delete(name);
            }
        }
    };
}

export function isShutdown() {
    return shutdownSignal.aborted;
}

function resolveShutdownDeadlineMs(env: NodeJS.ProcessEnv = process.env): number {
    const raw = String(env.HAPPIER_SERVER_SHUTDOWN_DEADLINE_MS ?? "").trim();
    if (!raw) return DEFAULT_SHUTDOWN_DEADLINE_MS;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SHUTDOWN_DEADLINE_MS;
}

function shutdownBucketPriority(name: string): number {
    // Iroh Home ingress stops before Socket.IO/HTTP teardown so no new Iroh
    // connection is accepted while the API listeners close.
    if (name === "iroh") return 5;
    if (name === "api:http") return 20;
    // In-flight HTTP requests can still commit work until the listener closes.
    if (name === "split-role-wakes") return 25;
    if (name === "api") return 30;
    if (name === "db") return 90;
    return 50;
}

async function runShutdownHandlers(trigger: string): Promise<void> {
    if (shutdownSignal.aborted && shutdownPromise) {
        return await shutdownPromise;
    }
    if (shutdownPromise) {
        return await shutdownPromise;
    }

    shutdownPromise = (async () => {
        if (!shutdownSignal.aborted) {
            log(`Shutdown initiated: ${trigger}`);
            shutdownController.abort();
        }

        // Copy handlers to avoid race conditions
        const handlersSnapshot = new Map<string, Array<() => Promise<void>>>();
        for (const [name, handlers] of shutdownHandlers) {
            handlersSnapshot.set(name, [...handlers]);
        }

        // Execute shutdown handlers in phases:
        // 1) keepAlive:* handlers (wait for in-flight ops to complete)
        // 2) everything else (tear down dependencies like DB, sockets, etc.)
        //
        // Running these concurrently can disconnect shared resources while keepAlive tasks are mid-flight.
        const keepAliveHandlers: Array<{ name: string; handlers: Array<() => Promise<void>> }> = [];
        const otherHandlers: Array<{ name: string; handlers: Array<() => Promise<void>> }> = [];
        for (const [name, handlers] of handlersSnapshot) {
            const bucket = name.startsWith("keepAlive:") ? keepAliveHandlers : otherHandlers;
            bucket.push({ name, handlers });
        }

        const runBuckets = async (phase: Array<{ name: string; handlers: Array<() => Promise<void>> }>) => {
            const orderedPhase = [...phase].sort((a, b) => {
                const priorityDelta = shutdownBucketPriority(a.name) - shutdownBucketPriority(b.name);
                return priorityDelta || a.name.localeCompare(b.name);
            });
            for (const { name, handlers } of orderedPhase) {
                log(`Starting ${handlers.length} shutdown handlers for: ${name}`);
                const bucketHandlers = handlers.map((handler, index) =>
                    handler().then(
                        () => {},
                        (error) => log(`Error in shutdown handler ${name}[${index}]:`, error),
                    ),
                );
                if (bucketHandlers.length > 0) {
                    log(`Waiting for ${bucketHandlers.length} shutdown handlers to complete...`);
                    await Promise.all(bucketHandlers);
                }
            }
        };

        const totalHandlers = Array.from(handlersSnapshot.values()).reduce((acc, h) => acc + h.length, 0);
        if (totalHandlers > 0) {
            const startTime = Date.now();
            await runBuckets(keepAliveHandlers);
            await runBuckets(otherHandlers);
            const duration = Date.now() - startTime;
            log(`All ${totalHandlers} shutdown handlers completed in ${duration}ms`);
        }
    })();

    const deadlineMs = resolveShutdownDeadlineMs();
    const deadlineTimer = setTimeout(() => {
        log(
            { module: "shutdown", level: "error", deadlineMs, trigger },
            "Shutdown deadline exceeded; forcing process exit",
        );
        // A fatal error has recorded its status; only an ordinary shutdown ends with 0.
        process.exit(process.exitCode ?? 0);
    }, deadlineMs);
    deadlineTimer.unref?.();

    shutdownPromise = shutdownPromise.finally(() => {
        clearTimeout(deadlineTimer);
    });

    return await shutdownPromise;
}

export async function initiateShutdown(trigger: string): Promise<void> {
    return await runShutdownHandlers(trigger);
}

export async function awaitShutdown() {
    await new Promise<void>((resolve) => {
        if (shutdownSignal.aborted) {
            resolve();
            return;
        }

        let resolved = false;
        const finish = () => {
            if (resolved) return;
            resolved = true;
            cleanup();
            resolve();
        };

        const onAbort = () => {
            finish();
        };
        const onSigint = () => {
            log('Received SIGINT signal. Exiting...');
            finish();
        };
        const onSigterm = () => {
            log('Received SIGTERM signal. Exiting...');
            finish();
        };
        const cleanup = () => {
            shutdownSignal.removeEventListener('abort', onAbort);
            process.removeListener('SIGINT', onSigint);
            process.removeListener('SIGTERM', onSigterm);
        };

        shutdownSignal.addEventListener('abort', onAbort, { once: true });
        process.on('SIGINT', onSigint);
        process.on('SIGTERM', onSigterm);
    });
    await runShutdownHandlers("awaitShutdown");
}

export async function keepAlive<T>(name: string, callback: () => Promise<T>): Promise<T> {
    let completed = false;
    let result: T;
    let error: any;
    
    const promise = new Promise<void>((resolve) => {
        const unsubscribe = onShutdown(`keepAlive:${name}`, async () => {
            if (!completed) {
                log(`Waiting for keepAlive operation to complete: ${name}`);
                await promise;
            }
        });
        
        // Run the callback
        callback().then(
            (res) => {
                result = res;
                completed = true;
                unsubscribe();
                resolve();
            },
            (err) => {
                error = err;
                completed = true;
                unsubscribe();
                resolve();
            }
        );
    });
    
    // Wait for completion
    await promise;
    
    if (error) {
        throw error;
    }
    
    return result!;
}
