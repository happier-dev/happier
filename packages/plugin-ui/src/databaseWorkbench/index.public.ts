import type {
  DatabaseStatsCounterComparisonV1,
  DatabaseStatsObservationV1,
} from '@happier-dev/plugin-sdk/database';

/** One selected Resource's host-owned presented-demand lifetime. */
export type HostDatabaseActivityResource<T> = Readonly<{
  getSnapshot(): Readonly<{ value: T | null; loading: boolean; error: unknown }>;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  retainAutoRefresh(demand: Readonly<{ intervalMs: number; refreshOnRetain?: false }>): () => void;
  invalidate(): void;
  dispose(): void;
}>;

/** Viewer-device-local counter comparisons; the host retains parsing and persistence. */
export type HostDatabaseLastLook = Readonly<{
  observe(
    observation: Extract<DatabaseStatsObservationV1, { status: 'available'; group: 'statements' }>
      | Extract<DatabaseStatsObservationV1, { status: 'unavailable' }>,
    shownKeys: readonly string[],
  ): Readonly<{ comparison: DatabaseStatsCounterComparisonV1; persistenceError: Error | null }>;
}>;
