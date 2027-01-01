import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SYNCED_SESSION_AUTHORING_FIELD_IDS_V2, SyncedSessionAuthoringValueV2Schema, type SyncedSessionAuthoringFieldIdV2, type SyncedSessionAuthoringValueV2 } from '@happier-dev/protocol/sessions/authoring/index';
import { isReleasedGeminiAutomaticModelId } from '@happier-dev/protocol/providers/model-selection';
import { SyncedSessionAuthoringValueV1Schema } from '@happier-dev/protocol/sessions/authoring/syncedSessionAuthoringV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { resolveAgentExecutionTargetForPersistedSelection } from '@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget';
import { projectSyncedSessionAutomation } from '@/sync/domains/automations/automationDraft';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Projects the safe synchronized subset through the protocol field catalog.
 * Fields are parsed independently so one malformed optional selection cannot
 * discard otherwise recoverable authoring intent.
 */
export function projectSyncedSessionAuthoringFields(value: unknown): Partial<SyncedSessionAuthoringValueV2> {
    return projectSessionAuthoringFields(value, false);
}

/** Reads retained fields independently while keeping new authoring input strict. */
export function readSyncedSessionAuthoringFields(value: unknown): Partial<SyncedSessionAuthoringValueV2> {
    return projectSessionAuthoringFields(value, true);
}

function projectSessionAuthoringFields(value: unknown, stored: boolean): Partial<SyncedSessionAuthoringValueV2> {
    if (!isRecord(value)) return {};

    const projected: Partial<Record<SyncedSessionAuthoringFieldIdV2, unknown>> = {};
    for (const fieldId of SYNCED_SESSION_AUTHORING_FIELD_IDS_V2) {
        if (!Object.prototype.hasOwnProperty.call(value, fieldId)) continue;
        const schema = SyncedSessionAuthoringValueV2Schema.shape[fieldId];
        const parsed = (stored ? createStoredReadSchema(schema) : schema).safeParse(value[fieldId]);
        if (parsed.success) {
            projected[fieldId] = parsed.data;
        }
    }
    return projected as Partial<SyncedSessionAuthoringValueV2>;
}

/**
 * Projects the published 0.2 draft vocabulary into the safe canonical subset.
 * This is a reader bridge only: 0.3 writers still emit catalogued 0.3 fields.
 */
export function projectPredecessorSessionDraftAuthoringFields(
    value: unknown,
    updatedAt: number,
): Partial<SyncedSessionAuthoringValueV2> {
    if (!isRecord(value)) return {};

    const machineId = SyncedSessionAuthoringValueV1Schema.shape.machineId.safeParse(value.machineId);
    const serverId = SyncedSessionAuthoringValueV1Schema.shape.serverId.safeParse(value.serverId);
    const agentId = SyncedSessionAuthoringValueV1Schema.shape.agentId.safeParse(value.agentId);
    const backendTarget = SyncedSessionAuthoringValueV1Schema.shape.backendTarget.safeParse(value.backendTarget);
    const modelId = SyncedSessionAuthoringValueV1Schema.shape.modelId.safeParse(value.modelId);

    let canonicalBackendTarget = null;
    if (backendTarget.success && backendTarget.data) {
        try {
            canonicalBackendTarget = readBackendTargetRefV2(backendTarget.data);
        } catch {
            canonicalBackendTarget = null;
        }
    }
    const agentTarget = resolveAgentExecutionTargetForPersistedSelection({
        backendTarget: canonicalBackendTarget,
        fallbackAgentId: agentId.success ? agentId.data : null,
    });
    const executionTarget = machineId.success && machineId.data && serverId.success && serverId.data
        ? {
            kind: 'machine' as const,
            target: { machineId: machineId.data, serverId: serverId.data },
        }
        : undefined;
    const agentTargetKey = agentTarget ? buildBackendTargetKeyV2(agentTarget) : null;
    const modelSelection = modelId.success && modelId.data && agentTargetKey
        ? isReleasedGeminiAutomaticModelId(modelId.data, agentTargetKey)
            ? null
            : {
                v: 1 as const,
                ref: { agentTargetKey, providerConnectionId: null, modelId: modelId.data },
                updatedAt,
            }
        : undefined;

    return {
        ...(executionTarget ? { executionTarget } : {}),
        ...(agentTarget ? { agentTarget } : {}),
        ...(modelSelection !== undefined ? { modelSelection } : {}),
    };
}

/**
 * Projects the UI New Session draft (canonical plus retired compatibility
 * selections) onto the catalogued synchronized authoring fields. The canonical
 * `executionTarget`/`agentTarget` selections win; the retired flat vocabulary
 * only feeds their derivation and is never projected itself.
 */
export function projectNewSessionDraftSyncedAuthoringFields(params: Readonly<{
    draft: NewSessionDraft;
    scopeServerId: string;
}>): Partial<SyncedSessionAuthoringValueV2> {
    const draft = params.draft;
    const choice = draft.authoredAgentChoice;
    const startAs = choice?.kind === 'crew'
        ? { ...choice, ...(draft.keepRunningAsBot ? { keepRunningAsBot: true } : {}) }
        : choice?.kind === 'role' ? choice : null;
    const executionTarget = draft.executionTarget !== undefined ? draft.executionTarget : (draft.selectedMachineId
        ? {
            kind: 'machine' as const,
            target: {
                serverId: draft.targetServerId?.trim() || params.scopeServerId,
                machineId: draft.selectedMachineId,
            },
        }
        : null);
    return projectSyncedSessionAuthoringFields({
        targetType: 'new_session',
        sessionName: draft.sessionName ?? null,
        initialSessionFacts: draft.initialSessionFacts ?? null,
        ...(draft.continuedSession === undefined ? {} : { continuedSession: draft.continuedSession }),
        memoryEnabled: draft.memoryEnabled ?? null,
        ...(draft.startSettings === undefined ? {} : { startSettings: draft.startSettings }),
        promptStack: draft.promptStack ?? null,
        executionTarget,
        ...(draft.sessionPlacement === undefined ? {} : { sessionPlacement: draft.sessionPlacement }),
        ...(draft.temporaryComputerActivationRef !== undefined
            ? { temporaryComputerActivationRef: draft.temporaryComputerActivationRef }
            : {}),
        ...(draft.selectedPath ? { directory: draft.selectedPath } : {}),
        // An absent kind beside a chosen folder means that folder; it must replace a saved 'managed'.
        ...(draft.directoryKind || draft.selectedPath ? { directoryKind: draft.directoryKind ?? 'path' } : {}),
        ...(draft.checkoutCreationDraft !== undefined ? { checkoutCreationDraft: draft.checkoutCreationDraft } : {}),
        ...(draft.access !== undefined ? { access: draft.access } : {}),
        ...(draft.initialTriggers !== undefined ? { initialTriggers: draft.initialTriggers } : {}),
        ...(draft.primaryTeamId !== undefined ? { primaryTeamId: draft.primaryTeamId } : {}),
        ...(draft.projectContext !== undefined ? { projectContext: draft.projectContext } : {}),
        ...(draft.organizationPlacement ? { organizationPlacement: draft.organizationPlacement } : {}),
        agentTarget: draft.agentTarget !== undefined
            ? draft.agentTarget
            : resolveAgentExecutionTargetForPersistedSelection({
                backendTarget: draft.backendTarget ?? null,
                fallbackAgentId: draft.agentType,
            }),
        ...(draft.transcriptStorage !== undefined ? { transcriptStorage: draft.transcriptStorage } : {}),
        startAs,
        profileId: draft.selectedProfileId,
        ...(draft.approvalProfileId === undefined ? {} : { approvalProfileId: draft.approvalProfileId }),
        ...(draft.multiProviderPoolId === undefined ? {} : { multiProviderPoolId: draft.multiProviderPoolId }),
        ...(draft.resumeSessionId ? { resumeSessionId: draft.resumeSessionId } : {}),
        permissionMode: draft.permissionMode,
        ...(draft.modelSelection !== undefined ? { modelSelection: draft.modelSelection } : {}),
        ...(draft.capabilitySelection !== undefined ? { capabilitySelection: draft.capabilitySelection } : {}),
        ...(draft.runtimeDescriptorV1 !== undefined ? { runtimeDescriptorV1: draft.runtimeDescriptorV1 } : {}),
        acpSessionModeId: draft.acpSessionModeId,
        ...(draft.automationDraft ? { automation: projectSyncedSessionAutomation(draft.automationDraft) } : {}),
    });
}
