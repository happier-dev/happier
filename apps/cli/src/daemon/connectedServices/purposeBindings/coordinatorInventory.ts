import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { QualifiedConnectedAccountProfileV4, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { waitForChangeOrDeadline } from '@/daemon/lifecycle/waitForChangeOrDeadline';
import type { ConfiguredConnectedAccountBases } from '@/plugins/runtime/invocation/services/connectedAccounts';

type ConfiguredInventory = Readonly<{
  status: ConfiguredConnectedAccountBases['status'];
  /** `bases` is null when the account's configured addresses could not be read. */
  entries: readonly Readonly<{ profile: QualifiedConnectedAccountProfileV4; bases: readonly string[] | null }>[];
}>;

type Service = QualifiedConnectedAccountRef['service'];
type InventoryRead = {
  valid: boolean;
  pending: boolean;
  isCurrent(): boolean;
  retain(): () => void;
  promise: Promise<readonly QualifiedConnectedAccountProfileV4[]>;
  configured?: { pending: boolean; promise: Promise<ConfiguredInventory> };
  listConfigured(): Promise<ConfiguredInventory>;
};

/** Shared metadata demand owns its HTTP lifetime, independently of any one coordinator. */
export function createCoordinatorInventory(input: Readonly<{
  isObserved?: () => boolean;
  projectConfigured(accounts: readonly QualifiedConnectedAccountProfileV4[], signal: AbortSignal): Promise<ConfiguredInventory>;
  read(services: readonly Service[], signal: AbortSignal, setCurrentness: (isCurrent: () => boolean) => void,
    observationOnly: boolean): Promise<ReadonlyMap<string, readonly QualifiedConnectedAccountProfileV4[]>>;
}>) {
  const inventories = new Map<string, InventoryRead>();
  const startReads = (services: readonly Service[], observationOnly: boolean) => {
    const reads: InventoryRead[] = [];
    const lifetime = new AbortController();
    let readers = 0;
    let pending = 1;
    const inventory = input.read(services, lifetime.signal, isCurrent => {
      for (const read of reads) read.isCurrent = isCurrent;
    }, observationOnly);
    const settle = () => { pending--; };
    void inventory.then(settle, settle);
    const retain = () => {
      readers++;
      return () => {
        if (--readers !== 0 || !pending) return;
        // A surviving reader keeps the batch; the final departure ends demand.
        // Withdraw before abort so a fresh reader never joins retired work.
        for (const read of reads) read.valid = false;
        lifetime.abort();
      };
    };
    for (const service of services) {
      const key = buildQualifiedPluginContributionKey(service);
      const discard = () => { if (inventories.get(key) === read) inventories.delete(key); };
      const read: InventoryRead = {
        valid: true, pending: true, isCurrent: () => true, retain,
        promise: inventory.then(accounts => accounts.get(key)!),
        listConfigured() {
          if (read.configured) return read.configured.promise;
          pending++;
          const configured = {
            pending: true,
            promise: read.promise.then(accounts => {
              lifetime.signal.throwIfAborted();
              return input.projectConfigured(accounts, lifetime.signal);
            }),
          };
          read.configured = configured;
          void configured.promise.then(result => {
            settle();
            configured.pending = false;
            if (result.status !== 'complete') read.configured = undefined;
            if (input.isObserved?.() !== true) discard();
          }, () => {
            settle();
            read.configured = undefined;
            if (input.isObserved?.() !== true) discard();
          });
          return configured.promise;
        },
      };
      reads.push(read);
      inventories.set(key, read);
      void read.promise.then(() => {
        read.pending = false;
        if (!read.configured?.pending && input.isObserved?.() !== true) discard();
      }, discard);
    }
  };
  async function list<T>(
    services: readonly Service[], signal: AbortSignal, observationOnly: boolean,
    select: (read: InventoryRead) => Promise<T>,
  ): Promise<readonly T[]> {
    const keys = services.map(buildQualifiedPluginContributionKey);
    for (;;) {
      signal.throwIfAborted();
      const missing = services.filter((_, index) => {
        const existing = inventories.get(keys[index]);
        return !(existing?.valid && existing.isCurrent()
          && (existing.pending
            || observationOnly && (existing.configured?.pending || input.isObserved?.() === true)));
      });
      if (missing.length) startReads(missing, observationOnly);
      const reads = keys.map(key => inventories.get(key)!);
      const releases = reads.map(read => read.retain());
      const invalidated = () => reads.some(read => !read.valid || !read.isCurrent());
      const result = Promise.all(reads.map(select));
      try {
        await waitForChangeOrDeadline({ signal, waitForChange: async () => { await result; } });
        signal.throwIfAborted();
        if (invalidated()) continue;
        return await result;
      } catch (error) {
        signal.throwIfAborted();
        if (invalidated()) continue;
        throw error;
      } finally { for (const release of releases) release(); }
    }
  }

  return {
    // Observed metadata shares one lifetime. Credential/configuration admission
    // remains an invocation-time decision at its owner.
    list(services: readonly Service[], signal: AbortSignal, observationOnly = false) {
      return list(services, signal, observationOnly, read => read.promise);
    },
    listConfigured(services: readonly Service[], signal: AbortSignal) {
      return list(services, signal, true, read => read.listConfigured());
    },
    invalidate(keys: ReadonlySet<string> | null) {
      for (const [key, read] of inventories) {
        if (keys && !keys.has(key)) continue;
        read.valid = false;
        inventories.delete(key);
      }
    },
  };
}
