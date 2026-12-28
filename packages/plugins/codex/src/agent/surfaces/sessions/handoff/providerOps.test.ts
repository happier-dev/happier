import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntimeHandoffSurface } from '@happier-dev/plugin-sdk/agents/runtime';

import { CodexSessionHandoffBundleSchema } from './bundle.js';
import { codexHandoffSurface } from './providerOps.js';

function handoffContext(): import('@happier-dev/plugin-sdk').PluginInvocationContext {
  return { signal: new AbortController().signal } as import('@happier-dev/plugin-sdk').PluginInvocationContext;
}

function nativeRolloutContent(params: Readonly<{
  sessionId: string;
  rootSessionId?: string;
  body?: unknown;
}>): Buffer {
  return Buffer.from([
    JSON.stringify({
      type: 'session_meta',
      payload: {
        id: params.sessionId,
        ...(params.rootSessionId === undefined ? {} : { session_id: params.rootSessionId }),
      },
    }),
    ...(params.body === undefined ? [] : [JSON.stringify(params.body)]),
    '',
  ].join('\n'), 'utf8');
}

describe('codex handoff provider surface', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('exports the vendor session id byte-exact and rejects a blank one', async () => {
    // Codex mints this id; the exported bundle is matched back against the
    // vendor's own rollout identity, so trimming exports the wrong session.
    const exactRemoteSessionId = '  provider\nses/AB+cd==  ';
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-exact-id-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    const rolloutDir = join(codexHome, 'sessions', '2026', '06', '22');
    await mkdir(rolloutDir, { recursive: true });
    await writeFile(
      join(rolloutDir, 'rollout-2026-06-22T10-00-00-exact.jsonl'),
      nativeRolloutContent({ sessionId: exactRemoteSessionId, body: { event: 'current' } }),
    );

    expect(await codexHandoffSurface.exportBundle({
      sessionId: exactRemoteSessionId,
      metadata: { path: '/repo', codexBackendMode: 'appServer' },
      directory: '/active-server',
    }, handoffContext())).toMatchObject({
      ok: true,
      value: { bundle: { agentId: 'codex', remoteSessionId: exactRemoteSessionId } },
    });

    expect(await codexHandoffSurface.exportBundle({
      sessionId: ' \n\t ',
      metadata: { path: '/repo', codexBackendMode: 'appServer' },
      directory: '/active-server',
    }, handoffContext())).toMatchObject({ ok: false, code: 'bundle_invalid' });
  });

  it('exports the exact host-admitted Session id instead of a stale generic metadata id', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-provider-export-id-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    const rolloutDir = join(codexHome, 'sessions', '2026', '06', '22');
    await mkdir(rolloutDir, { recursive: true });
    const content = nativeRolloutContent({ sessionId: 'current-thread', body: { event: 'current' } });
    await writeFile(
      join(rolloutDir, 'rollout-2026-06-22T10-00-00-current-thread.jsonl'),
      content,
    );

    const result = await codexHandoffSurface.exportBundle({
      sessionId: 'current-thread',
      metadata: {
        path: '/repo',
        providerSessionId: 'stale-other-agent-thread',
        codexBackendMode: 'appServer',
      },
      directory: '/active-server',
    }, handoffContext());

    expect(result).toMatchObject({
      ok: true,
      value: {
        bundle: {
          agentId: 'codex',
          remoteSessionId: 'current-thread',
        },
      },
    });
  });

  it.each(['compressed only', 'with a plain sibling'] as const)('moves a rollout %s between homes', async (source) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-compressed-'));
    try {
      const sourceHome = join(root, 'source');
      const targetHome = join(root, 'target');
      const sessionId = 'thread-compressed';
      const plainPath = 'sessions/2026/06/22/rollout-2026-06-22T10-00-00-thread-compressed.jsonl';
      const compressedPath = plainPath + '.zst';
      const plain = nativeRolloutContent({ sessionId, body: { event: 'plain version' } });
      const compressed = zstdCompressSync(nativeRolloutContent({ sessionId, body: { event: 'compressed version' } }));
      await mkdir(dirname(join(sourceHome, compressedPath)), { recursive: true });
      await writeFile(join(sourceHome, compressedPath), compressed);
      if (source === 'with a plain sibling') await writeFile(join(sourceHome, plainPath), plain);

      const exported = await codexHandoffSurface.exportBundle({
        sessionId, metadata: { path: root }, directory: root, environmentVariables: { CODEX_HOME: sourceHome },
      }, handoffContext());
      if (!exported.ok) throw new Error(exported.message);
      const bundle = CodexSessionHandoffBundleSchema.parse(exported.value.bundle);
      const [rollout] = bundle.files;
      const incomingPath = source === 'compressed only' ? compressedPath : plainPath;
      const incomingBytes = source === 'compressed only' ? compressed : plain;
      expect(bundle.files.map(file => file.relativePath)).toEqual([incomingPath]);
      if (!rollout?.contentFile) throw new Error('Expected file-backed history');
      const receivedPath = join(root, 'received-transfer');
      const header = Buffer.from('transfer header\n');
      const exportedBytes = await readFile(rollout.contentFile.filePath);
      await writeFile(receivedPath, Buffer.concat([header, exportedBytes, Buffer.from('next artifact entry')]));
      const imported = await codexHandoffSurface.importBundle({
        bundle: {
          ...bundle,
          files: [{
            ...rollout,
            contentFile: { ...rollout.contentFile, filePath: receivedPath, offsetBytes: header.length },
          }],
        },
        targetDirectory: root,
        environmentVariables: { CODEX_HOME: targetHome },
      }, handoffContext());
      expect(imported).toMatchObject({ ok: true, value: { providerSessionId: sessionId } });
      await expect(readFile(join(targetHome, incomingPath))).resolves.toEqual(incomingBytes);
      if (source === 'compressed only') {
        const inlineHome = join(root, 'inline-target');
        await expect(codexHandoffSurface.importBundle({
          bundle: { ...bundle, files: [{ relativePath: incomingPath, contentBase64: incomingBytes.toString('base64') }] },
          targetDirectory: root,
          environmentVariables: { CODEX_HOME: inlineHome },
        }, handoffContext())).resolves.toMatchObject({ ok: true, value: { providerSessionId: sessionId } });
        await expect(readFile(join(inlineHome, incomingPath))).resolves.toEqual(compressed);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['root', 'child'] as const)('transfers a family with the %s in the flat archive', async (archived) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-archived-family-'));
    try {
      const now = new Date();
      const timestamp = now.toISOString().slice(0, 19).replaceAll(':', '-');
      const day = timestamp.slice(0, 10).replaceAll('-', '/');
      const uuidTime = now.getTime().toString(16).padStart(12, '0');
      const uuidPrefix = uuidTime.slice(0, 8) + '-' + uuidTime.slice(8);
      const rootId = uuidPrefix + '-7000-8000-000000000001';
      const childId = uuidPrefix + '-7000-8000-000000000002';
      const members = [
        { role: 'root', id: rootId, rootSessionId: undefined },
        { role: 'child', id: childId, rootSessionId: rootId },
      ];
      const files = [];
      for (const { role, id, rootSessionId } of members) {
        const directory = role === archived ? 'archived_sessions' : 'sessions/' + day;
        const relativePath = directory + '/rollout-' + timestamp + '-' + id + '.jsonl';
        const content = nativeRolloutContent({ sessionId: id, rootSessionId });
        await mkdir(join(home, directory), { recursive: true });
        await writeFile(join(home, relativePath), content);
        files.push({ relativePath, contentBase64: content.toString('base64') });
      }

      const exported = await codexHandoffSurface.exportBundle({
        sessionId: rootId, metadata: { path: home }, directory: home, environmentVariables: { CODEX_HOME: home },
      }, handoffContext());
      if (!exported.ok) throw new Error(exported.message);
      const bundle = CodexSessionHandoffBundleSchema.parse(exported.value.bundle);
      expect.soft(bundle.files.map(file => file.relativePath).sort()).toEqual(files.map(file => file.relativePath).sort());

      await expect.soft(codexHandoffSurface.importBundle({
        bundle: { ...bundle, files: [files[0]!] },
        targetDirectory: home, environmentVariables: { CODEX_HOME: home },
      }, handoffContext())).resolves.toMatchObject({ ok: false, code: 'target_identity_conflict' });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps Codex runtime selection in the runtime descriptor on import', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-provider-ops-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    const content = nativeRolloutContent({ sessionId: 'thread_surface_1', body: { event: 'surface' } });

    const result = await codexHandoffSurface.importBundle({
      targetDirectory: '/repo',
      bundle: {
        agentId: 'codex',
        remoteSessionId: 'thread_surface_1',
        affinity: {
          backendMode: 'appServer',
        },
        files: [
          {
            relativePath: 'sessions/2026/06/22/rollout-2026-06-22T10-00-00-thread_surface_1.jsonl',
            contentBase64: content.toString('base64'),
          },
        ],
      },
    }, handoffContext());

    expect(result).toMatchObject({
      ok: true,
      value: {
        providerSessionId: 'thread_surface_1',
        launch: {
          directory: '/repo',
          environmentVariables: { CODEX_HOME: codexHome },
          sessionStateUpdates: expect.arrayContaining([
            expect.objectContaining({
              fieldId: 'identity.providerSessionId',
              value: 'thread_surface_1',
            }),
          ]),
        },
      },
    });
    if (!result.ok) throw new Error(`Expected successful import, received ${result.code}`);
    expect(result.value).not.toHaveProperty('runtimeDescriptorV1');

    await expect(readFile(
      join(codexHome, 'sessions', '2026', '06', '22', 'rollout-2026-06-22T10-00-00-thread_surface_1.jsonl'),
    )).resolves.toEqual(content);
  });

  it('stops later native writes when the runtime generation retires during a multi-file import', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-provider-retired-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    const remoteSessionId = 'thread_retired';
    const firstRelativePath = `sessions/2026/06/22/rollout-2026-06-22T10-00-00-${remoteSessionId}.jsonl`;
    const secondRelativePath = `sessions/2026/06/22/rollout-2026-06-22T10-01-00-${remoteSessionId}.jsonl`;
    const firstPath = join(codexHome, firstRelativePath);
    const secondPath = join(codexHome, secondRelativePath);
    const firstContent = nativeRolloutContent({ sessionId: remoteSessionId, body: { event: 'first' } });
    const secondContent = nativeRolloutContent({
      sessionId: 'thread_retired_sidechain',
      rootSessionId: remoteSessionId,
      body: { event: 'second' },
    });
    const retirementReason = new Error('runtime generation retired');
    const signal = {
      get aborted() {
        return existsSync(firstPath);
      },
      reason: retirementReason,
      throwIfAborted() {
        if (this.aborted) throw this.reason;
      },
    } as AbortSignal;

    const handoffSurface: AgentRuntimeHandoffSurface = codexHandoffSurface;
    const result = await handoffSurface.importBundle({
      targetDirectory: '/repo',
      bundle: {
        agentId: 'codex',
        remoteSessionId,
        files: [
          {
            relativePath: firstRelativePath,
            contentBase64: firstContent.toString('base64'),
          },
          {
            relativePath: secondRelativePath,
            contentBase64: secondContent.toString('base64'),
          },
        ],
      },
    }, { signal } as import('@happier-dev/plugin-sdk').PluginInvocationContext);

    expect(signal.aborted).toBe(true);
    expect(result).toMatchObject({
      ok: false,
      code: 'target_import_failed',
      message: 'runtime generation retired',
    });
    await expect(readFile(firstPath)).resolves.toEqual(firstContent);
    await expect(access(secondPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects retired top-level runtime affinity fields before writing bundle files', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-provider-invalid-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    const relativePath = 'sessions/2026/06/22/rollout-invalid.jsonl';
    const content = nativeRolloutContent({ sessionId: 'thread_invalid', body: { event: 'invalid' } });

    const result = await codexHandoffSurface.importBundle({
      targetDirectory: '/repo',
      bundle: {
        agentId: 'codex',
        remoteSessionId: 'thread_invalid',
        codexBackendMode: 'appServer',
        files: [{
          relativePath,
          contentBase64: content.toString('base64'),
        }],
      },
    }, handoffContext());

    expect(result).toMatchObject({
      ok: false,
      code: 'bundle_invalid',
    });
    await expect(readFile(join(codexHome, relativePath), 'utf8')).rejects.toThrow();
  });

  it('returns bundle_invalid for a semantic non-rollout bundle before creating CODEX_HOME', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-provider-semantic-invalid-'));
    const codexHome = join(root, 'missing-codex-home');
    vi.stubEnv('CODEX_HOME', codexHome);

    const result = await codexHandoffSurface.importBundle({
      targetDirectory: '/repo',
      bundle: {
        agentId: 'codex',
        remoteSessionId: 'thread_semantic_invalid',
        files: [{
          relativePath: 'config.toml',
          contentBase64: Buffer.from('notify = []\n', 'utf8').toString('base64'),
        }],
      },
    }, handoffContext());

    expect(result).toMatchObject({ ok: false, code: 'bundle_invalid' });
    await expect(access(codexHome)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('returns the shared target identity conflict code without mutating a mixed destination', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-provider-conflict-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    const rolloutDir = join(codexHome, 'sessions', '2026', '06', '22');
    const missingRelativePath = 'sessions/2026/06/22/rollout-missing.jsonl';
    const divergentRelativePath = 'sessions/2026/06/22/rollout-divergent.jsonl';
    const divergentPath = join(codexHome, divergentRelativePath);
    const existingDivergentContent = nativeRolloutContent({
      sessionId: 'thread_conflict',
      body: { event: 'existing' },
    });
    const missingContent = nativeRolloutContent({ sessionId: 'thread_conflict', body: { event: 'missing' } });
    const incomingDivergentContent = nativeRolloutContent({
      sessionId: 'thread_conflict',
      body: { event: 'incoming' },
    });
    await mkdir(rolloutDir, { recursive: true });
    await writeFile(divergentPath, existingDivergentContent);

    const result = await codexHandoffSurface.importBundle({
      targetDirectory: '/repo',
      bundle: {
        agentId: 'codex',
        remoteSessionId: 'thread_conflict',
        files: [
          {
            relativePath: missingRelativePath,
            contentBase64: missingContent.toString('base64'),
          },
          {
            relativePath: divergentRelativePath,
            contentBase64: incomingDivergentContent.toString('base64'),
          },
        ],
      },
    }, handoffContext());

    expect(result).toMatchObject({
      ok: false,
      code: 'target_identity_conflict',
      retryable: false,
    });
    await expect(access(join(codexHome, missingRelativePath))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(divergentPath)).resolves.toEqual(existingDivergentContent);
  });

  it('serializes divergent multi-file imports for one native session without leaving a hybrid target', async () => {
    const codexHome = await mkdtemp(join(tmpdir(), 'happier-codex-handoff-provider-native-race-'));
    vi.stubEnv('CODEX_HOME', codexHome);
    const remoteSessionId = '019c5b0c-b765-72e0-b799-6eca4714a46b';
    const firstFiles = [
      {
        relativePath: `sessions/2026/06/22/rollout-2026-06-22T10-00-00-${remoteSessionId}.jsonl`,
        content: nativeRolloutContent({ sessionId: remoteSessionId, body: { event: 'first-main' } }),
      },
      {
        relativePath: `sessions/2026/06/22/rollout-2026-06-22T10-01-00-${remoteSessionId}.jsonl`,
        content: nativeRolloutContent({
          sessionId: `${remoteSessionId}-first-sidechain`,
          rootSessionId: remoteSessionId,
          body: { event: 'first-side' },
        }),
      },
    ];
    const secondFiles = [
      {
        relativePath: `sessions/2026/06/22/rollout-2026-06-22T11-01-00-${remoteSessionId}.jsonl`,
        content: nativeRolloutContent({
          sessionId: `${remoteSessionId}-second-sidechain`,
          rootSessionId: remoteSessionId,
          body: { event: 'second-side' },
        }),
      },
      {
        relativePath: `sessions/2026/06/22/rollout-2026-06-22T11-00-00-${remoteSessionId}.jsonl`,
        content: nativeRolloutContent({ sessionId: remoteSessionId, body: { event: 'second-main' } }),
      },
    ];
    const toBundleFiles = (files: typeof firstFiles) => files.map((file) => ({
      relativePath: file.relativePath,
      contentBase64: file.content.toString('base64'),
    }));

    const results = await Promise.all([
      codexHandoffSurface.importBundle({
        targetDirectory: '/repo',
        bundle: {
          agentId: 'codex',
          remoteSessionId,
          files: toBundleFiles(firstFiles),
        },
      }, handoffContext()),
      codexHandoffSurface.importBundle({
        targetDirectory: '/repo',
        bundle: {
          agentId: 'codex',
          remoteSessionId,
          files: toBundleFiles(secondFiles),
        },
      }, handoffContext()),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      expect.objectContaining({
        ok: false,
        code: 'target_identity_conflict',
      }),
    ]);
    const winnerFiles = results[0]?.ok ? firstFiles : secondFiles;
    const loserFiles = results[0]?.ok ? secondFiles : firstFiles;
    for (const file of winnerFiles) {
      await expect(readFile(join(codexHome, file.relativePath))).resolves.toEqual(file.content);
    }
    for (const file of loserFiles) {
      await expect(access(join(codexHome, file.relativePath))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });
});
