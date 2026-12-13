import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createKiroAgentRuntime } from '../../../../../../../packages/plugins/kiro/src/agent/runtime/factory';
import { KIRO_PLUGIN } from '../../../../../../../packages/plugins/kiro/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

it.each(['selected', 'wrong-account', 'expired-before-delivery'] as const)('uses only a current credential from the admitted Kiro account (%s)', async mode => {
  await withTempDir('kiro-acp-credential-', async directory => {
    const expiresBeforeDelivery = mode === 'expired-before-delivery';
    let now = Date.now();
    const expiresAt = new Date(now + (expiresBeforeDelivery ? 181_000 : 600_000)).toISOString();
    const credentialDelivery = vi.fn();
    const marker = join(directory, 'started');
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'kiro-account-peer.mjs', source: String.raw`
      import { writeFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      writeFileSync(${JSON.stringify(marker)}, 'started');
      const send = frame => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...frame}) + '\n');
      if (!process.argv.includes('--auth-method=client') || !process.argv.includes('--agent-engine=v3')) process.exit(2);
      let initializeId;
      for await (const line of createInterface({input:process.stdin})) {
        const {id,method,result,error} = JSON.parse(line);
        if (method === 'initialize') {
          initializeId = id;
          send({id:'get-token',method:'_kiro/auth/getAccessToken',params:{}});
        } else if (id === 'get-token') {
          if (${expiresBeforeDelivery}) {
            if (!error || result !== undefined) process.exit(3);
          } else if (result?.accessToken !== 'fixture-access' || result?.provider !== 'BuilderId'
              || result?.expiresAt !== ${JSON.stringify(expiresAt)}) process.exit(3);
          send({id:initializeId,result:{protocolVersion:1,authMethods:[]}});
        } else if (method === 'session/new') send({id,result:{sessionId:'selected-kiro-session'}});
      }
    ` });
    const manifest = KIRO_PLUGIN.manifest;
    const agent = PluginAgentContributionV2Schema.parse(manifest.contributes.agents?.find(item => item.id === 'kiro'));
    const signal = new AbortController().signal;
    const plugin = { id: manifest.id, version: manifest.version };
    const native = await createKiroAgentRuntime({ plugin, agent, signal });
    const baseServices = createUnavailablePluginServices();
    const service = { pluginId: plugin.id, localId: 'kiro-account' };
    const account = { service, accountId: 'selected-kiro-account' };
    const host = createAcpSessionRuntimeContextFixture({
      agent, pluginId: plugin.id, sessionId: 'kiro-account-test', directory, signal,
      services: { ...baseServices, connectedAccounts: { ...baseServices.connectedAccounts,
        async getBinding(purpose) { return { purpose, service, account, target: { kind: 'account', displayName: 'Kiro' } }; },
        async materialize(_purpose, _request, options) {
          if (mode === 'wrong-account' || options?.expectedAccount !== account) {
            throw new PluginError({ code: 'connected_account_materialization_out_of_scope', message: 'Fixture refused a different account.' });
          }
          return { kind: 'environment', env: { accessToken: 'fixture-access', expiresAt,
            provider: 'BuilderId', profileArn: 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX' } };
        },
      } },
      protocols: { acp: {
        open(request, options) {
          if (!expiresBeforeDelivery) return openAcp(request, options);
          const deliver = options.extensions?.requests?.['_kiro/auth/getAccessToken'];
          if (!deliver) throw new Error('Expected the Kiro client credential request');
          return openAcp(request, { ...options, extensions: { ...options.extensions, requests: {
            async '_kiro/auth/getAccessToken'(params, context) {
              now += 2_000;
              try { return await deliver(params, context); }
              catch (error) { credentialDelivery(error); throw error; }
            },
          } } });
        },
        async openExecutionRunConversationV1() { throw new Error('Unexpected detached Execution Run'); },
      } },
    });
    const openAcp: typeof host.context.protocols.acp.open = (request, options) =>
        createPublicAcpSession(request, options, {
          pluginId: plugin.id, agentId: agent.id, signal, isCurrent: () => true,
          systemTools: { resolve: async () => ({ toolId: 'kiro-cli', launch: {
            kind: 'binary', executablePath: process.execPath, args: [script],
          } }) },
          interactions: host.context.session.services.interactions,
          media: host.context.session.services.media,
          models: host.context.session.services.models,
          modes: host.context.session.services.modes,
        });
    const clock = expiresBeforeDelivery ? vi.spyOn(Date, 'now').mockImplementation(() => now) : undefined;
    try {
      await runAddedHostedSession({ environment: { ...process.env, HAPPIER_ACP_CAPTURE_IO: '1',
        HAPPIER_STACK_TOOL_TRACE_FILE: join(directory, 'trace.jsonl') }, workingDirectory: directory, end() {} }, async () => {
        const open = native.sessions!.open({ kind: 'create', sessionId: 'kiro-account-test', cwd: directory }, host.context);
        if (mode === 'wrong-account') {
          await expect(open).rejects.toMatchObject({ code: 'connected_account_materialization_out_of_scope' });
          expect(existsSync(marker)).toBe(false);
          return;
        }
        const runtime = await open;
        try {
          expect(existsSync(marker)).toBe(true);
          if (expiresBeforeDelivery) {
            expect(credentialDelivery).toHaveBeenCalledWith(expect.objectContaining({ code: 'kiro_account_reimport_required' }));
          }
          expect(existsSync(join(directory, 'acp.stdin.raw'))).toBe(false);
          expect(existsSync(join(directory, 'acp.stdout.raw'))).toBe(false);
        } finally { await runtime.dispose(); }
      });
    } finally { clock?.mockRestore(); await host.dispose(); }
  });
});
