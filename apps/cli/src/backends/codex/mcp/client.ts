import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { logger } from '@/ui/logger';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';
import { buildProviderCliUnavailableMessage } from '@/runtime/managedTools/buildProviderCliUnavailableMessage';

import { getCodexMcpCommand, getCodexVersionInfo } from './version';

export type CodexMcpClientSpawnMode = 'codex-cli' | 'mcp-server';

export function createCodexTransport(params: {
    codexCommand: string;
    mode: CodexMcpClientSpawnMode;
    mcpServerArgs: string[];
    env?: NodeJS.ProcessEnv;
    unsetEnv?: readonly string[];
}): {
    transport: StdioClientTransport;
    versionInfo: ReturnType<typeof getCodexVersionInfo>;
} {
    const detectedVersionInfo = params.mode === 'mcp-server' ? null : getCodexVersionInfo(params.codexCommand);
    const transportArgs = (() => {
        if (params.mode === 'mcp-server') {
            logger.debug(`[CodexMCP] Connecting to MCP server using command: ${params.codexCommand} ${params.mcpServerArgs.join(' ')}`.trim());
            return params.mcpServerArgs;
        }

        logger.debug('[CodexMCP] Detected codex version', detectedVersionInfo);

        if (!detectedVersionInfo || detectedVersionInfo.raw === null) {
            throw new Error(buildProviderCliUnavailableMessage({
                agentId: 'codex',
                resolvedCommand: params.codexCommand,
                alternativeCommandHint: ['Alternatively, use Claude:', '  happier claude'].join('\n'),
            }));
        }

        const mcpCommand = getCodexMcpCommand(params.codexCommand);
        logger.debug(`[CodexMCP] Connecting to Codex MCP server using command: ${params.codexCommand} ${mcpCommand}`);
        return [mcpCommand];
    })();

    const effectiveEnv = buildEffectiveProcessEnv(process.env, params.env, params.unsetEnv);
    const env = Object.fromEntries(
        Object.entries(effectiveEnv).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );

    const transport = new StdioClientTransport({
        command: params.codexCommand,
        args: transportArgs,
        env,
    });

    const versionInfo = params.mode === 'mcp-server'
        ? {
            raw: null,
            parsed: false,
            major: 0,
            minor: 0,
            patch: 0,
        }
        : detectedVersionInfo!;

    return { transport, versionInfo };
}
