import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  readSessionHandoffAgentBundleFile,
  writeSessionHandoffAgentBundleArtifact,
  writeSessionHandoffAgentBundleArtifactContents,
} from './file';
import type { SessionHandoffAgentBundle } from '../types';

const handoffTypesSource = readFileSync(new URL('../types.ts', import.meta.url), 'utf8');

async function writeTestBundle(root: string, agentBundle: SessionHandoffAgentBundle) {
  const filePath = join(root, 'provider-bundle.bin');
  return { filePath, ...await writeSessionHandoffAgentBundleArtifact({ agentBundle, filePath }) };
}

describe('session handoff provider bundle file ABI', () => {
  it('round-trips a valid manifest beyond the former 64 MiB policy limit', async () => {
    const bundle = {
      agentId: 'acme.large-manifest',
      remoteSessionId: 'large-manifest',
      context: 'x'.repeat(65 * 1024 * 1024),
    } satisfies SessionHandoffAgentBundle;
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-large-manifest-'));
    try {
      const source = await writeTestBundle(root, bundle);
      const imported = await readSessionHandoffAgentBundleFile(source.filePath);
      expect(imported.context).toBe(bundle.context);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects a declared manifest beyond the actual file extent before allocating it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-truncated-manifest-'));
    const filePath = join(root, 'truncated.bin');
    const magic = Buffer.from('HAPPIER_SESSION_HANDOFF_BUNDLE_V2\n');
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(1024n * 1024n);
    await writeFile(filePath, Buffer.concat([magic, length]));
    const allocate = vi.spyOn(Buffer, 'allocUnsafe');
    try {
      await expect(readSessionHandoffAgentBundleFile(filePath)).rejects.toThrow('Invalid session handoff transfer payload');
      expect(allocate.mock.calls.some(([size]) => size === 1024 * 1024)).toBe(false);
    } finally {
      allocate.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('round-trips provider-owned bundles without a closed first-party provider union', async () => {
    expect(handoffTypesSource).not.toMatch(/\bSESSION_HANDOFF_PROVIDER_BUNDLE_IDS_V1\b/u);
    expect(handoffTypesSource).not.toMatch(/\bSessionHandoffAgentBundleId\b/u);
    expect(handoffTypesSource).not.toMatch(/\b(Claude|Codex|OpenCode)SessionBundle\b/u);

    const bundle = {
      agentId: 'acme.sample.backend',
      remoteSessionId: 'remote-session-1',
      providerPayloadV1: {
        nested: true,
        records: [
          { id: 'record-1' },
        ],
      },
    } as unknown as SessionHandoffAgentBundle;

    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-provider-bundle-'));
    try {
      const source = await writeTestBundle(root, bundle);
      await expect(readFile(source.filePath, 'utf8')).resolves.toMatch(/^HAPPIER_SESSION_HANDOFF_BUNDLE_V2/u);
      await expect(readSessionHandoffAgentBundleFile(source.filePath)).resolves.toEqual(bundle);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects conflicting canonical and deployed-compat bundle identities', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-conflict-'));
    try {
      await expect(writeTestBundle(root, {
        agentId: 'codex',
        providerId: 'claude',
        remoteSessionId: 'remote-session-conflict',
      })).rejects.toThrow('Invalid session handoff transfer payload');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads the predecessor providerId identity from the shared binary artifact contract', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-predecessor-'));
    try {
      const source = await writeTestBundle(root, {
      providerId: 'codex',
      remoteSessionId: 'predecessor-session-1',
      files: [],
      } as never);
      await expect(readSessionHandoffAgentBundleFile(source.filePath)).resolves.toMatchObject({
        agentId: 'codex',
        remoteSessionId: 'predecessor-session-1',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['binary artifact', 'plain JSON'] as const)('rejects a nested local reference tag in a received %s', async (format) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-bundle-received-'));
    const filePath = join(root, 'bundle');
    // A reference tag without a usable path is enough to test the decoder boundary.
    const bundle = {
      providerId: 'codex',
      remoteSessionId: 'received-session',
      metadata: [{ nested: { t: 'happier.handoff.file.v1' } }],
    };
    try {
      if (format === 'binary artifact') {
        const entry = Buffer.from('bundle-owned text');
        const manifest = Buffer.from(JSON.stringify({
          t: 'session_handoff_bundle_artifact_v1',
          bundle: { ...bundle, attachment: { t: 'happier.handoff.entry.v1', entry: 0, sizeBytes: entry.length } },
          entries: [{ sizeBytes: entry.length }],
        }));
        const length = Buffer.alloc(8);
        length.writeBigUInt64BE(BigInt(manifest.length));
        await writeFile(filePath, Buffer.concat([
          Buffer.from('HAPPIER_SESSION_HANDOFF_BUNDLE_V2\n'),
          length,
          manifest,
          entry,
        ]));
      } else {
        await writeFile(filePath, JSON.stringify(bundle));
      }
      await expect(readSessionHandoffAgentBundleFile(filePath)).rejects.toThrow('Invalid session handoff transfer payload');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads legacy JSON source artifacts written before binary persistence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-agent-bundle-legacy-'));
    const filePath = join(root, 'provider-bundle.json');
    try {
      await writeFile(filePath, JSON.stringify({
        providerId: 'codex',
        remoteSessionId: 'legacy-session-1',
        files: [{ relativePath: 'sessions/rollout.jsonl', contentBase64: 'aW5saW5l' }],
      }), 'utf8');

      await expect(readSessionHandoffAgentBundleFile(filePath)).resolves.toMatchObject({
        agentId: 'codex',
        remoteSessionId: 'legacy-session-1',
        files: [{ relativePath: 'sessions/rollout.jsonl', contentBase64: 'aW5saW5l' }],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'linux')('keeps required files and stable optional files when member files disappear, grow or escape their home', async ({ onTestFinished }) => {
    const scratch = await realpath(await mkdtemp(join(tmpdir(), 'happier-handoff-optional-')));
    onTestFinished(() => rm(scratch, { recursive: true, force: true }));
    const root = join(scratch, 'member');
    await mkdir(root);
    await writeFile(join(root, 'main'), 'main');
    await writeFile(join(root, 'stable'), 'good');
    await writeFile(join(root, 'changed'), 'changed');
    await writeFile(join(scratch, 'foreign'), 'leak');
    await symlink(join(scratch, 'foreign'), join(root, 'link'));
    const sourceFile = (name: string) => ({
      t: 'happier.handoff.file.v1',
      filePath: join(root, name),
      offsetBytes: 0,
      sizeBytes: 4,
    });
    const chunks: Buffer[] = [];
    await writeSessionHandoffAgentBundleArtifactContents({
      agentBundle: {
        agentId: 'claude',
        transcriptFile: sourceFile('main'),
        subagentFiles: ['stable', 'missing', 'changed', 'link'].map(name => ({
          name,
          contentFile: { ...sourceFile(name), optionalSnapshot: true },
        })),
      },
      sourceRoot: root,
      write: async bytes => { chunks.push(Buffer.from(bytes)); },
    });
    const artifactPath = join(scratch, 'artifact');
    const artifact = Buffer.concat(chunks);
    await writeFile(artifactPath, artifact);
    const received = await readSessionHandoffAgentBundleFile(artifactPath);
    expect(received.subagentFiles).toEqual([
      { name: 'stable', contentFile: { t: 'happier.handoff.file.v1', filePath: artifactPath,
        offsetBytes: artifact.length - 4, sizeBytes: 4 } },
      { name: 'missing', contentFile: null },
      { name: 'changed', contentFile: null },
      { name: 'link', contentFile: null },
    ]);
    expect(artifact.subarray(-8).toString()).toBe('maingood');
    expect(artifact.includes(Buffer.from('leak'))).toBe(false);
  });

  it('packs large handoff files as raw artifact entries without serializing source paths or base64', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-handoff-agent-bundle-'));
    const sourcePath = join(root, 'rollout.jsonl');
    const contents = Buffer.alloc(5 * 1024 * 1024, 0x61);
    await writeFile(sourcePath, contents);
    const bundle = {
      agentId: 'codex',
      remoteSessionId: 'large-session',
      files: [{
        relativePath: 'sessions/rollout.jsonl',
        contentFile: {
          t: 'happier.handoff.file.v1',
          filePath: sourcePath,
          offsetBytes: 0,
          sizeBytes: contents.length,
        },
      }],
    } satisfies SessionHandoffAgentBundle;

    const source = await writeTestBundle(root, bundle);
    try {
      expect(source.sizeBytes).toBeLessThan(contents.length + 64 * 1024);
      const artifact = await readFile(source.filePath);
      expect(artifact.includes(Buffer.from(sourcePath, 'utf8'))).toBe(false);

      const imported = await readSessionHandoffAgentBundleFile(source.filePath);
      const file = (imported.files as Array<{ contentFile: {
        t: string;
        filePath: string;
        offsetBytes: number;
        sizeBytes: number;
      } }>)[0]?.contentFile;
      expect(file?.t).toBe('happier.handoff.file.v1');
      expect(file?.filePath).toBe(source.filePath);
      expect(file?.sizeBytes).toBe(contents.length);
      if (!file) throw new Error('Expected materialized handoff file entry');
      const artifactFile = await open(file.filePath, 'r');
      try {
        const copied = Buffer.alloc(file.sizeBytes);
        const { bytesRead } = await artifactFile.read(copied, 0, copied.length, file.offsetBytes);
        expect(bytesRead).toBe(contents.length);
        expect(copied.equals(contents)).toBe(true);
      } finally {
        await artifactFile.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
