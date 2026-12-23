import { MachineVitalsMinuteRecordV1StoredReadSchema,
  type MachineVitalsAlertEpisodeV1, type MachineVitalsMinuteRecordV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1';

import { createDayPartitionedJsonl } from '../../persistence/dayPartitionedJsonl';

export type MinuteHistoryStore = Readonly<{
  /** Retains each accepted minute in memory. A rejected promise reports a failed disk save. */
  append: (record: MachineVitalsMinuteRecordV1) => Promise<boolean>;
  /** Retains the episode in memory before any day-rollover pruning. */
  appendAlert: (episode: MachineVitalsAlertEpisodeV1, since: number) => Promise<void>;
  hasMinutes: () => boolean;
  minutes: (sinceMs: number) => readonly MachineVitalsMinuteRecordV1[];
  alerts: () => readonly MachineVitalsAlertEpisodeV1[];
  alertTransitions: () => readonly Readonly<{ episode: MachineVitalsAlertEpisodeV1; since: number }>[];
  read: (sinceMs: number) => Promise<readonly MachineVitalsMinuteRecordV1[]>;
  prune: () => Promise<void>;
}>;

export async function createMinuteHistoryStore(input: Readonly<{
  directory: string;
  nowMs?: () => number;
}>): Promise<MinuteHistoryStore> {
  const nowMs = input.nowMs ?? Date.now;
  const retentionMs = 7 * 86_400_000;
  const episodeKey = (episode: MachineVitalsAlertEpisodeV1) => JSON.stringify([episode.rule, episode.volumeId ?? null]);
  const journal = await createDayPartitionedJsonl<MachineVitalsMinuteRecordV1>({ directory: input.directory, prefix: 'minutes', nowMs, durability: 'cache',
    timestamp: record => record.t,
    parse: (value) => {
      const minute = MachineVitalsMinuteRecordV1StoredReadSchema.safeParse(value);
      return minute.success ? minute.data : null;
    } });
  let records: MachineVitalsMinuteRecordV1[] = [];
  let transitions: Readonly<{ episode: MachineVitalsAlertEpisodeV1; since: number }>[] = [];
  let lastMinute = -Infinity;
  // Retired alert/checkpoint rows are ignored; suppression is local to this daemon lifetime.
  for (const row of await journal.read(nowMs() - retentionMs)) {
    if (row.t > lastMinute) {
      records.push(row);
      lastMinute = row.t;
    }
  }
  let lastDay = Math.floor(nowMs() / 86_400_000);
  let pending = Promise.resolve();
  function serialize<R>(operation: () => Promise<R>): Promise<R> {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  }
  function trimCache() {
    const cutoff = nowMs() - retentionMs;
    records = records.filter((record) => record.t >= cutoff);
    const latest = new Map(transitions.map(({ episode }) => [episodeKey(episode), episode]));
    transitions = transitions.filter(({ episode }) => episode.at >= cutoff
      || latest.get(episodeKey(episode)) === episode && episode.state === 'fired');
  }
  async function prune() {
    trimCache();
    await journal.pruneOlderThan(7);
    lastDay = Math.floor(nowMs() / 86_400_000);
  }
  async function pruneAtRollover() {
    if (Math.floor(nowMs() / 86_400_000) > lastDay) await prune();
    else trimCache();
  }
  function minutes(sinceMs: number): readonly MachineVitalsMinuteRecordV1[] {
    if (records.length === 0 || records[records.length - 1]!.t < sinceMs) return [];
    let lo = 0;
    let hi = records.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (records[mid]!.t < sinceMs) lo = mid + 1;
      else hi = mid;
    }
    return records.slice(lo);
  }
  await prune();
  return {
    append: (record) => serialize(async () => {
      if (record.t <= lastMinute) return false;
      lastMinute = record.t;
      records.push(record);
      await pruneAtRollover();
      await journal.append(record);
      return true;
    }),
    appendAlert: (episode, since) => serialize(async () => {
      transitions.push({ episode, since });
      await pruneAtRollover();
    }),
    hasMinutes: () => records.length > 0,
    minutes,
    alerts: () => transitions.map(({ episode }) => episode),
    alertTransitions: () => transitions.slice(),
    read: (sinceMs) => serialize(async () => minutes(sinceMs)),
    prune: () => serialize(prune),
  };
}
