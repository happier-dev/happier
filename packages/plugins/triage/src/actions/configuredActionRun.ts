import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { TriageSessionHandoffResultV1 } from '@happier-dev/triage-protocol/v1';
import { triageEntryRowKey } from '../projection/listWindow.js';
import { runTriageConfiguredActionV1, runTriageConfiguredHandoffV1, type TriageConfiguredActionRunRequestV1 } from '../sessions/configuredActionRun.js';
import { readTriageEntrySessionFactsV1, readTriageRetainedEntrySessionFactsV1,
    type TriageEntrySessionSourceFactsV1 } from '../sessions/readEntrySessionFacts.js';
import { createTriageConfiguredActionHost } from './configuredActionHost.js';
import { indexTriageAdmittedSourcesV1 } from '../corpus/configuration/accountDataSources.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import {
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

/** Portable transport of the configured owner, with optional ordinary UI authoring. */
export function createTriageRunConfiguredActionHandler() {
    return async (value: JsonValue | undefined, context: PluginAccountActionContext): Promise<TriageRunConfiguredActionResultV1> => {
        const input = TriageRunConfiguredActionInputV1Schema.parse(value);
        const host = createTriageConfiguredActionHost(context);
        if (input.handoff.context.kind !== 'entries') {
            const finish = (handoff: TriageSessionHandoffResultV1) => ({ v: 1 as const, handoff,
                ...(input.resumeStart === undefined ? {} : { recovery: input.resumeStart }) });
            if (context.signal.aborted) return finish({ kind: 'cancelled' });
            if (input.drafts !== undefined || input.reviewChoices !== undefined || input.resumeReview !== undefined || input.singleIntent !== undefined) {
                return finish({ kind: 'unavailable', reason: 'scopeMismatch' });
            }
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
            const entries: Array<TriageConfiguredActionRunRequestV1['entries'][number]> = [];
            if (selected.length > 0) {
                try {
                    const sourceContext = await readConfiguredSourceContext(context);
                    if (context.signal.aborted) return finish({ kind: 'cancelled' });
                    if (sourceContext.targetedContributions === null) return finish({ kind: 'unavailable', reason: 'evidenceInvalid' });
                    const resolvedFacts = await Promise.all(
                        selected.map((entry) => readTriageEntrySessionFactsV1(host, entry, sourceContext.targetedContributions!, context.signal)),
                    );
                    if (context.signal.aborted) return finish({ kind: 'cancelled' });
                    for (const facts of resolvedFacts) {
                        if (facts === null) return finish({ kind: 'unavailable', reason: 'evidenceInvalid' });
                        entries.push(facts);
                    }
                } catch (error) {
                    if (context.signal.aborted) return finish({ kind: 'cancelled' });
                    throw error;
                }
            }
            // Only the canonical Action front door supplies these exact targets.
            const resolved = context.sessionTargetsV1;
            return TriageRunConfiguredActionResultV1Schema.parse(await runTriageConfiguredHandoffV1(host, input.handoff, {
                entries, signal: context.signal, ...(resolved?.targets.length === 1 ? { session: resolved.targets[0] } : {}),
                ...(input.resumeStart === undefined ? {} : { resumeStart: input.resumeStart }),
            }));
        }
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
            if (facts === null) { unavailableKeys.push(triageEntryRowKey(selectedEntries[index]!.entryRef)); continue; }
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
