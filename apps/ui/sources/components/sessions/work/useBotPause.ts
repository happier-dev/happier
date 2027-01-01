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
import type { SessionManagedWorkflowRunsState } from '@/components/workflows/run/useContextManagedWorkflowRuns';

import { useSessionWorkSources } from './sessionWorkSources';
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

export async function readBotPauseNames({ sessionId, lifetime, runs, tasks, signal }: Readonly<{
    sessionId: string;
    lifetime: ServerAccountScopeLifetime | null;
    runs: Promise<Pick<SessionManagedWorkflowRunsState, 'runs' | 'metadataByRunId'> | null> | Pick<SessionManagedWorkflowRunsState, 'runs' | 'metadataByRunId'> | null;
    tasks: Promise<Parameters<typeof readSavedJobPauses>[0]> | Parameters<typeof readSavedJobPauses>[0];
    signal?: AbortSignal;
}>): Promise<BotPauseNames> {
    const [triggerSets, runFacts, taskFacts] = await Promise.all([
        lifetime === null ? null : listWorkflowTriggerSets({ lifetimeSession: { sessionId } }, { accountLifetime: lifetime, signal }).catch(() => null),
        runs,
        tasks,
    ]);
    const preview = projectBotPausePreview({
        sessionId,
        triggerSets,
        runs: runFacts?.runs ?? null,
        taskPauses: !taskFacts || taskFacts.items.nativeTasksRead ? null : readSavedJobPauses(taskFacts),
    });
    const { affectedTriggers, independentOffTriggers } = preview;
    const titles = lifetime === null ? new Map<string, string>()
        : await readWorkflowTitles([...affectedTriggers ?? [], ...independentOffTriggers ?? []], lifetime);
    return {
        stops: affectedTriggers?.map(trigger => nameTrigger(trigger, titles)) ?? null,
        goesOn: preview.admittedRuns?.map(run => formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(runFacts?.metadataByRunId?.[run.id]))) ?? null,
        alreadyOff: independentOffTriggers?.map(trigger => nameTrigger(trigger, titles)) ?? null,
        alreadyHeld: preview.independentTaskHolds?.map(task => task.title) ?? null,
    };
}

function botPauseFacts({ stops, goesOn, alreadyOff, alreadyHeld }: BotPauseNames) {
    const fact = (label: string, names: readonly string[] | null) => names?.length === 0 ? []
        : [{ label, value: names?.join('\n') ?? t('sessionWork.automationsPane.pausePreview.unread') }];
    return [
        ...fact(t('sessionWork.automationsPane.pausePreview.stops'), stops),
        ...fact(t('sessionWork.automationsPane.pausePreview.goesOn'), goesOn),
        // Both trigger facts come from one read: the first line already says that it failed.
        ...fact(t('sessionWork.automationsPane.pausePreview.alreadyOff'), alreadyOff ?? []),
        ...fact(t('sessionWork.automationsPane.pausePreview.alreadyHeld'), alreadyHeld),
    ];
}

export type BotPauseGroup = Readonly<{ sessionId: string; name: string; preview: BotPauseNames }>;

type BotPauseBatch = Readonly<{ groups: readonly BotPauseGroup[]; confirmText: string; signal: AbortSignal }>;

const READ_PARTS = ['stops', 'goesOn', 'alreadyHeld'] as const;
const NO_PARTS: BotPauseNames = { stops: [], goesOn: [], alreadyOff: [], alreadyHeld: [] };

/** What couldn't be read for any Bot is said once above them; a Bot then keeps only what is its own. */
function batchPauseFacts(groups: readonly BotPauseGroup[]) {
    const unread = READ_PARTS.filter(part => groups.every(({ preview }) => preview[part] === null));
    const known = Object.fromEntries(unread.map(part => [part, []]));
    return {
        facts: botPauseFacts({ ...NO_PARTS, ...Object.fromEntries(unread.map(part => [part, null])) }),
        factGroups: groups.map(({ sessionId, name, preview }) => ({
            id: sessionId, heading: name, facts: botPauseFacts({ ...preview, ...known }),
            emptyText: t('sessionWork.automationsPane.pausePreview.nothingStops'),
        // Nothing may be called empty while what it stops, or what goes on, is unknown.
        })).filter(group => group.facts.length > 0 || !unread.some(part => part !== 'alreadyHeld')),
    };
}

function askBotPause(title: string, previews: readonly BotPauseNames[], options: NonNullable<Parameters<typeof Modal.confirm>[2]>): Promise<boolean> {
    return Modal.confirm(title, t('sessionWork.automationsPane.pausePreview.message'), {
        ...options,
        factValues: 'beside',
        ...(previews.some(({ alreadyOff, alreadyHeld }) => alreadyOff?.length || alreadyHeld?.length)
            ? { note: t('sessionWork.automationsPane.pausePreview.staysSo') } : {}),
    });
}

/** Asks once before a pause that stops or leaves something running. With neither there is nothing to ask. */
export function confirmBotPause(name: string, preview: BotPauseNames): Promise<boolean> {
    if (preview.stops?.length === 0 && preview.goesOn?.length === 0) return Promise.resolve(true);
    return askBotPause(t('sessionWork.automationsPane.pausePreview.title', { name }), [preview],
        { confirmText: t('sessionWork.botControls.pause'), facts: botPauseFacts(preview) });
}

/** The same question for several Bots at once; one alone is asked about by its name. */
export function confirmBotPauseBatch({ groups, confirmText, signal }: BotPauseBatch): Promise<boolean> {
    const only = groups.length === 1 ? groups[0] : undefined;
    return askBotPause(only ? t('sessionWork.automationsPane.pausePreview.title', { name: only.name })
        : t('sessionWork.automationsPane.pausePreview.titleMany', { count: groups.length }), groups.map(({ preview }) => preview),
        only ? { confirmText: t('sessionWork.botControls.pause'), signal, facts: botPauseFacts(only.preview) }
            : { confirmText, signal, ...batchPauseFacts(groups) });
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
        const readNames = () => {
            const runs = sources?.managedRuns;
            return readBotPauseNames({
                sessionId, tasks: sources?.taskItems,
                runs: !runs || runs.refreshFailed || runs.phase === 'loading' || runs.phase === 'failed' ? null : runs,
                lifetime: accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime,
            });
        };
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
