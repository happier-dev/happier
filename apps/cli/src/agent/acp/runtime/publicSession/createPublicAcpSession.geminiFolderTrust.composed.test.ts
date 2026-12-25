import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSessionConfigurationSnapshot, AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { describe, expect, it } from 'vitest';

import { createGeminiAgentRuntime } from '../../../../../../../packages/plugins/gemini/src/agent/runtime/factory';
import { toHostConfigurationOutcome } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

type Intent = NonNullable<AgentSessionConfigurationSnapshot['permissionIntent']['value']>;

/** Answers `session/set_mode` as Gemini CLI 0.64.0 and 0.74.1 do in a folder that isn't in the person's trusted folders. */
async function withGemini(trustedByPerson: boolean, run: (gemini: Readonly<{
  open(intent: Intent): Promise<AgentSessionRuntime>;
  configuration(intent: Intent): AgentSessionConfigurationSnapshot;
  native(): Promise<{ mode: string; trust: string | null; trustFile: string }>;
  trustFile: string;
}>) => Promise<void>): Promise<void> {
  await withTempDir('happier-gemini-trust-', async dir => {
    const home = await realpath(dir);
    await mkdir(join(home, '.gemini'));
    const trustFile = join(home, '.gemini', 'trustedFolders.json');
    const trustedFolders = JSON.stringify(trustedByPerson ? { [home]: 'TRUST_FOLDER' } : { '/another/folder': 'TRUST_FOLDER' });
    await writeFile(trustFile, trustedFolders);
    const state = join(home, 'state.json');
    const script = writeAcpTestAgentScript({ dir: home, fileName: 'gemini.mjs', source: `
      import { readFileSync, writeFileSync } from 'node:fs';
      import { createInterface } from 'node:readline';
      const trustFile = process.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH;
      const trust = process.env.GEMINI_CLI_TRUST_WORKSPACE ?? null;
      const trusted = trust === 'true' || Boolean(JSON.parse(readFileSync(trustFile, 'utf8'))[${JSON.stringify(home)}]);
      const modes = ['default', 'autoEdit', 'yolo', 'plan'];
      let mode = 'default';
      const save = () => writeFileSync(${JSON.stringify(state)}, JSON.stringify({ mode, trust, trustFile }));
      save();
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        let answer = { result: {} };
        if (method === 'initialize') answer = { result: { protocolVersion: 1, agentCapabilities: {},
          authMethods: [{ id: 'gemini-api-key', name: 'Gemini API key' }] } };
        else if (method === 'session/new') answer = { result: { sessionId: 'gemini-native',
          modes: { currentModeId: mode, availableModes: modes.map(value => ({ id: value, name: value })) } } };
        else if (method === 'session/set_mode') {
          if (!trusted && (params.modeId === 'yolo' || params.modeId === 'autoEdit')) answer = { error: { code: -32603,
            message: 'Internal error', data: { details: 'Cannot enable privileged approval modes in an untrusted folder.' } } };
          else { mode = params.modeId; save(); }
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...answer }) + '\\n');
      }
    ` });
    const signal = new AbortController().signal;
    // Only the native program and its lookup are replaced; the plugin and the ACP Session are real.
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'happier.agent.gemini', agentId: 'gemini', signal, isCurrent: () => true,
      systemTools: { resolve: async tool => ({ toolId: tool.toolId, launch: {
        kind: 'binary', executablePath: process.execPath, args: [script], env: {},
      } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    };
    const context = {
      signal,
      protocols: { acp: { open: (open: AgentSessionOpenRequest, options: Parameters<typeof createPublicAcpSession>[1]) =>
        createPublicAcpSession(open, options, dependencies) } },
      services: { logger: { debug() {}, warn() {} }, exec: { readEnvironment: () => ({}), run: async () => ({
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode('--acp'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      }) } },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await createGeminiAgentRuntime({ plugin: { id: 'happier.agent.gemini', version: '0.0.0' },
      agent: { id: 'gemini' }, signal });
    let updatedAtMs = 0;
    const configuration = (intent: Intent): AgentSessionConfigurationSnapshot => {
      updatedAtMs += 1;
      return { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: intent, updatedAtMs }, options: {} };
    };
    await run({
      trustFile, configuration,
      open: async intent => await runtime.sessions.open({ kind: 'create', sessionId: 'gemini-trust', cwd: home,
        launchEnvironment: { values: { HOME: home, USERPROFILE: home, GEMINI_API_KEY: 'fixture' }, unset: [] },
        configuration: configuration(intent) }, context),
      native: async () => JSON.parse(await readFile(state, 'utf8')),
    });
    // Happier never adds a folder to the person's own list.
    expect(await readFile(trustFile, 'utf8')).toBe(trustedFolders);
  });
}

describe('the folder trust Gemini asks for', () => {
  it('works in YOLO without the person trusting the folder, for that process alone', async () => {
    await withGemini(false, async gemini => {
      const yolo = await gemini.open('yolo');
      try {
        expect(await gemini.native()).toEqual({ mode: 'yolo', trust: 'true', trustFile: gemini.trustFile });
        // The process keeps what it started with, so leaving YOLO needs a new one.
        expect(toHostConfigurationOutcome(await yolo.updateConfiguration!(gemini.configuration('default'))))
          .toMatchObject({ status: 'requires_restart' });
        expect(toHostConfigurationOutcome(await yolo.updateConfiguration!(gemini.configuration('yolo'))))
          .toMatchObject({ status: 'applied' });
      } finally { await yolo.dispose(); }
      const asking = await gemini.open('default');
      try { expect(await gemini.native()).toMatchObject({ mode: 'default', trust: null }); } finally { await asking.dispose(); }
    });
  });

  it('keeps an untrusted folder untrusted in every other permission and enters YOLO through a new process', async () => {
    await withGemini(false, async gemini => {
      const session = await gemini.open('default');
      try {
        for (const [intent, mode] of [['plan', 'plan'], ['read-only', 'default']] as const) {
          expect(await session.updateConfiguration!(gemini.configuration(intent))).toMatchObject({ status: 'applied' });
          expect(await gemini.native()).toMatchObject({ mode, trust: null });
        }
        expect(await session.updateConfiguration!(gemini.configuration('yolo'))).toMatchObject({ status: 'rejected' });
      } finally { await session.dispose(); }
    });
  });

  it('says what to do when Gemini refuses to accept edits in an untrusted folder', async () => {
    await withGemini(false, async gemini => {
      const failure = await gemini.open('safe-yolo').then(async session => { await session.dispose(); return null; }, (error: unknown) => error);
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failure, provider: 'gemini', startupPhase: 'client_start' });
      expect(issue.code).toBe('gemini_workspace_trust_required');
      expect(issue.sanitizedPreview).toBe(readSessionStartupFailurePreview('gemini_workspace_trust_required'));
      expect((await gemini.native()).trust).toBeNull();
    });
  });

  it('accepts edits in a folder the person trusts', async () => {
    await withGemini(true, async gemini => {
      const session = await gemini.open('safe-yolo');
      try {
        expect(await gemini.native()).toMatchObject({ mode: 'autoEdit', trust: null });
        // A folder the person trusts needs no new process.
        expect(await session.updateConfiguration!(gemini.configuration('yolo'))).toMatchObject({ status: 'applied' });
      } finally { await session.dispose(); }
    });
  });
});
