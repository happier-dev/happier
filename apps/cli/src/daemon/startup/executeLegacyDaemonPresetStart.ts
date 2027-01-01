import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildConfiguredAcpAgentSelectionV1, listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import type { createActionExecutor } from '@happier-dev/protocol';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import { SPAWN_SESSION_ERROR_CODES, SpawnSessionErrorCodeSchema } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { projectSpawnValidationFailure, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';

/** The released local-control request carries authoring, so enter ordinary Start admission. */
export async function executeLegacyDaemonPresetStart(input: Readonly<{
    options: SpawnSessionOptions;
    executionTarget: SessionExecutionTargetV1;
    execute: ReturnType<typeof createActionExecutor>['execute'];
    signal?: AbortSignal;
}>): Promise<SpawnSessionResult> {
    const { options, executionTarget } = input;
    const {
        profileId, secretReferenceOverlay, backendTarget, agentArgs, modelSelection, agentModeId, connectedServices,
        approvalProfileId, capabilitySelection, transcriptStorage, environmentVariables, initialAccess, primaryTeamId,
        teamCredentialBindings, checkoutCreationDraft, agentSessionStartupInstructionsV1, terminal, promptStack,
        memoryEnabled, identity, manager, allowedTools, unlistedTools, sessionConfigOptionOverrides,
        windowsRemoteSessionLaunchMode, windowsRemoteSessionConsole, windowsTerminalWindowName,
    } = options;
    let agentTarget = options.agentTarget;
    if (!agentTarget && backendTarget) {
        if (backendTarget.sourceKind === 'configured') {
            agentTarget = buildConfiguredAcpAgentSelectionV1(backendTarget.configuredBackendId ?? backendTarget.backendId).agentTarget;
        } else {
            const { backendId } = backendTarget;
            const declaration = readAgentCatalogSnapshot({ agentId: backendId }).agentDefinitionsById.get(backendId);
            agentTarget = declaration?.identity ? listAgentExecutionTargetsV1(declaration.identity)[0] : undefined;
        }
    }
    if (backendTarget && !agentTarget) return projectSpawnValidationFailure('target_unavailable');
    const permissionMode = options.permissionMode === undefined ? undefined
        : parseAgentPermissionIntentV1Alias(options.permissionMode) ?? undefined;
    const windows = windowsRemoteSessionLaunchMode || windowsRemoteSessionConsole || windowsTerminalWindowName
        ? { launchMode: windowsRemoteSessionLaunchMode, console: windowsRemoteSessionConsole, windowName: windowsTerminalWindowName }
        : undefined;
    const configStamp = sessionConfigOptionOverrides?.updatedAt ?? 0;
    const authored = SessionSpawnNewActionInputV2Schema.safeParse({
        executionTarget,
        creationKey: options.spawnNonce,
        directory: options.directoryKind === 'managed' ? { kind: 'managed' } : { kind: 'path', path: options.directory },
        title: options.initialTitle, profileId, secretReferenceOverlay, agentTarget, agentArgs, modelSelection,
        agentModeId, permissionMode, approvalProfileId, connectedServices, capabilitySelection, transcriptStorage,
        environmentVariables, initialAccess, primaryTeamId, teamCredentialBindings, checkoutCreationDraft,
        agentSessionStartupInstructionsV1, promptStack, memoryEnabled, identity, manager, allowedTools, unlistedTools,
        ...(terminal || windows ? { terminal: { ...terminal, windows, mode: terminal?.mode === 'plain' ? 'integrated' : terminal?.mode } } : {}),
        ...(sessionConfigOptionOverrides ? { configuration: {
            mode: { value: null, updatedAtMs: configStamp },
            model: { value: null, updatedAtMs: configStamp },
            permissionIntent: { value: null, updatedAtMs: configStamp },
            options: Object.fromEntries(Object.entries(sessionConfigOptionOverrides.overrides).map(([id, option]) =>
                [id, { value: option.value, updatedAtMs: option.updatedAt }])),
        } } : {}),
    });
    if (!authored.success) return projectSpawnValidationFailure('invalid_params');
    const result = await input.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, authored.data, {
        surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: executionTarget.serverId, signal: input.signal,
    });
    if (result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
        return projectSpawnValidationFailure('approval_required');
    }
    const settled = SessionSpawnNewActionResultV1Schema.safeParse(result.ok ? result.result : result.details);
    if (!settled.success) {
        return result.ok ? projectSpawnValidationFailure('admission_unavailable')
            : projectSpawnValidationFailure(result.errorCode, result.error);
    }
    const spawn = settled.data;
    if (spawn.type === 'success') return { type: 'success', sessionId: spawn.sessionId };
    if (spawn.type === 'pending') return {
        type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        errorMessage: 'Session start is pending',
    };
    if ('launchError' in spawn && spawn.launchError) return {
        type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: spawn.launchError.message, errorDetail: spawn.launchError,
        ...(spawn.sessionId ? { sessionId: spawn.sessionId } : {}),
    };
    const code = SpawnSessionErrorCodeSchema.safeParse(spawn.code);
    const refusal = projectSpawnValidationFailure(spawn.code);
    return { ...refusal, ...(code.success ? { errorCode: code.data } : {}) };
}
