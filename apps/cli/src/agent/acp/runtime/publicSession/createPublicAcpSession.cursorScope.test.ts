import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentSessionOpenRequest, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { openCursorConversation } from '../../../../../../../packages/plugins/cursor/src/agent/acp/connection';
import { resolveCursorGeneratedMediaRoot } from '../../../../../../../packages/plugins/cursor/src/agent/acp/mediaRoot';
import { createNativeAgentSessionWorkStateService } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionWorkState';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createPluginSessionMediaHostAdapter } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionMedia';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

it('publishes Cursor native generated media from each admitted Session home', async () => {
  await Promise.all(['session-a', 'session-b'].map(sessionId => withTempDir('happier-cursor-scoped-media-', async dir => {
    const home = await realpath(dir);
    const cwd = home;
    const mediaRoot = resolveCursorGeneratedMediaRoot({ directory: cwd, env: { HOME: home, USERPROFILE: home } });
    if (!mediaRoot) throw new Error('Missing expected Cursor media root');
    const mediaPath = join(mediaRoot, 'generated.png');
    await mkdir(mediaRoot, { recursive: true });
    await writeFile(mediaPath, 'generated');
    const script = writeAcpTestAgentScript({ dir, fileName: 'cursor.mjs', source: `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        const request = JSON.parse(line);
        if (request.id === undefined) continue;
        const result = request.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'cursor_login', name: 'Cursor login' }] }
          : request.method === 'session/new' ? { sessionId: 'cursor-native' } : {};
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
        if (request.method === 'session/new') process.stdout.write(JSON.stringify({ jsonrpc: '2.0',
          method: 'cursor/generate_image', params: { toolCallId: 'image', filePath: process.env.GENERATED_PATH } }) + '\\n');
      }
    ` });
    const signal = new AbortController().signal;
    // Transcript persistence/transport is the external publication boundary.
    const publish = vi.fn(async () => undefined);
    const media = createPluginSessionMediaHostAdapter({ agentId: 'cursor', readActiveScope: () => ({
      sessionId, rootPath: home, sendAgentSessionMediaCommitted: publish,
    }) });
    const mediaService = media.forAuthorizedSession(sessionId, canonicalRoot => canonicalRoot === mediaRoot);
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'happier.cursor', agentId: 'cursor', signal, isCurrent: () => true,
      exec: createStablePluginExecService({ signal, isOccurrenceCurrent: () => true,
        resolveExecutable: async () => { throw new Error('Use the resolved native executable'); },
        resolvePath: async () => home,
      }),
      // Native executable resolution is the OS boundary; the real ACP process runs below it.
      systemTools: { resolve: async request => ({ toolId: request.toolId, launch: {
        kind: 'binary', executablePath: process.execPath, args: [script], env: { GENERATED_PATH: mediaPath },
      } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: mediaService,
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    };
    const session = createMutableApiSessionClientFixture({ sessionId });
    const context = {
      session: { id: sessionId, services: {} },
      workState: createNativeAgentSessionWorkStateService({ session, pluginId: 'happier.cursor',
        contributionId: 'cursor', agentId: 'cursor', occurrenceId: sessionId, declarations: [], isCurrent: () => true }),
      protocols: { acp: { open: (request: AgentSessionOpenRequest, options: Parameters<typeof createPublicAcpSession>[1]) =>
        createPublicAcpSession(request, options, dependencies) } },
      services: {
        // Saved daemon settings are the persistence boundary; absent values select Cursor's defaults.
        settings: { forScope: () => ({ get: async () => null }) },
        sessions: { current: { media: mediaService } },
        logger: { debug() {} },
      },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await openCursorConversation({ kind: 'create', sessionId, cwd,
      launchEnvironment: { values: { HOME: home, USERPROFILE: home }, unset: [] } }, context);
    try {
      await vi.waitFor(() => expect(publish).toHaveBeenCalledWith('cursor', expect.objectContaining({
        localId: 'image', category: 'generated', media: [expect.objectContaining({
          source: expect.objectContaining({ kind: 'local-file', path: mediaPath }),
          sourceAccessPolicy: { kind: 'restrictedRoots', roots: [mediaRoot] },
        })],
      })));
    } finally { await runtime.dispose(); media.dispose(); await session.close(); }
  })));
});

it.each([
  { request: 'create', refusal: 'untrusted folder' },
  { request: 'resume', refusal: 'untrusted folder' },
  { request: 'create', refusal: 'other invalid request' },
] as const)('names the folder trust Cursor asks for on $request ($refusal)', async ({ request, refusal }) => {
  await withTempDir('happier-cursor-trust-', async dir => {
    const cwd = await realpath(dir);
    // Frame of Cursor CLI 2026.12.15 (`acp/workspace-trust`): -32600 with the refused folder in `data`.
    const error = refusal === 'untrusted folder'
      ? { code: -32600, data: { workspacePath: cwd }, message: `Invalid request: Workspace Trust Required: ${cwd} is not trusted. `
        + `Run 'cursor-agent' in this folder interactively to decide, or start the ACP server with --trust, --yolo, or -f if you trust it.` }
      : { code: -32600, message: 'Invalid request: Workspace Trust Required' };
    const script = writeAcpTestAgentScript({ dir, fileName: 'cursor.mjs', source: `
      import { createInterface } from 'node:readline';
      for await (const line of createInterface({ input: process.stdin })) {
        const request = JSON.parse(line);
        if (request.id === undefined) continue;
        const answer = request.method === 'session/new' || request.method === 'session/load' ? { error: ${JSON.stringify(error)} }
          : { result: request.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: { loadSession: true },
            authMethods: [{ id: 'cursor_login', name: 'Cursor login' }] } : {} };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...answer }) + '\\n');
      }
    ` });
    const signal = new AbortController().signal;
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'happier.cursor', agentId: 'cursor', signal, isCurrent: () => true,
      exec: createStablePluginExecService({ signal, isOccurrenceCurrent: () => true,
        resolveExecutable: async () => { throw new Error('Use the resolved native executable'); },
        resolvePath: async () => cwd,
      }),
      systemTools: { resolve: async tool => ({ toolId: tool.toolId, launch: {
        kind: 'binary', executablePath: process.execPath, args: [script], env: {},
      } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { registerSourceRoot: async () => { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    };
    const context = {
      workState: { publisher: () => ({ publish() {} }) },
      protocols: { acp: { open: (open: AgentSessionOpenRequest, options: Parameters<typeof createPublicAcpSession>[1]) =>
        createPublicAcpSession(open, options, dependencies) } },
      services: {
        settings: { forScope: () => ({ get: async () => null }) },
        sessions: { current: { media: dependencies.media } },
        logger: { debug() {} },
      },
    } as unknown as AgentSessionRuntimeContext;
    const base = { sessionId: 'session-trust', cwd, launchEnvironment: { values: { HOME: cwd, USERPROFILE: cwd }, unset: [] } };
    const failure: unknown = await Promise.resolve(openCursorConversation(request === 'resume'
      ? { ...base, kind: 'resume', providerSessionId: 'cursor-native' } : { ...base, kind: 'create' }, context))
      .then(() => { throw new Error('Expected Cursor to refuse'); }, reason => reason);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failure, provider: 'cursor', startupPhase: 'client_start' });

    if (refusal === 'untrusted folder') {
      expect(issue).toMatchObject({ code: 'cursor_workspace_trust_required', failureCause: { code: 'cursor_workspace_trust_required', retryable: false } });
      expect(issue.sanitizedPreview).toBe(readSessionStartupFailurePreview('cursor_workspace_trust_required'));
      expect(JSON.stringify(issue)).not.toContain(cwd);
    } else {
      expect(issue.code).not.toBe('cursor_workspace_trust_required');
    }
  });
});
