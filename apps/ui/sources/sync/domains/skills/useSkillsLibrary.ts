import * as React from 'react';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import {
  isReadOnlySkillProvenanceV1,
  registrySkillReferenceKeyV1,
  type RegistrySkillReferenceV1,
  type SkillListItemV1,
  type SkillUnavailableItemV1,
} from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { skillUsageObservedSinceV1 } from '@happier-dev/protocol/prompts/library/skills/skillUsageV1';
import { isMigratedReachRuleIdV1 } from '@happier-dev/protocol/reach/reachRulesChangeV1';
import { resolveArtifactOrganizationHeaderV1 } from '@happier-dev/protocol/artifacts/artifactOrganizationV1';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { usePromptLibraryCatalogSelection } from '@/sync/store/usePromptLibraryCatalog';
import type { PromptLibraryCatalogValueSnapshot } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { refreshPromptLibraryCatalog } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  areServerAccountScopesEqual,
  readServerAccountScopeOwnerLifetime,
  type ServerAccountScope,
  type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useAppShellPluginUiDeclarationSources } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { createPluginSkillSourceIdentityPublication, EMPTY_PLUGIN_SKILL_SOURCE_IDENTITY, type PluginSkillSourceIdentity } from './pluginSkillSourceIdentity';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isArtifactInventoryLoaded } from '@/sync/domains/artifacts/artifactInventory';
import { filterAvailableSkillLibraryItems, useSkillFeatureEnabled } from './useSkillFeatureEnabled';
import { readSkillRegistryMembershipV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionOperations';
import { withUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';

const SKILL_ARTIFACT_KINDS: readonly string[] = Object.freeze(['prompt_bundle.v2']);
const EMPTY_STORAGE_SCOPE: StorageSubscriptionScope = Object.freeze({});

export type SkillsLibraryStatus = 'loading' | 'ready' | 'unavailable';
export type SkillsLibrary = Readonly<{
  scope: Readonly<{ serverId: string; accountId: string }> | null;
  /** `unavailable`: the read failed; never rendered as an empty library (D28). */
  status: SkillsLibraryStatus;
  /** Last-known items, kept through a refresh and through a failed refresh. */
  items: readonly SkillListItemV1[];
  /** Available items in the retained read, or unknown before any successful read. */
  itemCount: number | null;
  /** Known identities with unreadable content; no description, trust or cost is fabricated. */
  unavailableItems?: readonly SkillUnavailableItemV1[];
  /** Items are from an earlier read while a newer one is pending or failed. */
  stale: boolean;
  errorCode: string | null;
  /** Oldest retained use, or unknown when the usage row is empty/unreadable. */
  usageObservedSince: number | null;
  retry: () => void;
}>;

type Snapshot = Readonly<{
  items: readonly SkillListItemV1[];
  unavailableItems: readonly SkillUnavailableItemV1[];
  key: string;
  pluginRevision: PluginSkillSourceIdentity;
  usageObservedSince: number | null;
  observation?: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sourceKey: string;
    unreadableSourceCount: number;
  }>;
}>;
/** Last-known `skills.list` result per Account, so reopening the page never flashes empty. */
const lastKnown = new Map<string, Snapshot>();
const registeredSkillsRetirements = new WeakSet<ServerAccountScopeLifetime>();

function setLastKnownSnapshot(scopeKey: string, snapshot: Snapshot): void {
  lastKnown.set(scopeKey, snapshot);
  const lifetime = snapshot.observation?.lifetime;
  if (!lifetime || registeredSkillsRetirements.has(lifetime)) return;
  registeredSkillsRetirements.add(lifetime);
  lifetime.onRetire(() => {
    if (lastKnown.get(scopeKey)?.observation?.lifetime === lifetime) {
      lastKnown.delete(scopeKey);
    }
  });
}

subscribeHomeCredentialChange((event, { accountLeft }) => {
  if (!accountLeft) return;
  const eventServerId = String(event.serverId ?? '').trim();
  for (const key of [...lastKnown.keys()]) {
    const sep = key.indexOf(':');
    const entryServerId = sep === -1 ? key : key.slice(0, sep);
    if (!eventServerId || entryServerId === eventServerId || areServerProfileIdentifiersEquivalent(entryServerId, eventServerId)) {
      lastKnown.delete(key);
    }
  }
});
// Cold observers join one active read and validate its revisions against later
// inventory publication. No response or extra cache survives settlement here.
const readsInFlight = new Map<string, Readonly<{ pending: Promise<ActionExecuteResult>; sourceKey: string | null;
  sourceRevisions: readonly string[] | null;
  sourceUnreadyCount: number;
  pluginRevision: PluginSkillSourceIdentity | null; pluginSourcesCurrent: () => boolean }>>();
function readSkills(scope: NonNullable<SkillsLibrary['scope']>, sourceRevisions: readonly string[] | null = null,
  pluginRevision: PluginSkillSourceIdentity | null = null, skillIds?: readonly string[]) {
  const key = `${scope.serverId}:${scope.accountId}${skillIds ? `:skills:${contentKey(skillIds)}` : ''}`;
  const existing = readsInFlight.get(key);
  if (existing) return existing;
  const inventory = getStorage().getState();
  const sourceUnreadyCount = areServerAccountScopesEqual(scope, inventory.settingsScope)
    ? skillIds ? skillIds.filter(id => inventory.artifacts[id]?.isDecrypted === false).length : inventory.artifactInventoryUnreadyCount : 0;
  const pluginIdentity = createPluginSkillSourceIdentityPublication(skillIds);
  const pluginSources = () => pluginIdentity.publish(readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true }));
  const initialPluginSources = pluginSources();
  // The front door captures the exact Account lifetime, independent of either mounted observer.
  const execute = createFrontDoorActionExecute();
  const pending = Promise.resolve()
    .then(() =>
      execute(
        'skills.list',
        skillIds ? { skillIds: [...skillIds] } : {},
        {
          surface: 'ui',
          authority: 'present_user',
          actionCaller: { kind: 'host' },
          serverId: scope.serverId,
          expectedAccountId: scope.accountId,
        },
      ),
    )
    .finally(() => {
      if (readsInFlight.get(key)?.pending === pending) readsInFlight.delete(key);
    });
  const read = { pending, sourceKey: sourceRevisions === null ? null : contentKey(sourceRevisions), sourceRevisions, sourceUnreadyCount,
    pluginRevision, pluginSourcesCurrent: () => pluginSources() === initialPluginSources };
  readsInFlight.set(key, read);
  return read;
}
/** The Account's last-known library, for a surface that paints before it reads (the composer `$`). */
export function peekSkillsLibraryItems(
  scope: NonNullable<SkillsLibrary['scope']>,
): readonly SkillListItemV1[] | null {
  return lastKnown.get(`${scope.serverId}:${scope.accountId}`)?.items ?? null;
}
/**
 * One current `skills.list` read for a surface that does not mount the library (the composer `$`, read
 * only once its picker opens), joined with an identical read already in flight. A failed read keeps
 * the last-known items; it never reports an empty library.
 */
export async function readSkillsLibraryItems(
  scope: NonNullable<SkillsLibrary['scope']>,
): Promise<readonly SkillListItemV1[] | null> {
  const scopeKey = `${scope.serverId}:${scope.accountId}`;
  try {
    const result = await readSkills(scope).pending;
    if (result.ok) {
      const parsed = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.list'].parse(
        result.result,
      );
      // The next `$` paints from this read at once; a mounted library still re-reads (its key never matches '').
      lastKnown.set(scopeKey, {
        items: parsed.items,
        unavailableItems: parsed.unavailableItems ?? [],
        key: '',
        pluginRevision: EMPTY_PLUGIN_SKILL_SOURCE_IDENTITY,
        usageObservedSince: parsed.usageObservedSince ?? null,
      });
      return parsed.items;
    }
  } catch {
    /* the last-known library answers below */
  }
  return peekSkillsLibraryItems(scope);
}
const emptyItems: readonly SkillListItemV1[] = Object.freeze([]);
const emptyUnavailableItems: readonly SkillUnavailableItemV1[] = Object.freeze(
  [],
);
const readRules = (snapshot: PromptLibraryCatalogValueSnapshot<'skill-rules'>) => snapshot.value;
const readRulesError = (snapshot: PromptLibraryCatalogValueSnapshot<'skill-rules'>) =>
  snapshot.status === 'unavailable' ? snapshot.reason ?? 'library_unavailable' : null;
const readUsage = (snapshot: PromptLibraryCatalogValueSnapshot<'skill-usage'>) => snapshot.status === 'unavailable' ? null : snapshot.value;
const readFolders = (snapshot: PromptLibraryCatalogValueSnapshot<'folders'>) => snapshot.value;

const EMPTY_SKILL_REVISIONS: Readonly<Record<string, string>> = Object.freeze({});
const EMPTY_SKILL_RULES: readonly (SkillListItemV1['rules'][number])[] = Object.freeze([]);
const emptyStrings: readonly string[] = Object.freeze([]);
const emptyMembership: ReadonlySet<string> = new Set();

/** Store only needs provenance from the account Skill catalog and its install/removal publications. */
export function useSkillRegistryMembership(
  lifetime: ServerAccountScopeLifetime | null,
  references: readonly RegistrySkillReferenceV1[],
  presented: boolean,
): ReadonlySet<string> {
  const scope = lifetime?.scope;
  const enabled = useSkillFeatureEnabled(scope?.serverId);
  const requestedKey = contentKey([...new Set(references.map(registrySkillReferenceKeyV1))]);
  const requested = React.useMemo((): ReadonlySet<string> => new Set(JSON.parse(requestedKey) as string[]), [requestedKey]);
  const revisions = useStorage(state => state.settingsScope && areServerAccountScopesEqual(state.settingsScope, scope)
    ? state.artifactSkillRevisions : EMPTY_SKILL_REVISIONS, { settingsScope: true, artifactSkillRevisions: true });
  const unavailable = useStorage(state => areServerAccountScopesEqual(state.settingsScope, scope)
    ? state.artifactInventoryUnreadyCount : 0, { settingsScope: true, artifactInventoryUnreadyCount: true });
  const [snapshot, setSnapshot] = React.useState<Readonly<{ lifetime: ServerAccountScopeLifetime; keys: ReadonlySet<string> }> | null>(null);
  React.useEffect(() => {
    if (!scope || !lifetime?.isCurrent() || !presented || !enabled || requested.size === 0) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void withUiPromptLibraryArtifactStore(async (store, account) => {
      const keys = await readSkillRegistryMembershipV1(store, requested, signal);
      account.assertCurrent();
      if (signal.aborted || !lifetime.isCurrent()) return;
      setSnapshot(previous => previous?.lifetime === lifetime && keys.size === previous.keys.size
        && [...keys].every(key => previous.keys.has(key)) ? previous : { lifetime, keys });
    }, { serverId: scope.serverId, expectedAccountId: scope.accountId, signal }).catch(() => {
      // An unavailable read leaves the same Account's observed membership in place.
    });
    return () => controller.abort();
  }, [scope, lifetime, presented, enabled, requested, revisions, unavailable]);
  return snapshot && snapshot.lifetime === lifetime ? snapshot.keys : emptyMembership;
}

function contentKey(skills: readonly string[]): string {
  return JSON.stringify([...skills].sort());
}

/** Reuse the previous row object for an unchanged item, so memoised rows keep their identity. */
export function reconcileSkillLibraryItems<T extends Readonly<{ skillId: string }>>(
  previous: readonly T[],
  next: readonly T[],
): readonly T[] {
  const byId = new Map(previous.map((item) => [item.skillId, item]));
  let changed = previous.length !== next.length;
  const merged = next.map((item, index) => {
    const prior = byId.get(item.skillId);
    const kept =
      prior === item || (prior !== undefined && sameStrictJsonValue(prior, item)) ? prior : item;
    if (kept !== previous[index]) changed = true;
    return kept;
  });
  return changed ? merged : previous;
}

/** Project live skill rules and usage onto placed items in O(S + R) while preserving unchanged row identities. */
export function projectDisplayedSkillLibraryItems(
  placedItems: readonly SkillListItemV1[],
  rules: Readonly<{ rules: readonly (SkillListItemV1['rules'][number] & Readonly<{ skillId: string }>)[] }> | null | undefined,
  usage: Readonly<{ lastUsedAt: Readonly<Record<string, number>> }> | null | undefined,
): readonly SkillListItemV1[] {
  if (placedItems.length === 0) return placedItems;
  let rulesBySkillId: Map<string, SkillListItemV1['rules']> | null = null;
  if (rules) {
    rulesBySkillId = new Map();
    for (const rule of rules.rules) {
      const existing = rulesBySkillId.get(rule.skillId);
      if (existing) existing.push(rule);
      else rulesBySkillId.set(rule.skillId, [rule]);
    }
  }
  let changed = false;
  const next = placedItems.map((item) => {
    const current = rulesBySkillId ? (rulesBySkillId.get(item.skillId) ?? EMPTY_SKILL_RULES) : item.rules;
    const previousUse = item.lastUsedAt;
    const lastUsedAt = usage && Object.hasOwn(usage.lastUsedAt, item.skillId)
      ? usage.lastUsedAt[item.skillId] : undefined;
    const migratedFromContext = current.some(rule => isMigratedReachRuleIdV1(rule.id));
    if (
      (item.rules === current || (item.rules.length === current.length && sameStrictJsonValue(item.rules, current)))
      && previousUse === lastUsedAt
      && item.migratedFromContext === migratedFromContext
    ) {
      return item;
    }
    changed = true;
    const { lastUsedAt: _previousUse, ...withoutUse } = item;
    return {
      ...withoutUse,
      rules: current === EMPTY_SKILL_RULES ? [] : [...current],
      migratedFromContext,
      ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    };
  });
  return changed ? next : placedItems;
}

/**
 * The Skills library as `skills.list` returns it, through the mounted Action executor (one owner for
 * the list, the same projection agents and the CLI read). It re-reads changed skill content;
 * rules and usage project their existing scoped rows without reopening bodies.
 * Keeps the last-known list while reading and reports failures as `unavailable`, never empty.
 */
export function useSkillsLibrary(
  requestedScope?: ServerAccountScope | null,
  demand?: Readonly<{ enabled?: boolean; skillIds?: readonly string[] }>,
): SkillsLibrary {
  const enabled = demand?.enabled !== false;
  const activeScope = useAccountSettingsScope();
  const scope = requestedScope === undefined ? activeScope : requestedScope;
  const isFeatureEnabled = useSkillFeatureEnabled(scope?.serverId);
  const selectedIdsKey = demand?.skillIds === undefined ? null : contentKey([...new Set(demand.skillIds)]);
  const selectedIds = React.useMemo<readonly string[] | undefined>(() => selectedIdsKey === null ? undefined : JSON.parse(selectedIdsKey), [selectedIdsKey]);
  const scopeKey = scope ? `${scope.serverId}:${scope.accountId}${selectedIdsKey === null ? '' : `:skills:${selectedIdsKey}`}` : null;
  const { binding, ready } = useMountedActionExecution(scope);
  const accountLifetime = binding ? readServerAccountScopeOwnerLifetime(binding) : null;
  const readsActiveScope = areServerAccountScopesEqual(scope, activeScope);
  // Select the reference-stable revisions map so unrelated global store ticks stay O(1),
  // and narrow to exact skill ids whenever a targeted demand specifies `skillIds`.
  const artifactSkillRevisionsScope = React.useMemo<StorageSubscriptionScope | undefined>(
    () => (!readsActiveScope ? EMPTY_STORAGE_SCOPE : selectedIds ? { artifactSkillRevisions: selectedIds } : undefined),
    [readsActiveScope, selectedIds],
  );
  const artifactSkillRevisions = useStorage(state =>
    readsActiveScope ? state.artifactSkillRevisions : EMPTY_SKILL_REVISIONS, artifactSkillRevisionsScope);
  const sourceRevisions = React.useMemo<readonly string[]>(() => {
    if (!readsActiveScope) return emptyStrings;
    const list = selectedIds
      ? selectedIds.flatMap(id => artifactSkillRevisions[id] ? [artifactSkillRevisions[id]] : [])
      : Object.values(artifactSkillRevisions);
    return list.length <= 1 ? list : [...list].sort();
  }, [artifactSkillRevisions, readsActiveScope, selectedIds]);
  const sourceKey = React.useMemo(() => JSON.stringify(sourceRevisions), [sourceRevisions]);
  const inventoryUnreadyScope = React.useMemo<StorageSubscriptionScope | undefined>(
    () => (!readsActiveScope ? EMPTY_STORAGE_SCOPE : selectedIds ? { artifacts: selectedIds } : undefined),
    [readsActiveScope, selectedIds],
  );
  const inventoryUnreadyCount = useStorage(state => {
    if (!readsActiveScope) return 0;
    if (!selectedIds) return state.artifactInventoryUnreadyCount;
    let count = 0;
    for (let index = 0; index < selectedIds.length; index += 1) {
      if (state.artifacts[selectedIds[index]!]?.isDecrypted === false) count += 1;
    }
    return count;
  }, inventoryUnreadyScope);
  const inventoryReady = useStorage(
    state => readsActiveScope && selectedIds === undefined && state.isDataReady && isArtifactInventoryLoaded(state, SKILL_ARTIFACT_KINDS)
      && state.artifactInventoryUnreadyCount === 0,
    !readsActiveScope || selectedIds !== undefined ? EMPTY_STORAGE_SCOPE : undefined,
  );
  const inventoryComplete = inventoryReady && areServerAccountScopesEqual(scope, activeScope);
  const rules = usePromptLibraryCatalogSelection('skill-rules', readRules, scope, demand);
  const rulesError = usePromptLibraryCatalogSelection('skill-rules', readRulesError, scope, demand);
  const usage = usePromptLibraryCatalogSelection('skill-usage', readUsage, scope, demand);
  const folders = usePromptLibraryCatalogSelection('folders', readFolders, scope, demand);
  const declarations = useAppShellPluginUiDeclarationSources();
  const unreadableSourceCount = readsActiveScope ? inventoryUnreadyCount : 0;
  const selectedPluginIdentity = React.useMemo(() => createPluginSkillSourceIdentityPublication(selectedIds), [selectedIds]);
  const pluginRevision = !readsActiveScope ? EMPTY_PLUGIN_SKILL_SOURCE_IDENTITY : selectedIds === undefined
    ? declarations.skillSourceIdentity : selectedPluginIdentity.publish(declarations.projection);
  const pluginSourcesReady = !readsActiveScope || declarations.ready;
  // Reach and usage already have scoped publications below. Content reads depend on
  // membership and revisions; unknown membership is distinct from an empty inventory.
  const completedRead = React.useRef<Readonly<{ observationKey: string; unreadableSourceCount: number;
    sourceRevisions: readonly string[]; pluginRevision: PluginSkillSourceIdentity }> | null>(null);
  const readHeldSnapshot = () => scopeKey && selectedIds === undefined ? (lastKnown.get(scopeKey) ?? null) : null;
  const [state, setState] = React.useState<{
    scopeKey: string | null;
    snapshot: Snapshot | null;
    status: SkillsLibraryStatus;
    errorCode: string | null;
  }>(() => ({
    scopeKey,
    snapshot: readHeldSnapshot(),
    status: 'loading',
    errorCode: null,
  }));
  const [attempt, setAttempt] = React.useState(0);
  const retryDemand = React.useRef({ enabled, scopeKey });
  retryDemand.current = { enabled, scopeKey };
  const retry = React.useCallback(() => {
    if (!retryDemand.current.enabled || retryDemand.current.scopeKey !== scopeKey || !scope || !binding?.isCurrent()) return;
    fireAndForget(refreshPromptLibraryCatalog(scope), {
      tag: 'skillsLibrary.retry',
    });
    setAttempt((value) => value + 1);
  }, [scope, scopeKey, binding]);
  // skills.list refreshes unavailable rules through this same catalog owner.
  // Starting it on failure would reopen loading and cancel its own invocation.
  const canRead = enabled && Boolean(scopeKey) && ready && pluginSourcesReady && rulesError === null;
  const readKey = JSON.stringify([
    scopeKey,
    binding?.revision,
    sourceKey,
    attempt,
  ]);
  // A newly opaque possible bundle needs one current Action observation. A
  // stable unreadable count never retries a settled failure by itself. A row that
  // became readable (often opened by that same observation) is no new uncertainty.
  const observationKey = JSON.stringify([scopeKey, binding?.revision, attempt]);
  const observed = completedRead.current?.observationKey === observationKey
    && unreadableSourceCount <= completedRead.current.unreadableSourceCount;

  React.useEffect(() => {
    if (!scopeKey || !scope || !canRead || !accountLifetime) return;
    const held = readsActiveScope && selectedIds === undefined && attempt === 0 && state.status === 'loading'
      ? lastKnown.get(scopeKey) : undefined;
    if (held?.observation?.lifetime === accountLifetime
        && held.observation.sourceKey === sourceKey && held.observation.unreadableSourceCount === unreadableSourceCount
        && held.pluginRevision === pluginRevision && (!inventoryComplete || held.key === sourceKey)) {
      completedRead.current = { observationKey, unreadableSourceCount, sourceRevisions, pluginRevision };
      setState({ scopeKey, snapshot: held, status: 'ready', errorCode: null });
      return;
    }
    // The Action has already read complete membership. Partial sync may publish
    // those same headers later; only a new/changed or removed known row invalidates
    // that result. A complete inventory also proves exact membership.
    const completed = completedRead.current;
    if (completed?.observationKey === observationKey && unreadableSourceCount <= completed.unreadableSourceCount
        && completed.pluginRevision === pluginRevision && state.status === 'ready' && state.snapshot
        // A row that opened may be one the result still lists as unavailable.
        && (unreadableSourceCount === completed.unreadableSourceCount || state.snapshot.unavailableItems.length === 0)) {
      const published = new Set(sourceRevisions);
      const known = new Set(state.snapshot.items.filter(item => !isReadOnlySkillProvenanceV1(item.provenance))
        .map(item => `${item.skillId}@${item.revision}`));
      const unchanged = inventoryComplete ? state.snapshot.key === sourceKey && state.snapshot.pluginRevision === pluginRevision
        : state.snapshot.unavailableItems.length === 0 && sourceRevisions.every(revision => known.has(revision))
          && completed.sourceRevisions.every(revision => published.has(revision));
      if (unchanged) {
        completedRead.current = { observationKey, unreadableSourceCount, sourceRevisions, pluginRevision };
        // The next library to open compares its sources with this observation, so it must name the
        // inventory just proven unchanged, not the one known when the read started.
        if (selectedIds === undefined) setLastKnownSnapshot(scopeKey, { ...state.snapshot,
          observation: { lifetime: accountLifetime, sourceKey, unreadableSourceCount } });
        return;
      }
    }
    const controller = new AbortController();
    const scopeSnapshot = readHeldSnapshot();
    const snapshotForScope = (prev: typeof state) => prev.scopeKey === scopeKey ? prev.snapshot : scopeSnapshot;
    setState((prev) =>
      prev.scopeKey === scopeKey && prev.status === 'loading'
        ? prev
        : { scopeKey, snapshot: snapshotForScope(prev), status: 'loading', errorCode: null },
    );
    void (async () => {
      try {
        const read = readSkills(scope, sourceRevisions, pluginRevision, selectedIds);
        const result = await read.pending;
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setState((prev) => ({
            scopeKey,
            snapshot: snapshotForScope(prev),
            status: 'unavailable',
            errorCode: result.errorCode ?? 'library_unavailable',
          }));
          return;
        }
        const parsed = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.list'].parse(
          result.result,
        );
        const resultKey = parsed.unavailableItems?.length ? null : contentKey(parsed.items
          .filter(item => !isReadOnlySkillProvenanceV1(item.provenance))
          .map(item => `${item.skillId}@${item.revision}`));
        // A changed membership/revision during the cold read needs a fresh
        // observation. Never relabel an older response as the newer mutation.
        const knownRevisions = new Set(parsed.items.filter(item => !isReadOnlySkillProvenanceV1(item.provenance))
          .map(item => `${item.skillId}@${item.revision}`));
        // A picker has no observed inventory/declaration revision. Its complete
        // response may satisfy a mounted observer, but never a newer publication.
        const published = new Set(sourceRevisions);
        const sourceChanged = read.sourceKey !== sourceKey && (inventoryComplete ? resultKey !== sourceKey
          : sourceRevisions.some(revision => !knownRevisions.has(revision))
            || (read.sourceRevisions ?? []).some(revision => !published.has(revision)));
        if (!read.pluginSourcesCurrent() || read.pluginRevision !== null && read.pluginRevision !== pluginRevision
          || unreadableSourceCount > read.sourceUnreadyCount
          || unreadableSourceCount < read.sourceUnreadyCount && Boolean(parsed.unavailableItems?.length) || sourceChanged) {
          setAttempt(value => value + 1);
          return;
        }
        completedRead.current = { observationKey, unreadableSourceCount, sourceRevisions, pluginRevision };
        setState((prev) => {
          const previous =
            prev.scopeKey === scopeKey
              ? (prev.snapshot?.items ?? emptyItems)
              : emptyItems;
          const snapshot: Snapshot = {
            items: reconcileSkillLibraryItems(previous, parsed.items),
            unavailableItems: reconcileSkillLibraryItems(
              prev.scopeKey === scopeKey
                ? (prev.snapshot?.unavailableItems ?? emptyUnavailableItems)
                : emptyUnavailableItems,
              parsed.unavailableItems ?? emptyUnavailableItems,
            ),
            key: resultKey ?? sourceKey,
            pluginRevision,
            usageObservedSince: parsed.usageObservedSince ?? null,
            observation: { lifetime: accountLifetime, sourceKey, unreadableSourceCount },
          };
          if (selectedIds === undefined) setLastKnownSnapshot(scopeKey, snapshot);
          return { scopeKey, snapshot, status: 'ready', errorCode: null };
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const code =
          error &&
          typeof error === 'object' &&
          'code' in error &&
          typeof error.code === 'string'
            ? error.code
            : 'library_unavailable';
        setState((prev) => ({
          scopeKey,
          snapshot: snapshotForScope(prev),
          status: 'unavailable',
          errorCode: code,
        }));
      }
    })();
    return () => controller.abort();
  }, [scopeKey, canRead, sourceKey, readKey, observationKey, unreadableSourceCount, inventoryComplete, pluginRevision, accountLifetime]);

  const snapshot =
    state.scopeKey === scopeKey
      ? state.snapshot
      : readHeldSnapshot();
  const placedItems = React.useMemo(() => {
    if (!snapshot) return emptyItems;
    if (!folders) return snapshot.items;
    let changed = false;
    const next = snapshot.items.map((item) => {
      // The Action already resolved placement for the current Account. Reuse
      // that safe fallback while applying current private overrides/deletions.
      const folderId = isReadOnlySkillProvenanceV1(item.provenance) ? null
        : resolveArtifactOrganizationHeaderV1({ artifactId: item.skillId,
          organization: folders, header: { folderId: item.folderId }, owned: true }).folderId ?? null;
      if (item.folderId === folderId) return item;
      changed = true;
      return { ...item, folderId };
    });
    return changed ? next : snapshot.items;
  }, [snapshot, folders]);
  React.useEffect(() => {
    if (!scopeKey || !snapshot || placedItems === snapshot.items) return;
    setState(previous => {
      if (previous.scopeKey !== scopeKey || previous.snapshot !== snapshot) return previous;
      // Keep the admitted placement in the existing library projection, not
      // private folder names. Withdrawal must not resurrect its content-read id.
      const next = { ...snapshot, items: placedItems };
      if (selectedIds === undefined) setLastKnownSnapshot(scopeKey, next);
      return { ...previous, snapshot: next };
    });
  }, [scopeKey, snapshot, placedItems]);
  const displayedItems = React.useMemo(
    () => projectDisplayedSkillLibraryItems(placedItems, rules, usage),
    [placedItems, rules, usage],
  );
  const availableItems = React.useMemo(() => filterAvailableSkillLibraryItems(displayedItems, isFeatureEnabled),
    [displayedItems, isFeatureEnabled]);
  const status: SkillsLibraryStatus =
    rulesError !== null
      ? 'unavailable'
      : !pluginSourcesReady ? 'loading'
      : state.scopeKey === scopeKey
        ? state.status
        : 'loading';
  const errorCode =
    rulesError !== null
      ? rulesError
      : state.scopeKey === scopeKey ? state.errorCode : null;
  return React.useMemo(
    () => ({
      scope,
      status: status === 'loading' && snapshot ? 'ready' : status,
      items: availableItems,
      itemCount: snapshot === null ? null : availableItems.length,
      unavailableItems: snapshot?.unavailableItems ?? emptyUnavailableItems,
      stale:
        snapshot !== null && (status !== 'ready' || !observed || inventoryComplete
          && (snapshot.key !== sourceKey || snapshot.pluginRevision !== pluginRevision)),
      errorCode: status === 'unavailable' ? errorCode : null,
      usageObservedSince: skillUsageObservedSinceV1(usage),
      retry,
    }),
    [
      scope,
      status,
      snapshot,
      availableItems,
      sourceKey,
      pluginRevision,
      inventoryComplete,
      observed,
      errorCode,
      retry,
      usage,
    ],
  );
}
