import { AGENT_SESSION_MCP_CONTEXT_FILE_ENV, agentSessionMcpStreamableHttp, listHappierToolAutoApprovedNamesV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionConfigurationSnapshot, AgentSessionMcpLaunchConfig, AgentSessionMcpToolPolicy, AgentSessionOpenRequest, AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';

import {
    createCodexInjectedMcpServerKey,
    isFirstPartyHappierMcpBridgeServerName,
} from '../../../mcp/serverKeys.js';
import { isCodexTextOnlyToolRestriction } from '../client/toolRestriction.js';
import { readCodexAppServerStartupRpcTimeoutMs } from '../client/timeout.js';
import { buildCodexReasoningSummaryConfig, type CodexReasoningSummaries } from '../../../../agentSettings/reasoningSummaries.js';
import { readCodexMcpServerKeysFromConfigToml, readCodexShellIncludeOnlyFromConfigToml } from '../../../mcp/configServers.js';
import { CODEX_PROVIDER_OWNED_ENV_KEYS, CODEX_PROVIDER_SECRET_ENV_KEY } from '../../../providerBinding/adapter.js';
import { resolveCodexTerminalPermissionPolicy } from '../../terminal/permissionPolicy.js';

export type CodexAppServerMcpServerConfig = AgentSessionMcpLaunchConfig;

type CodexToolRestrictionConfiguration = Pick<AgentSessionConfigurationSnapshot, 'allowedTools' | 'unlistedTools' | 'workspaceWrites'>;

export const CODEX_MULTI_AGENT_V2_ENABLED = 'features.multi_agent_v2.enabled';
export const CODEX_MULTI_AGENT_V2_NATIVE_TOOLS_DISABLED = 'features.multi_agent_v2.disable_native_tools';

export function buildCodexNativeHelperConfig(configuration?: CodexToolRestrictionConfiguration): Record<string, JsonValue> {
    if (configuration?.unlistedTools !== 'deny' && configuration?.workspaceWrites !== 'deny') return {};
    // Native helpers can bypass Happier approval. V3 uses the same native-tool gate as V2.
    return {
        'features.multi_agent': false,
        [CODEX_MULTI_AGENT_V2_ENABLED]: true,
        [CODEX_MULTI_AGENT_V2_NATIVE_TOOLS_DISABLED]: true,
    };
}

export type CodexCodeModePreference = Readonly<{
    sessionsCodeModeEnabled?: boolean;
    codexCodeModeEnabled?: 'default' | 'on' | 'off';
    codexReasoningSummaries?: CodexReasoningSummaries;
}>;

export function buildCodexPromptProfileConfig(
    promptProfile: AgentSessionOpenRequest['promptProfile'],
): Readonly<Record<string, number | boolean>> {
    // Codex 0.162.1 supports both controls independently of host dynamic tools.
    return promptProfile === 'conversation'
        ? { project_doc_max_bytes: 0, 'skills.include_instructions': false }
        : {};
}

export function resolveCodexHostFunctionNamespace(configuration?: CodexToolRestrictionConfiguration): string | null {
    // Restricted recipes exclude native `functions` (including MCP resource readers).
    // Otherwise advertise flat functions: OpenAI-compatible providers can flatten a
    // custom namespace into a dotted name that Codex cannot dispatch.
    return configuration?.unlistedTools === 'deny' ? 'happier_host' : null;
}

export function listCodexAppServerMcpServerNames(
    mcpServers: Readonly<Record<string, CodexAppServerMcpServerConfig>>,
    configuration?: CodexToolRestrictionConfiguration,
): string[] {
    return isCodexTextOnlyToolRestriction(configuration) ? [] : Object.keys(mcpServers);
}

function buildCodexUnlistedToolConfigRecord(configuration?: CodexToolRestrictionConfiguration): Record<string, JsonValue> {
    if (configuration?.unlistedTools !== 'deny') return {};
    const policy = resolveCodexTerminalPermissionPolicy('default', undefined, configuration.unlistedTools);
    // Native tools can bypass Happier approval callbacks. Remove their capability
    // at launch; the host's canonical matcher supplies each MCP enabledTools list.
    // Keep code-mode host available for listed MCP tools, but exclude the native
    // functions namespace, which includes MCP resource readers outside enabled_tools.
    return {
        'features.shell_tool': false,
        'features.view_image': false,
        'features.apps': false,
        'features.plugins': false,
        'features.browser_use': false,
        'features.browser_use_external': false,
        'features.computer_use': false,
        'features.code_mode.enabled': false,
        'features.code_mode.excluded_tool_namespaces': ['functions'],
        'features.image_generation': false,
        'features.hooks': false,
        ...(isCodexTextOnlyToolRestriction(configuration) ? { 'skills.include_instructions': false } : {}),
        notify: [],
        'features.workspace_dependencies': false,
        approval_policy: policy.approvalPolicy,
        sandbox_mode: policy.sandbox,
        web_search: configuration.allowedTools?.some((tool) => tool.toLowerCase() === 'websearch') ? 'cached' : 'disabled',
    };
}

const MAX_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS = 2_147_000_000;
// Happier execution waits may omit their deadline, but Codex requires a fixed positive
// tool_timeout_sec. Use the Node-safe maximum (~24.8 days) as the closest supported outer
// safety ceiling; this intentionally approximates rather than claims to be an unbounded wait.
const DEFAULT_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS = MAX_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS;
const MIN_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS = 60_000;

function readCodexHappierMcpToolCallTimeoutMs(
    processEnv: Readonly<Record<string, string | undefined>> | undefined,
): number {
    const parsed = Number.parseInt(
        String(processEnv?.HAPPIER_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS ?? '').trim(),
        10,
    );
    if (!Number.isFinite(parsed) || parsed < MIN_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS) {
        return DEFAULT_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS;
    }
    return Math.min(parsed, MAX_CODEX_HAPPIER_MCP_TOOL_CALL_TIMEOUT_MS);
}

function quoteTomlString(value: string): string {
    return JSON.stringify(value);
}

function serializeTomlValue(value: JsonValue): string {
    if (typeof value === 'string') return quoteTomlString(value);
    if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((item) => serializeTomlValue(item)).join(',')}]`;
    if (value && typeof value === 'object') {
        const entries = Object.entries(value)
            .map(([key, item]) => `${key}=${serializeTomlValue(item as JsonValue)}`);
        return `{${entries.join(',')}}`;
    }
    throw new Error('Unsupported Codex TOML override value.');
}

function serializeTomlConfigEntries(config: Readonly<Record<string, JsonValue>>): string[] {
    return Object.entries(config).map(([key, value]) => `${key}=${serializeTomlValue(value)}`);
}

/**
 * Disables every MCP server the user's Codex config declares; the host supplies the Session's own.
 *
 * Codex in a container has its own config without these servers. It refuses to start over an entry with
 * neither a command nor a URL, so each entry also names its transport. Nothing disabled is ever started.
 */
export function buildCodexUserMcpServerDisableConfig(env: Readonly<Record<string, string | undefined>>): Record<string, JsonValue> {
    const config: Record<string, JsonValue> = {};
    for (const { key, transport } of readCodexMcpServerKeysFromConfigToml(env)) {
        if (transport) config[`mcp_servers.${key}.${transport}`] = transport === 'url' ? 'http://localhost' : 'disabled';
        config[`mcp_servers.${key}.enabled`] = false;
    }
    return config;
}

/** {@link buildCodexUserMcpServerDisableConfig} as command-line overrides. */
export function buildCodexUserMcpServerDisableOverrides(env: Readonly<Record<string, string | undefined>>): string[] {
    return serializeTomlConfigEntries(buildCodexUserMcpServerDisableConfig(env));
}

/**
 * Codex hands its shell commands only what the person's `shell_environment_policy` lets through. The Session's
 * name must pass, because a `happier` command there belongs to the Agent. `include_only` filters `set` as well.
 */
export function buildCodexShellSessionConfig(env: Readonly<Record<string, string | undefined>>): Record<string, JsonValue> {
    const contextFile = env[AGENT_SESSION_MCP_CONTEXT_FILE_ENV];
    if (!contextFile) return {};
    const includeOnly = readCodexShellIncludeOnlyFromConfigToml(env);
    return {
        [`shell_environment_policy.set.${AGENT_SESSION_MCP_CONTEXT_FILE_ENV}`]: contextFile,
        ...(includeOnly.length ? { 'shell_environment_policy.include_only': [...includeOnly, AGENT_SESSION_MCP_CONTEXT_FILE_ENV] } : {}),
    };
}

/** {@link buildCodexShellSessionConfig} as command-line overrides. */
export function buildCodexShellSessionOverrides(env: Readonly<Record<string, string | undefined>>): string[] {
    return serializeTomlConfigEntries(buildCodexShellSessionConfig(env));
}

export function buildCodexProviderShellOverrides(env: Readonly<Record<string, string | undefined>>): string[] {
    if (!env[CODEX_PROVIDER_SECRET_ENV_KEY]) return [];
    // A connected model source keeps its settings in the model process; commands start from the person's shell.
    // Values are set one by one so Codex keeps the exclusions of every config layer.
    return serializeTomlConfigEntries({
        'features.shell_snapshot': false,
        ...Object.fromEntries(CODEX_PROVIDER_OWNED_ENV_KEYS.filter(key => env[key])
            .map(key => [`shell_environment_policy.set.${key}`, ''])),
    });
}

export function assignInjectedServerKeys(
    serverNames: readonly string[],
    configuredKeys: readonly string[] = [],
): Map<string, string> {
    const assigned = new Map<string, string>();
    const usedKeys = new Set(configuredKeys);

    for (const serverName of [...serverNames].sort((left, right) => left.localeCompare(right))) {
        const baseKey = isFirstPartyHappierMcpBridgeServerName(serverName)
            ? serverName
            : createCodexInjectedMcpServerKey(serverName);
        let candidate = baseKey;
        let suffix = 2;
        while (usedKeys.has(candidate)) {
            candidate = `${baseKey}_${suffix}`;
            suffix += 1;
        }
        usedKeys.add(candidate);
        assigned.set(serverName, candidate);
    }

    return assigned;
}

function appendHappierMcpStaticApprovalConfig(config: Record<string, JsonValue>, injectedKey: string): void {
    for (const toolName of listHappierToolAutoApprovedNamesV1()) {
        config[`mcp_servers.${injectedKey}.tools.${toolName}.approval_mode`] = 'approve';
    }
}

export function buildCodexAppServerConfigOverrides(
    mcpServers: Readonly<Record<string, CodexAppServerMcpServerConfig>>,
    options: Readonly<{
        processEnv?: Readonly<Record<string, string | undefined>>;
        skills?: AgentSessionSkillDelivery;
        functionTools?: AgentSessionOpenRequest['functionTools'];
        promptProfile?: AgentSessionOpenRequest['promptProfile'];
        mcpToolPolicy?: Readonly<Record<string, AgentSessionMcpToolPolicy>>;
        mcpServerKeys?: ReadonlyMap<string, string>;
    }> & CodexToolRestrictionConfiguration & CodexCodeModePreference = {},
): Readonly<{
    processOverrides: readonly string[];
    mcpOverrides: readonly string[];
    processConfig: Record<string, JsonValue>;
    mcpConfig: Record<string, JsonValue>;
    mcpServerKeys: ReadonlyMap<string, string>;
}> {
    const injectedKeys = options.mcpServerKeys ?? assignInjectedServerKeys(
        listCodexAppServerMcpServerNames(mcpServers, options),
        options.processEnv ? readCodexMcpServerKeysFromConfigToml(options.processEnv).map(({ key }) => key) : [],
    );
    const processConfig: Record<string, JsonValue> = {
        ...buildCodexUnlistedToolConfigRecord(options),
        ...buildCodexShellSessionConfig(options.processEnv ?? {}),
        ...buildCodexReasoningSummaryConfig(options.codexReasoningSummaries),
    };
    if (options.unlistedTools !== 'deny' && options.sessionsCodeModeEnabled === true) {
        if (options.codexCodeModeEnabled === 'on') processConfig['features.code_mode.enabled'] = true;
        if (options.codexCodeModeEnabled === 'off') processConfig['features.code_mode.enabled'] = false;
    }
    for (const [key, value] of Object.entries(buildCodexPromptProfileConfig(options.promptProfile))) {
        processConfig[key] = value;
    }
    // Code-mode-only models hide ordinary dynamic functions from the direct
    // catalog. Host callbacks must stay callable independently of native policy.
    if (options.functionTools?.length || options.unlistedTools === 'deny') {
        processConfig['features.code_mode.direct_only_tool_namespaces'] = [resolveCodexHostFunctionNamespace(options) ?? 'functions'];
    }
    if (options.skills?.nativeDisables.length) {
        processConfig['skills.config'] = options.skills.nativeDisables.map(({ path }) => ({ path, enabled: false }));
    }

    // Codex fully awaits a required server before the first turn and fails thread/start
    // when it cannot initialize. Optional servers only get Codex's own short grace, so
    // a slow or hung third-party server joins later instead of holding the first turn.
    const happierMcpStartupTimeoutMs = readCodexAppServerStartupRpcTimeoutMs(options.processEnv ?? {});
    if ([...injectedKeys.keys()].some(name => !isFirstPartyHappierMcpBridgeServerName(name) && options.mcpToolPolicy?.[name])) {
        // Codex 0.162.1's tool-approval elicitation contains a human title but
        // no tool id or call id. Its requestUserInput path carries itemId and
        // reaches the existing canonical MCP correlation/host permission codec.
        processConfig['features.tool_call_mcp_elicitation'] = false;
    }

    // These entries carry Session values and are delivered only by thread RPC.
    const mcpConfig: Record<string, JsonValue> = {};
    for (const [serverName, injectedKey] of injectedKeys) {
        const config = mcpServers[serverName];
        if (options.unlistedTools === 'deny' && !Array.isArray(config.enabledTools)) {
            throw new PluginError({
                code: 'codex_tool_restriction_catalog_unavailable',
                message: 'Codex tool restriction requires the host-filtered MCP tool catalog.',
            });
        }

        const endpoint = config[agentSessionMcpStreamableHttp];
        if (endpoint) {
            mcpConfig[`mcp_servers.${injectedKey}.url`] = endpoint.url;
            mcpConfig[`mcp_servers.${injectedKey}.http_headers`] = { Authorization: endpoint.authorization };
        } else {
            mcpConfig[`mcp_servers.${injectedKey}.command`] = config.command;
            if (Array.isArray(config.args) && config.args.length > 0) {
                mcpConfig[`mcp_servers.${injectedKey}.args`] = [...config.args];
            }
            if (config.env && Object.keys(config.env).length > 0) {
                const sortedEnv: Record<string, string> = {};
                for (const [key, value] of Object.entries(config.env).sort(([left], [right]) => left.localeCompare(right))) {
                    sortedEnv[key] = value;
                }
                mcpConfig[`mcp_servers.${injectedKey}.env`] = sortedEnv;
            }
        }
        mcpConfig[`mcp_servers.${injectedKey}.enabled`] = true;
        if (isFirstPartyHappierMcpBridgeServerName(serverName)) {
            mcpConfig[`mcp_servers.${injectedKey}.required`] = true;
            mcpConfig[`mcp_servers.${injectedKey}.startup_timeout_sec`] = happierMcpStartupTimeoutMs / 1_000;
        }
        const policy = isFirstPartyHappierMcpBridgeServerName(serverName) ? undefined : options.mcpToolPolicy?.[serverName];
        const disabledTools = policy ? Object.entries(policy.tools)
            .filter(([, setting]) => setting === 'off' || setting === 'deny').map(([tool]) => tool) : [];
        const enabledTools = config.enabledTools
            ? config.enabledTools.filter(tool => !disabledTools.includes(tool))
            : policy?.unlisted === 'deny' ? Object.entries(policy.tools)
                .filter(([, setting]) => setting === 'ask' || setting === 'allow').map(([tool]) => tool) : undefined;
        if (enabledTools) {
            mcpConfig[`mcp_servers.${injectedKey}.enabled_tools`] = enabledTools;
        }
        if (policy) {
            if (disabledTools.length) mcpConfig[`mcp_servers.${injectedKey}.disabled_tools`] = disabledTools;
            // Native Runs have no live configuration setter. Even Allow must
            // ask the existing host handler rather than bypass revocation.
            mcpConfig[`mcp_servers.${injectedKey}.default_tools_approval_mode`] = 'prompt';
            for (const [tool, setting] of Object.entries(policy.tools)) {
                if (setting === 'ask' || setting === 'allow') {
                    mcpConfig[`mcp_servers.${injectedKey}.tools.${quoteTomlString(tool)}.approval_mode`] = 'prompt';
                }
            }
        } else if (config.enabledTools) {
            mcpConfig[`mcp_servers.${injectedKey}.default_tools_approval_mode`] = 'approve';
        }
        if (isFirstPartyHappierMcpBridgeServerName(serverName)) {
            const timeoutMs = readCodexHappierMcpToolCallTimeoutMs(options.processEnv);
            mcpConfig[`mcp_servers.${injectedKey}.tool_timeout_sec`] = timeoutMs / 1_000;
            appendHappierMcpStaticApprovalConfig(mcpConfig, injectedKey);
        }
    }

    return {
        processOverrides: serializeTomlConfigEntries(processConfig),
        mcpOverrides: serializeTomlConfigEntries(mcpConfig),
        processConfig,
        mcpConfig,
        mcpServerKeys: injectedKeys,
    };
}
