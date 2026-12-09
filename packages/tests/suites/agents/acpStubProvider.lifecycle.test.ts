import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveAcpSdkTestRuntime } from '../../src/testkit/providers/acpSdkTestRuntime';

const repoRoot = resolve(process.cwd(), '..', '..');
const stubPath = resolve(repoRoot, 'packages/tests/fixtures/acp-stub-provider/acp-stub-provider.mjs');

async function loadAcpSdk() {
  const { sdkEntry } = resolveAcpSdkTestRuntime(repoRoot);
  return await import(pathToFileURL(sdkEntry).href) as typeof import('@agentclientprotocol/sdk/unstable');
}

const children: Array<ReturnType<typeof spawn>> = [];
afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill();
});

async function connectToStub() {
  const acp = await loadAcpSdk();
  const child = spawn(process.execPath, [stubPath], { stdio: ['pipe', 'pipe', 'inherit'] });
  children.push(child);
  const chunks: string[] = [];
  const app = acp.client({ name: 'happier-acp-stub-test' })
    .onNotification('session/update', ({ params }) => {
      const update = params.update;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        chunks.push(update.content.text);
      }
    })
    .onRequest('session/request_permission', () => ({ outcome: { outcome: 'cancelled' } }));
  const { agent } = app.connect(acp.ndJsonStream(Writable.toWeb(child.stdin!), Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>));
  await agent.request('initialize', { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  return { agent, chunks };
}

describe('ACP stub provider as a healthy custom ACP agent', () => {
  it('answers session/cancel by settling the running prompt with stopReason cancelled', async () => {
    const { agent, chunks } = await connectToStub();
    const { sessionId } = await agent.request('session/new', { cwd: repoRoot, mcpServers: [] });

    const running = agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_PRIMARY=stop-cell' }] });
    while (!chunks.some((text) => text.startsWith('ACP_STUB_RUNNING'))) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
    await agent.notify('session/cancel', { sessionId });

    await expect(running).resolves.toEqual(expect.objectContaining({ stopReason: 'cancelled' }));
    // The Session stays usable after the stop.
    await expect(agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_USAGE_UPDATE=after-stop' }] }))
      .resolves.toEqual(expect.objectContaining({ stopReason: 'end_turn' }));
  });

  it('reloads a Session id in a new process and replies there', async () => {
    const first = await connectToStub();
    const { sessionId } = await first.agent.request('session/new', { cwd: repoRoot, mcpServers: [] });
    for (const child of children.splice(0)) child.kill();

    const second = await connectToStub();
    await second.agent.request('session/load', { sessionId, cwd: repoRoot, mcpServers: [] });
    await expect(second.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ACP_STUB_USAGE_UPDATE=resumed' }] }))
      .resolves.toEqual(expect.objectContaining({ stopReason: 'end_turn' }));
    expect(second.chunks).toContain('ACP_STUB_USAGE_UPDATE_DONE resumed');
  });
});
