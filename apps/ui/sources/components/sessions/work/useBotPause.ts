import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { readWorkflowReferenceHeaderTitles } from '@/components/workflows/presentation/workflowReferenceHeaderTitles';
import { listBuiltinWorkflowReferenceOptions } from '@/components/workflows/presentation/workflowReferenceOptions';
import { formatTriggerSetSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { describeTriggerTarget } from '@/components/workflows/triggers/sessionTriggerGroups';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { listWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerActions';
import { sessionDisplayActions } from '@/sync/ops/sessions/sessionDisplayActions';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { joinList } from '@/utils/text/joinList';

import { projectBotPausePreview, type BotPauseTrigger } from './SessionWorkComingUp';
import { useSessionWorkSources, type SessionWorkSources } from './sessionWorkSources';
import { readSavedJobPauses } from './sessionWorkTaskItems';

/** What a pause holds and leaves alone, by name. Null: that part couldn't be read. */
export type BotPauseNames = Readonly<{
    stops: readonly string[] | null;
    goesOn: readonly string[] | null;
    alreadyOff: readonly string[] | null;
    alreadyHeld: readonly string[] | null;
}>;

/** The titles of the saved workflows these triggers start and don't name themselves. An unread one leaves its trigger named by when it starts. */
async function readWorkflowTitles(triggers: readonly BotPauseTrigger[], lifetime: ServerAccountScopeLifetime): Promise<ReadonlyMap<string, string>> {
    const titles = new Map(listBuiltinWorkflowReferenceOptions().map(({ ref, title }) => [ref, title]));
    const saved = [...new Set(triggers.flatMap(({ set: { name, target } }) => target?.kind === 'workflow'
        && workflowTriggerDisplayNameV1({ name }) === undefined ? [target.ref] : []))].flatMap(ref => {
        const parsed = parseWorkflowDefinitionRefV1(ref);
        return parsed?.kind === 'artifact' ? [{ ref, id: parsed.artifactId }] : [];
    });
    if (saved.length === 0) return titles;
    const read = await readWorkflowReferenceHeaderTitles(saved.map(({ id }) => id), lifetime).catch(() => []);
    saved.forEach(({ ref }, index) => {
        const title = read[index];
        if (title) titles.set(ref, title);
    });
    return titles;
}

/** What it starts; when it starts, where nothing names it or one automation has several starts. */
function nameTrigger({ set, trigger }: BotPauseTrigger, titles: ReadonlyMap<string, string>): string {
    const { target } = set;
    const what = workflowTriggerDisplayNameV1({ name: set.name })
        ?? (target === undefined || (target.kind === 'workflow' && !titles.has(target.ref)) ? null
            : describeTriggerTarget(target, ref => titles.get(ref) ?? null));
    const when = () => formatTriggerSetSummary([trigger], { offSaidElsewhere: true });
    return what === null ? when() : set.triggers.length > 1 ? joinHappierFacts(what, when()) : what;
}

async function readBotPauseNames({ sessionId, lifetime, sources }: Readonly<{
    sessionId: string;
    lifetime: ServerAccountScopeLifetime | null;
    sources: SessionWorkSources | null;
}>): Promise<BotPauseNames> {
    const runs = sources?.managedRuns;
    const tasks = sources?.taskItems;
    const triggerSets = lifetime === null ? null
        : await listWorkflowTriggerSets({ lifetimeSession: { sessionId } }, { accountLifetime: lifetime }).catch(() => null);
    const preview = projectBotPausePreview({
        sessionId,
        triggerSets,
        runs: !runs || runs.refreshFailed || runs.phase === 'loading' || runs.phase === 'failed' ? null : runs.runs,
        taskPauses: !tasks || tasks.items.nativeTasksRead ? null : readSavedJobPauses(tasks),
    });
    const { affectedTriggers, independentOffTriggers } = preview;
    const titles = lifetime === null ? new Map<string, string>()
        : await readWorkflowTitles([...affectedTriggers ?? [], ...independentOffTriggers ?? []], lifetime);
    return {
        stops: affectedTriggers?.map(trigger => nameTrigger(trigger, titles)) ?? null,
        goesOn: preview.admittedRuns?.map(run => formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(runs?.metadataByRunId?.[run.id]))) ?? null,
        alreadyOff: independentOffTriggers?.map(trigger => nameTrigger(trigger, titles)) ?? null,
        alreadyHeld: preview.independentTaskHolds?.map(task => task.title) ?? null,
    };
}

/** Asks once before a pause that stops or leaves something running. With neither there is nothing to ask. */
export async function confirmBotPause(name: string, { stops, goesOn, alreadyOff, alreadyHeld }: BotPauseNames): Promise<boolean> {
    if (stops?.length === 0 && goesOn?.length === 0) return true;
    const fact = (label: string, names: readonly string[] | null) => names?.length === 0 ? []
        : [{ label, value: names?.join('\n') ?? t('sessionWork.automationsPane.pausePreview.unread') }];
    return Modal.confirm(t('sessionWork.automationsPane.pausePreview.title', { name }), t('sessionWork.automationsPane.pausePreview.message'), {
        confirmText: t('sessionWork.botControls.pause'),
        facts: [
            ...fact(t('sessionWork.automationsPane.pausePreview.stops'), stops),
            ...fact(t('sessionWork.automationsPane.pausePreview.goesOn'), goesOn),
            // Both trigger facts come from one read: the first line already says that it failed.
            ...fact(t('sessionWork.automationsPane.pausePreview.alreadyOff'), alreadyOff ?? []),
            ...fact(t('sessionWork.automationsPane.pausePreview.alreadyHeld'), alreadyHeld),
        ],
        factValues: 'beside',
        ...(alreadyOff?.length || alreadyHeld?.length ? { note: t('sessionWork.automationsPane.pausePreview.staysSo') } : {}),
    });
}

/** Pauses and resumes a Bot, wherever its switch stands: a pause says first what it holds, a resume what stays off. */
export function useBotPause({ sessionId, serverId, name, accountLifetime }: Readonly<{
    sessionId: string;
    serverId: string | null;
    name: string;
    /** Undefined: the active Account, as its automations are read. */
    accountLifetime: ServerAccountScopeLifetime | null | undefined;
}>): Readonly<{ pending: boolean; change: (paused: boolean) => Promise<void> }> {
    const sources = useSessionWorkSources();
    const [pending, setPending] = React.useState(false);
    const change = useEventCallback(async (paused: boolean) => {
        if (pending) return;
        const readNames = () => readBotPauseNames({ sessionId, sources,
            lifetime: accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime });
        setPending(true);
        try {
            if (paused && !await confirmBotPause(name, await readNames())) return;
            const result = await sessionDisplayActions.setBotPausedAt(sessionId, paused ? Date.now() : null, { serverId });
            if (!result.ok) {
                alertActionFailure({ reason: result.error, code: result.errorCode ?? null });
                return;
            }
        } finally {
            setPending(false);
        }
        if (paused) return;
        const { alreadyOff, alreadyHeld } = await readNames();
        const items = [...alreadyOff ?? [], ...alreadyHeld ?? []];
        if (items.length > 0) publishPresentationNotice({ key: `bot-resumed:${serverId ?? ''}:${sessionId}`, severity: 'info',
            message: t('sessionWork.automationsPane.pausePreview.stillOff', { name, items: joinList(items) }) });
    });
    return { pending, change };
}
