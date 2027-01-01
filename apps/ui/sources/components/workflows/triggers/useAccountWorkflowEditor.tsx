import * as React from 'react';
import type { View } from 'react-native';
import { AutomationTriggerIdSchema, type AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowResolvedInputsV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import {
    addWorkflowTrigger,
    listWorkflowTriggerSets,
    readHostedPushEditRefusal,
    removeWorkflowTrigger,
    reviewWorkflowTriggerSet,
    updateWorkflowTrigger,
    withdrawWorkflowEnvironmentSchedule,
    writeAccountTriggerEnabled,
} from '@/sync/domains/workflows/workflowTriggerActions';
import { readWorkflowTriggerWebhookRefusal, WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';

import { accountTriggerRemoval, readRecurringDataViewDelivery, type AccountTriggerRow } from './accountTriggerRows';
import { describeWorkflowTriggerUnavailableSource, isWorkflowTriggerSourceGone } from './sessionTriggerGroups';
import { buildTriggerDefinition, readTriggerWhen, readWorkflowTriggerSetForm, type TriggerWhenValue } from './sessionTriggerForm';
import { useTriggerThenOptions } from './useTriggerThenOptions';
import { useOpenTriggerAsWorkflow } from './useOpenTriggerAsWorkflow';
import type { useWorkflowTriggerSets } from './useWorkflowTriggerSets';
import { resolveTriggerEditorHref, type TriggerEditorIntent } from './triggerEditorDestination';

export type AccountWorkflowEditorOpenState = Readonly<{
    set: WorkflowTriggerSetV1;
    triggerId: AccountTriggerRow['triggerId'];
    anchor: React.RefObject<View | null>;
    refusal?: string;
    pushAskOnly?: true;
    /** The refusal is that its computer, folder or file can't be used now: it can still be turned off, on and removed. */
    sourceUnavailable?: true;
    history?: boolean;
}>;

const LazyAccountTriggerEditorPopover = retryableLazy(() =>
    import('./AccountTriggersSection').then((m) => ({ default: m.AccountTriggerEditorPopover })),
);

/**
 * Lightweight Account Workflow editor controller for Library & Column rows.
 * Keeps AccountTriggersSection, TriggerPopover, DeploymentPushTriggerFields, and WorkflowTriggerRunHistory
 * off the cold `/workflows` bundle until a person opens a trigger's popover.
 */
export function useAccountWorkflowEditor(props: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime | null;
    read: Pick<ReturnType<typeof useWorkflowTriggerSets>, 'sets' | 'retry' | 'attachedPage'>
        & Partial<Pick<ReturnType<typeof useWorkflowTriggerSets>, 'acknowledge'>>;
    /** A selected Session attachment can arrive before its admitted lifetime page. */
    lifetimeSessionId?: string;
    /** Callers that do not render workflow target titles while popovers are closed pass `false`. */
    titlesEnabled?: boolean;
}>) {
    const router = useRouter();
    const { sets, retry: refresh, attachedPage, acknowledge } = props.read;
    const captureLifetime = () => props.accountLifetime === undefined
        ? captureActiveServerAccountScopeLifetime() : props.accountLifetime;
    const actionOptions = props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime };
    const reconcileWrite = React.useCallback((written?: WorkflowTriggerSetV1) => {
        if (attachedPage !== undefined || !written) {
            refresh();
            return;
        }
        const activeScope = captureActiveServerAccountScopeLifetime()?.scope ?? null;
        const isFocused = props.accountLifetime === undefined || Boolean(
            props.accountLifetime && activeScope
            && areServerAccountScopesEqual(props.accountLifetime.scope, activeScope),
        );
        if (isFocused) {
            // Focused Account writes already applied their canonical receipt in `callTriggerAction`.
            return;
        }
        if (acknowledge) {
            acknowledge(written);
            return;
        }
        refresh();
    }, [attachedPage, props.accountLifetime, acknowledge, refresh]);
    // History is the open settings' pushed page (the same shell, popover or sheet), so it opens where the person is.
    const [open, setOpen] = React.useState<AccountWorkflowEditorOpenState | null>(null);
    const thenOptions = useTriggerThenOptions({
        ...actionOptions,
        libraryEnabled: open !== null,
        ...(props.titlesEnabled === undefined ? {} : { titlesEnabled: props.titlesEnabled }),
        sets,
        attachedPage: props.read.attachedPage,
    });
    const openTriggerAsWorkflow = useOpenTriggerAsWorkflow(props.accountLifetime);
    const pendingAddition = React.useRef<Readonly<{
        draft: Parameters<typeof addWorkflowTrigger>[0];
        scope: ServerAccountScopeLifetime['scope'] | undefined;
        triggerId: AutomationTriggerId;
    }> | null>(null);
    const add = React.useCallback(async (
        request: Parameters<typeof addWorkflowTrigger>[0],
        accountLifetime: ServerAccountScopeLifetime | null | undefined,
        context?: NonNullable<Parameters<typeof addWorkflowTrigger>[1]>['context'],
        draft = request,
    ) => {
        const scope = (accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime)?.scope;
        const previous = pendingAddition.current;
        const addition = previous && areServerAccountScopesEqual(previous.scope, scope)
            && sameStrictJsonValue(previous.draft, draft, { omitUndefinedObjectMembers: true })
            ? previous : { draft, scope, triggerId: AutomationTriggerIdSchema.parse(randomUUID()) };
        pendingAddition.current = addition;
        const write = await addWorkflowTrigger(request, {
            accountLifetime,
            newTriggerId: addition.triggerId,
            ...(context === undefined ? {} : { context }),
        });
        if (pendingAddition.current === addition) pendingAddition.current = null;
        reconcileWrite(write.set);
        return write;
    }, [reconcileWrite]);
    const readSet = async (automationId: string) => {
        const held = sets.find(candidate => candidate.automationId === automationId);
        if (held) return held;
        // A selected Session row only needs its trigger set. The full Session view also reads pull request links.
        if (props.lifetimeSessionId) {
            const scoped = (await listWorkflowTriggerSets({ lifetimeSession: { sessionId: props.lifetimeSessionId }, automationId }, actionOptions))
                .find(candidate => candidate.automationId === automationId);
            if (scoped) return scoped;
        }
        const set = (await listWorkflowTriggerSets({ automationId }, actionOptions)).find(candidate => candidate.automationId === automationId);
        if (!set) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
        return set;
    };
    const [pending, setPending] = React.useState<ReadonlySet<string>>(() => new Set());
    const withdraw = useEventCallback(async (
        row: Parameters<typeof withdrawWorkflowEnvironmentSchedule>[0],
        operation: Parameters<typeof withdrawWorkflowEnvironmentSchedule>[1],
    ) => {
        const lifetime = captureLifetime();
        if (!lifetime?.isCurrent() || pending.has(row.automationId)) return;
        setPending((current) => new Set(current).add(row.automationId));
        try {
            if (operation === 'remove' && !await Modal.confirm(t('workflows.triggers.row.removeTrigger'), undefined, {
                confirmText: t('common.remove'),
                destructive: true,
            })) return;
            if (!lifetime.isCurrent()) return;
            await withdrawWorkflowEnvironmentSchedule(row, operation, lifetime);
            if (lifetime.isCurrent()) reconcileWrite();
        } catch (error) {
            if (lifetime.isCurrent()) {
                if (error instanceof WorkflowActionError
                    && (error.code === 'currentness_conflict' || error.code === 'workflow_outcome_unresolved')) reconcileWrite();
                void Modal.alert(t('workflows.triggers.section.saveFailed'), formatWorkflowProblemMessage(error));
            }
        } finally {
            setPending((current) => { const next = new Set(current); next.delete(row.automationId); return next; });
        }
    });
    const openRow = useEventCallback(async (row: Pick<AccountTriggerRow, 'automationId' | 'triggerId'> & Partial<Pick<AccountTriggerRow, 'legacy'>>,
        anchor: React.RefObject<View | null>, intent?: TriggerEditorIntent) => {
        const lifetime = captureLifetime();
        let set: WorkflowTriggerSetV1;
        try {
            set = await readSet(row.automationId);
        } catch (error) {
            if (!lifetime?.isCurrent()) return;
            if (row.triggerId !== null && error instanceof WorkflowActionError
                && (error.code === 'content_unavailable' || error.code === 'source_unavailable')) {
                void Modal.alert(t('workflows.triggers.legacy.notAvailable'));
            } else {
                void Modal.alert(t('workflows.triggers.section.saveFailed'), formatWorkflowProblemMessage(error));
            }
            return;
        }
        if (!lifetime?.isCurrent()) return;
        if (row.triggerId !== null && !set.triggers.some(trigger => trigger.id === row.triggerId)) {
            void Modal.alert(t('workflows.triggers.legacy.notAvailable'));
            return;
        }
        if (isWorkflowTriggerSourceGone(set)) {
            // A Broker may still start this one.
            if (set.turnOffPending && !set.contentLost) setOpen({ set, triggerId: row.triggerId, anchor, refusal: t('workflows.triggers.custody.turnOffPending.reason') });
            else if (intent !== undefined) setOpen({ set, triggerId: row.triggerId, anchor, refusal: t('workflows.triggers.legacy.notAvailable') });
            else void remove(row);
            return;
        }
        const refusal = await readHostedPushEditRefusal(set, row.triggerId, lifetime);
        if (!lifetime.isCurrent()) return;
        const approvalPresentation = refusal ? { pushAskOnly: true as const } : {};
        if (intent === 'history' && row.triggerId !== null) {
            setOpen({ set, triggerId: row.triggerId, anchor, history: true, ...approvalPresentation });
            return;
        }
        const unavailable = describeWorkflowTriggerUnavailableSource(set);
        if (unavailable !== null) {
            setOpen({ set, triggerId: row.triggerId, anchor, refusal: unavailable, sourceUnavailable: true });
            return;
        }
        if (set.legacy?.lockedReason === 'review_required') {
            if (pending.has(set.automationId)) return;
            const reviewLifetime = captureLifetime();
            setPending((current) => new Set(current).add(set.automationId));
            try {
                const reviewed = await reviewWorkflowTriggerSet(set.automationId, actionOptions);
                if (!reviewLifetime?.isCurrent()) return;
                if (readWorkflowTriggerSetForm(reviewed, row.triggerId) === null) {
                    setOpen({ set: reviewed, triggerId: row.triggerId, anchor, refusal: t('workflows.triggers.legacy.changeUnavailable') });
                    return;
                }
                setOpen({ set: reviewed, triggerId: row.triggerId, anchor });
            } catch (error) {
                if (reviewLifetime?.isCurrent()) setOpen({ set, triggerId: row.triggerId, anchor, refusal: formatWorkflowProblemMessage(error) });
            } finally {
                setPending((current) => { const next = new Set(current); next.delete(set.automationId); return next; });
            }
            return;
        }
        if (readRecurringDataViewDelivery(set)?.id === row.triggerId) {
            setOpen({ set, triggerId: row.triggerId, anchor });
            return;
        }
        if (readWorkflowTriggerSetForm(set, row.triggerId) === null) {
            setOpen({ set, triggerId: row.triggerId, anchor, refusal: t('workflows.triggers.legacy.changeUnavailable') });
            return;
        }
        setOpen({ set, triggerId: row.triggerId, anchor, ...approvalPresentation });
    });
    /** A trigger whose Workflow is gone offers only this; `triggerId: null` is the whole retained set. */
    const remove = useEventCallback(async (row: Pick<AccountTriggerRow, 'automationId' | 'triggerId'>) => {
        if (pending.has(row.automationId)) return;
        setPending((current) => new Set(current).add(row.automationId));
        try {
            const lifetime = captureLifetime();
            const set = await readSet(row.automationId);
            if (!lifetime?.isCurrent()) return;
            // The Action owns the confirmation; declining it leaves the row and says nothing.
            const receipt = await removeWorkflowTrigger(accountTriggerRemoval(set, row.triggerId), actionOptions);
            reconcileWrite();
            publishWorkflowTriggerPostWriteFailure(receipt, { set, triggerId: row.triggerId });
        } catch (error) {
            if (error instanceof WorkflowActionError && error.rawCode === 'approval_canceled') return;
            void Modal.alert(t('workflows.triggers.section.saveFailed'), formatWorkflowProblemMessage(error));
        } finally {
            setPending((current) => { const next = new Set(current); next.delete(row.automationId); return next; });
        }
    });
    const toggle = useEventCallback(async (
        row: Pick<AccountTriggerRow, 'automationId' | 'triggerId'>,
        next: boolean,
        editWhen?: (when: TriggerWhenValue) => TriggerWhenValue | null,
    ) => {
        if (pending.has(row.automationId)) return;
        setPending((current) => new Set(current).add(row.automationId));
        const lifetime = captureLifetime();
        let eventWorkflowId: string | undefined;
        try {
            const set = await readSet(row.automationId);
            if (set.legacy?.lockedReason === 'review_required') return;
            if (set.legacy && !await Modal.confirm(t('workflows.triggers.legacy.editNotice'),
                t('workflows.triggers.legacy.conversionBoundary'), {
                    confirmText: t(next ? 'workflows.triggers.popover.turnOn' : 'workflows.triggers.popover.turnOff'),
                })) return;
            if (!lifetime?.isCurrent()) return;
            if (next && set.hostedDataViewArtifactId) {
                const triggerId = row.triggerId ?? (set.triggers.length === 1 ? set.triggers[0]?.id : undefined);
                if (!triggerId) throw new WorkflowActionError({ rawCode: 'data_view_rearm_required', message: 'data_view_rearm_required' });
                const { newHostedDataViewAutomationDraft, renewHostedDataViewAutomation } =
                    await import('@/sync/domains/workflows/hostedDataViewAutomation');
                const controller = new AbortController();
                const retirement = lifetime.onRetire(() => controller.abort());
                try {
                    if (await renewHostedDataViewAutomation({ automationId: set.automationId, artifactId: set.hostedDataViewArtifactId, triggerId },
                        newHostedDataViewAutomationDraft(set.hostedDataViewArtifactId), { accountLifetime: lifetime, signal: controller.signal }, true)) {
                        reconcileWrite();
                    }
                } finally {
                    retirement.dispose();
                }
                return;
            }
            let write;
            if (editWhen) {
                const trigger = set.triggers.find(candidate => candidate.id === row.triggerId);
                const when = trigger && readTriggerWhen(trigger);
                const edited = when && editWhen(when);
                const definition = edited && buildTriggerDefinition({ when: edited, enabled: next, sessionId: null });
                if (!trigger || !definition) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
                const { enabled, ...replacement } = definition;
                write = edited === when
                    ? await writeAccountTriggerEnabled(set, row.triggerId, next, props.accountLifetime)
                    : await updateWorkflowTrigger({ automationId: set.automationId, triggerId: trigger.id, expectedRevision: set.revision,
                        patch: { enabled, trigger: replacement } }, { accountLifetime: lifetime });
            } else {
                if (next && set.target?.kind === 'workflow'
                    && set.triggers.some(trigger => trigger.id === row.triggerId && trigger.kind === 'pluginEvent')) {
                    eventWorkflowId = set.target.ref;
                }
                write = await writeAccountTriggerEnabled(set, row.triggerId, next, props.accountLifetime);
            }
            reconcileWrite(write.set);
            publishWorkflowTriggerPostWriteFailure(write);
            const refusal = readWorkflowTriggerWebhookRefusal(write);
            if (refusal) throw refusal;
        } catch (error) {
            const title = t('workflows.triggers.section.saveFailed');
            const message = formatWorkflowProblemMessage(error);
            const failure = error instanceof WorkflowActionError ? error.failure : null;
            if (eventWorkflowId && lifetime?.isCurrent() && failure?.errorCode === 'invalid_input'
                && failure.details?.code === 'invalid_trigger_target'
                && failure.details.issues?.some(issue => issue.code === 'missing_required_input')) {
                const openEditor = await Modal.confirm(title, message, { confirmText: t('workflows.run.editWorkflow') });
                if (openEditor && lifetime.isCurrent()) {
                    router.push(resolveTriggerEditorHref({ workflowDefinitionId: eventWorkflowId, serverId: lifetime.scope.serverId }));
                }
                return;
            }
            void Modal.alert(title, message);
        } finally {
            setPending((current) => { const next = new Set(current); next.delete(row.automationId); return next; });
        }
    });
    /** Change only what a row's Workflow starts with; its trigger and the rest of its setup stay. */
    const changeInputs = useEventCallback(async (
        row: Pick<AccountTriggerRow, 'automationId'>,
        change: (inputs: NonNullable<WorkflowTriggerSetV1['context']>['inputs']) => WorkflowResolvedInputsV1,
    ): Promise<boolean> => {
        if (pending.has(row.automationId)) return false;
        setPending((current) => new Set(current).add(row.automationId));
        try {
            const lifetime = captureLifetime();
            const set = await readSet(row.automationId);
            if (!lifetime?.isCurrent()) return false;
            const write = await updateWorkflowTrigger({ automationId: set.automationId, expectedRevision: set.revision,
                patch: { inputs: change(set.context?.inputs) } }, { accountLifetime: lifetime });
            reconcileWrite(write.set);
            publishWorkflowTriggerPostWriteFailure(write);
            return true;
        } catch (error) {
            void Modal.alert(t('workflows.triggers.section.saveFailed'), formatWorkflowProblemMessage(error));
            return false;
        } finally {
            setPending((current) => { const next = new Set(current); next.delete(row.automationId); return next; });
        }
    });
    const popover = open === null ? null : (
        <React.Suspense fallback={null}>
            <LazyAccountTriggerEditorPopover
                open={open}
                setOpen={setOpen}
                sets={sets}
                workflowOptions={thenOptions.workflowOptions}
                accountLifetime={props.accountLifetime}
                refresh={reconcileWrite}
                toggle={toggle}
                openTriggerAsWorkflow={openTriggerAsWorkflow}
            />
        </React.Suspense>
    );
    return React.useMemo(() => ({
        pending, open: openRow, add, remove, toggle, changeInputs, withdraw, popover,
        resolveWorkflowTitle: thenOptions.resolveWorkflowTitle,
        isWorkflowTitlePending: thenOptions.isWorkflowTitlePending,
    }), [pending, openRow, add, remove, toggle, changeInputs, withdraw, popover, thenOptions.resolveWorkflowTitle, thenOptions.isWorkflowTitlePending]);
}
