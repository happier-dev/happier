import * as React from 'react';
import {
    InternalTaskCreateOutputSchema,
    InternalTaskReadOutputSchema,
    type InternalTaskPlanCreateAppliedSchema,
    type InternalTaskPlanCreateInputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import { buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectSessionDisplayNameSource, storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useSessionOwnedByViewer } from '@/components/sessions/shell/sessionViewStableSession';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { readSessionOwnTitle } from '@/utils/sessions/sessionUtils';

import { canSavePlanTasks, type PlanTaskSaveState } from './planTaskSaveState';

type PlanInput = ReturnType<typeof InternalTaskPlanCreateInputSchema.parse>['plan'];
type OfferedPlan = Readonly<Omit<PlanInput, 'copy' | 'tasks'> & {
    serverId?: string | null;
    tasks: Readonly<PlanInput['tasks']>;
    visible: boolean;
    /** The plan was answered. Another card or device may have saved its Tasks just before. */
    answered?: boolean;
}>;
type SavedPlanTasks = Pick<ReturnType<typeof InternalTaskPlanCreateAppliedSchema.parse>, 'jobTaskId' | 'tasks'>;
type ActionReply = ReturnType<typeof InternalTaskCreateOutputSchema.parse> | ReturnType<typeof InternalTaskReadOutputSchema.parse>;
type Presentation = Readonly<{ state: PlanTaskSaveState; saved?: SavedPlanTasks; openTaskId?: string }>;

const UNSAVED: Presentation = { state: { kind: 'unsaved' } };
const UNSURE: Presentation = { state: { kind: 'unsure' } };

function presentReply(reply: ActionReply | null, operation: 'lookup' | 'check' | 'save' | 'copy'): Presentation | null {
    if (reply?.status === 'plan_applied') {
        const { jobTaskId, tasks } = reply;
        const openTaskId = jobTaskId ?? tasks[0]?.taskId;
        return { state: { kind: 'saved', count: tasks.length }, saved: { jobTaskId, tasks }, openTaskId };
    }
    if (reply?.status === 'refused') {
        if (reply.reason === 'task_plan_changed' && 'jobTaskId' in reply) {
            return { state: { kind: 'changed' }, openTaskId: reply.jobTaskId };
        }
        if (reply.reason === 'task_plan_deleted') return { state: { kind: 'deleted' } };
        if (operation === 'lookup') return null;
        if (operation === 'check') return reply.reason === 'task_plan_not_saved' ? { state: { kind: 'absent' } } : UNSURE;
        return { state: { kind: 'refused', reason: reply.reason } };
    }
    return operation === 'lookup' ? null : UNSURE;
}

type Offer = {
    presented: Presentation;
    lookedUp?: 'open' | 'answered';
    lastWrite?: PlanInput;
    checkUnconfirmedTake?: () => Promise<boolean>;
    pending?: Promise<SavedPlanTasks | null>;
};

/** Presents the bound Account's Task-owner answers for the offer currently on the card. */
export function usePlanTaskSave({ sessionId, serverId, source: { kind, id }, title, tasks, visible, answered }: OfferedPlan) {
    const home = serverId ?? resolveServerIdForSessionIdFromLocalCache(sessionId);
    const { binding, executeValue, isCurrent, ready, resolution } = useMountedActionExecution(home);
    const inOwnSession = useSessionOwnedByViewer(tasks.length > 0 ? sessionId : null, home);
    const scope = resolution.kind === 'bound' ? resolution.scope : null;
    const accountId = scope?.accountId;
    const scopedServerId = scope?.serverId;

    // Include local Task ids since the writer returns a mapping for this particular offer.
    const offerKey = React.useMemo(() => JSON.stringify([home, scopedServerId, accountId, sessionId, kind, id, tasks]),
        [home, scopedServerId, accountId, sessionId, kind, id, tasks]);
    const offer = React.useMemo<Offer>(() => ({ presented: UNSAVED }), [offerKey]);
    const active = React.useRef<Offer | null>(null);
    React.useLayoutEffect(() => {
        active.current = offer;
        return () => { active.current = null; };
    }, [offer]);

    const [published, setPublished] = React.useState<{ offer: Offer; value: Presentation } | null>(null);
    const { state, saved = null, openTaskId } = published?.offer === offer ? published.value : UNSAVED;
    const publish = React.useCallback((value: Presentation) => {
        offer.presented = value;
        setPublished({ offer, value });
    }, [offer]);

    const readJobTitle = React.useCallback(() => {
        const lead = !title && scopedServerId ? selectSessionDisplayNameSource(storage.getState(), sessionId, scopedServerId) : null;
        return title || (lead && readSessionOwnTitle(lead)) || undefined;
    }, [sessionId, title, scopedServerId]);
    const makePlan = React.useCallback((copy = false): PlanInput => {
        const jobTitle = readJobTitle();
        return { sessionId, source: { kind, id }, tasks: [...tasks], ...(jobTitle ? { title: jobTitle } : {}), ...(copy ? { copy: true } : {}) };
    }, [sessionId, kind, id, tasks, readJobTitle]);

    const ask = React.useCallback(async (plan: PlanInput, read: boolean): Promise<ActionReply | null> => {
        try {
            return read
                ? InternalTaskReadOutputSchema.parse(await executeValue('tasks.internal.read', { plan }))
                : InternalTaskCreateOutputSchema.parse(await executeValue('tasks.internal.create', { plan },
                    { confirmed: true, retainEffectResult: true }));
        } catch {
            // The Task owner may have committed even when its reply could not be read.
            return null;
        }
    }, [executeValue]);

    React.useEffect(() => {
        const moment = answered ? 'answered' : 'open';
        if (!visible || !ready || tasks.length === 0 || offer.lookedUp === moment || offer.presented !== UNSAVED) return;
        offer.lookedUp = moment;
        void ask(makePlan(), true).then(reply => {
            if (active.current !== offer || !isCurrent() || offer.presented !== UNSAVED) return;
            const result = presentReply(reply, 'lookup');
            if (result) publish(result);
        });
    }, [visible, answered, ready, tasks.length, offer, ask, makePlan, isCurrent, publish]);

    const run = React.useCallback((operation: 'check' | 'save' | 'copy'): Promise<SavedPlanTasks | null> => {
        if (active.current !== offer || tasks.length === 0) return Promise.resolve(null);
        if (!binding || !isCurrent()) {
            if (operation === 'save' && !offer.pending && canSavePlanTasks(offer.presented.state)) publish({ state: { kind: 'refused', reason: 'task_scope_mismatch' } });
            return Promise.resolve(null);
        }
        if (offer.pending) return offer.pending;
        const { state, saved } = offer.presented;
        if (operation === 'save' && state.kind === 'saved') return Promise.resolve(saved ?? null);
        const allowed = operation === 'check' ? state.kind === 'unsure'
            : operation === 'copy' ? state.kind === 'changed' || state.kind === 'deleted'
                : canSavePlanTasks(state);
        if (!allowed) return Promise.resolve(null);

        // A Check after a lost copy reply must use that copy's input, including its copy bit.
        const plan = operation === 'copy' ? makePlan(true) : offer.lastWrite ?? makePlan();
        if (operation !== 'check') offer.lastWrite = plan;
        publish({ state: { kind: operation === 'check' ? 'checking' : 'saving' } });
        const account = readServerAccountScopeOwnerLifetime(binding);
        const pending = ask(plan, operation === 'check').then(async reply => {
            let result = presentReply(reply, operation) ?? UNSURE;
            if (operation === 'check' && result.saved && offer.checkUnconfirmedTake) {
                if (await offer.checkUnconfirmedTake()) offer.checkUnconfirmedTake = undefined;
                else result = UNSURE;
            }
            // Another offer or Account never gets this answer. Leaving the page keeps it, so a pressed Start still goes on.
            if ((active.current !== null && active.current !== offer) || !account.isCurrent()) return null;
            publish(result);
            return result.saved ?? null;
        }).finally(() => { offer.pending = undefined; });
        offer.pending = pending;
        return pending;
    }, [binding, offer, isCurrent, tasks.length, publish, ask, makePlan]);

    // Task pages show the App's own Account; a plan on another Home has none to open here.
    const appScope = useActiveServerAccountScope();
    const openHref = openTaskId && accountId && areServerAccountScopesEqual(appScope, scope)
        ? buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(openTaskId, accountId) }))
        : null;
    return {
        state, saved,
        /** Only the agent of the person's own Session can read and finish their Tasks. Elsewhere it gets neither them nor their addresses. */
        inOwnSession,
        openHref, jobTitle: readJobTitle(),
        save: React.useCallback(() => run('save'), [run]),
        check: React.useCallback(() => run('check'), [run]),
        saveAsNew: React.useCallback(() => run('copy'), [run]),
        markTakeUnconfirmed: React.useCallback((check: () => Promise<boolean>) => {
            if (active.current !== offer || !isCurrent()) return;
            offer.checkUnconfirmedTake = check;
            publish(UNSURE);
        }, [isCurrent, offer, publish]),
    };
}
