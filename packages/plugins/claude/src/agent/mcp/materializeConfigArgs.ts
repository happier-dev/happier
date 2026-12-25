import { projectSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import { rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createSecureTempDirectorySync, type SecureTempDirectory } from '@happier-dev/plugin-sdk/fs';
import { agentSessionMcpStreamableHttp, type AgentSessionMcpLaunchConfig } from '@happier-dev/plugin-sdk/agents/runtime';
import { countClaudeCliOptionValues } from '@happier-dev/agents/cli/claude-argv';

export type MaterializedClaudeMcpConfigArgs = Readonly<{
    args: string[];
    requiredFiles: readonly string[];
    cleanup: () => Promise<void>;
}>;

/** Companies that allow Claude only certain MCP servers can name an address more easily than Happier's program. */
export const CLAUDE_MCP_DIRECT_HTTP_ENV_KEY = 'HAPPIER_CLAUDE_MCP_DIRECT_HTTP';

export function buildClaudeMcpConfigArgs(
    mcpServers: Readonly<Record<string, unknown>> | null | undefined,
    launchEnv: Readonly<Record<string, string | undefined>>,
): string[] {
    if (!mcpServers || Object.keys(mcpServers).length === 0) return [];
    const usesAddress = ['1', 'true', 'yes', 'on'].includes(launchEnv[CLAUDE_MCP_DIRECT_HTTP_ENV_KEY]?.trim().toLowerCase() ?? '');
    const servers = Object.fromEntries(Object.entries(mcpServers).map(([name, config]) => {
        const address = usesAddress ? (config as AgentSessionMcpLaunchConfig)[agentSessionMcpStreamableHttp] : undefined;
        return [name, address ? { type: 'http', url: address.url, headers: { Authorization: address.authorization } } : config];
    }));
    return ['--mcp-config', JSON.stringify({ mcpServers: servers })];
}

function isInlineMcpConfig(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{')) return false;

    try {
        const parsed: unknown = JSON.parse(trimmed);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
    } catch {
        return false;
    }
}

/** Claude flags that accept inline JSON or a file path, and the private file prefix for each. */
const MATERIALIZED_JSON_FLAG_PREFIXES = {
    '--mcp-config': 'happier-claude-mcp-config',
    // Merged hook and permission settings exceed Windows' 32,767-character command line.
    '--settings': 'happier-claude-settings',
} as const;

const privateFilePath = (directory: SecureTempDirectory) => join(directory.path, 'payload.json');

type MaterializedJsonFlag = keyof typeof MATERIALIZED_JSON_FLAG_PREFIXES;

function* readClaudeConfigOperands(
    args: readonly string[],
    flags: readonly MaterializedJsonFlag[],
    policy?: Parameters<typeof countClaudeCliOptionValues>[2],
): Generator<{ index: number; flag: MaterializedJsonFlag; value: string; assignment: string }> {
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === '--') break;
        const count = countClaudeCliOptionValues(args, index, policy);
        const equals = arg.indexOf('=');
        const flag = flags.find(candidate => candidate === (equals < 0 ? arg : arg.slice(0, equals)));
        if (flag) {
            if (equals >= 0) {
                yield { index, flag, value: arg.slice(equals + 1), assignment: `${flag}=` };
            }
            for (let operand = index + 1; operand <= index + count; operand += 1) {
                yield { index: operand, flag, value: args[operand], assignment: '' };
            }
        }
        index += count;
    }
}

export function assertClaudeMcpConfigArgsSafeForDirectSpawn(
    inputArgs: readonly string[],
    policy?: Parameters<typeof countClaudeCliOptionValues>[2],
): void {
    for (const { value } of readClaudeConfigOperands(inputArgs, ['--mcp-config'], policy)) {
        if (isInlineMcpConfig(value)) {
            throw new Error('Inline Claude MCP configuration is not allowed for direct terminal launch; provide an MCP config file path instead.');
        }
    }
}

/**
 * Replaces inline Claude `--mcp-config` JSON (and, when asked, `--settings` JSON) with private
 * temporary files.
 *
 * Claude accepts JSON or a file path for both flags. Existing file paths remain untouched; only
 * inline JSON is materialized, so secret-bearing MCP configuration never reaches process argv.
 * Claude launches (terminal and Agent SDK) also materialize `--settings`: their merged settings
 * exceed Windows' command-line limit.
 */
export function materializeClaudeMcpConfigArgsForSpawn(
    inputArgs: readonly string[],
    reportCleanupFailure: (message: string) => void = (message) => console.warn(message),
    flags: readonly MaterializedJsonFlag[] = ['--mcp-config'],
): MaterializedClaudeMcpConfigArgs {
    const args = [...inputArgs];
    const createdPaths: string[] = [];
    const createdDirectories: SecureTempDirectory[] = [];
    const ignoreMissing = (remove: () => void) => {
        try { remove(); } catch (error) {
            if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error;
        }
    };
    const removeCreated = () => {
        const errors: unknown[] = [];
        for (const directory of createdDirectories) {
            try {
                // Only our own file is deleted: anything else in the folder keeps it and is reported.
                ignoreMissing(() => unlinkSync(privateFilePath(directory)));
                ignoreMissing(() => rmdirSync(directory.path));
                // The folder's owner also removes the ownership file it wrote beside the folder.
                directory.cleanup();
            } catch (error) { errors.push(error); }
        }
        if (errors.length === 0) return;
        reportCleanupFailure('[Claude] MCP private file cleanup incomplete (claude_mcp_cleanup_incomplete)');
        throw new AggregateError(errors, 'Claude MCP private file cleanup incomplete');
    };

    const materializeValue = (value: string, prefix: string): string => {
        if (!isInlineMcpConfig(value)) return value;
        const directory = createSecureTempDirectorySync({ prefix });
        createdDirectories.push(directory);
        const path = privateFilePath(directory);
        writeFileSync(path, value, { mode: 0o600, flag: 'wx' });
        createdPaths.push(path);
        return path;
    };

    try {
        for (const { index, flag, value, assignment } of readClaudeConfigOperands(inputArgs, flags)) {
            args[index] = assignment + materializeValue(value, MATERIALIZED_JSON_FLAG_PREFIXES[flag]);
        }
    } catch (error) {
        try { removeCreated(); } catch (cleanupError) {
            throw Object.assign(new AggregateError([error, cleanupError], 'Claude MCP materialization failed with incomplete cleanup', { cause: error }), {
          failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'agent.launch'),
        });
        }
        throw error;
    }

    let cleanupPromise: Promise<void> | null = null;
    return {
        args,
        requiredFiles: createdPaths,
        cleanup: () => {
            cleanupPromise ??= (async () => removeCreated())();
            return cleanupPromise;
        },
    };
}
