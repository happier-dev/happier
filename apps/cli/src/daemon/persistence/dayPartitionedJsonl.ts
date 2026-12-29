import { join } from 'node:path';

import { ensureProtectedLocalStateDirectory, listProtectedLocalStateDirectory, removeProtectedLocalStateFile } from '@/utils/fs/protectedLocalState';
import { appendProtectedJsonl, readProtectedJsonl } from './protectedJsonl';

export type DayPartitionedJsonl<T> = Readonly<{
  append: (record: T) => Promise<void>;
  read: (sinceMs: number) => Promise<readonly T[]>;
  pruneOlderThan: (days: number) => Promise<void>;
}>;

export async function createDayPartitionedJsonl<T>(input: Readonly<{
  directory: string;
  prefix: string;
  timestamp: (record: T) => number;
  parse: (value: unknown) => T | null;
  nowMs?: () => number;
  /** A power loss may discard cached samples. Journals are durable by default. */
  durability?: 'cache';
}>): Promise<DayPartitionedJsonl<T>> {
  if (!/^[a-zA-Z0-9_-]+$/.test(input.prefix)) throw new Error('Invalid JSONL partition prefix');
  const nowMs = input.nowMs ?? Date.now;
  await ensureProtectedLocalStateDirectory(input.directory, { authority: 'owned' });
  const partitionPattern = new RegExp(`^${input.prefix}-(\\d{4}-\\d{2}-\\d{2})\\.jsonl$`);
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  const partitionNames = async () => (await listProtectedLocalStateDirectory(input.directory))
    .filter((name) => partitionPattern.test(name)).sort();
  let pending = Promise.resolve();
  function serialize<R>(operation: () => Promise<R>): Promise<R> {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  }

  return {
    append: (record) => serialize(async () => {
      const path = join(input.directory, `${input.prefix}-${day(input.timestamp(record))}.jsonl`);
      await appendProtectedJsonl(path, [record], input.durability);
    }),
    read: (sinceMs) => serialize(async () => {
      const matchingNames = (await partitionNames()).filter((name) => {
        const partitionDay = name.slice(input.prefix.length + 1, -'.jsonl'.length);
        return !(Number.isFinite(sinceMs) && Date.parse(`${partitionDay}T00:00:00Z`) + 86_400_000 <= sinceMs);
      });
      const outcomes = await Promise.allSettled(
        matchingNames.map((name) => readProtectedJsonl(join(input.directory, name))),
      );
      const records: T[] = [];
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') throw outcome.reason;
        for (const value of outcome.value ?? []) {
          const record = input.parse(value);
          if (record !== null && input.timestamp(record) >= sinceMs) records.push(record);
        }
      }
      return records;
    }),
    pruneOlderThan: (days) => serialize(async () => {
      const oldestDay = day(nowMs() - days * 86_400_000);
      const expiredNames = (await partitionNames()).filter((name) => {
        const partitionDay = name.slice(input.prefix.length + 1, -'.jsonl'.length);
        return partitionDay < oldestDay;
      });
      const outcomes = await Promise.allSettled(
        expiredNames.map((name) => removeProtectedLocalStateFile(join(input.directory, name))),
      );
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') throw outcome.reason;
      }
    }),
  };
}
