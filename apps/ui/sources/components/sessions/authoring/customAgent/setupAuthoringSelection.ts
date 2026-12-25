import { resolvePermissionPrivilegeOrdinal } from '@happier-dev/protocol/actions/permissionPrivilege';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readRoleEffortFromSessionConfigOptionOverridesV1, roleEngineModelFieldsV1, type RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { SessionSetupBodyV1Schema, type SessionSetupBodyV1 } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { buildSessionConfigOptionOverridesFromServerStart } from '@happier-dev/protocol/sessions/metadata/metadataOverridesV1';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import type { WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';

/** A Setup that sets nothing: every choice follows its host. */
export const EMPTY_SESSION_SETUP: SessionSetupBodyV1 = Object.freeze(SessionSetupBodyV1Schema.parse({}));

function readSetupAgentTarget(setup: SessionSetupBodyV1) {
    if (setup.preferredAgentTargetKey === undefined) return undefined;
    const parsed = AgentExecutionTargetV1Schema.safeParse(parseBackendTargetKeyV2(setup.preferredAgentTargetKey));
    return parsed.success ? parsed.data : undefined;
}

/** The engine a Setup names (Agent, model, effort), in the vocabulary Role and preset rows present. */
export function readSetupEngine(setup: Pick<SessionSetupBodyV1, 'preferredAgentTargetKey' | 'preferredModelSelection' | 'configuration'>): RoleEngineV1 | undefined {
    if (!setup.preferredAgentTargetKey) return undefined;
    const effort = setup.configuration
        ? readRoleEffortFromSessionConfigOptionOverridesV1(buildSessionConfigOptionOverridesFromServerStart(setup.configuration)) : undefined;
    return {
        agentTargetKey: setup.preferredAgentTargetKey,
        ...roleEngineModelFieldsV1(setup.preferredModelSelection?.ref),
        ...(effort ? { effort } : {}),
    };
}

/** A Setup as the shared authoring controls read it. */
export function readSetupAuthoringSelection(setup: SessionSetupBodyV1): WorkflowStepExecutionSelection {
    const approval = setup.approvalProfileId === undefined ? {} : { approvalProfileId: setup.approvalProfileId };
    const agentTarget = readSetupAgentTarget(setup);
    if (!agentTarget) return approval;
    const permissionMode = setup.defaultPermissionModeByTargetKey[buildBackendTargetKeyV2(agentTarget)];
    const { configuration } = setup;
    const overrides = configuration ? buildSessionConfigOptionOverridesFromServerStart(configuration) : null;
    return {
        ...approval,
        agentTarget,
        modelSelection: setup.preferredModelSelection ?? null,
        ...(configuration?.mode.value ? { acpSessionModeId: configuration.mode.value } : {}),
        ...(overrides ? { sessionConfigOptionOverrides: overrides } : {}),
        ...(permissionMode === undefined ? {} : { permissionMode }),
    };
}

export function writeSetupConfiguration(
    current: SessionSetupBodyV1['configuration'],
    selection: Pick<WorkflowStepExecutionSelection, 'acpSessionModeId' | 'sessionConfigOptionOverrides'>,
    now: number,
): SessionSetupBodyV1['configuration'] {
    const { mode: _mode, options: _options, model, permissionIntent, ...kept } = current ?? {};
    const options = Object.entries(selection.sessionConfigOptionOverrides?.overrides ?? {})
        .map(([id, option]) => [id, { value: option.value, updatedAtMs: option.updatedAt }] as const);
    const modeId = selection.acpSessionModeId ?? null;
    // An all-default configuration would hide the parent's; a Setup that sets none omits it.
    if (modeId === null && options.length === 0 && !model?.value && !permissionIntent?.value
        && Object.keys(kept).length === 0) return undefined;
    return {
        ...kept,
        mode: { value: modeId, updatedAtMs: now },
        model: model ?? { value: null, updatedAtMs: now },
        permissionIntent: permissionIntent ?? { value: null, updatedAtMs: now },
        options: Object.fromEntries(options),
    };
}

/** The permission after the Agent changed: the chosen one stays, unless the Setup already holds a stricter one for the new Agent. */
function carryPermissionToAgent<Mode extends string>(chosen: Mode | undefined, kept: Mode | undefined): Mode | undefined {
    if (chosen === undefined || kept === undefined) return chosen ?? kept;
    return (resolvePermissionPrivilegeOrdinal(kept) ?? 0) < (resolvePermissionPrivilegeOrdinal(chosen) ?? 0) ? kept : chosen;
}

/**
 * The Setup after one authored change from the shared controls. What belongs to an Agent (model, mode, effort,
 * accounts) stays with it: another Agent starts without them. The permission stays chosen, as in the composer.
 */
export function applySetupAuthoringSelection(
    setup: SessionSetupBodyV1,
    fields: Partial<WorkflowStepExecutionSelection>,
    now: number,
): SessionSetupBodyV1 {
    const selection = { ...readSetupAuthoringSelection(setup), ...fields };
    const previousTarget = readSetupAgentTarget(setup);
    const agentTarget = selection.agentTarget ?? undefined;
    const targetKey = agentTarget && buildBackendTargetKeyV2(agentTarget);
    const sameAgent = targetKey !== undefined && previousTarget !== undefined && targetKey === buildBackendTargetKeyV2(previousTarget);
    const model = agentTarget ? readAuthoredSessionModelSelection(selection) : undefined;
    const chosenPermission = selection.permissionMode ?? undefined;
    const permissionMode = sameAgent || 'permissionMode' in fields || targetKey === undefined ? chosenPermission
        : carryPermissionToAgent(chosenPermission, setup.defaultPermissionModeByTargetKey[targetKey]);
    const configuration = agentTarget ? writeSetupConfiguration(sameAgent ? setup.configuration : undefined, selection, now) : undefined;
    const { preferredAgentTargetKey: _agent, preferredModelSelection: _model, configuration: _configuration,
        connectedAccounts, approvalProfileId: _approval, ...kept } = setup;
    return SessionSetupBodyV1Schema.parse({
        ...kept,
        ...(targetKey ? { preferredAgentTargetKey: targetKey } : {}),
        ...(model && model.ref.agentTargetKey === targetKey ? { preferredModelSelection: model } : {}),
        ...(configuration ? { configuration } : {}),
        defaultPermissionModeByTargetKey: targetKey && permissionMode ? { [targetKey]: permissionMode } : {},
        defaultPersistenceModeByTargetKey: sameAgent ? setup.defaultPersistenceModeByTargetKey : {},
        ...(sameAgent && connectedAccounts !== undefined ? { connectedAccounts } : {}),
        ...(selection.approvalProfileId === undefined ? {} : { approvalProfileId: selection.approvalProfileId }),
    });
}
