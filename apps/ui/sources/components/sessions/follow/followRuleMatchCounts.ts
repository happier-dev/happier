import * as React from 'react';
import type { FollowRulePreviewResultV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRulePreviewV1';
import type { SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { executeSessionFollowAction } from '@/sync/api/session/sessionFollowApi';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { isAccountFollowConfigurationChangeRelevant, isSessionFollowAccountChangeRelevant } from './sessionFollowAccountChange';
import { useSessionFollowRules, type SessionFollowRulesController } from './useSessionFollowRules';

export type FollowRuleMatchCount = Readonly<
  | { status: 'loading' }
  | { status: 'ready'; preview: FollowRulePreviewResultV1 }
  | { status: 'unavailable' }
>;

/** "Matches 4 now · <level>": the count line every rule row and suggestion shows, honest about partial reads. */
export function describeFollowRuleMatchCount(
  count: FollowRuleMatchCount | undefined,
  level: string,
): string {
  if (!count || count.status === 'loading')
    return t('sessionCoordinator.make.countLoading', { level });
  if (count.status === 'unavailable')
    return t('sessionCoordinator.make.countUnavailable', { level });
  return count.preview.coverage === 'partial'
    ? t('sessionCoordinator.make.countAtLeast', {
        count: count.preview.matchCount,
        level,
      })
    : t('sessionCoordinator.make.count', {
        count: count.preview.matchCount,
        level,
      });
}

/**
 * Live counts for rules this Session would follow, keyed by the caller's id: the same `follow.preview` the rule
 * editor reads, never a local match. Filter and captured-Home source changes invalidate that preview.
 */
export function useFollowRuleMatchCounts(
  serverId: string | null,
  receiverSessionId: string,
  rules: readonly Readonly<{ key: string; filter: SessionListFilterV1 }>[],
  acquired?: SessionFollowRulesController,
): Readonly<Record<string, FollowRuleMatchCount>> {
  const ownRules = useSessionFollowRules(serverId, !acquired && rules.length > 0);
  const { snapshot, lifetime, accountId } = acquired ?? ownRules;
  const [state, setState] = React.useState<Readonly<{
    key: string;
    lifetime: typeof lifetime;
    counts: Readonly<Record<string, FollowRuleMatchCount>>;
  }>>({ key: '', lifetime: null, counts: {} });
  const signature = JSON.stringify([
    serverId,
    receiverSessionId,
    accountId,
    rules.map((rule) => [rule.key, rule.filter]),
  ]);
  const rulesRef = React.useRef(rules);
  rulesRef.current = rules;
  const hasUnavailableCounts = React.useEffectEvent(() =>
    state.key === signature && state.lifetime === lifetime &&
    rules.some(rule => state.counts[rule.key]?.status === 'unavailable'),
  );
  React.useEffect(() => {
    if (!serverId || !snapshot || !lifetime?.isCurrent() || !rulesRef.current.length) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && lifetime.isCurrent();
    const retirement = lifetime.onRetire(() => {
      controller.abort();
      setState({ key: signature, lifetime, counts: {} });
    });
    let running = false;
    let dirty = false;
    const read = () => {
      if (!isCurrent()) return;
      if (running) { dirty = true; return; }
      running = true;
      void (async () => {
        try {
          do {
            dirty = false;
            const batchRules = rulesRef.current;
            setState(previous => {
              const keep = previous.key === signature && previous.lifetime === lifetime;
              const nextCounts: Record<string, FollowRuleMatchCount> = keep ? { ...previous.counts } : {};
              let changed = !keep;
              for (const rule of batchRules) {
                const existing = keep ? previous.counts[rule.key] : undefined;
                if (existing?.status === 'ready') {
                  nextCounts[rule.key] = existing;
                } else if (existing?.status !== 'loading') {
                  nextCounts[rule.key] = { status: 'loading' };
                  changed = true;
                }
              }
              return changed ? { key: signature, lifetime, counts: nextCounts } : previous;
            });
            // Deduplicate identical filter evaluations within the batch and publish one settled state update.
            const previewByFilterKey = new Map<string, Promise<FollowRuleMatchCount>>();
            const resolved = await Promise.all(batchRules.map(async (rule) => {
              const filterKey = JSON.stringify(rule.filter);
              let previewPromise = previewByFilterKey.get(filterKey);
              if (!previewPromise) {
                previewPromise = (async (): Promise<FollowRuleMatchCount> => {
                  try {
                    const result = await executeSessionFollowAction({ actionId: 'follow.preview', input: {
                      receiver: { kind: 'session', sessionId: receiverSessionId }, filter: rule.filter,
                    }, serverId, signal: controller.signal, expectedAccountId: accountId, readInputs: { rules: snapshot } });
                    return result.kind === 'ok' && result.value.coverage !== 'unavailable'
                      ? { status: 'ready', preview: result.value }
                      : { status: 'unavailable' };
                  } catch { return { status: 'unavailable' }; }
                })();
                previewByFilterKey.set(filterKey, previewPromise);
              }
              return [rule.key, await previewPromise] as const;
            }));
            if (isCurrent()) setState(previous => ({
              key: signature,
              lifetime,
              counts: {
                ...(previous.key === signature && previous.lifetime === lifetime ? previous.counts : {}),
                ...Object.fromEntries(resolved),
              },
            }));
          } while (dirty && isCurrent());
        } finally { running = false; }
      })();
    };
    const unsubscribe = subscribeHomeAccountChange(event => {
      if (!isCurrent() || !areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
      if (event.source === 'connected') {
        if (event.changesCatchUp === true || hasUnavailableCounts()) read();
      } else if (!isAccountFollowConfigurationChangeRelevant(event) && isSessionFollowAccountChangeRelevant(event)) {
        read();
      }
    }, {
      projectAccountRows: true,
      reconnect: { readNotCurrent: () => hasUnavailableCounts() },
    });
    read();
    return () => { controller.abort(); retirement.dispose(); unsubscribe(); };
    // Equal rule arrays retain their useful read; only scope/definition changes retire it.
  }, [signature, lifetime, snapshot]);
  return lifetime?.isCurrent() && state.lifetime === lifetime && state.key === signature ? state.counts : {};
}
