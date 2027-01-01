import { type RoleWorkspaceWritesV1 } from '@happier-dev/plugin-sdk/protocol';
import type { AgentSessionProviderBinding, AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';
import type { QueryOptions } from '../../../sdk/types.js';
import { buildClaudeHookSettingsOverlay } from '../../../hooks/settings.js';
import { buildClaudeMcpConfigArgs } from '../../../mcp/materializeConfigArgs.js';
import { resolveClaudeSessionLaunchSettingsOverlayArgs } from '../../launchSettings.js';
import {
    buildClaudePermissionModeArgs,
    readClaudeSessionPermissionModeOverride,
    resolveClaudePermissionModeFromRuntimeMode,
    shouldAllowClaudePermissionBypass,
    type ClaudePermissionModeInput,
} from '../../permissionMode.js';
import { buildClaudePluginDirArgs } from '../../pluginDirArgs.js';
import { isClaudeUltracodeSupportedModelId } from '../../reasoningEffort.js';
import type { ClaudeAgentSdkTurnOperationsParams } from './session.js';

/** Turn and resumed control queries share every prefix-affecting launch decision. */
export async function buildClaudeSdkQueryLaunchOptions(params: ClaudeAgentSdkTurnOperationsParams, state: ClaudePermissionModeInput & Readonly<{
    skills: AgentSessionSkillDelivery | undefined;
    workspaceWrites: RoleWorkspaceWritesV1;
    modelId: string | null;
    providerModel: AgentSessionProviderBinding['model'] | undefined;
    fallbackModel: string | null;
    effort: string | null;
    ultracode: boolean;
    nativeUsageLimitWaiting?: false;
    hookPluginDir: string | null;
    mcpServers: ClaudeAgentSdkTurnOperationsParams['mcpServers'];
    skillOverrides: Readonly<Record<string, 'off'>>;
    resolvePermission: NonNullable<QueryOptions['canCallTool']>;
    onMcpElicitation: QueryOptions['onMcpElicitation'] | null;
    getOAuthToken: QueryOptions['getOAuthToken'] | null;
}>): Promise<Readonly<{ options: QueryOptions; launchEffort: string | null }>> {
    const { sandbox, ...advancedOptions } = params.advancedOptions ?? {};
    const launchSettings = {
        ...buildClaudeHookSettingsOverlay(),
        ...(sandbox === undefined ? {} : { sandbox }),
        ...(state.ultracode && isClaudeUltracodeSupportedModelId(state.modelId, state.providerModel)
            ? { ultracode: true } : {}),
    };
    const model = state.modelId;
    const permissionMode = resolveClaudePermissionModeFromRuntimeMode(state);
    const args = await resolveClaudeSessionLaunchSettingsOverlayArgs({
        args: [], interactionKind: 'noninteractive_sdk', permissionMode,
        launchSettings, workspaceWrites: state.workspaceWrites,
        nativeSandbox: params.nativeSandbox,
        launchEnv: params.launchEnv,
        cwd: params.directory,
        skillOverrides: state.skillOverrides,
        mcpToolPolicy: params.mcpToolPolicy, providerSettingsEnv: params.providerSettingsEnv,
        allowedTools: params.allowedTools, unlistedTools: params.unlistedTools,
    }, message => params.ctx.logger.warn(message));
    const settingsJson = args.includes('--settings') ? args[args.indexOf('--settings') + 1]
        : Object.keys(launchSettings).length > 0 ? JSON.stringify(launchSettings) : undefined;
    return {
        launchEffort: launchSettings.ultracode ? 'xhigh' : state.effort,
        options: {
            cwd: params.directory, env: params.launchEnv, skills: state.skills, abort: params.abortSignal,
            allowDangerouslySkipPermissions: shouldAllowClaudePermissionBypass(params.launchEnv),
            permissionMode,
            ...(model ? { model } : {}),
            ...(state.fallbackModel ? { fallbackModel: state.fallbackModel } : {}),
            ...(state.effort ? { effort: state.effort } : {}),
            extraArgs: [
                ...(readClaudeSessionPermissionModeOverride(state.agentModeId) === 'default'
                    ? buildClaudePermissionModeArgs('default', { explicitDefault: true }) : []),
                ...(params.publishTranscriptMessages === true || params.publishSdkMessages === true
                    ? ['--include-partial-messages'] : []),
                ...(params.supportsSystemPromptSnapshotOff === true ? ['--system-prompt-snapshot', 'off'] : []),
                ...buildClaudePluginDirArgs({ hookPluginDir: state.hookPluginDir, skills: state.skills }),
                ...buildClaudeMcpConfigArgs(state.mcpServers, params.launchEnv),
            ],
            ...(settingsJson ? { settingsJson } : {}),
            ...(params.unlistedTools !== 'deny' || !state.hookPluginDir ? { canCallTool: state.resolvePermission } : {}),
            ...(state.onMcpElicitation ? { onMcpElicitation: state.onMcpElicitation } : {}),
            ...(state.getOAuthToken ? { getOAuthToken: state.getOAuthToken } : {}),
            ...advancedOptions,
            nativeUsageLimitWaiting: state.nativeUsageLimitWaiting,
            ...(params.enableFileCheckpointing ? { enableFileCheckpointing: true } : {}),
            allowedTools: params.allowedTools, unlistedTools: params.unlistedTools,
            settingSources: params.unlistedTools === 'deny' && !state.hookPluginDir ? [] : params.settingSources,
            ...(params.startupInstructions ? { appendSystemPrompt: params.startupInstructions, appendSystemPromptFile: true } : {}),
        },
    };
}
