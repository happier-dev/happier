import { readTaskTakeRefusalCopyV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import type { TriageStartEntrySessionResultV1 } from '../../actions/entrySessionProtocol.js';
import type { TriageBulkSessionsPhaseV1, TriageBulkUnavailableReasonV1 } from '../../sessions/bulkEntrySessionsController.js';

export type TriageBulkEntryOutcomeV1 = ReturnType<
    typeof import('../../actions/configuredActionRunProtocol.js').TriageBulkEntryOutcomeV1Schema.parse
>;

export type TriageBulkLinkOutcomeV1 = Exclude<TriageBulkEntryOutcomeV1['link'], 'notAttempted'>;
export type TriageBulkComposeOutcomeV1 = TriageBulkEntryOutcomeV1['newSessionSeed'];

type TriageBulkSettlementResultV1 =
    | Readonly<{
        status: 'settled';
        outcome: Readonly<{
            start: TriageStartEntrySessionResultV1;
            entries: readonly TriageBulkEntryOutcomeV1[];
        }>;
    }>
    | Readonly<{ status: 'unknownOutcome' }>
    | Readonly<{ status: 'notStarted' }>;

export type TriageBulkSettlementSummaryV1 = Readonly<{
    opened: number;
    unknown: number;
    notStarted: number;
    left: number;
}>;

/** True when this entry did not reach every operation the chosen destination requested. */
export function isTriageBulkEntryOutcomeIncompleteV1(outcome: TriageBulkEntryOutcomeV1): boolean {
    return outcome.session === 'notCreated'
        || outcome.session === 'uncertain'
        || outcome.attachment === 'refused'
        || outcome.attachment === 'uncertain'
        || outcome.link === 'conflictedOrUnavailable'
        || outcome.newSessionSeed === 'refused'
        || outcome.directSend === 'refused'
        || outcome.directSend === 'uncertain';
}

/** The Task owner refused this start's Take, so pressing again with the same facts can't win. */
export function wasTriageTaskTakenFirstV1(start: TriageStartEntrySessionResultV1): boolean {
    return readTriageStoppedTakeCodeV1(start) !== undefined;
}

/** The refusal that makes another press with the same facts terminal. */
export function readTriageStoppedTakeCodeV1(start: TriageStartEntrySessionResultV1): string | undefined {
    if (start.type === 'creationFailed' && start.committedSessionId === undefined) {
        const code = start.failureCode;
        return code !== undefined && readTaskTakeRefusalCopyV1(code) !== undefined ? code : undefined;
    }
    if (start.type !== 'linkPending') return undefined;
    const take = start.outsideTake;
    if (take?.status === 'task_claimed') return take.status;
    if (take?.status === 'refused') return take.reason;
    return start.takeRefusal;
}

export function readTriageTaskChoicesV1(start: TriageStartEntrySessionResultV1) {
    return start.type === 'linkPending' && start.outsideTake?.status === 'task_choices' ? start.outsideTake.choices : null;
}

/** The one Session a press started, by the first entry it works on. What was left out is said beside it. */
export function readTriageOneStartedSessionV1(phase: TriageBulkSessionsPhaseV1) {
    if (phase.kind !== 'settled' || phase.results.length !== 1 || phase.unavailableKeys.length > 0 || phase.refusals.length > 0) return null;
    const result = phase.results[0]!;
    if (result.status !== 'settled') return null;
    const { start, entries } = result.outcome;
    const refused = new Set(entries.flatMap(entry => entry.takeRefusal === undefined ? [] : [triageEntryRowKey(entry.entryRef)]));
    const title = result.unit.entries.find(entry => !refused.has(triageEntryRowKey(entry.entryRef)))?.presentation.label;
    return title === undefined || (start.type !== 'linked' && start.type !== 'opened') ? null : { sessionId: start.sessionId, title };
}

/** The one Session a press started, with nothing left out: it is named and opened, not counted. */
export function readTriageOnlyStartedSessionV1(phase: TriageBulkSessionsPhaseV1) {
    return phase.kind === 'settled' && phase.results.some(result => result.status === 'settled'
        && result.outcome.entries.some(isTriageBulkEntryOutcomeIncompleteV1)) ? null : readTriageOneStartedSessionV1(phase);
}

/** Pressing this Take again can change nothing: its Session started, or the Take was refused. */
export function isTriageTakeOverV1(phase: TriageBulkSessionsPhaseV1): boolean {
    return readTriageOnlyStartedSessionV1(phase) !== null || (phase.kind === 'settled' && phase.results.some(result =>
        result.status === 'settled' && wasTriageTaskTakenFirstV1(result.outcome.start)));
}

/**
 * Projects the four reader-facing counts without confusing an answered
 * orchestration result with a created Session.
 *
 * The outer `settled` arm means the request answered. Its inner start result
 * still decides whether a Session exists, is uncertain, or never started.
 * Entry-level `left` counts apply only after a Session exists; otherwise the
 * unit-level unknown/not-started count already says what happened and counting
 * the same entries again would double-report one failure.
 */
export function summarizeTriageBulkSettlementV1(input: Readonly<{
    results: readonly TriageBulkSettlementResultV1[];
    unavailableCount: number;
    refusalCount: number;
}>): TriageBulkSettlementSummaryV1 {
    let opened = 0;
    let unknown = 0;
    let notStarted = 0;
    let incompleteEntries = 0;
    for (const result of input.results) {
        if (result.status === 'unknownOutcome') {
            unknown += 1;
            continue;
        }
        if (result.status === 'notStarted') {
            notStarted += 1;
            continue;
        }
        const { start, entries } = result.outcome;
        const stopped = entries.filter(entry => entry.takeRefusal?.status === 'task_claimed' || entry.takeRefusal?.status === 'refused');
        if (start.type === 'creationPending' || ('delivery' in start && start.delivery === 'outcomeUnknown')
            || hasUnconfirmedTake(start)) {
            notStarted += stopped.length;
            unknown += 1;
            continue;
        }
        if (start.type === 'creationFailed'
            || start.type === 'rejected'
            || start.type === 'workspacePreparationFailed') {
            notStarted += 1;
            continue;
        }
        if (stopped.length === 0 && wasTriageTaskTakenFirstV1(start)) {
            notStarted += 1;
            continue;
        }
        notStarted += stopped.length;
        const allTakesRefused = entries.length > 0 && entries.every(entry => entry.takeRefusal !== undefined);
        if (!allTakesRefused && readTriageTaskChoicesV1(start) === null) opened += 1;
        incompleteEntries += entries.filter(entry =>
            isTriageBulkEntryOutcomeIncompleteV1(entry) && !stopped.includes(entry),
        ).length;
    }
    return Object.freeze({
        opened,
        unknown,
        notStarted,
        left: input.unavailableCount + input.refusalCount + incompleteEntries,
    });
}

function hasUnconfirmedTake(start: TriageStartEntrySessionResultV1): boolean {
    return start.type === 'linkPending'
        && start.outsideTakeRefusals?.some(({ refusal }) => refusal.status === 'uncertain') === true;
}

function sessionOutcome(result: TriageStartEntrySessionResultV1): TriageBulkEntryOutcomeV1['session'] {
    if (result.type === 'creationPending') return 'uncertain';
    if (result.type === 'creationFailed' || result.type === 'rejected'
        || result.type === 'workspacePreparationFailed') return 'notCreated';
    return result.disposition;
}

function directSendOutcome(
    result: TriageStartEntrySessionResultV1,
): TriageBulkEntryOutcomeV1['directSend'] {
    if (result.type !== 'opened' && result.type !== 'openPending' && result.type !== 'linked') {
        return 'notRequested';
    }
    if (result.delivery === 'accepted' || result.delivery === 'alreadyAccepted' || result.delivery === 'replied') return 'applied';
    if (result.delivery === 'outcomeUnknown' || result.delivery === 'held') return 'uncertain';
    if (result.delivery === 'rejected' || result.delivery === 'failed'
        || result.delivery === 'cancelled' || result.delivery === 'none') return 'refused';
    return 'notRequested';
}

export function projectTriageBulkEntryOutcomesV1(input: Readonly<{
    entries: readonly Readonly<{ entryRef: TriageEntryRefV1 }>[];
    start: TriageStartEntrySessionResultV1;
    secondaryLinks: readonly TriageBulkLinkOutcomeV1[];
    compose: TriageBulkComposeOutcomeV1;
    takeRefusals?: ReadonlyMap<string, NonNullable<TriageBulkEntryOutcomeV1['takeRefusal']>>;
}>): readonly TriageBulkEntryOutcomeV1[] {
    const send = directSendOutcome(input.start);
    const refusals = new Map(('outsideTakeRefusals' in input.start ? input.start.outsideTakeRefusals ?? [] : [])
        .map(({ entryRef, refusal }) => [triageEntryRowKey(entryRef), refusal]));
    const primaryTake = input.start.type === 'linkPending' ? input.start.outsideTake : undefined;
    const releaseFailures = new Map((input.start.type === 'openPending' ? input.start.taskReleaseFailures ?? [] : [])
        .map(({ entryRef, failure }) => [triageEntryRowKey(entryRef), failure]));
    const stoppedBeforeLink = hasUnconfirmedTake(input.start);
    return input.entries.map((entry, index) => {
        const key = triageEntryRowKey(entry.entryRef);
        const takeRefusal = input.takeRefusals?.get(key) ?? refusals.get(key) ?? (index === 0 && primaryTake?.status === 'task_claimed' ? primaryTake : undefined);
        if (takeRefusal !== undefined) {
            const uncertain = takeRefusal.status === 'uncertain';
            return {
                entryRef: entry.entryRef, session: uncertain ? sessionOutcome(input.start) : 'notCreated',
                attachment: uncertain ? 'uncertain' : 'refused', link: 'notAttempted',
                newSessionSeed: 'notRequested', directSend: 'notRequested', takeRefusal,
            };
        }
        const taskReleaseFailure = releaseFailures.get(key);
        const link: TriageBulkEntryOutcomeV1['link'] = stoppedBeforeLink ? 'notAttempted' : index === 0
            ? input.start.type === 'opened' || input.start.type === 'openPending' || input.start.type === 'linked'
                ? 'created'
                : input.start.type === 'linkPending'
                    ? 'conflictedOrUnavailable'
                    : 'notAttempted'
            : input.secondaryLinks[index - 1] ?? 'notAttempted';
        const attachment: TriageBulkEntryOutcomeV1['attachment'] = send === 'applied'
            ? 'carried'
            : send === 'uncertain'
                ? 'uncertain'
                : send === 'refused'
                    ? 'refused'
                    : input.compose === 'applied'
                        ? 'carried'
                        : input.compose === 'refused'
                            ? 'refused'
                            : 'notRequested';
        return {
            entryRef: entry.entryRef,
            ...(taskReleaseFailure === undefined ? {} : { taskReleaseFailure }),
            session: sessionOutcome(input.start),
            attachment,
            link,
            newSessionSeed: 'notRequested',
            directSend: send,
        };
    });
}

export function projectTriageBulkSeedOutcomesV1(
    entries: readonly Readonly<{ entryRef: TriageEntryRefV1 }>[],
    status: 'applied' | 'refused',
): readonly TriageBulkEntryOutcomeV1[] {
    return entries.map((entry) => ({
        entryRef: entry.entryRef,
        session: 'notCreated',
        attachment: status === 'applied' ? 'carried' : 'refused',
        link: 'notAttempted',
        newSessionSeed: status,
        directSend: 'notRequested',
    }));
}

/**
 * Why nothing was started, in the reader's own language.
 *
 * The keys are literals in a table rather than a template built from the
 * reason, because the catalog's own completeness check reads the SOURCE for
 * key literals: a computed key is invisible to it, ships undefined in every
 * locale, and renders English to everyone with nothing failing.
 */
export const TRIAGE_BULK_UNAVAILABLE_COPY_V1: Readonly<Record<
  TriageBulkUnavailableReasonV1,
  Readonly<{ key: string; fallback: string }>
>> = Object.freeze({
  handoffOutcomeUnknown: {
    key: 'plugins.triage.surface.session.handoffOutcomeUnknown',
    fallback: 'Happier could not confirm this action’s outcome. Check your Sessions for any work already started.',
  },
  newSessionUnsupported: {
    key: 'plugins.triage.surface.bulk.newSessionUnsupported',
    fallback: 'This screen cannot open the New Session surface, so nothing was started.',
  },
  newSessionUnavailable: {
    key: 'plugins.triage.surface.bulk.newSessionUnavailable',
    fallback: 'The New Session surface did not settle on something a session can be started from.',
  },
  sharedPlacementIncompatible: {
    key: 'plugins.triage.surface.bulk.sharedPlacementIncompatible',
    fallback: 'Each pull request needs its own review workspace.',
  },
  preparedWorkspaceUnsupported: {
    key: 'plugins.triage.surface.bulk.preparedWorkspaceUnsupported',
    fallback: 'This action needs a review workspace prepared by the source, so nothing was started.',
  },
  reviewStartUnsupported: {
    key: 'plugins.triage.surface.bulk.reviewStartUnsupported',
    fallback: 'A formal code review cannot be started in bulk from here, so nothing was started.',
  },
  // The four reference refusals. A bulk press resolves the action's profile and
  // prompt ONCE for the whole selection, so a broken reference stops everything
  // before a single Session exists — which is the point of resolving first.
  profileMissing: {
    key: 'plugins.triage.surface.bulk.profileMissing',
    fallback: 'This action\u2019s preset no longer exists, so nothing was started. Pick another one in Configure actions.',
  },
  profileUnavailable: {
    key: 'plugins.triage.surface.bulk.profileUnavailable',
    fallback: 'Happier could not read your presets, so nothing was started. Try again in a moment.',
  },
  promptMissing: {
    key: 'plugins.triage.surface.bulk.promptMissing',
    fallback: 'This action\u2019s prompt no longer exists in your Prompt Library, so nothing was started. Pick another one in Configure actions.',
  },
  promptInvalid: {
    key: 'plugins.triage.surface.bulk.promptInvalid',
    fallback: 'This action\u2019s prompt resolved to no content, so nothing was started. Edit the prompt before trying again.',
  },
  instructionMissing: {
    key: 'plugins.triage.surface.bulk.instructionMissing',
    fallback: 'This action needs an instruction before it can start work. Choose a Prompt Library entry in Configure actions.',
  },
  promptUnavailable: {
    key: 'plugins.triage.surface.bulk.promptUnavailable',
    fallback: 'Happier could not read this action\u2019s prompt, so nothing was started. Try again in a moment.',
  },
  dispatch: {
    key: 'plugins.triage.surface.bulk.dispatch',
    fallback: 'Nothing was started: this screen could not reach the sessions it asked for.',
  },
  noEntriesAvailable: {
    key: 'plugins.triage.surface.bulk.noEntriesAvailable',
    fallback: 'None of the selected entries can be started right now, so nothing was started.',
  },
});


export const TRIAGE_SEVERAL_TASKS_COPY_V1 = {
    key: 'plugins.triage.surface.actions.severalTasks',
    fallback: 'Nothing was started: several of your Tasks are about this. Open the one you want done and start it there.',
} as const;
