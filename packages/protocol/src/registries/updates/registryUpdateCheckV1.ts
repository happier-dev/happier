import { checkRegistryAppUpdatesV1, checkRegistryUpstreamV1, registryUpstreamEqualV1, RegistryFetchErrorV1, resolveLegacyRegistrySourceRefV1,
  type RegistryAppUpdateEnvironmentV1, type RegistryHostDepsV1, type RegistryInstalledUpdateCheckInputV1, type RegistryFetchContextV1, type RegistryProvenanceV1,
  type RegistrySourceDescriptorV1, type RegistryUpstreamV1, type RegistryUpstreamCheckV1, type RegistryUpdateCheckResultV1 } from '../index.js';

type RegistryTrackedItemV1 = Readonly<{
  key: string; provenance?: RegistryProvenanceV1; upstream?: RegistryUpstreamV1;
  /** Installed native package baseline, retained through observation recording. */
  installedVersion?: string;
  /** A link's tracked repository descriptor, derived by its owning tracker. */
  source?: RegistrySourceDescriptorV1;
}>;

export type RegistryUpdateTrackerV1 = Readonly<{
  kind: 'skill' | 'mcpServer' | 'agent' | 'browserExtension' | 'plugin';
  /** Select at the installed-data owner; undefined alone requests its full inventory. */
  list: (keys?: readonly string[]) => Promise<readonly RegistryTrackedItemV1[]>;
  /** Source-native versions use the same check/record lifecycle without invented catalog provenance. */
  check?: (items: readonly RegistryTrackedItemV1[]) => Promise<ReadonlyMap<string, RegistryUpstreamCheckV1>>;
  record: (changes: readonly Readonly<{
    key: string; upstream: RegistryUpstreamV1;
    /** The kind's CAS refuses an observation if its installed baseline moved. */
    provenance?: RegistryProvenanceV1;
    installedVersion?: string;
  }>[]) => Promise<void>;
  /** Revisit an unchanged pending update when the user has since opted into auto. */
  applyAutomaticUpdates?: (observations: Parameters<RegistryUpdateTrackerV1['record']>[0]) => Promise<void>;
}>;

export type RegistryUpdateCheckFilterV1 = RegistryInstalledUpdateCheckInputV1;

export function createRegistryUpdateCheck(params: Readonly<{
  trackers: readonly RegistryUpdateTrackerV1[];
  ctx: RegistryFetchContextV1;
  readSources: () => Promise<readonly RegistrySourceDescriptorV1[]>;
  admitSource?: RegistryHostDepsV1['admitSource'];
  readEnvironment?: (environmentId: string) => Promise<RegistryAppUpdateEnvironmentV1>;
  /** A host that cannot read every source itself refuses the placement here. */
  readLatest?: Parameters<typeof checkRegistryUpstreamV1>[1]['readLatest'];
}>): Readonly<{
  checkNow: (filter?: RegistryUpdateCheckFilterV1) => Promise<RegistryUpdateCheckResultV1>;
  runBackgroundAutoUpdateCheck: () => Promise<void>;
}> {
  const checkNow = async (filter: RegistryUpdateCheckFilterV1 = {}, trackers = params.trackers): Promise<RegistryUpdateCheckResultV1> => {
    params.ctx.signal?.throwIfAborted();
    if (filter.kind === 'app') {
      if (!params.readEnvironment) throw new RegistryFetchErrorV1({ state: 'needs_machine' });
      return checkRegistryAppUpdatesV1(params.ctx, { environments: filter.environments,
        readEnvironment: params.readEnvironment, readSources: params.readSources, admitSource: params.admitSource });
    }
    const groups = await Promise.all(trackers.filter(tracker => !filter.kind || tracker.kind === filter.kind).map(async tracker => ({
      tracker, items: await tracker.list(filter.keys),
    })));
    params.ctx.signal?.throwIfAborted();
    const listed: { tracker: RegistryUpdateTrackerV1; item: RegistryTrackedItemV1 }[] = [];
    const groupRanges: { group: typeof groups[number]; start: number }[] = [];
    for (const group of groups) {
      groupRanges.push({ group, start: listed.length });
      for (const item of group.items) listed.push({ tracker: group.tracker, item });
    }
    if (listed.length === 0) return { checkedAt: Date.now(), results: [] };
    const observations = new Map<string, RegistryUpstreamCheckV1>();
    const projectedById = new Map<string, RegistrySourceDescriptorV1>();
    await Promise.all(groupRanges.filter(({ group }) => group.tracker.check && group.items.length > 0).map(async ({ group, start }) => {
      const native = await group.tracker.check!(group.items);
      for (let offset = 0; offset < group.items.length; offset += 1) {
        const entry = group.items[offset]!;
        const observation = native.get(entry.key);
        if (!observation) throw new Error('registry_update_observation_missing');
        observations.set(String(start + offset), observation);
      }
    }));
    const catalogItems = listed.flatMap(({ tracker, item }, index) => {
      if (tracker.check) return [];
      if (!item.provenance) throw new Error('registry_update_provenance_missing');
      return [{ key: String(index), kind: tracker.kind, provenance: item.provenance }];
    });
    if (catalogItems.length > 0) {
      try {
        const sources = await params.readSources();
        params.ctx.signal?.throwIfAborted();
        for (const source of sources) {
          const id = source.id;
          if (!projectedById.has(id)) projectedById.set(id, source);
        }
        for (const { item } of listed) {
          if (item.source) {
            const id = item.source.id;
            if (!projectedById.has(id)) projectedById.set(id, item.source);
          }
        }
        // Run-local keys preserve independent tracked kinds that share an item key.
        const catalog = await checkRegistryUpstreamV1(params.ctx, { sources: [...projectedById.values()], admitSource: params.admitSource,
          readLatest: params.readLatest, items: catalogItems });
        for (const [key, observation] of catalog) observations.set(key, observation);
      } catch (error) {
        params.ctx.signal?.throwIfAborted();
        if (!(error instanceof RegistryFetchErrorV1)) throw error;
        for (const { key } of catalogItems) observations.set(key, { state: 'unchecked', reason: error.status });
      }
    }
    params.ctx.signal?.throwIfAborted();
    const results: RegistryUpdateCheckResultV1['results'][number][] = [];
    const changes = new Map<RegistryUpdateTrackerV1, Parameters<RegistryUpdateTrackerV1['record']>[0][number][]>();
    const automatic = new Map<RegistryUpdateTrackerV1, Parameters<RegistryUpdateTrackerV1['record']>[0][number][]>();
    for (const [index, { tracker, item }] of listed.entries()) {
      const upstream = observations.get(String(index));
      if (!upstream) throw new Error('registry_update_observation_missing');
      const sourceId = item.provenance ? resolveLegacyRegistrySourceRefV1(item.provenance.sourceId) : undefined;
      const source = (sourceId ? projectedById.get(sourceId) : undefined) ?? item.source;
      results.push({ kind: tracker.kind, key: item.key, upstream,
        ...(upstream.state === 'unchecked' && sourceId ? { sourceId, ...(source?.title ? { sourceTitle: source.title } : {}) } : {}) });
      if (upstream.state === 'unchecked') continue;
      const observation = { key: item.key, upstream,
        ...(item.provenance ? { provenance: item.provenance } : {}),
        ...(item.installedVersion ? { installedVersion: item.installedVersion } : {}) };
      if (registryUpstreamEqualV1(item.upstream, upstream)) {
        if (upstream.state === 'update_available' && tracker.applyAutomaticUpdates) {
          const pending = automatic.get(tracker) ?? [];
          pending.push(observation); automatic.set(tracker, pending);
        }
        continue;
      }
      const records = changes.get(tracker) ?? [];
      records.push(observation); changes.set(tracker, records);
    }
    await Promise.all([...changes].map(async ([tracker, records]) => {
      params.ctx.signal?.throwIfAborted();
      await tracker.record(records);
    }));
    await Promise.all([...automatic].map(async ([tracker, observations]) => {
      params.ctx.signal?.throwIfAborted();
      await tracker.applyAutomaticUpdates!(observations);
    }));
    params.ctx.signal?.throwIfAborted();
    return { checkedAt: Date.now(), results };
  };
  return {
    checkNow,
    async runBackgroundAutoUpdateCheck() {
      // Plugin observations are returned to explicit callers. Background checks have no consumer for them.
      await checkNow({}, params.trackers.filter(tracker => tracker.kind !== 'plugin'));
    },
  };
}
