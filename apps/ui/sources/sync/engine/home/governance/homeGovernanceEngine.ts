import { HomeGovernanceProjectionV1AnswerSchema } from '@happier-dev/protocol/home/governance/projection';

import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { queryHomeGovernanceAction } from '@/sync/ops/home/homeGovernanceActionExecution';
import {
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import {
    createScopedSnapshotLoader,
    type ScopedLoadTarget,
} from '@/sync/engine/scope/scopedSnapshotLoader';
import {
    applyHomeGovernanceFailure,
    applyHomeGovernanceProjection,
    beginHomeGovernanceLoad,
    clearHomeGovernanceSnapshotsForServer,
    getHomeGovernanceSnapshot,
    invalidateHomeGovernanceSnapshot,
    invalidateHomeGovernanceSnapshotsForServer,
    type HomeGovernanceSnapshotError,
} from '@/sync/store/home/governance/homeGovernanceSnapshots';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { getHomeGovernanceEligibilitySnapshot } from '@/sync/store/home/governance/homeGovernanceEligibilitySnapshots';
import { refreshHomeGovernanceEligibility } from './homeGovernanceEligibilityEngine';
import { isHomeAdministrationAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

/**
 * Home governance loading.
 *
 * This module owns only *what* a governance read is and how its outcome is
 * published. *When* to read — first observation, Account-change wake, explicit
 * retry — belongs to the shared scoped-snapshot loader, so governance and Teams
 * cannot drift into two freshness policies.
 */

type HomeGovernanceTarget = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope }>;

function targetFor(scope: ServerAccountScope): HomeGovernanceTarget {
    return { key: serverAccountScopeKeySuffix(scope), serverId: scope.serverId, scope };
}

/**
 * A transport answer becomes a retry-facing store error. `conflict` cannot arise
 * from this read-only projection; it is reported as `unknown` rather than
 * silently reinterpreted as a denial.
 */
function toSnapshotError(failure: HomeActionFailure): HomeGovernanceSnapshotError {
    // Setup-required is a typed recovery state, but it also withdraws any
    // retained administration projection. Classifying it as authoritative at
    // this domain boundary prevents Refresh from briefly revealing obsolete
    // roles or policy after the error itself is cleared for the next load.
    if (failure.code === 'home_governance_setup_required') {
        return { kind: 'forbidden', retryable: false, code: failure.code };
    }
    const kind: HomeGovernanceSnapshotError['kind'] = failure.kind === 'conflict' || failure.kind === 'outcome_unknown'
        ? 'unknown'
        : failure.kind;
    return { kind, retryable: failure.retryable, code: failure.code };
}

/** The Home's own refusal, as eligibility reports it: settled until a wake, an invalidation or a retry asks again. */
const NOT_ADMINISTERED_HERE: HomeGovernanceSnapshotError = { kind: 'forbidden', retryable: false, code: 'home_governance_forbidden' };

type OwnershipDemand = 'administration_with_ownership';
const ownershipObservers = new Map<string, number>();
const baseReads = new Set<string>();
const ownershipAnswers = new Set<string>();

/** Overview may use the roster fallback only after the Home answers its ownership request. */
export function readHomeGovernanceOwnership(scope: ServerAccountScope): true | HomeGovernanceSnapshotError | null {
    const snapshot = getHomeGovernanceSnapshot(scope);
    if (!snapshot?.data) return null;
    if (ownershipAnswers.has(targetFor(scope).key)) return true;
    return snapshot.error;
}

const loader = createScopedSnapshotLoader<HomeGovernanceTarget>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ key, scope }, loadContext) => {
        beginHomeGovernanceLoad(scope);
        // The Home's eligibility answer says whether this read would serve this Account (the server decides both with
        // one check), so an Account that does not administer the Home is not sent a read whose answer is a refusal.
        await refreshHomeGovernanceEligibility(scope).catch(() => undefined);
        if (loadContext.signal.aborted) return;
        const eligibility = getHomeGovernanceEligibilitySnapshot(scope);
        if (eligibility?.status !== 'ready' || eligibility.data?.homeAdministration !== true) {
            applyHomeGovernanceFailure({ scope, error: eligibility?.status === 'ready' || !eligibility?.error
                ? NOT_ADMINISTERED_HERE : eligibility.error });
            return;
        }
        const read = (input: Readonly<{ projection?: 'administration_with_ownership' }>) => queryHomeGovernanceAction({
            scope,
            actionId: 'home.governance.get',
            input,
            parse: value => HomeGovernanceProjectionV1AnswerSchema.safeParse(value),
            signal: loadContext.signal,
            isCurrent: loadContext.isCurrent,
        });
        // Decided as the request is sent, with no await before `baseReads` records it: an Overview that opened while
        // eligibility was pending is served by this read, and one that opens after it is sent gets the trailing pass.
        const withOwnership = ownershipObservers.has(key);
        if (!withOwnership) baseReads.add(key);
        let result = await read(withOwnership ? { projection: 'administration_with_ownership' } : {})
            .finally(() => baseReads.delete(key));
        if (withOwnership && result.kind === 'failed' && result.failure.code === 'invalid_home_input' && !loadContext.signal.aborted) {
            result = await read({});
        }
        if (loadContext.signal.aborted) return;
        if (result.kind === 'succeeded') {
            if (withOwnership) ownershipAnswers.add(key);
            else ownershipAnswers.delete(key);
            applyHomeGovernanceProjection({
                scope,
                projection: result.value,
                observedAt: Date.now(),
                current: loadContext.isCurrent(),
            });
            return;
        }
        applyHomeGovernanceFailure({ scope, error: toSnapshotError(result.failure) });
    },
    shouldLoadOnObserve: ({ key, scope }) => {
        const current = getHomeGovernanceSnapshot(scope);
        if (!current) return true;
        if (current.stale) return true;
        // A settled non-retryable refusal (e.g. owner setup required) is the Home's answer until a wake, an
        // invalidation or an explicit retry asks again; another observer mounting is not new information.
        if (current.status === 'error' && current.error?.retryable === false) return false;
        if (ownershipObservers.has(key) && current.data?.capabilities.manageAccounts && !ownershipAnswers.has(key)) return true;
        return current.data === null && current.status !== 'loading';
    },
    invalidateServer: (serverId) => {
        invalidateHomeGovernanceSnapshotsForServer(serverId);
    },
    invalidateTarget: ({ scope }) => {
        invalidateHomeGovernanceSnapshot(scope);
    },
    matchesWake: isHomeAdministrationAccountChange,
    onCredentialMutation: (event, { key, scope }) => {
        ownershipAnswers.delete(key);
        clearHomeGovernanceSnapshotsForServer(scope.serverId);
        return event.kind === 'credentials_set';
    },
});

/**
 * Registers a live consumer of one exact Home and Account. Returns the release
 * for the consumer's unmount.
 */
export function observeHomeGovernance(scope: ServerAccountScope, demand?: OwnershipDemand): () => void {
    const target = targetFor(scope);
    if (!demand) return loader.observe(target);
    const previous = ownershipObservers.get(target.key) ?? 0;
    ownershipObservers.set(target.key, previous + 1);
    const release = loader.observe(target);
    // Same-turn observers share the first read. A base request already sent to the
    // Home needs a trailing pass to satisfy the new Overview demand.
    if (previous === 0 && baseReads.has(target.key)) void loader.invalidate(target).catch(() => {});
    return () => {
        const remaining = (ownershipObservers.get(target.key) ?? 1) - 1;
        if (remaining === 0) ownershipObservers.delete(target.key);
        else ownershipObservers.set(target.key, remaining);
        release();
    };
}

/** Explicit retry from a surface. Coalesces with an in-flight load. */
export async function refreshHomeGovernanceSnapshot(scope: ServerAccountScope): Promise<void> {
    await loader.refresh(targetFor(scope));
}

/** An accepted mutation withdraws currentness before revalidating the retained projection. */
export async function invalidateHomeGovernance(scope: ServerAccountScope): Promise<void> {
    await loader.invalidate(targetFor(scope));
}

/** Test-only reset of the engine's observation and single-flight state. */
export function resetHomeGovernanceEngineForTests(): void {
    loader.resetForTests();
    ownershipObservers.clear();
    baseReads.clear();
    ownershipAnswers.clear();
}
