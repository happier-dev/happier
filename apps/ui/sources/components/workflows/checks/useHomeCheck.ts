import * as React from 'react';

import { refreshPausedTriggerPermission } from '@/components/settings/account/standingPermissions/pausedPermissions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { deriveWorkflowObservationTriggerIdentityV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { newHostedDataViewAutomationDraft, readHostedDataViewScheduleEdit, renewHostedDataViewAutomation, saveHostedDataViewAutomation } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';

import { readHomeCheckLookEdit, saveHomeCheckLook, type HomeCheckLookEdit } from './homeCheckLook';
import { buildHomeCheckWrite, isCheckOn, openHomeCheck, type ViewCheckRecord } from './viewCheck';
import type { AnalyticsViewSeriesInputV1 } from '@happier-dev/database-protocol/v1';

type HomeRecord = Extract<ViewCheckRecord, { looker: 'home' }>;
type HomeWrite = Extract<ReturnType<typeof buildHomeCheckWrite>, { ready: true }>;

/** Opens the saved check before editing. Null while it is read; details that need a different editor become `other`. */
export function useOpenedHomeCheck(record: ViewCheckRecord | null, artifactId: string, lifetime: ServerAccountScopeLifetime | null): ViewCheckRecord | null {
    const [opened, setOpened] = React.useState<ViewCheckRecord | null>(null);
    const sealed = record?.kind === 'sealed' ? record : null;
    const latest = React.useRef(sealed);
    latest.current = sealed;
    const automationId = sealed?.set.automationId;
    const revision = sealed?.set.revision;
    React.useEffect(() => {
        const current = latest.current;
        if (!current || !lifetime?.isCurrent()) return;
        const { set, triggerId } = current;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const settle = (next: ViewCheckRecord) => { if (!controller.signal.aborted) setOpened(next); };
        const other = { kind: 'other', set, triggerId } as const;
        void readHostedDataViewScheduleEdit({ automationId: set.automationId, triggerId, artifactId }, { accountLifetime: lifetime, signal: controller.signal })
            .then(saved => {
                const check = saved.delivery ? openHomeCheck(set, saved.delivery) : null;
                settle(check && saved.kind === 'rearm_required' ? { ...check, rearm: { name: saved.name } } : check ?? other);
            }, () => settle(other));
        return () => { retirement.dispose(); controller.abort(); };
    }, [automationId, revision, artifactId, lifetime]);
    if (!sealed) return record;
    return opened?.set.automationId === automationId && opened?.set.revision === revision ? opened : null;
}

/** What saving would change about a check the Home already makes: nothing, only whether it runs, its rule, or that it now starts an Agent. */
export function readHomeCheckChange(record: HomeRecord, write: HomeWrite, enabled: boolean, look: HomeCheckLookEdit | undefined, viewRef: AnalyticsViewSeriesInputV1['viewRef']) {
    const saved = buildHomeCheckWrite(record.value, viewRef);
    const rule = !saved.ready || !sameStrictJsonValue([saved.delivery, saved.trigger], [write.delivery, write.trigger], { omitUndefinedObjectMembers: true });
    const on = isCheckOn(record.set);
    return { rule, on, needsApproval: rule || (enabled && (!on || record.rearm !== undefined)) || (look !== undefined && readHomeCheckLookEdit(look) === 'add') };
}

/**
 * Saves a check the Home makes. The Home only does what the person approved, so a new one, a changed rule and switching it on
 * again each go through the review its schedules already have. False when the person says no to it. The Workflow that looks
 * into what it told is saved while the check is on: the Home takes no other.
 */
export function useHomeCheckSave(artifactId: string | undefined, lifetime: ServerAccountScopeLifetime | null) {
    // One approval belongs to one save: trying the same one again continues it and can't make a second check.
    const attempt = React.useRef<Readonly<{ write: HomeWrite; draft: ReturnType<typeof newHostedDataViewAutomationDraft> }> | null>(null);
    return React.useMemo(() => {
        const draftFor = (viewId: string, write: HomeWrite) => {
            const same = attempt.current && sameStrictJsonValue(attempt.current.write, write, { omitUndefinedObjectMembers: true });
            if (!same) attempt.current = { write, draft: newHostedDataViewAutomationDraft(viewId, write.delivery) };
            return attempt.current!.draft;
        };
        const pause = (automationId: string, triggerId: HomeRecord['triggerId']) => updateWorkflowTrigger({ automationId, triggerId, patch: { enabled: false } }, { accountLifetime: lifetime });
        return {
            async add(write: HomeWrite, name: string, enabled = true, look?: HomeCheckLookEdit): Promise<boolean> {
                if (!lifetime || artifactId === undefined) return false;
                const draft = draftFor(artifactId, write);
                if (!await saveHostedDataViewAutomation(draft, write.trigger, lifetime, name)) return false;
                const made = deriveWorkflowObservationTriggerIdentityV1(lifetime.scope.accountId, draft.actionRequestId);
                if (look) await saveHomeCheckLook(made, look, lifetime);
                if (!enabled) await pause(made.automationId, made.triggerId as HomeRecord['triggerId']);
                return true;
            },
            async change(record: HomeRecord, write: HomeWrite, enabled: boolean, look?: HomeCheckLookEdit): Promise<boolean> {
                if (!lifetime || artifactId === undefined) return false;
                const { automationId, revision } = record.set;
                const { rule, on, needsApproval } = readHomeCheckChange(record, write, enabled, look, write.trigger.chartRef);
                if (needsApproval) {
                    const controller = new AbortController();
                    const retirement = lifetime.onRetire(() => controller.abort());
                    try {
                        const done = await renewHostedDataViewAutomation({ automationId, triggerId: record.triggerId, artifactId }, draftFor(artifactId, write),
                            { accountLifetime: lifetime, signal: controller.signal }, !on,
                            rule || record.rearm
                                ? { expectedRevision: revision, schedule: write.trigger.schedule, overlapPolicy: write.trigger.overlapPolicy,
                                    name: record.rearm?.name ?? (record.rearm ? record.set.name ?? undefined : undefined) } : undefined);
                        if (!done) return false;
                        if (rule || record.rearm) refreshPausedTriggerPermission(lifetime, record.triggerId);
                    } finally {
                        retirement.dispose();
                    }
                }
                if (look) await saveHomeCheckLook({ automationId, triggerId: record.triggerId }, look, lifetime);
                if (!enabled && (on || needsApproval)) await pause(automationId, record.triggerId);
                return true;
            },
        };
    }, [artifactId, lifetime]);
}
