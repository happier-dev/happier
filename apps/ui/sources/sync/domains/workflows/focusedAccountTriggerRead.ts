import type { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { z } from 'zod/mini';

import { getStorage } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { listWorkflowTriggerPage } from './workflowTriggerActions';

type FocusedAccountTriggerResult = z.output<typeof WorkflowTriggerListResultV1Schema>;

type FocusedAccountTriggerInFlight = {
    promise: Promise<FocusedAccountTriggerResult>;
    controller: AbortController;
    subscribers: number;
    forceRefresh: boolean;
    readRevision: number;
    triggerRevision: unknown;
};

const ACCOUNT_ALL_REQUEST = { scope: 'account_all' } as const;
const focusedAccountTriggerInFlightByLifetime = new WeakMap<ServerAccountScopeLifetime, FocusedAccountTriggerInFlight>();

function resolveCanonicalFocusedLifetime(lifetime: ServerAccountScopeLifetime): ServerAccountScopeLifetime {
    const active = captureActiveServerAccountScopeLifetime();
    if (active?.isCurrent()
        && active.scope.accountId === lifetime.scope.accountId
        && areServerProfileIdentifiersEquivalent(active.scope.serverId, lifetime.scope.serverId)) {
        return active;
    }
    return lifetime;
}

/**
 * The one canonical focused-Account `account_all` trigger census read owner.
 * Coalesces concurrent readers onto one in-flight read per Account lifetime,
 * fences joins on readRevision and selectFocusedAccountTriggerRevision, and
 * defers last-subscriber aborts by one microtask so synchronous React re-runs
 * re-join without restarting from page 1.
 */
export function ensureFocusedAccountTriggerRead(
    lifetime: ServerAccountScopeLifetime,
    options?: Readonly<{ forceRefresh?: boolean; signal?: AbortSignal }>,
): Promise<FocusedAccountTriggerResult> {
    throwIfAborted(options?.signal);
    const canonicalLifetime = resolveCanonicalFocusedLifetime(lifetime);
    const forceRefresh = options?.forceRefresh === true;
    const state = getStorage().getState();
    if (!forceRefresh && state.hasSettledFocusedAccountTriggerRead(canonicalLifetime)) {
        const ids = state.workflowTriggerSetIdsByQuery.account_all ?? [];
        const sets = ids.flatMap(id => {
            const set = state.workflowTriggerSetsById[id];
            return set ? [set] : [];
        });
        return Promise.resolve({ sets });
    }

    const currentReadRevision = readHomeAccountReadRevision(canonicalLifetime.scope.serverId);
    const currentTriggerRevision = state.selectFocusedAccountTriggerRevision(state);
    const existing = focusedAccountTriggerInFlightByLifetime.get(canonicalLifetime);

    let inFlight: FocusedAccountTriggerInFlight;
    if (existing
        && existing.readRevision === currentReadRevision
        && existing.triggerRevision === currentTriggerRevision
        && (!forceRefresh || existing.forceRefresh)) {
        inFlight = existing;
        inFlight.subscribers += 1;
    } else {
        const controller = new AbortController();
        const retirement = canonicalLifetime.onRetire(() => {
            controller.abort();
            if (focusedAccountTriggerInFlightByLifetime.get(canonicalLifetime) === created) {
                focusedAccountTriggerInFlightByLifetime.delete(canonicalLifetime);
            }
        });
        const created: FocusedAccountTriggerInFlight = {
            controller,
            subscribers: 1,
            forceRefresh,
            readRevision: currentReadRevision,
            triggerRevision: currentTriggerRevision,
            promise: listWorkflowTriggerPage(ACCOUNT_ALL_REQUEST, {
                signal: controller.signal,
                accountLifetime: canonicalLifetime,
                retainFocusedSettlement: true,
            }),
        };
        focusedAccountTriggerInFlightByLifetime.set(canonicalLifetime, created);
        created.promise.finally(() => {
            retirement.dispose();
            if (focusedAccountTriggerInFlightByLifetime.get(canonicalLifetime) === created) {
                focusedAccountTriggerInFlightByLifetime.delete(canonicalLifetime);
            }
        }).catch(() => {});
        inFlight = created;
    }

    const signal = options?.signal;
    if (!signal) return inFlight.promise;

    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        inFlight.subscribers -= 1;
        if (inFlight.subscribers <= 0) {
            queueMicrotask(() => {
                if (inFlight.subscribers <= 0) {
                    inFlight.controller.abort();
                    if (focusedAccountTriggerInFlightByLifetime.get(canonicalLifetime) === inFlight) {
                        focusedAccountTriggerInFlightByLifetime.delete(canonicalLifetime);
                    }
                }
            });
        }
    };
    signal.addEventListener('abort', release, { once: true });
    return inFlight.promise.finally(() => {
        signal.removeEventListener('abort', release);
    });
}
