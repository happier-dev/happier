import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { expect, it } from 'vitest';

import { createGeminiMcpCliEnvironment } from '@/backends/gemini/mcp/createGeminiMcpCliEnvironment';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createExecutionRunConnectedServicesBridge } from '../runsBridge/materializeConnectedServicesForRun';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { materializeConnectedServicesForSpawn } from './materializeConnectedServicesForSpawn';

const vendorResumeId = '11111111-2222-4333-8444-555555555555';
const chatPath = join('.gemini', 'tmp', 'project', 'chats', 'session-2026-12-23T12-00-11111111.jsonl');
const chatContents = JSON.stringify({ sessionId: vendorResumeId }) + '\n';
const credentialsPath = join('.gemini', 'oauth_creds.json');

type MaterializeOptions = Partial<Pick<Parameters<typeof materializeConnectedServicesForSpawn>[0],
  'vendorResumeId' | 'previousMaterializedRoot' | 'validatePromotedMaterialization'
  | 'connectedServiceMaterializationIdentityV1' | 'materializationKey' | 'requireFreshMaterializationRoot'>>;

function materializeGemini(root: string, accessToken: string, options: MaterializeOptions = {}) {
  const record = buildConnectedServiceCredentialRecord({
    now: 10, serviceId: 'gemini', profileId: 'work', kind: 'oauth', expiresAt: null,
    oauth: { accessToken, refreshToken: 'refresh', idToken: null, scope: null, tokenType: null,
      providerAccountId: 'fixture-account', providerEmail: null },
  });
  return materializeConnectedServicesForSpawn({
    agentId: 'gemini',
    materializationKey: accessToken,
    connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_live_gemini', createdAtMs: 1 },
    activeServerDir: join(root, 'server'),
    baseDir: join(root, 'runs'),
    sessionDirectory: join(root, 'project'),
    recordsByServiceId: new Map([['gemini', record]]),
    processEnv: { HOME: join(root, 'native') },
    ...options,
  });
}

async function writeChat(root: string, home: string) {
  const file = join(home, chatPath);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(join(dirname(dirname(file)), '.project_root'), join(root, 'project'));
  await writeFile(file, chatContents);
  return file;
}

it('keeps the active Gemini journal open during same-identity credential refresh', async () => {
  await withTempDir('happier-gemini-active-refresh-', async (root) => {
    const initial = (await materializeGemini(root, 'before-refresh'))!;
    const launch = createGeminiMcpCliEnvironment({ processEnv: initial.env });
    try {
      const activeChat = await writeChat(root, launch.cliHomeDir);
      await expect(readFile(join(initial.env.GEMINI_CLI_HOME!, chatPath), 'utf8')).resolves.toBe(chatContents);
      const refreshed = (await materializeGemini(root, 'after-refresh'))!;
      expect(refreshed.materializationRoot).toBe(initial.materializationRoot);
      expect(JSON.parse(await readFile(join(refreshed.env.GEMINI_CLI_HOME!, credentialsPath), 'utf8')))
        .toHaveProperty('access_token', 'after-refresh');
      await expect(readFile(activeChat, 'utf8')).resolves.toBe(chatContents);
    } finally {
      launch.cleanup();
    }
  });
});

it('resumes from the same materialization identity and preserves the journal after launch failure', async () => {
  await withTempDir('happier-gemini-resume-', async (root) => {
    const initial = (await materializeGemini(root, 'initial'))!;
    const chat = await writeChat(root, initial.env.GEMINI_CLI_HOME!);
    const resumed = (await materializeGemini(root, 'resume', { vendorResumeId }))!;
    expect(resumed.diagnostics ?? []).toEqual([]);
    expect(resumed.env.GEMINI_CLI_HOME).toBe(initial.env.GEMINI_CLI_HOME);
    resumed.cleanupOnFailure?.();
    await expect(readFile(chat, 'utf8')).resolves.toBe(chatContents);
  });
});

it('retains a resumable execution run journal and imports it into the next run home', async () => {
  await withTempDir('happier-gemini-run-resume-', async (root) => {
    const registry = new ConnectedServiceRuntimeRegistry();
    const connectedServicesBindings = { v: 1 as const, bindingsByServiceId: {
      gemini: { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
    } };
    const bridge = createExecutionRunConnectedServicesBridge({
      runtimeRegistry: registry,
      resolveAuthForSpawn: async ({ materializationKey, previousMaterializedRoot, vendorResumeId, requireFreshMaterializationRoot }) => {
        const materialized = await materializeGemini(root, materializationKey, {
          connectedServiceMaterializationIdentityV1: null,
          materializationKey,
          requireFreshMaterializationRoot,
          previousMaterializedRoot,
          vendorResumeId,
        });
        return materialized ? { ...materialized, connectedServicesBindings, runtimeAccountIdentitySelections: [] } : null;
      },
    });
    const request = {
      runId: 'execution_run:one', materializationKey: 'execution_run:one', pid: 4242, agentId: 'gemini' as const,
      retentionPolicy: 'resumable' as const, connectedServicesBindingsRaw: connectedServicesBindings,
    };
    const initial = await bridge.materialize(request);
    const firstChat = await writeChat(root, initial.env.GEMINI_CLI_HOME!);

    await expect(bridge.materialize(request)).rejects.toMatchObject({
      code: 'execution_run_connected_service_materialization_failed',
    });
    await expect(bridge.release({ ...request, pid: 4000 })).resolves.toEqual({ released: false });
    expect(registry.listRefreshTargets().map(target => target.pid)).toEqual([4242]);
    await expect(bridge.release(request)).resolves.toEqual({ released: true });
    expect(registry.listRefreshTargets()).toEqual([]);
    await expect(readFile(firstChat, 'utf8')).resolves.toBe(chatContents);

    await expect(bridge.materialize(request)).rejects.toMatchObject({
      code: 'execution_run_connected_service_materialization_failed',
    });
    await expect(readFile(firstChat, 'utf8')).resolves.toBe(chatContents);

    const resumed = await bridge.materialize({ ...request, runId: 'execution_run:two', materializationKey: 'execution_run:two',
      previousMaterializedRoot: initial.registration.materializedRoot!, vendorResumeId });
    expect(resumed.env.GEMINI_CLI_HOME).not.toBe(initial.env.GEMINI_CLI_HOME);
    await expect(readFile(join(resumed.env.GEMINI_CLI_HOME!, chatPath), 'utf8')).resolves.toBe(chatContents);
  });
});

it('restores the previous credential when validation fails while leaving the active journal reachable', async () => {
  await withTempDir('happier-gemini-failed-refresh-', async (root) => {
    const initial = (await materializeGemini(root, 'initial'))!;
    const home = initial.env.GEMINI_CLI_HOME!;
    const chat = await writeChat(root, home);
    await expect(materializeGemini(root, 'rejected', {
      validatePromotedMaterialization: async ({ env }) => {
        expect(JSON.parse(await readFile(join(env.GEMINI_CLI_HOME!, credentialsPath), 'utf8')))
          .toHaveProperty('access_token', 'rejected');
        await expect(readFile(chat, 'utf8')).resolves.toBe(chatContents);
        throw new Error('Rejected by launch validation');
      },
    })).rejects.toThrow('Rejected by launch validation');
    expect(JSON.parse(await readFile(join(home, credentialsPath), 'utf8'))).toHaveProperty('access_token', 'initial');
    await expect(readFile(chat, 'utf8')).resolves.toBe(chatContents);
  });
});

it('recreates a missing credential directory without replacing the existing materialization', async () => {
  await withTempDir('happier-gemini-repair-credentials-', async (root) => {
    const materializationRoot = join(root, 'runs', 'csm_live_gemini', 'gemini');
    await mkdir(materializationRoot, { recursive: true });
    const existing = join(materializationRoot, 'runtime-state');
    await writeFile(existing, 'retained state');

    const refreshed = (await materializeGemini(root, 'repaired'))!;

    expect(JSON.parse(await readFile(join(refreshed.env.GEMINI_CLI_HOME!, credentialsPath), 'utf8')))
      .toHaveProperty('access_token', 'repaired');
    await expect(readFile(existing, 'utf8')).resolves.toBe('retained state');
  });
});

it('imports only the resumed Gemini conversation from a previous managed identity', async () => {
  await withTempDir('happier-gemini-rematerialize-', async (root) => {
    const initial = (await materializeGemini(root, 'initial'))!;
    const originalHome = initial.env.GEMINI_CLI_HOME!;
    const originalChat = await writeChat(root, originalHome);
    const unrelated = join(dirname(originalChat), 'session-unrelated.jsonl');
    await writeFile(unrelated, '{"sessionId":"unrelated"}\n');
    const resumed = (await materializeGemini(root, 'resume', {
      connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_next_gemini', createdAtMs: 2 },
      previousMaterializedRoot: initial.materializationRoot,
      vendorResumeId,
    }))!;
    const targetHome = resumed.env.GEMINI_CLI_HOME!;
    expect(targetHome).not.toBe(originalHome);
    expect(resumed.diagnostics ?? []).toEqual([]);
    await expect(readFile(join(targetHome, chatPath), 'utf8')).resolves.toBe(chatContents);
    await expect(readFile(join(dirname(join(targetHome, chatPath)), 'session-unrelated.jsonl'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(originalChat, 'utf8')).resolves.toBe(chatContents);
  });
});

it('retries a resume import after a failed project mapping publication', async () => {
  await withTempDir('happier-gemini-retry-import-', async (root) => {
    const source = (await materializeGemini(root, 'source', {
      connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_previous_gemini', createdAtMs: 1 },
    }))!;
    await writeChat(root, source.env.GEMINI_CLI_HOME!);
    const target = (await materializeGemini(root, 'target'))!;
    const targetHome = target.env.GEMINI_CLI_HOME!;
    const projectsPath = join(targetHome, '.gemini', 'projects.json');
    await mkdir(projectsPath);

    const failed = await materializeGemini(root, 'failed', { previousMaterializedRoot: source.materializationRoot, vendorResumeId });
    expect(failed?.diagnostics).toEqual([expect.objectContaining({ code: 'gemini_chat_session_import_failed' })]);
    await rmdir(projectsPath);

    const retried = await materializeGemini(root, 'retried', { previousMaterializedRoot: source.materializationRoot, vendorResumeId });
    expect(retried?.diagnostics ?? []).toEqual([]);
    await expect(readFile(join(targetHome, chatPath), 'utf8')).resolves.toBe(chatContents);
  });
});

it('imports into the project already used by the target Gemini journal', async () => {
  await withTempDir('happier-gemini-existing-target-', async (root) => {
    const source = (await materializeGemini(root, 'source', {
      connectedServiceMaterializationIdentityV1: { v: 1, id: 'csm_previous_gemini', createdAtMs: 1 },
    }))!;
    await writeChat(root, source.env.GEMINI_CLI_HOME!);
    const target = (await materializeGemini(root, 'target'))!;
    const targetGeminiDir = join(target.env.GEMINI_CLI_HOME!, '.gemini');
    const targetChats = join(targetGeminiDir, 'tmp', 'registered-project', 'chats');
    await mkdir(targetChats, { recursive: true });
    const projectsPath = join(targetGeminiDir, 'projects.json');
    const projects = JSON.stringify({ projects: { [join(root, 'project')]: 'registered-project' } });
    await writeFile(projectsPath, projects);
    const priorChat = join(targetChats, 'session-already-present.jsonl');
    await writeFile(priorChat, '{"sessionId":"already-present"}\n');

    await materializeGemini(root, 'resume', { previousMaterializedRoot: source.materializationRoot, vendorResumeId });

    await expect(readFile(projectsPath, 'utf8')).resolves.toBe(projects);
    await expect(readFile(priorChat, 'utf8')).resolves.toContain('already-present');
    await expect(readFile(join(targetChats, 'session-2026-12-23T12-00-11111111.jsonl'), 'utf8')).resolves.toBe(chatContents);
  });
});
