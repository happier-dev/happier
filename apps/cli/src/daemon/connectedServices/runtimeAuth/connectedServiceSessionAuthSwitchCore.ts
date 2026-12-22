import { AsyncLocalStorage } from 'node:async_hooks';

export type ConnectedServiceSessionAuthSwitchReason =
  | 'automatic_runtime_failure'
  | 'manual'
  | 'pre_turn_group_policy';

type LockTail = Promise<void>;
type ActiveSessionLockOwner = Readonly<{
  registry: ConnectedServiceSessionAuthSwitchLockRegistry;
  sessionId: string;
  ownerId: symbol;
}>;

/** A held session lock that its waiting owner lets credential distribution use in the meantime. */
type SessionLockLoan = {
  borrowerTail: LockTail;
  readonly borrowerIds: Set<symbol>;
};

const activeSessionLockOwners = new AsyncLocalStorage<ReadonlyArray<ActiveSessionLockOwner>>();

export class ConnectedServiceSessionAuthSwitchLockRegistry {
  private readonly tailsBySessionId = new Map<string, LockTail>();
  private readonly activeOwnerIdsBySessionId = new Map<string, Set<symbol>>();
  private readonly loansBySessionId = new Map<string, SessionLockLoan>();
  private readonly loanListenersBySessionId = new Map<string, Set<() => void>>();

  async runExclusive<T>(
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.hasActiveOwner(sessionId)) {
      return await operation();
    }

    const previous = this.tailsBySessionId.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextTail = previous.then(() => current, () => current);
    this.tailsBySessionId.set(sessionId, nextTail);

    await previous.catch(() => {});
    try {
      return await this.runAsOwner(sessionId, Symbol('connected-service-session-auth-switch-lock-owner'), operation);
    } finally {
      release();
      if (this.tailsBySessionId.get(sessionId) === nextTail) {
        this.tailsBySessionId.delete(sessionId);
      }
    }
  }

  /**
   * Runs under the session lock like `runExclusive`, but also accepts the lock on loan from an owner
   * that is waiting in `runWhileLending`. Borrowers of one loan run one after another.
   */
  async runExclusiveOrBorrowed<T>(
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    while (true) {
      const loan = this.loansBySessionId.get(sessionId);
      if (loan) {
        return this.isBorrower(loan) ? await operation() : await this.runAsBorrower(sessionId, loan, operation);
      }
      const tail = this.tailsBySessionId.get(sessionId);
      if (!tail || this.hasActiveOwner(sessionId)) return await this.runExclusive(sessionId, operation);
      await this.waitForReleaseOrLoan(sessionId, tail);
    }
  }

  /**
   * Lends the caller's session lock while `operation` waits for work that may itself need the lock.
   * The caller continues only after every borrower has finished.
   */
  async runWhileLending<T>(
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!this.hasActiveOwner(sessionId) || this.loansBySessionId.has(sessionId)) return await operation();
    const loan: SessionLockLoan = { borrowerTail: Promise.resolve(), borrowerIds: new Set() };
    this.loansBySessionId.set(sessionId, loan);
    this.notifyLoanListeners(sessionId);
    try {
      return await operation();
    } finally {
      if (this.loansBySessionId.get(sessionId) === loan) this.loansBySessionId.delete(sessionId);
      await loan.borrowerTail;
    }
  }

  clearSession(sessionId: string): void {
    this.tailsBySessionId.delete(sessionId);
    this.activeOwnerIdsBySessionId.delete(sessionId);
    this.loansBySessionId.delete(sessionId);
    this.notifyLoanListeners(sessionId);
  }

  private async runAsBorrower<T>(
    sessionId: string,
    loan: SessionLockLoan,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = loan.borrowerTail;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    loan.borrowerTail = previous.then(() => current);
    await previous;
    const borrowerId = Symbol('connected-service-session-auth-switch-lock-borrower');
    loan.borrowerIds.add(borrowerId);
    try {
      return await this.runAsOwner(sessionId, borrowerId, operation);
    } finally {
      loan.borrowerIds.delete(borrowerId);
      release();
    }
  }

  private async runAsOwner<T>(
    sessionId: string,
    ownerId: symbol,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.addActiveOwner(sessionId, ownerId);
    try {
      const parentOwners = activeSessionLockOwners.getStore() ?? [];
      return await activeSessionLockOwners.run([
        ...parentOwners,
        { registry: this, sessionId, ownerId },
      ], operation);
    } finally {
      this.removeActiveOwner(sessionId, ownerId);
    }
  }

  private isBorrower(loan: SessionLockLoan): boolean {
    return activeSessionLockOwners.getStore()?.some((owner) => loan.borrowerIds.has(owner.ownerId)) ?? false;
  }

  private async waitForReleaseOrLoan(sessionId: string, tail: LockTail): Promise<void> {
    const listeners = this.loanListenersBySessionId.get(sessionId) ?? new Set<() => void>();
    this.loanListenersBySessionId.set(sessionId, listeners);
    let listener!: () => void;
    const lent = new Promise<void>((resolve) => {
      listener = resolve;
    });
    listeners.add(listener);
    try {
      await Promise.race([tail, lent]);
    } finally {
      listeners.delete(listener);
      if (listeners.size === 0 && this.loanListenersBySessionId.get(sessionId) === listeners) {
        this.loanListenersBySessionId.delete(sessionId);
      }
    }
  }

  private notifyLoanListeners(sessionId: string): void {
    for (const listener of this.loanListenersBySessionId.get(sessionId) ?? []) listener();
  }

  private hasActiveOwner(sessionId: string): boolean {
    const owners = activeSessionLockOwners.getStore();
    if (!owners) return false;
    const activeOwnerIds = this.activeOwnerIdsBySessionId.get(sessionId);
    if (!activeOwnerIds) return false;
    return owners.some((owner) => (
      owner.registry === this
      && owner.sessionId === sessionId
      && activeOwnerIds.has(owner.ownerId)
    ));
  }

  private addActiveOwner(sessionId: string, ownerId: symbol): void {
    const existing = this.activeOwnerIdsBySessionId.get(sessionId);
    if (existing) {
      existing.add(ownerId);
      return;
    }
    this.activeOwnerIdsBySessionId.set(sessionId, new Set([ownerId]));
  }

  private removeActiveOwner(sessionId: string, ownerId: symbol): void {
    const existing = this.activeOwnerIdsBySessionId.get(sessionId);
    if (!existing) return;
    existing.delete(ownerId);
    if (existing.size === 0) {
      this.activeOwnerIdsBySessionId.delete(sessionId);
    }
  }
}

/**
 * Lends every session lock held by the current async context while `operation` runs. Use it to wait
 * for a credential refresh: its distribution applies the credential under these same locks.
 */
export async function runWhileLendingActiveSessionAuthSwitchLocks<T>(operation: () => Promise<T>): Promise<T> {
  const owners = activeSessionLockOwners.getStore() ?? [];
  const lendFrom = async (index: number): Promise<T> => {
    const owner = owners[index];
    return owner
      ? await owner.registry.runWhileLending(owner.sessionId, async () => await lendFrom(index + 1))
      : await operation();
  };
  return await lendFrom(0);
}

export type ConnectedServiceSessionAuthSwitchCore = Readonly<{
  run<T>(params: Readonly<{
    sessionId: string;
    reason: ConnectedServiceSessionAuthSwitchReason;
    /** Accept the lock on loan from an owner that is waiting for a credential refresh. */
    acceptLoan?: boolean;
    execute: () => Promise<T>;
  }>): Promise<T>;
  clearSession(sessionId: string): void;
}>;

export function createConnectedServiceSessionAuthSwitchCore(params?: Readonly<{
  locks?: ConnectedServiceSessionAuthSwitchLockRegistry;
}>): ConnectedServiceSessionAuthSwitchCore {
  const locks = params?.locks ?? new ConnectedServiceSessionAuthSwitchLockRegistry();
  return {
    async run<T>(input: Readonly<{
      sessionId: string;
      reason: ConnectedServiceSessionAuthSwitchReason;
      acceptLoan?: boolean;
      execute: () => Promise<T>;
    }>): Promise<T> {
      void input.reason;
      return input.acceptLoan
        ? await locks.runExclusiveOrBorrowed(input.sessionId, input.execute)
        : await locks.runExclusive(input.sessionId, input.execute);
    },
    clearSession(sessionId: string): void {
      locks.clearSession(sessionId);
    },
  };
}
