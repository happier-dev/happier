import type { ConnectedServicePoolSelectionGetResponseV1, ConnectedServicePoolSelectionV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import type { PluginUiActionFailureV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { PluginUiResourceError } from '@happier-dev/plugin-ui/hostApi';

export type SessionModelRoutingHintSelection = ConnectedServicePoolSelectionGetResponseV1
  | PluginUiResourceError | 'loading' | 'failed';

type RoutingHintResourceSelection = Readonly<{
  getSnapshot(): SessionModelRoutingHintSelection;
  subscribe(listener: () => void, live: boolean): () => void;
}>;

export function observeSessionModelRoutingHintSelections(
  entries: Iterable<readonly [string, RoutingHintResourceSelection]>,
  isCurrent: () => boolean,
  publish: (selections: ReadonlyMap<string, SessionModelRoutingHintSelection>) => void,
): () => void {
  const selections = new Map<string, SessionModelRoutingHintSelection>();
  const disposers: (() => void)[] = [];
  let publishQueued = false;
  for (const [key, entry] of entries) {
    const changed = () => {
      const selection = entry.getSnapshot();
      if ((selections.get(key) ?? 'loading') === selection) return;
      selections.set(key, selection);
      if (publishQueued) return;
      publishQueued = true;
      // Coalesce answers already settling together. A slower pool does not hold up the ready ones.
      queueMicrotask(() => {
        publishQueued = false;
        if (isCurrent()) publish(new Map(selections));
      });
    };
    disposers.push(entry.subscribe(changed, true));
    changed();
  }
  return () => disposers.forEach(dispose => dispose());
}

type ServiceRef = Readonly<{ pluginId: string; localId: string }>;

/** The selected Agent's default sign-in targets, as the one purpose-default owner resolves them. */
export type SessionModelRoutingHintTarget =
  | Readonly<{ kind: 'group'; service: ServiceRef; groupId: string }>
  | Readonly<{
      kind: 'account';
      account: Readonly<{ service: ServiceRef; accountId: string }>;
    }>;

export type SessionModelRoutingHintCandidate = Readonly<{
  accountId: string;
  remainingPercent: number | null;
}>;

type QuotaEvidence = ConnectedServicePoolSelectionV1['decisionTrace']['candidates'][number]['quotaEvidence'];

export type SessionModelRoutingHintPool = Readonly<{
  key: string;
  group: Extract<SessionModelRoutingHintTarget, { kind: 'group' }>;
  state: 'loading' | 'failed' | 'ready';
  failure?: PluginUiActionFailureV1;
  /** The account the daemon selector uses now; `sticky` when it stays on it past a preferred one. */
  selected:
    | (SessionModelRoutingHintCandidate & Readonly<{
        quotaEvidenceStatus: QuotaEvidence['status'] | null;
        sticky: boolean;
      }>)
    | null;
  /** The rest of the selector's own preference order within this pool. */
  next: readonly SessionModelRoutingHintCandidate[];
  excluded: readonly Readonly<{
    accountId: string;
    reason: string;
    retryAtMs: number | null;
  }>[];
}>;

export type SessionModelRoutingHint = Readonly<{
  pools: readonly SessionModelRoutingHintPool[];
}>;

export function sessionModelRoutingHintPoolKey(
  target: Extract<SessionModelRoutingHintTarget, { kind: 'group' }>,
): string {
  return `${target.service.pluginId}/${target.service.localId}:${target.groupId}`;
}

export function collectSessionModelRoutingHintPools(targets: readonly SessionModelRoutingHintTarget[]) {
  const pools = new Map<string, Extract<SessionModelRoutingHintTarget, { kind: 'group' }>>();
  for (const target of targets) {
    if (target.kind !== 'group') continue;
    const key = sessionModelRoutingHintPoolKey(target);
    if (!pools.has(key)) pools.set(key, target);
  }
  return pools;
}

/**
 * The picker's routing hint: for the selected Agent's own pools only, which account the selector uses
 * and the order it would move through. It never compares another Agent's headroom, never ranks across
 * pools, and never changes which account runs. Off means absent.
 */
export function buildSessionModelRoutingHint(
  input: Readonly<{
    enabled: boolean;
    targets: readonly SessionModelRoutingHintTarget[];
    selections: ReadonlyMap<string, SessionModelRoutingHintSelection>;
  }>,
): SessionModelRoutingHint | null {
  if (!input.enabled) return null;
  const pools: SessionModelRoutingHintPool[] = [];
  for (const [key, target] of collectSessionModelRoutingHintPools(input.targets)) {
    const response = input.selections.get(key) ?? 'loading';
    if (
      response === 'loading' ||
      response === 'failed' ||
      'status' in response ||
      'message' in response
    ) {
      let failure: PluginUiActionFailureV1 | undefined;
      if (typeof response !== 'string') {
        if ('status' in response) {
          failure = { ok: false, errorCode: response.code };
        } else if (response.code) {
          failure = { ok: false, errorCode: response.code, details: response.details,
            failureCause: response.failureCause, requestId: response.requestId, effectAttempted: response.effectAttempted };
        }
      }
      pools.push({
        key,
        group: target,
        state: response === 'loading' ? 'loading' : 'failed',
        ...(failure ? { failure } : {}),
        selected: null,
        next: [],
        excluded: [],
      });
      continue;
    }
    const { selection } = response;
    const evidence = new Map(
      selection.decisionTrace.candidates.map((entry) => [
        entry.profileId,
        entry.quotaEvidence,
      ]),
    );
    const remaining = (accountId: string) => {
      const quota = evidence.get(accountId);
      return quota?.status === 'fresh' ? (quota.remainingPercent ?? null) : null;
    };
    const selectedId = selection.selected?.profileId ?? null;
    pools.push({
      key,
      group: target,
      state: 'ready',
      selected: selectedId
        ? {
            accountId: selectedId,
            remainingPercent: remaining(selectedId),
            quotaEvidenceStatus: evidence.get(selectedId)?.status ?? null,
            sticky: selection.decisionTrace.sticky,
          }
        : null,
      next: selection.decisionTrace.orderedEligibleCandidates
        .filter((entry) => entry.profileId !== selectedId)
        .map((entry) => ({
          accountId: entry.profileId,
          remainingPercent: remaining(entry.profileId),
        })),
      excluded: selection.excluded.map((entry) => ({
        accountId: entry.profileId,
        reason: entry.reason,
        retryAtMs: entry.retryAtMs ?? null,
      })),
    });
  }
  return pools.length ? { pools } : null;
}
