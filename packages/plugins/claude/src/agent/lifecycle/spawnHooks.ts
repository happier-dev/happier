import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { HAPPIER_CLAUDE_CONFIG_DIR_ENV, resolveClaudeConfigDirOverride, resolveClaudeConfigDirEnvOverlay } from '../environment.js';
import { resolveClaudeExternalSandboxEnv } from '../runtime/launchSettings.js';

type ClaudeDaemonResolvedTool =
    | Readonly<{
        ok: true;
        command: string;
        args: readonly string[];
    }>
    | Readonly<{
        ok: false;
        errorMessage: string;
    }>;

type ClaudeDaemonSpawnToolResolutionContext = Readonly<{
    resolveSystemTool(input: Readonly<{
        toolId: string;
        lookupNames?: readonly string[];
        sourcePreference?: 'system-first' | 'managed-first';
        reason: string;
    }>): Promise<ClaudeDaemonResolvedTool>;
}>;

type ClaudeDaemonSpawnHookContext = Partial<PluginInvocationContext> & Readonly<{
    tools?: ClaudeDaemonSpawnToolResolutionContext;
}>;

type ClaudeDaemonSpawnPrerequisiteResult =
    | Readonly<{ decision: 'allow' }>
    | Readonly<{ decision: 'deny'; reasonCode: string; errorMessage: string }>;

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>>
        : null;
}

function readHookPayload(event: unknown): Readonly<Record<string, unknown>> {
    const record = readRecord(event);
    return readRecord(record?.payload) ?? record ?? {};
}

function readEnvFromRuntimeSelection(runtimeSelection: Readonly<Record<string, unknown>>): NodeJS.ProcessEnv {
    const env = readRecord(runtimeSelection.env);
    if (!env) return process.env;
    const out: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env)) {
        if (typeof value === 'string') {
            out[key] = value;
        }
    }
    return out;
}

function denyClaudeCliUnavailable(errorMessage: string): ClaudeDaemonSpawnPrerequisiteResult {
    return {
        decision: 'deny',
        reasonCode: 'claude_cli_unavailable',
        errorMessage,
    };
}

export async function resolveClaudeDaemonSpawnPrerequisites(
    event: unknown,
    context?: ClaudeDaemonSpawnHookContext,
): Promise<ClaudeDaemonSpawnPrerequisiteResult> {
    const tools = context?.tools;
    if (!tools) {
        return denyClaudeCliUnavailable('Claude daemon spawn requires the daemon tool-resolution context.');
    }
    const runtimeSelection = readRecord(readHookPayload(event).runtimeSelection);
    if (runtimeSelection?.providerToolPrerequisitesAdmitted === true) {
        return { decision: 'allow' };
    }

    const resolvedTool = await tools.resolveSystemTool({
        toolId: 'claude',
        lookupNames: ['claude'],
        sourcePreference: 'system-first',
        reason: 'Claude daemon spawn requires the Claude Code CLI command.',
    });

    if (resolvedTool.ok) {
        return { decision: 'allow' };
    }

    return denyClaudeCliUnavailable(resolvedTool.errorMessage);
}

export function augmentClaudeDaemonSpawnEnv(event: unknown): Record<string, string> {
    const runtimeSelection = readRecord(readHookPayload(event).runtimeSelection) ?? {};
    const env = readEnvFromRuntimeSelection(runtimeSelection);
    const descriptor = readRecord(runtimeSelection.runtimeDescriptorV1);
    const agent = descriptor?.v === 1 && descriptor.agentId === 'claude' ? readRecord(descriptor.agent) : null;
    const savedConfigDir = typeof agent?.configDir === 'string' && agent.configDir.trim() ? agent.configDir.trim() : null;
    // The host sends only explicit profile/materialized values in runtimeSelection.env.
    // Its ambient daemon account must not replace the saved native account.
    const explicitConfigDir = readRecord(runtimeSelection.env) ? resolveClaudeConfigDirOverride(env) : null;
    const claudeConfigDir = explicitConfigDir ?? savedConfigDir ?? resolveClaudeConfigDirOverride(env);
    const launchedConfigDir = claudeConfigDir ?? resolveClaudeConfigDirOverride(process.env);
    const namesHistoryDir = Boolean({ ...process.env, ...env }[HAPPIER_CLAUDE_CONFIG_DIR_ENV]);

    return {
        ...resolveClaudeConfigDirEnvOverlay({ CLAUDE_CONFIG_DIR: claudeConfigDir ?? undefined }),
        // The Session's own history is where its Claude starts, not in the daemon's history folder.
        ...(launchedConfigDir && namesHistoryDir ? { [HAPPIER_CLAUDE_CONFIG_DIR_ENV]: launchedConfigDir } : {}),
        ...resolveClaudeExternalSandboxEnv(env),
    };
}
