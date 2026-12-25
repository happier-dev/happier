import { AsyncResource } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { readSessionAsker } from '@/cli/commands/toolsSessionMcp';
import { startHappyServer, type HappyMcpSessionClient } from '@/mcp/startHappyServer';
import { trackSessionManagedProcess } from '@/subprocess/supervision/sessionHolder';
import { readSessionMcpContextFromEnvironment } from './sessionMcpLocalClient';
import { SESSION_MCP_CONTEXT_FILE_ENV } from './sessionMcpLocalContext';

/**
 * What a `happier` command in an Agent's shell gets from its Session, over this system's own
 * transport (Unix socket, or on Windows a named pipe) and its own proof of the caller's process.
 * No key is involved: this process stands in for the command, its parent for the Agent. It also
 * runs outside Vitest, compiled, on computers that have no checkout.
 */
export async function runSessionMcpAgentCommandScenario(input: Readonly<{ session: HappyMcpSessionClient; directory: string }>) {
    const asked: Record<string, Awaited<ReturnType<typeof readSessionAsker>>> = {};
    const agent = Object.assign(new EventEmitter(), { pid: process.ppid });
    const previous = process.env[SESSION_MCP_CONTEXT_FILE_ENV];
    const server = await runAddedHostedSession({ environment: { ...process.env }, workingDirectory: input.directory, end: () => {} }, async () => {
        const started = await startHappyServer(input.session, process.getuid ? { localTransport: { agentUid: process.getuid() } } : {});
        return { ...started, contextFilePath: started.contextFilePath, claimAgent: AsyncResource.bind(() => trackSessionManagedProcess(agent)) };
    });
    try {
        process.env[SESSION_MCP_CONTEXT_FILE_ENV] = server.contextFilePath;
        const context = await readSessionMcpContextFromEnvironment();
        asked.outsideTheAgent = await readSessionAsker();
        server.claimAgent();
        asked.inTheAgent = await readSessionAsker();
        agent.emit('exit');
        asked.afterTheAgent = await readSessionAsker();
        const captured = join(input.directory, 'captured.json');
        await writeFile(captured, JSON.stringify(context), { mode: 0o600 });
        process.env[SESSION_MCP_CONTEXT_FILE_ENV] = captured;
        await server.stop();
        asked.afterTheSession = await readSessionAsker();
        return { asked, context };
    } finally {
        agent.emit('exit');
        await server.stop();
        if (previous === undefined) delete process.env[SESSION_MCP_CONTEXT_FILE_ENV];
        else process.env[SESSION_MCP_CONTEXT_FILE_ENV] = previous;
    }
}
