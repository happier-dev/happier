import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuntimeDaemonServiceAuthorityFixture as createTestAuthority } from './agentRuntimeDaemonServiceAuthority.testkit';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { resolveCurrentAgentRuntimeDaemonTurnContributions } from './agentRuntimeDaemonServiceAuthorityClient';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { projectOccurrenceBoundExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';
const roots: string[] = [];
const servers: Server[] = [];
const processIdentityMock = vi.hoisted(() => vi.fn());
const runnerIdentityMock = vi.hoisted(() => vi.fn());
// Only OS process identity is substituted; daemon HTTP uses a real loopback server.
vi.mock('@/daemon/processIdentity', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/processIdentity')>(),
  readProcessIdentityByPid: processIdentityMock,
}));
vi.mock('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity')>(),
  resolveSessionRunnerEntrypointIdentityFromProcessCommand: runnerIdentityMock,
}));
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  })));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function serveDaemonReply(reply: unknown) {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-contribution-refusal-'));
    roots.push(happyHomeDir);
    const command = `${process.execPath} /fixture/.runner-snapshots/contribution-refusal/index.mjs daemon start-sync`;
    const runner = { pid: process.pid, processStartTimeMs: 1_717_171_717_000,
      processCommandHash: hashProcessCommand(command), snapshotIdentity: 'snapshot:contribution-refusal' };
    processIdentityMock.mockResolvedValue({ pid: runner.pid, processStartTimeMs: runner.processStartTimeMs, command });
    const { resolveSessionRunnerEntrypointIdentityFromProcessCommand } = await vi.importActual<
      typeof import('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity')
    >('@/daemon/sessionRunnerRuntime/resolveRunnerEntrypointIdentity');
    runnerIdentityMock.mockImplementation(resolveSessionRunnerEntrypointIdentityFromProcessCommand);
    const authority = await createTestAuthority({ happyHomeDir, runner });
    const received: unknown[] = [];
    const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        received.push(JSON.parse(Buffer.concat(chunks).toString()));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(reply));
    });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture HTTP port');
    await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort: address.port, capability: 'A'.repeat(43) });
    return { authority, received };
}

describe('turn contributions from the daemon', () => {
  it.each([
    { code: 'triage_account_storage_unavailable', retryable: true },
    { code: 'triage_account_storage_unavailable', retryable: undefined },
    { code: 'native_agent_privileged_effect_authority_unavailable', retryable: true },
    { code: 'github_credential_unavailable', retryable: false },
  ])('retains the $code contribution refusal and its code-only preparation cause', async ({ code, retryable }) => {
    const { authority, received } = await serveDaemonReply({ ok: false, error: {
      code, message: 'PRIVATE_REMOTE_CONTENT', retryable,
      cause: { code: 'plugin_account_data_unavailable', stage: 'invocation_context' },
    } });
    const refusal = await resolveCurrentAgentRuntimeDaemonTurnContributions({ authority,
      requestId: 'contribution-refusal', timeoutMs: null,
      request: { kind: 'transformSessionInput', payload: { input: 'hello' } },
    }).catch((error: unknown) => error);
    expect(received).toMatchObject([{ operation: { kind: 'turn_contributions.resolve' } }]);
    const cause = { code: 'plugin_account_data_unavailable', stage: 'invocation_context', requestId: 'contribution-refusal' };
    expect(refusal).toMatchObject({ code, retryable: retryable ?? true,
      ...(code === 'native_agent_privileged_effect_authority_unavailable'
        ? { preparationCause: cause } : { details: { cause } }) });
    expect(JSON.stringify(refusal)).not.toContain('PRIVATE_REMOTE_CONTENT');
  });

  it.each([4_096, 4_097])('receives an authored tool description of length %i and another plugin’s instructions', async length => {
    const guidance = 'Review the requested changes and cite the affected files.';
    const description = guidance.repeat(Math.ceil(length / guidance.length)).slice(0, length - 1) + '.';
    const pluginId = 'acme.review.plugin';
    const instructionPluginId = 'acme.project.context';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{
        id: 'review-start', title: 'Start a review', description: 'Review changes',
        scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' }, dangerLevel: 'safe',
        inputSchema: { type: 'object', additionalProperties: false },
        resultSchema: { type: 'object', additionalProperties: false },
        tool: { name: 'acme_review_start', description },
      }] } }),
      files: { 'daemon.mjs': 'export function activate(api) { api.actions.register("review-start", async () => ({})); }' },
    }] });
    try {
      const [binding] = projectOccurrenceBoundExecutablePluginToolCatalog(fixture.registry);
      if (!binding) throw new Error('Expected the authored Action in the tool catalog');
      const { expectedContributorOccurrenceId, ...tool } = binding;
      const additionalInstructions = [{ pluginId: instructionPluginId, text: 'Read the requested Project context.' }];
      const { authority } = await serveDaemonReply({ ok: true, result: {
        kind: 'turn_contributions', status: 'resolved',
        contributions: {
          kind: 'composition', managedPluginIds: [pluginId, instructionPluginId],
          selectedTools: [{ pluginId, localId: 'review-start' }],
          selectedToolBindings: [{ tool, expectedContributorOccurrenceId }],
          toolPromptContributions: [], promptAssetBlocks: [], additionalInstructions,
        },
      } });
      await expect(resolveCurrentAgentRuntimeDaemonTurnContributions({
        authority, requestId: 'composition', timeoutMs: null,
        request: { kind: 'composition', runtimeFamily: 'acpSession' },
      })).resolves.toMatchObject({
        selectedToolBindings: [{ tool: { name: 'acme_review_start', description }, expectedContributorOccurrenceId }],
        additionalInstructions,
      });
    } finally { await fixture.dispose(); }
  });
});
