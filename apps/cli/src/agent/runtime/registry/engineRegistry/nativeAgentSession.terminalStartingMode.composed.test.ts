import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createEmptyBackendExecutionSurfaces } from '../engineRegistryTypes';
import {
    createExternalContributionFixtures,
    createLease,
    createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort,
    createSessionHostServiceOwners,
} from './nativeAgentSession.composed.testkit';

describe('starting mode of an Agent with its own terminal screen', () => {
    it.each([
        { startedBy: 'terminal', startingMode: undefined, expected: 'terminal' },
        { startedBy: 'terminal', startingMode: 'terminal', expected: 'terminal' },
        { startedBy: 'terminal', startingMode: 'remote', expected: 'remote' },
        { startedBy: 'daemon', startingMode: undefined, expected: 'remote' },
        { startedBy: 'daemon', startingMode: 'terminal', expected: 'terminal' },
    ] as const)('starts in $expected when started by $startedBy with mode $startingMode', async ({ startedBy, startingMode, expected }) => {
        const agentId = 'acme-terminal-screen';
        const contributions = createExternalContributionFixtures(agentId);
        // The contributed Agent is the boundary; the host's terminal ownership is real.
        const plan = await createNativeAgentRuntimeSessionPlanFixture({
            runtime: {
                sessions: {
                    open: async () => ({
                        async prepareTerminalPresentation() {
                            return { kind: 'terminal_launch' as const, plan: { argv: ['--terminal'] } };
                        },
                        send: async () => ({ status: 'admitted' as const }),
                        watch: (_listener: (event: AgentSessionRuntimeEvent) => void) => ({ dispose: () => undefined }),
                        dispose: async () => undefined,
                    }),
                },
                surfaces: { terminal: { resolveLaunch: () => ({ argv: ['--terminal'] }) } },
            },
            lease: createLease(agentId),
            backend: contributions.backend,
            agent: contributions.agent,
            executionSurfaces: {
                ...createEmptyBackendExecutionSurfaces(),
                terminalRuntime: { launch: vi.fn(async () => ({ type: 'process_exited' as const, exitCode: 0 })) },
            },
            createSessionHostServiceOwners,
            sessionInput: buildPluginSessionBindingInput({
                credentials: { token: 'fixture-token', encryption: null },
                directory: '/tmp/acme-terminal-screen',
                startedBy,
                ...(startingMode ? { startingMode } : {}),
                backendTarget: { kind: 'backend', backendId: agentId },
            }),
        });
        const created = await plan.config.createSessionRuntime({
            directory: '/tmp/acme-terminal-screen', metadata: {}, machineId: 'machine-1',
            session: createNativeSessionClientTestPort('session-terminal-screen'),
            transcriptSession: {}, messageBuffer: {}, mcpServers: {}, permissionHandler: {},
            messageQueue: new MessageQueue2<{ permissionMode: string }, { text: string }>(mode => mode.permissionMode),
            getPermissionMode: () => 'default', memoryRecallGuidanceEnabled: false,
            runWithTerminalModelSelection: async () => { throw new Error('This test does not launch the terminal'); },
        } as never);
        try {
            const presentation = await created.prepareStartupPresentation!();
            expect(presentation.terminalRemoteModeLoop?.startingMode).toBe(expected);
        } finally {
            await created.operations.resetOrDisposeRuntime('session_closed');
        }
    });
});
