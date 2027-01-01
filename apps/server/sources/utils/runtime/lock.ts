export class LockAdmissionDeadlineExceededError extends Error {
    constructor() {
        super("Lock admission deadline expired before the operation could start");
        this.name = "LockAdmissionDeadlineExceededError";
    }
}

export function isLockAdmissionDeadlineExceededError(
    error: unknown,
): error is LockAdmissionDeadlineExceededError {
    return error instanceof LockAdmissionDeadlineExceededError;
}

type LockWaiter = Readonly<{
    resolve: () => void;
    reject: (error: unknown) => void;
    timeout: ReturnType<typeof setTimeout> | null;
    deadlineAtMs: number | undefined;
}>;

export class AsyncLock {
    private permits: number;
    private promiseResolverQueue: (LockWaiter | undefined)[] = [];
    private queueHead = 0;

    constructor(private readonly capacity: number = 1) {
        if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error("Lock capacity must be a positive integer");
        this.permits = capacity;
    }

    get waitingCount(): number {
        let waiting = 0;
        for (let index = this.queueHead; index < this.promiseResolverQueue.length; index += 1) {
            if (this.promiseResolverQueue[index] !== undefined) waiting += 1;
        }
        return waiting;
    }

    inLock<T>(
        func: () => Promise<T> | T,
        options?: Readonly<{ deadlineAtMs?: number }>,
    ): Promise<T> {
        const deadlineAtMs = options?.deadlineAtMs;
        if (deadlineAtMs !== undefined && deadlineAtMs <= Date.now()) {
            return Promise.reject(new LockAdmissionDeadlineExceededError());
        }
        if (this.permits > 0) {
            this.permits -= 1;
            let result: Promise<T> | T;
            try {
                result = func();
            } catch (error) {
                this.unlock();
                return Promise.reject(error);
            }
            if (
                result !== null
                && (typeof result === "object" || typeof result === "function")
                && typeof (result as PromiseLike<T>).then === "function"
            ) {
                return this.awaitHeld(result as PromiseLike<T>);
            }
            this.unlock();
            return Promise.resolve(result);
        }
        return this.inLockContended(func, deadlineAtMs);
    }

    private async awaitHeld<T>(promise: PromiseLike<T>): Promise<T> {
        try {
            return await promise;
        } finally {
            this.unlock();
        }
    }

    private async inLockContended<T>(
        func: () => Promise<T> | T,
        deadlineAtMs: number | undefined,
    ): Promise<T> {
        await this.waitForPermit(deadlineAtMs);
        try {
            return await func();
        } finally {
            this.unlock();
        }
    }

    private waitForPermit(deadlineAtMs: number | undefined): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            let waiter: LockWaiter;
            const timeout = deadlineAtMs === undefined
                ? null
                : setTimeout(() => {
                    const index = this.promiseResolverQueue.indexOf(waiter, this.queueHead);
                    if (index < 0) return;
                    this.promiseResolverQueue[index] = undefined;
                    reject(new LockAdmissionDeadlineExceededError());
                }, Math.max(0, deadlineAtMs - Date.now()));
            waiter = { resolve, reject, timeout, deadlineAtMs };
            this.promiseResolverQueue.push(waiter);
        });
    }

    private unlock() {
        const nextPermits = this.permits + 1;
        if (nextPermits > this.capacity) {
            throw new Error('Lock released without an acquired permit.');
        }
        this.permits = nextPermits;
        const queue = this.promiseResolverQueue;
        if (this.queueHead >= queue.length) return;
        while (this.queueHead < queue.length) {
            const nextWaiter = queue[this.queueHead];
            queue[this.queueHead] = undefined;
            this.queueHead += 1;
            if (nextWaiter !== undefined) {
                if (nextWaiter.timeout !== null) clearTimeout(nextWaiter.timeout);
                if (nextWaiter.deadlineAtMs !== undefined && nextWaiter.deadlineAtMs <= Date.now()) {
                    nextWaiter.reject(new LockAdmissionDeadlineExceededError());
                    continue;
                }
                this.permits -= 1;
                nextWaiter.resolve();
                break;
            }
        }
        // Keep the queue and cursor paired while the scan skips expired slots.
        if (this.queueHead >= queue.length) {
            queue.length = 0;
            this.queueHead = 0;
        } else if (this.queueHead > 64 && this.queueHead * 2 >= queue.length) {
            this.promiseResolverQueue = queue.slice(this.queueHead);
            this.queueHead = 0;
        }
    }
}
