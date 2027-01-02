import { useCallback } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { PlanStepAgentV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { PlanStepAssignment } from './planStepAssignments';

type PlanDraft = Readonly<{
    stepAgents?: ReadonlyMap<string, PlanStepAgentV1 | PlanStepAssignment>;
    workflow?: WorkflowEditorDraft;
}>;
type PlanDrafts = ReadonlyMap<string, PlanDraft>;
type PlanDraftVersion = number | readonly [requestId: string, createdAt?: number | null];

const drafts = new WeakMap<ServerAccountScopeLifetime, StoreApi<PlanDrafts>>();
const emptyDrafts = createStore<PlanDrafts>(() => new Map());

function accountDrafts(account: ServerAccountScopeLifetime) {
    const existing = drafts.get(account);
    if (existing) return existing;
    const store = createStore<PlanDrafts>(() => new Map());
    drafts.set(account, store);
    account.onRetire(() => store.setState(new Map(), true));
    return store;
}

export function usePlanDraft<Field extends keyof PlanDraft>(
    account: ServerAccountScopeLifetime | null | undefined,
    address: string | undefined,
    field: Field,
    version?: PlanDraftVersion,
) {
    const store = account ? accountDrafts(account) : emptyDrafts;
    const key = JSON.stringify([address, version]);
    const value = useStore(store, plans => plans.get(key)?.[field]);
    const update = useCallback((change: (previous: PlanDraft[Field]) => PlanDraft[Field]) => {
        if (!account?.isCurrent()) return;
        store.setState(plans => {
            const previous = plans.get(key);
            const next = change(previous?.[field]);
            return next === previous?.[field] ? plans : new Map(plans).set(key, { ...previous, [field]: next });
        }, true);
    }, [account, field, key, store]);
    return [value, update] as const;
}
