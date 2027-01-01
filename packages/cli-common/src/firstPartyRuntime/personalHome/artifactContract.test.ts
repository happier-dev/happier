import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMinisignTestSigner } from '../../../../../scripts/testing/releaseArtifactFixtures.mjs';
import { prepareFirstPartyComponentPayloadFromGitHubRelease } from '../prepareFirstPartyComponentPayloadFromGitHubRelease';
import {
  PERSONAL_HOME_SERVER_ARTIFACT_CAPABILITY_FILE,
  assertPersonalHomeServerArtifactCapability,
  writePersonalHomeServerArtifactCapability,
} from './artifactContract';

const { fetchRelease } = vi.hoisted(() => ({ fetchRelease: vi.fn() }));

vi.mock('@happier-dev/release-runtime/github', () => ({ fetchGitHubReleaseByTag: fetchRelease }));

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'happier-home-artifact-'));
  roots.push(root);
  return root;
}

describe('Personal Home server artifact capability contract', () => {
  it.each([
    { label: 'admits a signed server with the capability manifest', hasCapabilityManifest: true },
    { label: 'refuses a signed server without the capability manifest', hasCapabilityManifest: false },
  ])('$label', async ({ hasCapabilityManifest }) => {
    const root = await createRoot();
    const payload = join(root, 'payload');
    await mkdir(payload);
    await writeFile(join(payload, 'happier-server'), 'server fixture');
    if (hasCapabilityManifest) await writePersonalHomeServerArtifactCapability(payload);

    const versionId = '0.3.0-preview.1';
    const archiveName = `happier-server-v${versionId}-linux-x64.tar.gz`;
    const checksumsName = `checksums-happier-server-v${versionId}.txt`;
    await tar.c({ cwd: root, file: join(root, archiveName), gzip: true, portable: true }, ['payload']);
    const archive = await readFile(join(root, archiveName));
    const checksums = `${createHash('sha256').update(archive).digest('hex')}  ${archiveName}\n`;
    const signer = createMinisignTestSigner();
    fetchRelease.mockResolvedValueOnce({ assets: [
      { name: archiveName, browser_download_url: `data:application/octet-stream;base64,${archive.toString('base64')}` },
      { name: checksumsName, browser_download_url: `data:text/plain,${encodeURIComponent(checksums)}` },
      { name: `${checksumsName}.minisig2`, browser_download_url: `data:text/plain,${encodeURIComponent(signer.sign(checksums))}` },
    ] });
    const prepared = await prepareFirstPartyComponentPayloadFromGitHubRelease({
      componentId: 'happier-server', channel: 'preview', os: 'linux', arch: 'x64',
      minisignPubkeyFile: signer.publicKeyFile,
    });
    try {
      const provenance = { channel: prepared.channel, versionId: prepared.versionId, source: prepared.source };
      const admission = assertPersonalHomeServerArtifactCapability({ payloadRoot: prepared.payloadRoot, provenance });
      if (hasCapabilityManifest) {
        await expect(admission).resolves.toMatchObject({ channel: 'preview', versionId });
      } else {
        await expect(admission).rejects.toMatchObject({ code: 'personal_home_artifact_update_required' });
      }
    } finally {
      await prepared.cleanup();
    }
  });

  it.each([
    ['malformed', '{'],
    ['nearby version without the exact Iroh contract', JSON.stringify({
      v: 1,
      component: 'happier-server',
      capabilities: { personalHomeBootstrap: 1, homeConnectionDescriptor: 1 },
    })],
  ])('rejects %s evidence before any installer receives the payload', async (_label, contents) => {
    const root = await createRoot();
    await writeFile(join(root, PERSONAL_HOME_SERVER_ARTIFACT_CAPABILITY_FILE), contents, 'utf8');

    await expect(assertPersonalHomeServerArtifactCapability({
      payloadRoot: root,
      provenance: { channel: 'stable', versionId: '0.2.11', source: 'https://example.test/old.tar.gz' },
    })).rejects.toMatchObject({ code: 'personal_home_artifact_update_required' });
  });
});
