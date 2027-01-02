import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { readSpawnSessionRefusalCode, SessionMessageSendResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { TriageSessionHandoffResultV1 } from '@happier-dev/triage-protocol/v1';
import { disconnectedSource, sourceResourceReadError, TRIAGE_ENTRY_ABSENT_V1 } from '../sourceResourceFailure.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import { runTriageConfiguredActionV1, runTriageConfiguredHandoffV1, type TriageConfiguredActionRunRequestV1 } from '../sessions/configuredActionRun.js';
import { readTriageEntrySessionFactsV1, readTriageRetainedEntrySessionFactsV1,
    type TriageEntrySessionFactsV1, type TriageEntrySessionSourceFactsV1 } from '../sessions/readEntrySessionFacts.js';
import { presentTriageStartEntryV1 } from '../sessions/startPresentation.js';
import { createTriageConfiguredActionHost } from './configuredActionHost.js';
import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import { bindCorpusCollections } from '../corpus/collections/bindCorpusCollections.js';
import { readActiveConfiguredSourceRows } from '../corpus/configuration/readConfiguredSourceRows.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { connectionsOfSource } from './resolveResource.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryResultV1Schema } from './reobserveEntryProtocol.js';
import {
    TriageRunAddressedEntryActionInputV1Schema,
    TriageRunConfiguredActionResultV1Schema,
    TriageRunConfiguredActionInputV1Schema,
    type TriageLegacyRunConfiguredActionResultV1,
    type TriageLegacyConfiguredStartRecoveryV1,
    type TriageRunConfiguredActionResultV1,
} from './configuredActionRunProtocol.js';

async function readConfiguredSourceContext(context: PluginAccountActionContext): Promise<Readonly<{
    targetedContributions: TriageEntrySessionSourceFactsV1 | null;
}>> {
    if (context.ui) return await context.ui.context({ signal: context.signal });
    const observation = context.services.targetedContributions.observeForSelf(
        TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated() {} },
    );
    try {
        const snapshot = await observation.readCurrent({ signal: context.signal });
        return { targetedContributions: { kind: 'admittedSources', sources: indexTriageAdmittedSourcesV1(snapshot.contributions) } };
    } finally { observation.dispose(); }
}

/** An event names the entry. This Account's own list says which connection opens it. */
async function openAddressedEntry(value: JsonValue | undefined, context: PluginAccountActionContext): Promise<unknown> {
    const addressed = TriageRunAddressedEntryActionInputV1Schema.safeParse(value);
    if (!addressed.success) return value;
    const { v, handoff } = addressed.data;
    const { entryRef, preferredAccount } = handoff.context.entry;
    const options = { signal: context.signal };
    const observation = context.services.targetedContributions.observeForSelf(
        TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated() {} },
    );
    let connections: readonly string[];
    try {
        const sources = indexTriageAdmittedSourcesV1((await observation.readCurrent(options)).contributions);
        const { rows } = await readActiveConfiguredSourceRows(bindCorpusCollections(requireTriageAccountStorage(context)).sourceInstances,
            { ...options, accountDataSources: readAccountDataSourceRecordsV1(sources) });
        const { preferred, others } = connectionsOfSource(rows, entryRef.source, preferredAccount);
        // A known account decides: beside its own connections only the computer's login may open the entry, never another account.
        const usable = preferred.length > 0 ? preferred
            : preferredAccount ? others.filter(({ binding }) => !('account' in binding)) : others;
        connections = usable.map(({ instance }) => instance.sourceInstanceId);
    } finally { observation.dispose(); }
    let sourceInstanceId = connections[0];
    if (sourceInstanceId === undefined) throw new PluginError({
        code: disconnectedSource().code, effectAttempted: false,
        message: 'No connection in PRs & Issues can open this issue. Connect its repository there.',
    });
    if (connections.length > 1) {
        const host = createTriageConfiguredActionHost(context);
        for (const candidate of connections) {
            const read = TriageReobserveEntryResultV1Schema.safeParse(await host.executeAction(
                { pluginId: 'happier.triage', localId: TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 },
                { v: 1, entryRef, sourceInstanceId: candidate }, options).catch(() => null));
            context.signal.throwIfAborted();
            if (read.success && read.data.kind === 'observed' && read.data.observation.outcome.kind === 'present') {
                sourceInstanceId = candidate;
                break;
            }
        }
    }
    return { v, handoff: { ...handoff, context: { kind: 'entry', entry: { entryRef, sourceInstanceId } },
        evidence: handoff.evidence.map(({ kind, entry }) => ({ kind, entry: { entryRef: entry.entryRef, sourceInstanceId } })) } };
}

/** Portable transport of the configured owner, with optional ordinary UI authoring. */
export function createTriageRunConfiguredActionHandler() {
    return async (value: JsonValue | undefined, context: PluginAccountActionContext): Promise<TriageRunConfiguredActionResultV1> => {
        const input = TriageRunConfiguredActionInputV1Schema.parse(await openAddressedEntry(value, context));
        const backgroundSend = context.caller?.kind === 'automationRun' && input.handoff.delivery === 'send';
        const settle = (result: TriageRunConfiguredActionResultV1): TriageRunConfiguredActionResultV1 => {
            if (backgroundSend) {
                const { handoff, result: start } = result;
                if (start && 'deliveryFailure' in start && start.deliveryFailure) {
                    const { diagnostic, failureCause } = start.deliveryFailure;
                    // Giving the Take back or putting the empty Session away can fail beside the refusal.
                    const cleanupCodes = [...('failure' in start && start.failure ? start.failure.codes : []),
                        ...('cleanupFailure' in start && start.cleanupFailure ? start.cleanupFailure.codes : [])];
                    throw new PluginError({
                        code: failureCause?.errorCode ?? diagnostic.codes[0] ?? 'action_outcome_unknown',
                        ...(failureCause === undefined ? {} : { failureCause }),
                        ...(cleanupCodes.length > 0 ? { details: { cleanupCodes } } : {}),
                    });
                }
                if (handoff.kind === 'sendResult') {
                    const parsed = SessionMessageSendResultV1Schema.safeParse(handoff.result);
                    if (!parsed.success) throw new PluginError({ code: 'action_outcome_unknown' });
                    const receipt = parsed.data;
                    if ('code' in receipt) {
                        const failureCause = 'failureCause' in receipt ? receipt.failureCause : undefined;
                        const code = failureCause?.errorCode ?? receipt.code;
                        throw new PluginError({ code, ...(failureCause === undefined ? {} : { failureCause }) });
                    }
                    if ('startFailure' in receipt) throw new PluginError({ code: readSpawnSessionRefusalCode(receipt.startFailure) ?? 'action_outcome_unknown' });
                } else {
                    switch (handoff.kind) {
                        case 'unavailable': {
                            if (handoff.reason === 'evidenceInvalid' && result.failure !== undefined) {
                                if (result.failure.source !== undefined) throw sourceResourceReadError(result.failure.source);
                                if (result.failure.codes[0] === TRIAGE_ENTRY_ABSENT_V1.code) throw new PluginError(TRIAGE_ENTRY_ABSENT_V1);
                            }
                            const failureCause = start?.type === 'creationFailed' ? start.failureCause : undefined;
                            throw new PluginError({ code: failureCause?.errorCode ?? handoff.detail?.cause ?? handoff.detail?.reason ?? handoff.reason,
                                ...(failureCause === undefined ? {} : { failureCause }) });
                        }
                        case 'placement_choice_required': throw new PluginError({ code: handoff.reason });
                        case 'selectionRequired': throw new PluginError({ code: handoff.kind, details: { fields: [...handoff.fields] } });
                        case 'uncertain': throw new PluginError({ code: result.failure?.codes[0] ?? 'action_outcome_unknown' });
                        default: throw new PluginError({ code: handoff.kind });
                    }
                }
            }
            return TriageRunConfiguredActionResultV1Schema.parse(result);
        };
        const finishHandoff = (handoff: TriageSessionHandoffResultV1) => settle({ v: 1, handoff,
            ...(input.resumeStart === undefined ? {} : { recovery: input.resumeStart }) });
        const host = createTriageConfiguredActionHost(context);
        if (input.handoff.context.kind !== 'entries') {
            if (context.signal.aborted) return finishHandoff({ kind: 'cancelled' });
            if (input.drafts !== undefined || input.reviewChoices !== undefined || input.resumeReview !== undefined || input.singleIntent !== undefined) {
                return finishHandoff({ kind: 'unavailable', reason: 'scopeMismatch' });
            }
            if ((input.taskTake !== undefined || input.entryPresentation !== undefined) && input.handoff.context.kind !== 'entry') return finishHandoff({ kind: 'unavailable', reason: 'scopeMismatch' });
            const seenSelected = new Set<string>();
            const selected = [
                ...(input.handoff.context.kind === 'entry' ? [input.handoff.context.entry] : []),
                ...input.handoff.evidence.flatMap((evidence) => evidence.kind === 'entry' || evidence.kind === 'alertEntry' ? [evidence.entry] : []),
            ].filter((entry) => {
                const key = `${entry.sourceInstanceId.length}:${entry.sourceInstanceId}:${triageEntryRowKey(entry.entryRef)}`;
                if (seenSelected.has(key)) return false;
                seenSelected.add(key);
                return true;
            });
            const readEntries = async () => {
                if (selected.length === 0) return [];
                const { targetedContributions } = await readConfiguredSourceContext(context);
                if (context.signal.aborted || targetedContributions === null) return null;
                const entries = await Promise.all(
                    selected.map((entry) => readTriageEntrySessionFactsV1(
                        host, entry, targetedContributions, context.signal, context.accountScope?.accountId,
                    )),
                );
                const taskSourceLabel = input.entryPresentation?.taskSourceLabel;
                const resolved: TriageEntrySessionFactsV1[] = [];
                for (const facts of entries) {
                    if (facts === null) continue;
                    if ('codes' in facts) return facts;
                    resolved.push(taskSourceLabel === undefined ? facts : presentTriageStartEntryV1(facts, taskSourceLabel));
                }
                return resolved.length === entries.length ? resolved : null;
            };
            // Only the canonical Action front door supplies these exact targets.
            const resolved = context.sessionTargetsV1;
            const result = await runTriageConfiguredHandoffV1(host, input.handoff, {
                entries: readEntries, signal: context.signal, ...(resolved?.targets.length === 1 ? { session: resolved.targets[0] } : {}),
                ...(input.resumeStart === undefined ? {} : { resumeStart: input.resumeStart }),
                ...(input.taskTake === undefined ? {} : { taskTake: input.taskTake }),
                translatedSeed: input.entryPresentation?.instruction,
                caller: context.caller,
                ...(backgroundSend ? { backgroundSend: true } : {}),
            });
            return settle(result);
        }
        if (input.taskTake !== undefined || input.entryPresentation !== undefined) return TriageRunConfiguredActionResultV1Schema.parse({
            v: 1, handoff: { kind: 'unavailable', reason: 'scopeMismatch' },
        });
        const selectedEntries = input.handoff.context.entries;
        const destination = input.handoff.context.destination;
        const finish = (result: TriageLegacyRunConfiguredActionResultV1): TriageRunConfiguredActionResultV1 =>
            TriageRunConfiguredActionResultV1Schema.parse({ ...result,
                handoff: { kind: 'entryExecution', status: result.status },
                ...(result.recovery === undefined ? {} : { recovery: { ...result.recovery, handoff: input.handoff } }),
            });
        if (context.signal.aborted) return finish({ v: 1, status: 'cancelled' });
        const selectedIndexByRowKey = new Map<string, number>();
        const selectedEntryKeys = new Set<string>();
        for (let index = 0; index < selectedEntries.length; index += 1) {
            const entry = selectedEntries[index]!;
            const rowKey = triageEntryRowKey(entry.entryRef);
            if (!selectedIndexByRowKey.has(rowKey)) selectedIndexByRowKey.set(rowKey, index);
            selectedEntryKeys.add(`${entry.sourceInstanceId.length}:${entry.sourceInstanceId}|${rowKey}`);
        }
        if (input.singleIntent !== undefined && destination !== 'single'
            || input.handoff.sessionChoice.kind !== 'configured' || input.handoff.agentChoice.kind !== 'configured'
            || input.handoff.delivery !== 'configured' || input.handoff.evidence.some(evidence =>
                (evidence.kind !== 'entry' && evidence.kind !== 'alertEntry')
                || !selectedEntryKeys.has(`${evidence.entry.sourceInstanceId.length}:${evidence.entry.sourceInstanceId}|${triageEntryRowKey(evidence.entry.entryRef)}`))) {
            return finish({ v: 1, status: 'unavailable', reason: 'scopeMismatch' });
        }
        if (input.resumeStart?.state.kind === 'handoff'
            || input.resumeStart !== undefined && 'handoff' in input.resumeStart && input.resumeStart.handoff !== undefined
                && JSON.stringify(input.resumeStart.handoff) !== JSON.stringify(input.handoff)) {
            return finish({ v: 1, status: 'unavailable', reason: 'startContinuationMismatch' });
        }
        // The nested state discriminator above excludes non-entry custody.
        const resumeStart = input.resumeStart as TriageLegacyConfiguredStartRecoveryV1 | undefined;
        const continuing = input.resumeStart !== undefined || input.resumeReview !== undefined;
        const sourceContext = await readConfiguredSourceContext(context).catch((error: unknown) => {
            if (!continuing) throw error;
            return { targetedContributions: null };
        });
        if (context.signal.aborted) return finish({ v: 1, status: 'cancelled' });
        if (!continuing && sourceContext.targetedContributions === null) {
            return finish({ v: 1, status: 'unavailable', reason: 'sourceContextUnavailable' });
        }
        const entries: Array<TriageConfiguredActionRunRequestV1['entries'][number]> = [];
        const unavailableKeys: string[] = [];
        const retainedInputs = resumeStart?.state.kind === 'single' ? [resumeStart.state.input]
            : resumeStart?.state.kind === 'bulk' ? resumeStart.state.units.map((unit) => unit.input) : [];
        const resolvedFacts = continuing
            ? selectedEntries.map((selected) => readTriageRetainedEntrySessionFactsV1(selected, retainedInputs, sourceContext.targetedContributions))
            : await Promise.all(
                selectedEntries.map((selected) => readTriageEntrySessionFactsV1(host, selected, sourceContext.targetedContributions ?? undefined, context.signal)),
            );
        if (context.signal.aborted) return finish({ v: 1, status: 'cancelled' });
        for (let index = 0; index < selectedEntries.length; index += 1) {
            const facts = resolvedFacts[index] ?? null;
            if (facts === null || 'codes' in facts) { unavailableKeys.push(triageEntryRowKey(selectedEntries[index]!.entryRef)); continue; }
            entries.push(facts);
        }
        if (!continuing && entries.length === 0) return finish({ v: 1, status: 'unavailable', reason: 'noEntriesAvailable', unavailableKeys });
        if (!continuing && destination === 'single' && unavailableKeys.length > 0) {
            return finish({ v: 1, status: 'unavailable', reason: 'singleEntryRequired', unavailableKeys });
        }
        const executionHost = createTriageConfiguredActionHost(context, { signal: context.signal });
        const result = await runTriageConfiguredActionV1(executionHost, {
            actionId: input.handoff.configuredActionId, destination, entries, unavailableKeys,
            ...(input.singleIntent === undefined ? {} : { singleIntent: input.singleIntent }),
            ...(continuing ? { selectedEntries } : {}),
            ...(input.reviewChoices === undefined ? {} : { reviewChoices: input.reviewChoices }),
            ...(input.resumeReview === undefined ? {} : { resumeReview: input.resumeReview }),
            ...(resumeStart === undefined ? {} : { resumeStart }),
            ...(input.drafts === undefined ? {} : { settlements: entries.map((entry) => {
                const draft = input.drafts?.[destination === 'oneSessionForAllEntries' ? 0
                    : (selectedIndexByRowKey.get(entry.key) ?? -1)];
                return draft;
            }) }),
        }, { signal: context.signal });
        return finish(result);
    };
}
