import { join } from 'node:path';
import { cursorExternalSessionsContribution } from '../../../../../../packages/plugins/cursor/src/agent/externalSessions/contribution';
import { writeCursorCliStore } from '../../../../../../packages/plugins/cursor/src/agent/externalSessions/__fixtures__/cliStore.test-support';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createAgentExternalSessionsExecutionSurface } from '@/agent/runtime/registry/agentExternalSessionsExecutionSurface';
import { createBoundedAgentExternalSessionsContribution } from '@/session/external/agentExternalSessionsInvocation';

export async function openCursorHistory(homeDir: string) {
  const remoteSessionId = 'recorded-session';
  const store = await writeCursorCliStore(join(homeDir, 'acp-sessions', remoteSessionId), {
    id: remoteSessionId,
    messages: [{ role: 'user', content: 'First question' }],
    keepOpen: true,
  });
  const qualifiedIdentity = {
    v: 1,
    agent: { pluginId: 'happier.agent.cursor', localId: 'cursor' },
    source: { kind: 'cursorHome', contractVersion: 1 },
  } as const;
  const providerOps = createAgentExternalSessionsExecutionSurface(createBoundedAgentExternalSessionsContribution({
    contribution: cursorExternalSessionsContribution,
    identity: {
      pluginId: qualifiedIdentity.agent.pluginId,
      agentId: qualifiedIdentity.agent.localId,
      contributionQualifiedId: 'happier.agent.cursor:cursor',
      occurrenceId: 'cursor-occurrence',
      sourceCustody: { kind: 'development', registeredRootId: 'cursor-fixture' },
    },
    isCurrent: () => true,
    retirementSignal: new AbortController().signal,
    createInvocationExec: async () => createUnavailablePluginServices().exec,
  }));
  return {
    activeServerDir: homeDir,
    agentId: qualifiedIdentity.agent.localId,
    qualifiedIdentity,
    contribution: cursorExternalSessionsContribution,
    providerOps,
    source: { kind: 'cursorHome' as const, homeDir },
    remoteSessionId,
    writeAnswer: () => store.setMessages([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: [
        { type: 'text', text: 'Recorded answer' },
        { type: 'tool-call', toolCallId: 'call-1', toolName: 'Read', args: {} },
      ] },
    ]),
    close: () => store.db.close(),
  };
}
