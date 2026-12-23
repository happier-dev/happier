import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { equalFollowRuleReceiverV1, type SessionFollowRuleV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { openSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import type { OpenedSessionFollowRuleV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleOccurrenceV1';
import type { SessionAutoFollowPreferencesV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';

type RuleContentUnavailableReason = Extract<ReturnType<typeof openSessionFollowRuleContentV1>, { status: 'unavailable' }>['reason'];
type RuleReadUnavailable = Readonly<{
  status: 'unavailable';
  reason: RuleContentUnavailableReason | 'account-retired' | 'rules-changed' | 'private-rules-unavailable';
}>;
export type SessionFollowRuleCacheSnapshot = Readonly<{ status: 'available'; rules: readonly OpenedSessionFollowRuleV1[]; defaultPreferences?: SessionAutoFollowPreferencesV1 }>
  | RuleReadUnavailable;
export type SessionFollowRuleInvalidation = Readonly<{ full: boolean; receiverSessionIds?: readonly string[]; continuityReset?: true }>;
export type SessionFollowRuleReadSource<TValidators = unknown> = Readonly<{
  mode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial | null;
  rules: readonly SessionFollowRuleV1[] | 'not-modified';
  defaultPreferences?: SessionAutoFollowPreferencesV1 | 'not-modified';
  validators?: TValidators;
}>;

/** The admitted daemon owns this cache for one captured Account lifetime. */
export function createSessionFollowRuleCache<TValidators = unknown>(input: Readonly<{
  signal: AbortSignal; isCurrent: () => boolean;
  subscribeInvalidation: (listener: (change?: SessionFollowRuleInvalidation) => void) => () => void;
  read: (validators?: TValidators) => Promise<SessionFollowRuleReadSource<TValidators> | RuleReadUnavailable | null>;
  onObserved?: (rules: readonly OpenedSessionFollowRuleV1[]) => void;
}>) {
  type Observation = Readonly<{ snapshot: SessionFollowRuleCacheSnapshot; revision: number; mode?: 'plain' | 'e2ee'; validators?: TValidators }>;
  let retired = false;
  let revision = 0;
  let loaded: Observation | null = null;
  let lastAvailable: Observation | null = null;
  let pending: Promise<Observation> | null = null;
  let refreshing: Promise<Observation> | null = null;
  const current = () => !retired && !input.signal.aborted && input.isCurrent();
  const unavailable = (reason: RuleReadUnavailable['reason']): Observation => ({ revision, snapshot: { status: 'unavailable', reason } });
  const clearValidators = () => {
    if (lastAvailable?.validators !== undefined) {
      lastAvailable = {
        snapshot: lastAvailable.snapshot,
        revision: lastAvailable.revision,
        ...(lastAvailable.mode !== undefined ? { mode: lastAvailable.mode } : {}),
      };
    }
  };
  const invalidate = () => { revision++; loaded = null; };
  // Run/Discussion progress wakes consumers without changing rule configuration.
  // Unqualified notifications still withdraw the snapshot, including requester resets.
  const unsubscribe = input.subscribeInvalidation(change => { if (change?.full !== false) invalidate(); });
  const dispose = () => {
    if (retired) return;
    retired = true;
    invalidate();
    lastAvailable = null;
    unsubscribe();
    input.signal.removeEventListener('abort', dispose);
  };
  input.signal.addEventListener('abort', dispose, { once: true });
  if (input.signal.aborted) dispose();
  const read = async (): Promise<Observation> => {
    if (!current()) return unavailable('account-retired');
    if (loaded) return loaded;
    if (pending) return pending;
    const observedRevision = revision;
    // The Account snapshot is the only retained definition corpus. Invalidation
    // withdraws its revision; unchanged definitions can still be reused while
    // the next snapshot opens, without a separate cache lifetime.
    const baseline = lastAvailable;
    const definitions = new Map(baseline?.snapshot.status === 'available'
      ? baseline.snapshot.rules.map(rule => [rule.ruleId, rule]) : []);
    const load = async (): Promise<Observation> => {
      try {
        const source = await input.read(baseline?.snapshot.status === 'available' ? baseline.validators : undefined);
        if (!current()) return unavailable('account-retired');
        if (revision !== observedRevision || pending !== work) return unavailable('rules-changed');
        if (!source) {
          clearValidators();
          return unavailable('private-rules-unavailable');
        }
        if ('status' in source) {
          clearValidators();
          return unavailable(source.reason);
        }
        let rules: readonly OpenedSessionFollowRuleV1[];
        if (source.rules === 'not-modified') {
          if (baseline?.snapshot.status !== 'available'
            || baseline.mode !== source.mode
            || (source.mode === 'plain' ? source.material !== null : source.material === null)) {
            clearValidators();
            return unavailable('private-rules-unavailable');
          }
          rules = baseline.snapshot.rules;
        } else {
          const openedRules: OpenedSessionFollowRuleV1[] = [];
          for (const row of source.rules) {
            const admitted = definitions.get(row.ruleId);
            // Progress changes cursors, not authoring version. Reuse only the
            // definition; this read supplies fresh progress and no key is retained.
            const reusable = admitted?.version === row.version && baseline?.mode === source.mode
              && equalFollowRuleReceiverV1(admitted.receiver, row.receiver)
              && (source.mode === 'plain' ? source.material === null : source.material !== null);
            const opened = reusable ? { status: 'opened' as const, definition: admitted.definition }
              : openSessionFollowRuleContentV1({ ...row, mode: source.mode, material: source.material });
            if (opened.status !== 'opened') {
              clearValidators();
              return unavailable(opened.reason);
            }
            openedRules.push({ ruleId: row.ruleId, version: row.version, receiver: row.receiver, definition: opened.definition,
              ...(row.inception ? { inception: row.inception } : {}),
              ...(row.sources ? { sources: row.sources } : {}) });
          }
          rules = openedRules;
        }
        let defaultPreferences: SessionAutoFollowPreferencesV1 | undefined;
        if (source.defaultPreferences === 'not-modified') {
          if (baseline?.snapshot.status !== 'available' || baseline.snapshot.defaultPreferences === undefined) {
            clearValidators();
            return unavailable('private-rules-unavailable');
          }
          defaultPreferences = baseline.snapshot.defaultPreferences;
        } else {
          defaultPreferences = source.defaultPreferences;
        }
        // Unavailable is never memoized as an empty set; another source/change wake may repair it.
        loaded = {
          revision: observedRevision,
          mode: source.mode,
          ...(source.validators !== undefined ? { validators: source.validators } : {}),
          snapshot: {
            status: 'available',
            rules,
            ...(defaultPreferences ? { defaultPreferences } : {}),
          },
        };
        lastAvailable = loaded;
        return loaded;
      } catch {
        clearValidators();
        return unavailable('private-rules-unavailable');
      }
    };
    const work = load();
    pending = work;
    try { return await work; }
    finally { if (pending === work) pending = null; }
  };
  const refresh = async (): Promise<Observation> => {
    // Explicit refreshes share this Account cache. Ordinary source arrivals
    // and receiver catch-up reuse configuration until the feed invalidates it.
    // Only actual change-feed invalidation retires completed observations via
    // revision. An explicit refresh retires only an older unfinished load.
    if (refreshing) return refreshing;
    const reload = async () => {
      loaded = null;
      const previous = pending;
      pending = null;
      if (previous) await previous;
      return read();
    };
    const work = reload();
    refreshing = work;
    try { return await work; }
    finally { if (refreshing === work) refreshing = null; }
  };
  const hasEnabledSessionReceiver = (snapshot: SessionFollowRuleCacheSnapshot, sessionId: string): boolean =>
    snapshot.status === 'available' && snapshot.rules.some(rule => rule.definition.enabled
      && rule.receiver.kind === 'session' && rule.receiver.sessionId === sessionId);
  const readCurrent = async (options?: Readonly<{ refresh?: boolean }>, revalidateCurrent?: () => boolean | Promise<boolean>): Promise<SessionFollowRuleCacheSnapshot> => {
    if (!current()) return { status: 'unavailable', reason: 'account-retired' };
    const observation = await (options?.refresh ? refresh() : read());
    // Account authority may itself await Home. Keep the observed revision
    // until that check settles, without withdrawing another range's refresh.
    if ((revalidateCurrent && !await revalidateCurrent()) || !current()) return { status: 'unavailable', reason: 'account-retired' };
    if (observation.snapshot.status === 'available' && observation.revision !== revision) return { status: 'unavailable', reason: 'rules-changed' };
    if (observation.snapshot.status === 'available') input.onObserved?.(observation.snapshot.rules);
    return observation.snapshot;
  };
  return {
    read: readCurrent,
    async hasEnabledSessionReceiver(sessionId: string, revalidateCurrent?: () => boolean | Promise<boolean>): Promise<boolean> {
      if (!current()) return false;
      // A known absence only suppresses work; it grants no authority or data.
      // The existing Account-feed invalidation clears this same observation
      // when rules change or the connection loses continuity.
      if (loaded?.snapshot.status === 'available' && !hasEnabledSessionReceiver(loaded.snapshot, sessionId)) return false;
      return hasEnabledSessionReceiver(await readCurrent(undefined, revalidateCurrent), sessionId);
    },
    dispose,
  };
}
