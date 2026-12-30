import { describe, expect, it } from 'vitest';

import type { AgentAcpRuntimeOptions } from './acp.js';
import type { AgentSessionRuntimeContext } from './context.js';
import { createAcpConversationOpener } from './createAcpAgentRuntime.js';
import type { AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1 } from './executionRun.js';
import type { AgentSessionOpenRequest } from './session.js';

const options: AgentAcpRuntimeOptions = { transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'agent' }, args: [] } };
const profile = { pluginId: 'happier.agent.fixture', localId: 'fixture' };
const session: AgentSessionOpenRequest = { kind: 'create', cwd: '/repo', sessionId: 'session' };
const run: AgentExecutionRunOpenRequest = { kind: 'create', runId: 'run', cwd: '/repo', profile, input: { text: 'Work.' } };

/** The host's ACP conversation: frozen, and it answers through live getters. */
function createHost(refusal?: Error, closeFailure?: Error) {
  const seen: { doors: string[]; environments: unknown[]; steerSupported: boolean } = { doors: [], environments: [], steerSupported: false };
  const openAt = (door: string) => async (request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest) => {
    seen.doors.push(door);
    seen.environments.push(request.launchEnvironment?.values);
    if (refusal) throw refusal;
    return Object.freeze({
      get inFlightSteerSupported() { return seen.steerSupported; },
      async send() { return { status: 'admitted' as const }; },
      watch: () => ({ dispose() {} }),
      async dispose() { seen.doors.push('closed'); if (closeFailure) throw closeFailure; },
    });
  };
  // This test reaches only the ACP service and the log of the host context.
  const context = { services: { logger: { warn: (message: string) => { seen.doors.push(message); } } }, protocols: { acp: { open: openAt('session'), openExecutionRunConversationV1: openAt('run') } } } as unknown;
  return { seen, session: context as AgentSessionRuntimeContext, run: context as AgentExecutionRunRuntimeContextV1 };
}

describe('the conversation opener of an ACP Agent', () => {
  it('starts a Session and a Run with one preparation and releases it once their process is closed', async () => {
    const host = createHost();
    const open = createAcpConversationOpener(() => ({
      options, request: { launchEnvironment: { values: { TOKEN: 'prepared' }, unset: [] } },
      dispose: () => { host.seen.doors.push('released'); },
    }));

    await (await open(session, host.session)).dispose('session_closed');
    await (await open(run, host.run)).dispose();

    expect(host.seen.doors).toEqual(['session', 'closed', 'released', 'run', 'closed', 'released']);
    expect(host.seen.environments).toEqual([{ TOKEN: 'prepared' }, { TOKEN: 'prepared' }]);
  });

  it('keeps reading what the conversation supports after an Agent answers one member itself', async () => {
    const host = createHost();
    const open = createAcpConversationOpener(() => ({ options, overrides: () => ({ skillsDelivered: true }) }));
    const conversation = await open(session, host.session);

    host.seen.steerSupported = true;

    expect(conversation).toMatchObject({ skillsDelivered: true, inFlightSteerSupported: true });
  });

  it('releases the preparation and reports the refusal in the words of the Agent when its process does not open', async () => {
    const host = createHost(new Error('exit 1'));
    const open = createAcpConversationOpener(() => ({
      options, dispose: () => { host.seen.doors.push('released'); },
      projectOpenError: error => new Error('Sign in first', { cause: error }),
    }));

    await expect(open(run, host.run)).rejects.toThrow('Sign in first');
    expect(host.seen.doors).toEqual(['run', 'released']);
  });

  it('reports the refusal, not a release that fails after it', async () => {
    const host = createHost(new Error('exit 1'));
    const open = createAcpConversationOpener(() => ({ options, dispose: () => { throw new Error('folder in use'); } }));

    await expect(open(run, host.run)).rejects.toThrow('exit 1');
    expect(host.seen.doors).toEqual(['run', 'Could not release what the failed conversation had prepared']);
  });

  it('closes the opened process of a Session and a Run when the members of the Agent cannot be added', async () => {
    const host = createHost();
    const open = createAcpConversationOpener(() => ({
      options, overrides: () => { throw new Error('no catalog'); }, dispose: () => { host.seen.doors.push('released'); },
    }));

    await expect(open(session, host.session)).rejects.toThrow('no catalog');
    await expect(open(run, host.run)).rejects.toThrow('no catalog');
    expect(host.seen.doors).toEqual(['session', 'closed', 'released', 'run', 'closed', 'released']);
  });

  it('reports why the process did not close, not a release that fails after it', async () => {
    const host = createHost(undefined, new Error('still running'));
    const open = createAcpConversationOpener(() => ({ options, dispose: () => { throw new Error('folder in use'); } }));

    await expect((await open(session, host.session)).dispose('session_closed')).rejects.toThrow('still running');
    await expect((await open(run, host.run)).dispose()).rejects.toThrow('still running');
  });
});
