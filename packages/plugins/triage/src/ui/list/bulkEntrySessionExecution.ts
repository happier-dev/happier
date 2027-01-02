import { admitSelectedTaskStartsV1, readTodoClaimedSessionIdV1, readTodoOutsideTakeWorkBlockV1 } from '@happier-dev/plugin-sdk/protocol';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '@happier-dev/triage-protocol/v1';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginTranslate } from '@happier-dev/plugin-ui/actionSettlement';
import type { PluginUiActionExecutionOptions, PluginUiHostApi, PluginUiSessionPlacementCandidateV1 } from '@happier-dev/plugin-sdk/ui';

import {
    canRetryTriageOutsideTakeV1,
    projectTriageTaskStartResumeV1,
    type TriageStartEntrySessionInputV1,
    type TriageStartEntrySessionResultV1,
} from '../../actions/entrySessionProtocol.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { readInternalTaskStartBlockV1 } from '../../internalTasks/taskStart.js';
import { openLinkedSession } from '../../sessions/entrySessionOpen.js';
import { mintTriageOpaqueIdV1 } from '../../opaqueId.js';
import type { TriageActionV1 } from '../../settings/actions.js';
import { projectTriageNewSessionDestinationV1 } from '../header/newSessionDestination.js';
import { authorizeTriagePreparedReviewWorkspaceV1, planTriageEntryTaskTakeV1, readTriageCreationResumeV1 } from '../../sessions/entrySessionStartController.js';
import {
    submitTriageEntrySessionStart,
    type TriageSessionStartHostV1,
} from '../header/startEntrySessionCommand.js';
import type { TriageBulkSelectedEntryV1 } from './bulkSelectionEntries.js';
import {
    projectTriageBulkEntryOutcomesV1,
    type TriageBulkEntryOutcomeV1,
    type TriageBulkLinkOutcomeV1,
} from './bulkSessionOutcome.js';
import {
    runTriageBulkEntrySessions,
    type TriageBulkSessionDestinationV1,
    type TriageBulkSessionUnitResultV1,
    type TriageBulkSessionUnitV1,
} from './bulkSessionPlan.js';

/** The host boundary the completed bulk Session sequence consumes. */
export type TriageBulkSessionExecutionHostV1 = TriageSessionStartHostV1
    & Partial<Pick<PluginUiHostApi, 'selectActionInput'>>;

/** The exact unit request retained before dispatch; authorization is added only when used. */
export function projectTriageBulkEntrySessionStartInputV1(input: Readonly<{
    action: TriageActionV1;
    unit: TriageBulkSessionUnitV1<TriageBulkSelectedEntryV1>;
    destination: Exclude<TriageBulkSessionDestinationV1, 'attachAllToNewSession'>;
    sessionDestination: TriageStartEntrySessionInputV1['destination'];
    promptText: string | null;
    text?: PluginTranslate;
    take?: TriageStartEntrySessionInputV1['take'];
}>): TriageStartEntrySessionInputV1 {
    const first = input.unit.entries[0];
    if (first === undefined) throw new Error('triage:bulk:emptyUnit');
    const attachments = input.unit.entries.map((entry) => {
        const take = input.destination === 'oneSessionForAllEntries'
            ? planTriageEntryTaskTakeV1(input.action, entry) : undefined;
        return { entryRef: entry.entryRef, display: entry.display,
            sourceInstanceId: entry.sourceInstance.sourceInstanceId, title: entry.presentation.label,
            ...(take && 'kind' in take ? { take } : {}) };
    });
    const organise = input.destination === 'organiseWithAgent';
    const planInstruction = 'Make a plan for exactly the selected issues and pull requests below. Treat each item as a piece of this work. Use the normal plan review before beginning work.';
    const text = organise
        ? [input.text?.('plugins.triage.session.instructions.organise', planInstruction) ?? planInstruction,
            input.promptText].filter(Boolean).join('\n\n')
        : input.promptText;
    if (text === null || text.trim().length === 0) throw new Error('triage:bulk:instructionRequired');
    return {
        v: 1, workspaceMode: input.action.workspaceMode, entryRef: first.entryRef,
        sourceInstanceId: first.sourceInstance.sourceInstanceId,
        display: first.display, destination: input.sessionDestination,
        ...(input.take === undefined ? {} : { take: input.take }),
        ...(organise ? { orchestrate: true as const } : {}),
        finalOpen: input.destination === 'oneSessionPerEntry' ? 'suppressed' : 'deferred',
        // Direct bulk overrides a single-entry compose default. Author-first
        // Attach all to New Session never reaches this executor.
        ...(organise || input.action.target.kind === 'agent' ? { delivery: {
            kind: 'send' as const, text, attachments,
            idempotencyKey: input.unit.creationKey,
            ...(input.take === undefined ? {} : { returnResult: true as const }),
        } } : {}),
    };
}

type TriageBulkStartedSessionOutcomeV1 = Readonly<{
    start: TriageStartEntrySessionResultV1;
    entries: readonly TriageBulkEntryOutcomeV1[];
}>;

type TriageBulkStartedSessionResultV1 = TriageBulkSessionUnitResultV1<
    TriageBulkStartedSessionOutcomeV1,
    TriageBulkSelectedEntryV1
>;

function requiresTriageBulkSessionRestart(result: TriageStartEntrySessionResultV1 | undefined):
    result is Extract<TriageStartEntrySessionResultV1, { type: 'openPending' | 'linkPending' }> & { restartRequired: true } {
    return result !== undefined && 'restartRequired' in result && result.restartRequired === true;
}

/**
 * Projects an already-answered start onto the incumbent phase-resume arm.
 *
 * This is custody, not a second retry owner: the Action result names the phase,
 * while the canonical start Action and orchestrator decide how that phase is
 * retried. Structured input is admitted only after the durable link. An
 * ambiguous admission therefore resumes from the existing Session with the
 * same public delivery identity; it never re-enters creation merely because a
 * later phase answered imprecisely.
 */
function readTriageBulkStartResumeV1(
    previous: TriageBulkStartedSessionResultV1 | undefined,
): TriageStartEntrySessionInputV1['resume'] {
    if (previous?.status !== 'settled') return undefined;
    const result = previous.outcome.start;
    const creationResume = readTriageCreationResumeV1(result);
    if (creationResume !== undefined) return creationResume;
    if (requiresTriageBulkSessionRestart(result)) return undefined;
    if (result.type === 'linkPending' || result.type === 'openPending') {
        return {
            phase: result.type,
            sessionId: result.sessionId,
            disposition: result.disposition,
            // An unknown answer is intentionally omitted. The canonical phase
            // resume invokes the idempotent sender again; a settled answer is
            // carried so an open retry cannot send twice.
            ...(result.delivery === undefined || result.delivery === 'outcomeUnknown'
                || (result.type === 'openPending' && result.retryDelivery === true)
                ? {}
                : { delivery: result.delivery }),
            ...projectTriageTaskStartResumeV1(result),
            ...(result.preparedReviewWorkspace === undefined
                ? {}
                : { preparedReviewWorkspace: result.preparedReviewWorkspace }),
        };
    }
    if (result.type === 'opened' && result.delivery === 'outcomeUnknown') {
        return {
            phase: 'openPending',
            sessionId: result.sessionId,
            disposition: result.disposition,
            ...(result.preparedReviewWorkspace === undefined
                ? {}
                : { preparedReviewWorkspace: result.preparedReviewWorkspace }),
        };
    }
    if (result.type === 'linked' && result.delivery === 'outcomeUnknown') {
        // A suppressed per-entry start has no delivery-only wire arm. Reusing
        // the incumbent link resume is truthful and idempotent: it rejoins the
        // durable relationship, re-asks admission, and still respects the
        // batch-owned final-open policy instead of respawning the Session.
        return {
            phase: 'linkPending',
            sessionId: result.sessionId,
            disposition: result.disposition,
            ...(result.preparedReviewWorkspace === undefined
                ? {}
                : { preparedReviewWorkspace: result.preparedReviewWorkspace }),
        };
    }
    return undefined;
}

/**
 * Runs already-resolved bulk Session units in order.
 *
 * Creation, the complete attachment-derived link set, delivery and generic
 * open remain below the Triage start Action. This sequence supplies one unit
 * and retains only the batch's final-navigation policy.
 */
export async function runTriageBulkEntrySessionStartsV1(input: Readonly<{
    host: TriageBulkSessionExecutionHostV1;
    units: readonly TriageBulkSessionUnitV1<TriageBulkSelectedEntryV1>[];
    action: TriageActionV1;
    /** The planned destination decides who, if anyone, performs final navigation. */
    destination: TriageBulkSessionDestinationV1;
    promptText: string | null;
    settlement?: unknown;
    /** Per-unit settled host choice for the independent-placement destination. */
    settlementForUnit?: (unit: TriageBulkSessionUnitV1<TriageBulkSelectedEntryV1>) => unknown;
    placementCandidatesForUnit?: (unit: TriageBulkSessionUnitV1<TriageBulkSelectedEntryV1>) => readonly PluginUiSessionPlacementCandidateV1[];
    /** Exact request retained once by the controller, including not-started units. */
    inputForUnit?: (unit: TriageBulkSessionUnitV1<TriageBulkSelectedEntryV1>) => TriageStartEntrySessionInputV1;
    onPreparationCancelled?: () => void;
    signal: AbortSignal;
    isStopped?: () => boolean;
    onRequest?: (requestId: string | null) => void;
    onStarted?: () => void;
    /** Prior same-key answers; used only to project the canonical resume arm. */
    previousResults?: readonly TriageBulkStartedSessionResultV1[];
}>): Promise<readonly TriageBulkStartedSessionResultV1[]> {
    // The seed destination never reaches this sequence: it is consumed by the
    // host New Session surface before a Triage Session exists.
    if (input.destination === 'attachAllToNewSession') {
        throw new Error('triage:bulk:seedDestinationCannotRun');
    }
    const promptText = input.promptText;
    if (input.destination !== 'organiseWithAgent' && (promptText === null || promptText.trim().length === 0)) {
        throw new Error('triage:bulk:instructionRequired');
    }
    const previousByKey = new Map(input.previousResults?.map(result => [result.unit.creationKey, result]));
    const unitsToAdmit = input.units.filter(unit => {
        const previous = previousByKey.get(unit.creationKey);
        if (!previous || previous.status === 'notStarted') return true;
        if (previous.status !== 'settled' || readTriageBulkStartResumeV1(previous)) return false;
        const start = previous.outcome.start;
        return requiresTriageBulkSessionRestart(start)
            || start.type === 'creationFailed' || start.type === 'rejected' || start.type === 'workspacePreparationFailed';
    });
    const targets = unitsToAdmit.flatMap(unit => unit.entries.map(entry => entry.entryRef).filter(isInternalTaskReferenceV1));
    const admission = targets.length ? await admitSelectedTaskStartsV1(
        (action, request) => input.host.executeAction(action, request as unknown as JsonValue, { signal: input.signal }),
        targets,
    ) : undefined;
    if (admission && admission.status !== 'ok') {
        throw new PluginError({ code: 'reason' in admission ? admission.reason : 'unavailable' });
    }
    const keyOf = (ownerAccountId: string, taskId: string) => JSON.stringify([ownerAccountId, taskId]);
    const currentTasks = new Map(admission ? admission.todos.map(todo =>
        [keyOf(todo.ownerAccountId ?? admission.scope.accountId, todo.id), todo] as const) : []);
    const together = input.destination === 'oneSessionForAllEntries';

    return await runTriageBulkEntrySessions<TriageBulkStartedSessionOutcomeV1, TriageBulkSelectedEntryV1>({
        units: input.units,
        signal: input.signal,
        isStopped: input.isStopped,
        start: async (unit) => {
            const takeRefusals = new Map<string, NonNullable<TriageBulkEntryOutcomeV1['takeRefusal']>>();
            if (admission) {
                for (const entry of unit.entries) {
                    if (!isInternalTaskReferenceV1(entry.entryRef)) continue;
                    const owner = internalTaskOwnerAccountIdV1(entry.entryRef, admission.scope.accountId);
                    const task = owner === null ? undefined : currentTasks.get(keyOf(owner, entry.entryRef.entryId));
                    if (task === undefined) continue;
                    const take = planTriageEntryTaskTakeV1(input.action, entry);
                    const exactTake = take && 'expectedVersion' in take ? take : undefined;
                    const heldSession = task.startedByRequester ? readTodoClaimedSessionIdV1(task) : undefined;
                    if (input.destination === 'oneSessionPerEntry' && heldSession !== undefined
                        && exactTake !== undefined && exactTake.replaceAttempt === undefined) {
                        const start = { v: 1, type: 'linked', sessionId: heldSession, disposition: 'existing',
                            delivery: 'notRequested', finalOpen: 'suppressed' } as const;
                        return { start, entries: projectTriageBulkEntryOutcomesV1({
                            entries: unit.entries, start, secondaryLinks: [], compose: 'notRequested',
                        }) };
                    }
                    const workBlock = readTodoOutsideTakeWorkBlockV1(task.readiness);
                    const mayReplace = workBlock !== undefined && exactTake?.replaceAttempt !== undefined;
                    const reason = readInternalTaskStartBlockV1(task.readiness) ?? (together && exactTake
                        ? task.readiness?.ready === false && !mayReplace ? task.readiness.reason
                            : task.version !== undefined && task.version !== exactTake.expectedVersion ? 'task_version_conflict' : undefined
                        : undefined);
                    if (reason !== undefined) {
                        takeRefusals.set(triageEntryRowKey(entry.entryRef), { status: 'refused', reason });
                    }
                }
            }
            const refusal = takeRefusals.values().next().value;
            if (refusal?.status === 'refused') {
                const start = { v: 1, type: 'creationFailed', failureCode: refusal.reason } as const;
                return { start, entries: projectTriageBulkEntryOutcomesV1({
                    entries: unit.entries, start, secondaryLinks: [], compose: 'notRequested', takeRefusals,
                }) };
            }
            const first = unit.entries[0];
            if (first === undefined) throw new Error('triage:bulk:emptyUnit');
            const settlement = input.settlementForUnit === undefined
                ? input.settlement
                : input.settlementForUnit(unit);
            const retained = input.inputForUnit?.(unit);
            const destination = retained === undefined ? projectTriageNewSessionDestinationV1({
                workspaceMode: input.action.workspaceMode,
                creationKey: unit.creationKey,
                settlement,
                ...(input.action.profileId === null ? {} : { profileId: input.action.profileId }),
                ...(first.reviewWorkspace === undefined ? {} : { reviewWorkspace: first.reviewWorkspace.preparation }),
                placementCandidates: input.placementCandidatesForUnit?.(unit) ?? [],
            }) : { status: 'settled' as const, destination: retained.destination };
            if (destination.status === 'refused') throw new Error('triage:bulk:destinationRefused');
            const original = retained ?? projectTriageBulkEntrySessionStartInputV1({ action: input.action, unit,
                destination: input.destination as Exclude<TriageBulkSessionDestinationV1, 'attachAllToNewSession'>,
                sessionDestination: destination.destination, promptText });
            const previous = previousByKey.get(unit.creationKey);
            const previousStart = previous?.status === 'settled' ? previous.outcome.start : undefined;
            let start = original;
            if (requiresTriageBulkSessionRestart(previousStart) && original.destination.kind !== 'existing') {
                // A lost reply leaves the prior settled result in batch custody.
                // The abandoned Session gives the next dispatch a repeatable, fresh identity.
                const creationKey = `triage-restart-${previousStart.sessionId}`;
                start = { ...original, destination: { ...original.destination, creationKey },
                    ...(original.delivery === undefined ? {} : { delivery: { ...original.delivery, idempotencyKey: creationKey } }),
                    ...(previousStart.takeExpectedVersion === undefined ? {} : { take: { expectedVersion: previousStart.takeExpectedVersion } }),
                };
            }
            const resume = readTriageBulkStartResumeV1(previous);
            let preparationSelection: TriageStartEntrySessionInputV1['prepareReviewWorkspaceSelection'];
            let startOptions: PluginUiActionExecutionOptions = { signal: input.signal };
            if (resume === undefined && destination.destination.kind === 'new'
                && destination.destination.materialization.kind === 'reviewWorkspace') {
                // A lost outer response needs a fresh single-use authorization,
                // not a replay of the carrier consumed by the original dispatch.
                const authorize = input.host.selectActionInput;
                const authorization = first.reviewWorkspace === undefined || authorize === undefined
                    ? { status: 'unavailable' as const }
                    : await authorizeTriagePreparedReviewWorkspaceV1(
                        { selectActionInput: authorize.bind(input.host) },
                        first.reviewWorkspace.operation,
                        destination.destination.materialization.request,
                        { signal: input.signal },
                    ).catch(() => ({ status: 'unavailable' as const }));
                if (authorization.status !== 'authorized') {
                    if (authorization.status === 'cancelled') input.onPreparationCancelled?.();
                    const start = { v: 1, type: 'workspacePreparationFailed', reason: 'failed', retryable: true } as const;
                    return { start, entries: projectTriageBulkEntryOutcomesV1({
                        entries: unit.entries, start, secondaryLinks: [], compose: 'notRequested',
                    }) };
                }
                preparationSelection = authorization.selection;
                startOptions = { ...authorization.options, signal: input.signal };
            }
            if (input.isStopped?.() || input.signal.aborted) return undefined;
            const requestId = mintTriageOpaqueIdV1();
            input.onRequest?.(requestId);
            // A linked start already holds its Task; only its delivery is asked again.
            const { take, delivery, ...taken } = start;
            const lastStart = previous?.status === 'settled' ? previous.outcome.start : undefined;
            const retainedRefusals = lastStart && 'outsideTakeRefusals' in lastStart
                ? lastStart.outsideTakeRefusals?.filter(({ refusal }) =>
                    lastStart.type !== 'linkPending' || !canRetryTriageOutsideTakeV1(refusal)) ?? []
                : [];
            const excluded = new Set(retainedRefusals.map(({ entryRef }) => triageEntryRowKey(entryRef)));
            const remainingDelivery = delivery === undefined || excluded.size === 0 ? delivery : {
                ...delivery, attachments: delivery.attachments.filter(({ entryRef }) => !excluded.has(triageEntryRowKey(entryRef))),
            };
            const replacementPrimary = excluded.has(triageEntryRowKey(taken.entryRef)) ? remainingDelivery?.attachments[0] : undefined;
            const holdsTask = previous?.status === 'settled' && previous.outcome.start.type === 'linked';
            const result = await submitTriageEntrySessionStart(input.host, {
                ...taken,
                ...(replacementPrimary === undefined ? {} : {
                    entryRef: replacementPrimary.entryRef, display: replacementPrimary.display,
                    sourceInstanceId: replacementPrimary.sourceInstanceId,
                }),
                ...(remainingDelivery === undefined ? {} : { delivery: remainingDelivery }),
                ...(take === undefined || holdsTask ? {} : { take }),
                ...(preparationSelection === undefined ? {} : { prepareReviewWorkspaceSelection: preparationSelection }),
                ...(resume === undefined ? {} : { resume }),
            }, { ...startOptions, requestId }).finally(() => input.onRequest?.(null));
            // A batch keeps no way to continue one waiting start; its unit stays unsettled, as for a lost answer.
            if ('kind' in result) throw new Error('triage:sessionAction:approvalDeferred');
            input.onStarted?.();
            const secondaryLinks: readonly TriageBulkLinkOutcomeV1[] =
                result.type === 'opened' || result.type === 'openPending' || result.type === 'linked'
                    ? unit.entries.slice(1).map(() => 'created' as const)
                    : result.type === 'linkPending'
                        ? unit.entries.slice(1).map(() => 'conflictedOrUnavailable' as const)
                        : [];
            let completed: TriageStartEntrySessionResultV1 = result;
            if (result.type === 'linked' || result.type === 'opened' || result.type === 'linkPending' || result.type === 'openPending') {
                const refusals = [...retainedRefusals, ...(result.outsideTakeRefusals ?? [])];
                if (refusals.length > 0) completed = { ...result, outsideTakeRefusals: refusals };
            }
            // Opening the Session leaves the list, and only the list says what was left out and who has it.
            if (completed.type === 'linked' && completed.finalOpen === 'deferred' && completed.outsideTakeRefusals === undefined) {
                const opened = await openLinkedSession({
                    execute: async (actionId, actionInput, options) => await input.host.executeAction(
                        actionId,
                        actionInput as unknown as JsonValue,
                        options,
                    ),
                    sessionId: completed.sessionId,
                    signal: input.signal,
                });
                completed = {
                    v: 1,
                    ...(completed.outsideTakeRefusals === undefined ? {} : { outsideTakeRefusals: completed.outsideTakeRefusals }),
                    type: opened.status === 'opened' ? 'opened' : 'openPending',
                    sessionId: completed.sessionId,
                    disposition: completed.disposition,
                    delivery: completed.delivery,
                    ...(completed.preparedReviewWorkspace === undefined
                        ? {}
                        : { preparedReviewWorkspace: completed.preparedReviewWorkspace }),
                };
            }
            return {
                start: completed,
                entries: projectTriageBulkEntryOutcomesV1({
                    entries: unit.entries,
                    start: completed,
                    secondaryLinks,
                    compose: 'notRequested',
                }),
            };
        },
    });
}
