import { describe, expect, it } from 'vitest';
import { resolveAgentSessionMcpLaunchConfigs } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createHappierMcpToolExecutor } from '@/mcp/createHappierMcpServer';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { describeUnknownToolListActions, projectToolListForAgent } from './toolListActions';

describe('Actions in a tool list', () => {
  it('reach the Agent as the tools that run them', () => {
    expect(projectToolListForAgent({ allowedTools: ['Read', 'workflow.run.start'], unlistedTools: 'deny' }).allowedTools)
      .toEqual(['Read', 'mcp__happier__action_execute', 'mcp__happier__workflow_run_start']);
  });

  it('never become a standing yes to action_execute where other tools are asked about', () => {
    const open = { allowedTools: ['workflow.run.start'], unlistedTools: 'ask' as const };
    expect(projectToolListForAgent(open)).toBe(open);
  });

  it("keep the Happier server's own tools down to those in the Agent's launch", async () => {
    const servers = await resolveAgentSessionMcpLaunchConfigs({ happier: { command: 'happier' } },
      { allowedTools: ['workflow.run.start'], unlistedTools: 'deny' }, undefined, async () => ({
        tools: ['action_execute', 'workflow_run_start', 'session_message_send'].map(name => ({ originalName: name, wireName: name })),
      }) as never);
    expect(servers?.happier?.enabledTools).toEqual(['action_execute', 'workflow_run_start']);
  });

  it('are named when no Action has that id, and only then', () => {
    expect(describeUnknownToolListActions({ allowedTools: ['workflow.run.strat', 'workflow.run.start', 'Read', 'Bash(git diff:*)', 'mcp__a.b__c'] }))
      .toBe("The tool list names Actions Happier doesn't have: workflow.run.strat.");
    expect(describeUnknownToolListActions({ allowedTools: ['Read'] })).toBeNull();
  });

  it.each(['Session', 'Run'] as const)("hold action_execute to the %s's own list in Happier's tool server", async owner => {
    const list = { allowedTools: ['action.spec.search'], unlistedTools: 'deny' as const };
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' } as const;
    const session: HappyMcpSessionClient = Object.assign(createMutableApiSessionClientFixture({ sessionId: 'listed-session',
      metadata: createTestMetadata(owner === 'Session' ? list : {}) }), {
      getActiveTurnAdmissionWitness: () => ({ turnId: 'turn-1', inputId: 'input-1', userMessageSeq: 1, userMessageSeqs: [1],
        callerPermissionMode: 'yolo' as const, causalPermissionAuthority,
        agentStartCaller: { kind: 'session' as const, sessionId: 'listed-session', starterDepth: 0, turnDepth: 0 } }),
    }, owner === 'Run' ? {
      getAgentStartRunCaller: () => ({ hostSessionId: 'listed-session', callingRunId: 'run-1', callingRunDepth: 1,
        limits: { onlyTools: list.allowedTools } }),
    } : {});
    const execute = (actionId: string, input: unknown) => createHappierMcpToolExecutor(session)
      .executeTool({ toolName: 'action_execute', args: { actionId, input } });
    // The listed Action gets as far as the daemon that carries it out; none runs here.
    expect(await execute('action.spec.search', { query: 'workflow' })).toMatchObject({ ok: false, errorCode: 'daemon_unavailable' });
    expect(await execute('action.spec.get', { id: 'session.list' })).toMatchObject({ ok: false, errorCode: 'unlisted_tool_denied' });
  });
});
