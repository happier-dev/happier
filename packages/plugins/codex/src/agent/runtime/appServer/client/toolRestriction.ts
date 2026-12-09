import { PluginError } from '@happier-dev/plugin-sdk';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import type { AgentSessionNativeHomeService } from '@happier-dev/plugin-sdk/agents/runtime';
import { readCodexAuthTokensFromNativeHome } from '../../../cli/auth/environment.js';
import { CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY, isCodexToolRestrictionRuntimeQualified } from '../../../cli/supportedRuntime.js';
import type { DisposableCodexAppServerClient } from '../client.js';
import { codexProcessExitedSuccessfully } from '../connection.js';

export function assertCodexToolRestrictionRuntimeSupported(version: string | undefined): void {
    if (!isCodexToolRestrictionRuntimeQualified(version)) {
        throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime',
            message: CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY, retryable: false });
    }
}

/** Verification consumes an initialized client; it never owns native admission. */
export async function readCodexToolRestrictionEvidence(params: Readonly<{
    client: DisposableCodexAppServerClient;
    exec: ExecService;
    executable: ManagedExecutableRef;
    env: Readonly<Record<string, string>>;
    timeoutMs: number;
    configOverrides?: readonly string[];
    cwd?: string;
    nativeHome?: AgentSessionNativeHomeService;
    signal?: AbortSignal;
}>): Promise<Pick<DisposableCodexAppServerClient['launchFeatures'], 'toolRestrictionSupportedModelIds' | 'toolRestrictionAccountId'>> {
    assertCodexToolRestrictionRuntimeSupported(params.client.launchFeatures.nativeVersion);
    const [effectiveResult, authResult, debugModelsResult] = await Promise.allSettled([
        params.client.request('config/read', { includeLayers: false, ...(params.cwd ? { cwd: params.cwd } : {}) }),
        // The declared native home and launch environment select the same Account
        // used by the native model probe; no default-user catalog can supply proof.
        readCodexAuthTokensFromNativeHome(params.nativeHome),
        params.exec.run({
            executable: params.executable,
            args: ['debug', 'models', ...(params.configOverrides ?? []).flatMap(override => ['-c', override])],
            cwd: { root: 'workspace', relativePath: '' },
            env: params.env,
            timeoutMs: params.timeoutMs,
        }, params.signal ? { signal: params.signal } : undefined),
    ]);
    if (effectiveResult.status === 'rejected') throw effectiveResult.reason;
    const effective = effectiveResult.value;
    const config = effective && typeof effective === 'object' ? (effective as { config?: unknown }).config : null;
    const features = config && typeof config === 'object' ? (config as { features?: unknown }).features : null;
    const codeMode = features && typeof features === 'object' ? (features as { code_mode?: unknown }).code_mode : null;
    const excluded = codeMode && typeof codeMode === 'object' ? (codeMode as { excluded_tool_namespaces?: unknown }).excluded_tool_namespaces : null;
    if (!Array.isArray(excluded) || !excluded.includes('functions')) {
        throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime', message: 'Codex did not apply its native tool-namespace exclusion.' });
    }
    const mcpServers = config && typeof config === 'object' ? (config as { mcp_servers?: unknown }).mcp_servers : null;
    // Every host-selected server is configured on its thread. Any enabled entry
    // here would come from ambient Codex configuration.
    if (!mcpServers || typeof mcpServers !== 'object' || Array.isArray(mcpServers) || Object.values(mcpServers).some(value => (
        !value || typeof value !== 'object' || (value as { enabled?: unknown }).enabled !== false
    ))) {
        throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime', message: 'Codex has enabled MCP servers outside the host-selected recipe.' });
    }
    if (authResult.status === 'rejected') throw authResult.reason;
    const auth = authResult.value;
    const fileAuth = config && typeof config === 'object'
        && (config as { cli_auth_credentials_store?: unknown }).cli_auth_credentials_store === 'file';
    if (debugModelsResult.status === 'rejected') throw debugModelsResult.reason;
    const result = debugModelsResult.value;
    let models: unknown;
    if (codexProcessExitedSuccessfully(result) && result.stdoutTruncated === false && result.stderrTruncated === false) {
        try { models = (JSON.parse(new TextDecoder().decode(result.stdout)) as { models?: unknown }).models; } catch { /* Malformed evidence is unsupported. */ }
    }
    if (!Array.isArray(models)) {
        throw new PluginError({ code: 'codex_tool_restriction_unsupported_runtime', message: 'Codex did not provide its native tool-mode catalog.' });
    }
    return {
        toolRestrictionSupportedModelIds: models.flatMap((model: unknown) => {
            if (!model || typeof model !== 'object') return [];
            const entry = model as Readonly<{ slug?: unknown; tool_mode?: unknown }>;
            return typeof entry.slug === 'string' && entry.tool_mode === 'code_mode_only' ? [entry.slug] : [];
        }),
        ...(fileAuth && auth.accountId && auth.accessToken && !params.env.CODEX_API_KEY?.trim() && !params.env.CODEX_ACCESS_TOKEN?.trim()
            ? { toolRestrictionAccountId: auth.accountId } : {}),
    };
}
