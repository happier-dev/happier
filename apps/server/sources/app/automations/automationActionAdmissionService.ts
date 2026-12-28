import {
    AutomationActionAdmitRequestV1Schema,
    type AutomationActionAdmitRequestV1,
    type AutomationActionAdmitResultV1,
    type RestrictedSpawnBeforeActionSelectionV1,
} from '@happier-dev/protocol/automations/automationActionOccurrenceV1';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { automationSubjectKeyMatchesV1, type AutomationSubjectContextV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { admitAutomationRunsTx, type AutomationRunAdmissionRequest, type AutomationRunAdmissionIneligibleReason } from './automationRunAdmissionService';
import { automationActionTriggerConfigurationSelect, decodeAutomationActionTriggerConfiguration } from './automationActionTriggerConfiguration';
import { readAutomationRunCauseChainTx } from './automationTriggerCauseChain';
import { rejoinAutomationOccurrenceInsertRace } from './automationOccurrencePersistence';
import { resolveAutomationPresetPoolSelections } from './automationPresetPoolSelection';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { readAutomationActionIndex } from './automationSharedWorkflowSummaries';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { AutomationSessionSendSelectionV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';

/** Only the existing requester-visible index can establish an empty selection. */
export async function selectProtectedSessionSendAutomations(input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; actionId: string; serverIdentityId: string; sessionId: string;
}>): Promise<ReturnType<typeof AutomationSessionSendSelectionV1Schema.parse>> {
    const { rows } = await readAutomationActionIndex(input);
    const subjects: readonly AutomationSubjectContextV1[] = [{
        role: 'operand', subject: { kind: 'session', serverId: input.serverIdentityId, sessionId: input.sessionId },
    }];
    const needsPrivateMatching = rows.some(row => {
        if (!('actionIds' in row)) return false;
        // Only the signed Session is known here. Other subject facts still belong to the private matcher.
        if (row.subjectKind !== 'session' || !row.subjectKey) return true;
        const sharedWorkflow = row.ownerAccountId === input.accountId ? undefined : row.workflowId;
        return automationSubjectKeyMatchesV1(row.subjectKey, subjects, sharedWorkflow, row.subjectKind);
    });
    return { status: needsPrivateMatching ? 'client_required' : 'ready' };
}

/** Home can verify the requester’s selected references without opening definitions or admitting Runs. */
export async function isCurrentRestrictedSpawnBeforeActionSelectionInTx(tx: Tx, input: Readonly<{
    accountId: string;
    actionId: string;
    selection: RestrictedSpawnBeforeActionSelectionV1;
}>): Promise<boolean> {
    const byId = new Map<string, RestrictedSpawnBeforeActionSelectionV1[number]>(input.selection.map(ref => [ref.triggerId, ref]));
    if (byId.size !== input.selection.length) return false;
    const decode = (row: Parameters<typeof decodeAutomationActionTriggerConfiguration>[0]) => {
        try {
            return decodeAutomationActionTriggerConfiguration(row);
        } catch {
            return undefined;
        }
    };
    const isBefore = (definition: ReturnType<typeof decode>) => definition !== undefined
        && !('consentFor' in definition) && definition.phase === 'before' && definition.actionIds.includes(input.actionId);
    for (const ids of portableQueryChunks({ values: [...byId.keys()], bindingsPerValue: 1, fixedBindings: 6 })) {
        const triggers = await tx.automationTrigger.findMany({
            where: { id: { in: [...ids] }, kind: 'action', enabled: true, deletedAt: null,
                automation: { accountId: input.accountId, enabled: true, deletedAt: null } },
            select: { id: true, automationId: true, revision: true, ...automationActionTriggerConfigurationSelect },
        });
        if (triggers.length !== ids.length) return false;
        const sources: { automationId: string; triggerId: string }[] = [];
        for (const trigger of triggers) {
            const ref = byId.get(trigger.id);
            if (!ref || trigger.automationId !== ref.automationId || trigger.revision !== ref.triggerRevision) return false;
            const definition = decode(trigger);
            if (definition && 'consentFor' in definition) sources.push(definition.consentFor);
            else if (!isBefore(definition)) return false;
        }
        if (sources.length === 0) continue;
        const sourceRows = await tx.automationTrigger.findMany({
            where: { id: { in: sources.map(source => source.triggerId) }, kind: 'action', enabled: true,
                deletedAt: null, reachesOthers: true, automation: { enabled: true, deletedAt: null } },
            select: { id: true, automationId: true, ...automationActionTriggerConfigurationSelect },
        });
        const bySourceId = new Map(sourceRows.map(row => [row.id, row]));
        if (sources.some(source => {
            const row = bySourceId.get(source.triggerId);
            return row?.automationId !== source.automationId || !isBefore(decode(row));
        })) return false;
    }
    return true;
}

/** Selected occurrences enter ordinary actor-owned Run admission in one batch. */
export async function admitAutomationActionOccurrencesV1(params: Readonly<{
    accountId: string;
    input: AutomationActionAdmitRequestV1;
    io?: MachineDaemonPresenceSocketServer;
}>): Promise<AutomationActionAdmitResultV1> {
    const input = AutomationActionAdmitRequestV1Schema.parse(params.input);
    if (input.triggers.length === 0) return { results: [] };
    const presetPoolSelections = params.io ? await resolveAutomationPresetPoolSelections({
        accountId: params.accountId, io: params.io,
        requests: input.triggers.map(ref => ({
            automationId: ref.automationId, requestKey: `${ref.triggerId}:${input.evidence.occurredAt}`,
        })),
    }) : undefined;
    return rejoinAutomationOccurrenceInsertRace(() => inTx(async tx => {
        const admissions: AutomationRunAdmissionRequest[] = [];
        const indexesByOccurrence = new Map<string, number>();
        const occurrenceIndexes = input.triggers.map(ref => {
            const evidence = ref.actionId === undefined ? input.evidence : { ...input.evidence, actionId: ref.actionId };
            const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId: ref.triggerId, evidence });
            const key = JSON.stringify([ref.automationId, occurrenceKey]);
            const existingIndex = indexesByOccurrence.get(key);
            if (existingIndex !== undefined) return existingIndex;
            const index = admissions.length;
            indexesByOccurrence.set(key, index);
            const { v: _v, kind: _kind, subjects: _subjects, occurredAt, ...runEvidence } = evidence;
            admissions.push({
                automationId: ref.automationId,
                now: new Date(occurredAt),
                cause: { kind: 'trigger', triggerKind: 'action', triggerId: ref.triggerId,
                    triggerRevision: ref.triggerRevision, occurredAt, occurrenceKey, evidence: runEvidence },
            });
            return index;
        });
        const admitted = await admitAutomationRunsTx({
            tx, accountId: params.accountId, admissions,
            ...(presetPoolSelections ? { presetPoolSelections } : {}),
            qualifyNew: async (requests, triggers) => {
                const originId = input.evidence.originRunId;
                const origin = originId === undefined ? null
                    : await tx.automationRun.findFirst({ where: { id: originId, accountId: params.accountId },
                        select: { id: true } });
                const causeChain = await readAutomationRunCauseChainTx(tx, origin?.id ?? null);
                const qualified = new Map<AutomationRunAdmissionRequest, { kind: 'ineligible'; reason: AutomationRunAdmissionIneligibleReason }
                    | { runTargetMachineId: string }>();
                for (const request of requests) {
                    const cause = request.cause;
                    if (cause.kind !== 'trigger' || cause.triggerKind !== 'action') throw new Error('Expected Action occurrence');
                    const skip = (reason: AutomationRunAdmissionIneligibleReason) => qualified.set(request, { kind: 'ineligible', reason });
                    if (originId !== undefined && !origin) { skip('originRunNotFound'); continue; }
                    const trigger = triggers.get(cause.triggerId);
                    if (!trigger || trigger.automationId !== request.automationId || trigger.kind !== 'action') {
                        skip('triggerNotFound'); continue;
                    }
                    if (causeChain.triggerIds.has(trigger.id)) { skip('causeSuppressed'); continue; }
                    const definition = decodeAutomationActionTriggerConfiguration(trigger);
                    const evidence = cause.evidence;
                    if ('consentFor' in definition) {
                        if (evidence.machineId === undefined) skip('machineRequired');
                        else qualified.set(request, { runTargetMachineId: evidence.machineId });
                    } else if (definition.phase !== evidence.phase || !definition.actionIds.includes(evidence.actionId)) {
                        skip('triggerKindMismatch');
                    } else if (definition.subjectKey !== undefined && !automationSubjectKeyMatchesV1(
                        definition.subjectKey, input.evidence.subjects, undefined, definition.subjectKind)) {
                        skip('subjectMismatch');
                    }
                }
                return qualified;
            },
        });
        return { results: input.triggers.map(({ automationId, triggerId }, position) => {
            const result = admitted[occurrenceIndexes[position]!]!;
            return result.kind === 'ineligible'
                ? { automationId, triggerId, kind: 'skipped', reason: result.reason === 'featureDisabled' ? 'feature_disabled' : result.reason }
                : { automationId, triggerId, kind: result.kind, runId: result.run.id };
        }) };
    }));
}
