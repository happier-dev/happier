import { expect, it, vi } from 'vitest';
import { SelectedMcpFactsSchema } from '@/agent/runtime/session/process/selectedSessionMcpFacts';
import type { NativeAgentSessionInteractionHostBinding } from '@/agent/runtime/registry/engineRegistryTypes';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

it('composes daemon-admitted selected MCP for an attached protected Run without reopening requester settings', async () => {
  const sessionId = 'protected-parent';
  const runId = 'protected-attached-run';
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'protected-requester' })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null } as const;
  const metadata = createTestMetadata({ path: process.cwd(), machineId: 'protected-machine' });
  const admittedManagedMcp = SelectedMcpFactsSchema.parse({
    kind: 'selected_mcp',
    mcpServers: {
      docs: { command: 'fixture-docs', args: ['mcp-relay'], env: { HAPPIER_SESSION_MCP_REGISTRATION_ID: 'a'.repeat(64) } },
    },
    mcpServerIdentities: { docs: { serverId: 'docs-server', serverTitle: 'Protected docs', managedDispatch: true } },
    mcpToolApprovalSettings: { docs: { policy: { default: 'ask', overrides: {} },
      tools: [{ name: 'read', annotations: { readOnlyHint: true } }] } },
    mcpToolPolicy: { docs: { unlisted: 'ask', tools: { read: 'ask' } } },
    mcpServersStrictMode: true,
  });
  const readAdmittedFacts = vi.fn(async () => admittedManagedMcp);
  const privateSettingsRead = vi.fn(async (): Promise<never> => {
    throw new Error('Protected attached MCP must not reopen requester settings');
  });
  const protectedResolver = Object.assign(privateSettingsRead, { readAdmittedFacts });
  let host: NativeAgentSessionInteractionHostBinding | undefined;
  const session = createMutableApiSessionClientFixture({ sessionId, metadata, overrides: {
    setExecutionRunWorkerUpdateSource: source => {
      host = Reflect.get(source, 'sessionInteractionHost') as NativeAgentSessionInteractionHostBinding;
    },
    readDaemonPluginToolCatalog: async () => [],
  } });
  const registration = registerSessionClientRuntimeHandlers({
    rpcHandlerManager: session.rpcHandlerManager,
    token,
    serverId: 'protected-home',
    serverUrl: 'https://protected-home.test',
    session,
    sessionRuntimeControls: { resolveAccountSettingsSnapshot: protectedResolver },
    readOwnerAccountCredentials: async () => credentials,
    metadataPath: process.cwd(),
    metadata,
    sessionId,
    getSessionMetadata: () => metadata,
    enqueueSessionUserMessage: async () => { throw new Error('Unexpected transcript write'); },
    enqueueUserTextMessageCommitted: async () => { throw new Error('Unexpected transcript write'); },
    enqueueAgentMessageCommitted: async () => { throw new Error('Unexpected transcript write'); },
    enqueueVoiceAgentTranscriptTurnCommitted: async () => { throw new Error('Unexpected transcript write'); },
    sendAgentMessageEphemeral: () => { throw new Error('Unexpected ephemeral write'); },
    getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
    persistVoiceAgentRunMetadataFromPublicRun: () => {},
    socketEmitExecutionRunUpdated: () => {},
  });
  const agentId = 'opencode';
  const agent = readAgentCatalogSnapshot({ agentId }).agentDefinitionsById.get(agentId);
  if (!agent?.catalogEntry) throw new Error('Missing bundled OpenCode catalog entry');
  const lifetime = new AbortController();
  const witness = { inputId: 'protected-input', turnId: 'protected-turn', userMessageSeq: null, userMessageSeqs: [] };
  try {
    if (!host?.composeRunToolBinding) throw new Error('Missing production Run tool composer');
    const binding = await host.composeRunToolBinding({
      runId,
      agentId,
      agentCatalogEntry: agent.catalogEntry,
      workDepth: 0,
      cwd: process.cwd(),
      signal: lifetime.signal,
      isCurrent: () => !lifetime.signal.aborted,
      getPermissionMode: () => 'default',
      readActiveTurnAdmissionWitness: () => witness,
      readCurrentRunOccurrence: id => id === runId
        ? { runId, occurrenceId: 'protected-occurrence', sidechainId: 'protected-sidechain', runtimeLifetimeSignal: lifetime.signal,
          isCurrent: () => !lifetime.signal.aborted, readActiveTurnAdmissionWitness: () => witness }
        : null,
    });
    try {
      expect(readAdmittedFacts).toHaveBeenCalledOnce();
      expect(readAdmittedFacts).toHaveBeenCalledWith({ kind: 'selected_mcp' }, lifetime.signal);
      expect(privateSettingsRead).not.toHaveBeenCalled();
      expect(binding.mcpServers?.docs?.args).toEqual(['mcp-relay']);
      expect(binding.mcpServerIdentities).toMatchObject({ docs: { serverId: 'docs-server', managedDispatch: true } });
      expect(binding.mcpServersStrictMode).toBe(true);
      expect(binding.mcpToolPolicy).toEqual(admittedManagedMcp.mcpToolPolicy);
    } finally {
      lifetime.abort();
      await binding.dispose();
    }
  } finally {
    await registration.disposeExecutionRuns();
    await registration.dispose();
  }
});
