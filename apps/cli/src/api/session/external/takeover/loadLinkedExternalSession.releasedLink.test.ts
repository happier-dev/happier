import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';

import {
  EXTERNAL_SESSION_RUNTIME_BOUND_ADMISSION_VERSION_V3,
  FeaturesResponseSchema,
  SessionMetadataTuplePatchV1Schema,
  type ExternalSessionsSource,
} from '@happier-dev/protocol';

import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { executeExternalSessionStatusGetAction } from '@/session/actions/externalSessions/statusAction';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';

import { loadLinkedExternalSession, loadPersistedLinkedExternalSession } from './loadLinkedExternalSession';

const credentials = { token: 'released-link-owner', encryption: null };

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => credentials,
}));

/** The metadata a released 0.2.29 Home holds after a conversation was opened there; the link doesn't name the Agent's plugin. */
function serveReleasedLink(providerId: string, configDir = '/tmp/claude-config') {
  const row = {
    ...createSessionNotificationContextFixture('sess-released-link'),
    encryptionMode: 'plain' as const,
    agentStateVersion: 0,
    metadata: JSON.stringify({
      tag: 'direct:v1:a3fd4ef11a46d804abaa002f0924c489a34d7de59b85397c8bc337afacbd4c8e',
      path: '/repo',
      host: 'workstation',
      machineId: 'machine-1',
      flavor: providerId,
      directSessionV1: {
        v: 1,
        providerId,
        machineId: 'machine-1',
        remoteSessionId: 'remote-1',
        source: { kind: 'claudeConfig', configDir },
        linkedAtMs: 1_700_000_000_000,
      },
      name: 'Garden',
      claudeSessionId: 'remote-1',
      sessionRepositoryV1: { v: 1, machineId: 'machine-1', rootPath: '/repo', worktreePath: '/repo' },
    }),
  };
  const writes: unknown[] = [];
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    switch (new URL(String(url)).pathname) {
      case '/v2/sessions/sess-released-link':
        return { status: 200, data: { session: row } };
      case '/v1/account/encryption/currentness':
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      default:
        throw new Error(`Unexpected Home GET ${String(url)}`);
    }
  });
  const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body: unknown) => {
    const request = SessionMetadataTuplePatchV1Schema.parse(body);
    if (request.mode !== 'owner' && request.mode !== 'owner_migration') throw new Error('Unexpected metadata authority');
    // The first write of a released row moves it to today's layout.
    const tuple = request.mode === 'owner_migration' ? request.target : request;
    writes.push(tuple);
    Object.assign(row, {
      metadataLayoutVersion: 1,
      metadata: tuple.sharedMetadata.ciphertext,
      ownerMetadata: tuple.ownerMetadata,
      metadataVersion: row.metadataVersion + 1,
      agentState: tuple.agentState.ciphertext,
      agentStateVersion: row.agentStateVersion! + 1,
    });
    return { status: 200, data: {
      success: true,
      metadataLayoutVersion: 1,
      sharedMetadata: { version: row.metadataVersion },
      agentState: { version: row.agentStateVersion },
    } };
  });
  onTestFinished(() => { get.mockRestore(); patch.mockRestore(); });
  return { writes };
}

const PROJECT = '-repo';

/** The computer's own copy of the conversation. */
async function createClaudeConfigDir(conversation: 'present' | 'missing') {
  const configDir = await mkdtemp(join(tmpdir(), 'released-link-'));
  onTestFinished(() => rm(configDir, { recursive: true, force: true }));
  await mkdir(join(configDir, 'projects', PROJECT), { recursive: true });
  if (conversation === 'present') {
    await writeFile(join(configDir, 'projects', PROJECT, 'remote-1.jsonl'), `${JSON.stringify({
      type: 'user', uuid: 'u1', parentUuid: null, sessionId: 'remote-1', cwd: '/repo',
      timestamp: '2026-11-01T10:00:00.000Z', message: { role: 'user', content: 'hello' },
    })}\n`);
  }
  return configDir;
}

async function openLink(expectedSource?: ExternalSessionsSource) {
  return await loadLinkedExternalSession({
    credentials,
    sessionId: 'sess-released-link',
    machineId: 'machine-1',
    ...(expectedSource ? { expectedIdentity: {
      agentId: 'claude', machineId: 'machine-1', remoteSessionId: 'remote-1', source: expectedSource,
    } } : {}),
  });
}

/** What the App reads to build "Take over" and "Import into Happier". */
async function readStoredLink() {
  const stored = await loadPersistedLinkedExternalSession({ credentials, sessionId: 'sess-released-link' });
  if (!stored.ok) throw new Error(stored.error);
  return readNonAuthoritativeLinkedExternalSessionV1FromMetadata(stored.session.metadata);
}

describe('opening a link made in release 0.2', () => {
  let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;

  beforeAll(async () => {
    runtimeFixture = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { contributes: getResolvedContributionRegistry() },
    });
  });
  afterAll(async () => {
    await runtimeFixture?.dispose();
    await pluginReloadController.shutdown();
  });

  it('completes the link once, for the computer and for the App', async () => {
    const configDir = await createClaudeConfigDir('present');
    const home = serveReleasedLink('claude', configDir);
    const completed = {
      remoteSessionId: 'remote-1',
      source: { kind: 'claudeConfig', configDir, projectId: PROJECT },
      linkData: { projectId: PROJECT },
      qualifiedIdentity: {
        v: 1,
        agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
        source: { kind: 'claudeConfig', contractVersion: 1 },
      },
    };

    // The App still names the link as release 0.2 stored it.
    const first = await openLink({ kind: 'claudeConfig', configDir });

    expect(first).toMatchObject({ ok: true, session: {
      source: completed.source, linkData: completed.linkData, metadata: { externalSessionV1: completed },
    } });
    expect(await readStoredLink()).toMatchObject(completed);
    const writesOfFirstOpening = home.writes.length;

    await expect(openLink(completed.source)).resolves.toMatchObject({ ok: true, session: { source: completed.source } });
    expect(home.writes).toHaveLength(writesOfFirstOpening);
  });

  it('offers Take over for a conversation release 0.2 only opened and no Session of ours ever ran', async () => {
    const configDir = await createClaudeConfigDir('present');
    serveReleasedLink('claude', configDir);
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { features, capabilities } = FeaturesResponseSchema.parse({ features: {}, capabilities: {
      session: { externalImport: { publicationFenceVersion: EXTERNAL_SESSION_RUNTIME_BOUND_ADMISSION_VERSION_V3 } },
    } });

    const status = await executeExternalSessionStatusGetAction({
      sessionId: 'sess-released-link', machineId: 'machine-1', agentId: 'claude', remoteSessionId: 'remote-1',
      source: { kind: 'claudeConfig', configDir },
    }, {
      observationProjection: { reconcileStatusLink: async () => ({
        reconciliation: { state: 'reconciled', requestedLinkKeys: 1 }, snapshot: null,
      }) },
      getServerFeaturesSnapshot: () => ({ status: 'ready', features: { features, capabilities } }),
    } as never);

    expect(status, JSON.stringify(status)).toMatchObject({ ok: true, runnerActive: false, canTakeOverPersist: true });
  });

  it('refuses and writes nothing when the conversation is no longer on the computer', async () => {
    const home = serveReleasedLink('claude', await createClaudeConfigDir('missing'));

    await expect(openLink()).rejects.toMatchObject({ code: 'candidate_not_found' });

    expect(home.writes).toEqual([]);
    expect((await readStoredLink())?.qualifiedIdentity).toBeUndefined();
  });

  it('leaves the link as it is when no installed Agent answers for it', async () => {
    const home = serveReleasedLink('agent-that-is-gone');

    await openLink().catch(() => undefined);

    expect(home.writes).toEqual([]);
    expect((await readStoredLink())?.qualifiedIdentity).toBeUndefined();
  });
});
