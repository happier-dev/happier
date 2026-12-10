import { AsyncLocalStorage } from "node:async_hooks";
import { warn } from "@/utils/logging/log";

/**
 * In-process gate that lets a Postgres transaction retry run on its own.
 *
 * Every inTx attempt holds the gate in "shared" mode, so normal traffic runs concurrently as
 * before. When an attempt fails with a serialization conflict (P2034), its retry asks for the
 * gate in "exclusive" mode: it waits for in-flight attempts to finish, holds back new ones,
 * runs alone, then lets everyone through again. A transaction that runs alone cannot collide
 * with another transaction from this process, so a write that lost a conflict once succeeds on
 * the next attempt instead of losing again until its retries run out (which surfaced as HTTP
 * 500 on message send when many writers bumped the same Account.seq row).
 *
 * Waiting is capped: a waiter that is not let in within `maxWaitMs` proceeds without the gate,
 * so a stuck transaction can slow writes down but never stall them. A transaction with a request
 * deadline does not wait at all: it takes the gate if it is free and otherwise runs without it.
 */
export type TransactionGateMode = "shared" | "exclusive";

export type TransactionGateRelease = () => void;

type Waiter = {
    mode: TransactionGateMode;
    grant: () => void;
};

export class TransactionRetryGate {
    private sharedHolders = 0;
    private exclusiveHeld = false;
    private readonly waiters: Waiter[] = [];

    /** Number of attempts currently holding the gate (for tests and diagnostics). */
    get activeCount(): number {
        return this.sharedHolders + (this.exclusiveHeld ? 1 : 0);
    }

    get waitingCount(): number {
        return this.waiters.length;
    }

    acquire(mode: TransactionGateMode, maxWaitMs: number): Promise<TransactionGateRelease> {
        if (this.waiters.length === 0 && this.canGrant(mode)) {
            return Promise.resolve(this.grantNow(mode));
        }

        return new Promise<TransactionGateRelease>((resolve) => {
            let settled = false;
            const waiter: Waiter = {
                mode,
                grant: () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(this.grantNow(mode));
                },
            };
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                const index = this.waiters.indexOf(waiter);
                if (index >= 0) this.waiters.splice(index, 1);
                // Give up on the gate rather than stall the request; later waiters may now fit.
                this.drain();
                warn({ module: "db-tx" }, `Transaction retry gate wait exceeded ${maxWaitMs}ms (${mode}); running without the gate`);
                resolve(() => {});
            }, Math.max(0, maxWaitMs));
            timer.unref?.();
            this.waiters.push(waiter);
        });
    }

    /**
     * Takes the gate only if it can be granted right now, without joining the queue. Returns null
     * when another attempt holds or waits for it. Used by deadline-bound transactions, so another
     * writer's conflict retry never spends their request budget.
     */
    tryAcquire(mode: TransactionGateMode): TransactionGateRelease | null {
        if (this.waiters.length > 0 || !this.canGrant(mode)) return null;
        return this.grantNow(mode);
    }

    private canGrant(mode: TransactionGateMode): boolean {
        if (this.exclusiveHeld) return false;
        return mode === "shared" || this.sharedHolders === 0;
    }

    private grantNow(mode: TransactionGateMode): TransactionGateRelease {
        if (mode === "exclusive") {
            this.exclusiveHeld = true;
        } else {
            this.sharedHolders += 1;
        }
        let released = false;
        return () => {
            if (released) return;
            released = true;
            if (mode === "exclusive") {
                this.exclusiveHeld = false;
            } else {
                this.sharedHolders -= 1;
            }
            this.drain();
        };
    }

    private drain(): void {
        // FIFO: a queued exclusive waiter blocks shared waiters behind it, so retries are not starved.
        while (this.waiters.length > 0) {
            const head = this.waiters[0]!;
            if (!this.canGrant(head.mode)) return;
            this.waiters.shift();
            head.grant();
            if (head.mode === "exclusive") return;
        }
    }
}

/**
 * In-process write lanes: transactions that name the same lane run one after another.
 *
 * Every message write, pending-queue write and draft save of an account bumps the same
 * Account.seq row (markAccountChanged), and every message write of a session bumps Session.seq.
 * Run concurrently under Serializable isolation, those writers abort each other and retry. A
 * lane makes them wait their turn in arrival order instead, so a write from the user is never
 * rolled back because an agent of the same account wrote at the same moment, and conflicts no
 * longer push other accounts' transactions behind an exclusive retry of the gate above.
 *
 * Waiting uses the gate's cap: a waiter that is not let in within `maxWaitMs` proceeds without
 * the lane and falls back to conflict retries, so a stuck holder slows a lane but never stalls it.
 */
export class TransactionWriteLanes {
    private readonly lanes = new Map<string, Array<() => void>>();

    /** Number of lanes with a holder (for tests and diagnostics). */
    get activeLaneCount(): number {
        return this.lanes.size;
    }

    acquire(key: string, maxWaitMs: number): Promise<TransactionGateRelease> {
        const queue = this.lanes.get(key);
        if (!queue) {
            this.lanes.set(key, []);
            return Promise.resolve(this.releaseFor(key));
        }
        return new Promise<TransactionGateRelease>((resolve) => {
            let settled = false;
            const grant = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(this.releaseFor(key));
            };
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                const index = queue.indexOf(grant);
                if (index >= 0) queue.splice(index, 1);
                warn({ module: "db-tx" }, `Transaction write lane wait exceeded ${maxWaitMs}ms; running outside the lane`);
                resolve(() => {});
            }, Math.max(0, maxWaitMs));
            timer.unref?.();
            queue.push(grant);
        });
    }

    /** Takes the lane only when nobody holds it right now; returns null instead of waiting. */
    tryAcquire(key: string): TransactionGateRelease | null {
        if (this.lanes.has(key)) return null;
        this.lanes.set(key, []);
        return this.releaseFor(key);
    }

    private releaseFor(key: string): TransactionGateRelease {
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const queue = this.lanes.get(key);
            const next = queue?.shift();
            if (next) {
                next();
            } else {
                this.lanes.delete(key);
            }
        };
    }
}

/** Lane shared by the transactions that bump one account's Account.seq on the hot write paths. */
export function accountWriteLaneKey(accountId: string): string {
    return `account:${accountId}`;
}

/** One inTx attempt on Postgres while the retry gate is enabled. */
export type TransactionAttempt = Readonly<{
    /** Accounts whose Account row this attempt bumped (markAccountChanged). */
    accounts: Set<string>;
    /** A deadline-bound attempt never waits and is never rolled back for a claim. */
    deadlineBound: boolean;
}>;

export class AccountRowClaimedError extends Error {
    constructor(readonly accountId: string) {
        super(`Account ${accountId} is claimed by a conflict retry; rolling back to retry after it`);
        this.name = "AccountRowClaimedError";
    }
}

/**
 * Keeps a conflict retry alone on the Account rows it needs.
 *
 * The gate holds back only attempts that wait on it: conflict retries and write-lane writers.
 * Any other first attempt runs without waiting, so it is not delayed by another account's retry.
 * Such an attempt may still bump the same Account row as a running retry and make it lose again.
 * A retry therefore claims the Account rows its failed attempt bumped and waits for the open
 * attempts that bumped them to end. While the claim stands, another attempt that bumps a claimed
 * row rolls back right there (before it writes the row) and retries after the claim ends.
 */
export class AccountRowClaims {
    private readonly writers = new Map<string, Set<TransactionAttempt>>();
    private readonly claims = new Map<string, TransactionAttempt>();
    private readonly drainWaiters = new Map<string, Array<() => void>>();

    /** Number of claimed Account rows (for tests and diagnostics). */
    get claimCount(): number {
        return this.claims.size;
    }

    /** Called before an attempt bumps an Account row. Throws when another retry claims the row. */
    noteWrite(attempt: TransactionAttempt, accountId: string): void {
        const claim = this.claims.get(accountId);
        if (claim && claim !== attempt && !attempt.deadlineBound) throw new AccountRowClaimedError(accountId);
        attempt.accounts.add(accountId);
        let writers = this.writers.get(accountId);
        if (!writers) {
            writers = new Set();
            this.writers.set(accountId, writers);
        }
        writers.add(attempt);
    }

    /**
     * Claims the rows for a retry and waits until no other open attempt has bumped them. Waiting
     * is capped like the gate: after `maxWaitMs` the retry runs anyway. Returns the release.
     */
    async claim(attempt: TransactionAttempt, accountIds: Iterable<string>, maxWaitMs: number): Promise<TransactionGateRelease> {
        const claimed = [...new Set(accountIds)].filter((accountId) => !this.claims.has(accountId));
        for (const accountId of claimed) this.claims.set(accountId, attempt);
        const release = () => {
            for (const accountId of claimed) {
                if (this.claims.get(accountId) === attempt) this.claims.delete(accountId);
            }
        };
        const deadline = Date.now() + Math.max(0, maxWaitMs);
        for (const accountId of claimed) {
            while ((this.writers.get(accountId)?.size ?? 0) > 0) {
                const remainingMs = deadline - Date.now();
                if (remainingMs <= 0 || !(await this.waitForDrain(accountId, remainingMs))) {
                    warn({ module: "db-tx" }, `Account row claim wait exceeded ${maxWaitMs}ms; running the retry anyway`);
                    return release;
                }
            }
        }
        return release;
    }

    /** Called when an attempt ends, committed or rolled back. */
    end(attempt: TransactionAttempt): void {
        for (const accountId of attempt.accounts) {
            const writers = this.writers.get(accountId);
            if (!writers) continue;
            writers.delete(attempt);
            if (writers.size > 0) continue;
            this.writers.delete(accountId);
            const waiters = this.drainWaiters.get(accountId) ?? [];
            this.drainWaiters.delete(accountId);
            for (const wake of waiters) wake();
        }
    }

    private waitForDrain(accountId: string, timeoutMs: number): Promise<boolean> {
        return new Promise((resolve) => {
            const waiters = this.drainWaiters.get(accountId) ?? [];
            this.drainWaiters.set(accountId, waiters);
            const wake = () => {
                clearTimeout(timer);
                resolve(true);
            };
            const timer = setTimeout(() => {
                const index = waiters.indexOf(wake);
                if (index >= 0) waiters.splice(index, 1);
                resolve(false);
            }, timeoutMs);
            timer.unref?.();
            waiters.push(wake);
        });
    }
}

const currentAttempt = new AsyncLocalStorage<TransactionAttempt>();

/**
 * True while running inside a transaction callback that holds the gate. A nested inTx must not
 * wait on the gate there: an exclusive retry would wait for the outer attempt, which in turn
 * waits for the nested one.
 */
export function isInsideGatedTransaction(): boolean {
    return currentAttempt.getStore() !== undefined;
}

export function runInsideGatedTransaction<T>(attempt: TransactionAttempt, fn: () => Promise<T>): Promise<T> {
    return currentAttempt.run(attempt, fn);
}

export const transactionRetryGate = new TransactionRetryGate();
export const transactionWriteLanes = new TransactionWriteLanes();
export const accountRowClaims = new AccountRowClaims();

/** markAccountChanged calls this before it bumps Account.seq; a no-op outside a gated inTx. */
export function noteAccountRowWrite(accountId: string): void {
    const attempt = currentAttempt.getStore();
    if (attempt) accountRowClaims.noteWrite(attempt, accountId);
}
