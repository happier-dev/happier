import { mkdir, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createBackgroundServiceProcessServiceHost } from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessBridge';
import {
  createBackgroundServiceProcessFrameDecoder,
  encodeBackgroundServiceProcessFrame,
  parseBackgroundServiceProcessMessage,
} from '@/plugins/runtime/lifecycle/contributions/backgroundServiceProcessProtocol';
import { runWorkspaceEffectWorker } from '@/workspaces/activation/workspaceEffectWorker';
import type { MemberSessionImportRecord } from './memberImportEffect';

const PLUGIN_ID = 'acme.member-handoff';
const AGENT_ID = 'member-handoff-agent';

// The member Workspace effect child: its frame pipe, service bridge, plugin admission and
// activation stay real. The OS identity switch belongs to the exec launch owner's suites.
it.each(['imported', 'native refusal', 'outside member workspace', 'any folder'] as const)('settles the member Workspace effect child (%s)', async (outcome) => {
  const directory = await mkdtemp(join(tmpdir(), 'handoff-member-effect-'));
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
    plugins: [
      {
        manifest: createPluginManifestV2Fixture({
          id: PLUGIN_ID,
          entrypoints: { daemon: './daemon.mjs' },
          contributes: {
            agents: [
              {
                id: AGENT_ID,
                title: 'Member handoff Agent',
                runtime: { kind: 'custom' },
                primary: 'sessions',
                capabilities: {
                  sessions: {
                    open: ['create'],
                    delivery: ['newTurn'],
                    cancel: true,
                  },
                },
              },
            ],
          },
        }),
        files: {
          'agent-runtime.mjs': `
        import { writeFile } from 'node:fs/promises';
        import { join } from 'node:path';
        export async function memberHandoffRuntime() {
          return {
            sessions: { open: async () => ({ send: async () => ({ status: 'admitted' }), stop: async () => ({ status: 'requested' }),
              watch: () => ({ dispose: () => undefined }), dispose: async () => undefined }) },
            surfaces: { handoff: {
              exportBundle: async () => ({ ok: false, code: 'unsupported' }),
              importBundle: async (request) => {
                if (${outcome === 'native refusal'}) return { ok: false, code: 'target_identity_conflict', diagnostics: [{ code: 'transcript_content_mismatch', details: { pathKind: 'transcript_file' } }, { code: 'not_directory', details: { pathKind: 'session_dir', path: '/private/member' } }, { code: '/private/member', details: { pathKind: 'session_dir' } }] };
                await writeFile(join(request.targetDirectory, 'imported.txt'), String(request.bundle.transcriptBase64));
                return { ok: true, value: { providerSessionId: String(request.bundle.remoteSessionId),
                  launch: { directory: request.targetDirectory, environmentVariables: {} } } };
              },
            } },
          };
        }`,
          'daemon.mjs': `
        import { memberHandoffRuntime } from './agent-runtime.mjs';
        export function activate(api) {
          api.agents.register('${AGENT_ID}', memberHandoffRuntime, { sessionRunnerFactory: {
            module: './agent-runtime.mjs', export: 'memberHandoffRuntime', runtimeApiVersion: 1 } });
        }`,
        },
      },
    ],
    runtimeOptions: { pluginIds: [PLUGIN_ID] },
  });
  const workspaceRoot = join(directory, 'member', 'workspace');
  await mkdir(workspaceRoot, { recursive: true });
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const running = runWorkspaceEffectWorker([], {
    input: stdin,
    output: stdout,
    signal: new AbortController().signal,
    currentDirectory: () => workspaceRoot,
  });
  let record: MemberSessionImportRecord | undefined;
  let failure: unknown;
  const services = createBackgroundServiceProcessServiceHost({
    services: {
      onEffectsIssued: async () => {},
      complete: async () => {
        throw new Error('A Session import never completes a checkout');
      },
      fail: async (error: Error) => {
        failure = error;
      },
      completeSessionImport: async (value: MemberSessionImportRecord) => {
        record = value;
      },
    },
    send: (message) =>
      stdin.write(encodeBackgroundServiceProcessFrame({ kind: 'services', message })),
  });
  const decoder = createBackgroundServiceProcessFrameDecoder();
  const settled = new Promise<void>((resolve) => {
    stdout.on('data', (chunk: Buffer) => {
      for (const raw of decoder.push(chunk)) {
        const message = parseBackgroundServiceProcessMessage(raw);
        if (message.kind === 'services') services.receive(message.message);
        else if (message.kind === 'settled') resolve();
      }
    });
  });
  try {
    const plugins = fixture.registry.readAdmittedBackgroundServicePlugins?.([
      PLUGIN_ID,
    ]);
    if (!plugins?.length)
      throw new Error('Authored fixture has no admitted process source');
    // The catalog Agent id the daemon reads from the same admitted declarations.
    const agentId = fixture.registry.contributes.agents.find(
      (agent) => agent.identity?.pluginId === PLUGIN_ID,
    )?.id;
    if (!agentId) throw new Error('Authored fixture has no Agent declaration');
    const custodianRoot = join(directory, 'custodian');
    const escaped = outcome === 'outside member workspace';
    const anyFolder = outcome === 'any folder';
    const targetDirectory = escaped ? join(workspaceRoot, 'linked')
      : anyFolder ? custodianRoot : join(workspaceRoot, 'packages', 'app');
    if (escaped || anyFolder) await mkdir(custodianRoot);
    if (escaped) {
      await symlink(custodianRoot, targetDirectory, 'junction');
    }
    stdin.write(
      encodeBackgroundServiceProcessFrame({
        kind: 'run',
        id: 'session-import',
        context: {
          kind: 'session_import',
          workspaceRoot,
          agentId,
          plugins,
          generation: fixture.registry.generation,
          bundle: {
            agentId,
            remoteSessionId: 'native-session',
            transcriptBase64: 'e30K',
          },
          targetDirectory,
          ...(anyFolder ? { anyFolder: true } : {}),
          ...(!escaped && !anyFolder ? { workspace: {
            rootPath: workspaceRoot,
            sessionRelativeCwd: 'packages/app',
          } } : {}),
        },
        services: services.description,
      }),
    );
    await settled;
    expect(failure).toBeUndefined();
    if (escaped) {
      expect(record).toMatchObject({ t: 'failed', code: 'workspace_private_checkout_review_required' });
      await expect(stat(join(custodianRoot, 'imported.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    if (outcome === 'native refusal') {
      expect(record).toMatchObject({ t: 'failed', code: 'target_identity_conflict', failureCause: {
        phase: 'session_handoff.target_import', errorCode: 'target_identity_conflict', nativeErrorCode: 'transcript_content_mismatch' } });
      expect(record).toHaveProperty('diagnostics', [{ code: 'transcript_content_mismatch', details: { pathKind: 'transcript_file' } }]);
      expect(JSON.stringify(record)).not.toContain('/private/member');
      return;
    }
    expect(record, JSON.stringify(record)).toMatchObject({
      t: 'imported',
      value: {
        providerSessionId: 'native-session',
        launch: { directory: targetDirectory },
      },
    });
    expect((await stat(targetDirectory)).isDirectory()).toBe(true);
    expect(await readFile(join(targetDirectory, 'imported.txt'), 'utf8')).toBe(
      'e30K',
    );
  } finally {
    stdin.end();
    await running.catch(() => undefined);
    await services.dispose();
    await fixture.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
