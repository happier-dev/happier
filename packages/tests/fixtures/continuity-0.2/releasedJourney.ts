import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';

import { extractReleasePayloadRootFromArchive } from '@happier-dev/cli-common/firstPartyRuntime';

export const continuityReleases = ['0.2.28', '0.2.29'] as const;
export type ContinuityRelease = typeof continuityReleases[number];

const linuxX64Releases = {
  '0.2.28': {
    home: {
      tag: 'server-v0.2.28',
      name: 'happier-server-v0.2.28-linux-x64.tar.gz',
      sha256: '395973e0faad4006e36a8a710d3da08efb5f70d19d8c05471bbab2ddd70e4b28',
    },
    app: {
      tag: 'ui-web-v0.2.28',
      name: 'happier-ui-web-v0.2.28-web-any.tar.gz',
      sha256: 'd9897c6462e4a32a7e5536c3b5869402fb0cdc14c08e521d386c8223188991a8',
    },
    cli: {
      tag: 'cli-v0.2.28',
      name: 'happier-v0.2.28-linux-x64.tar.gz',
      sha256: '28460d040bcd778188701dc89c20bd687699eb1363741f3bec15a3a0db8d5c52',
    },
  },
  '0.2.29': {
    home: {
      tag: 'server-v0.2.29',
      name: 'happier-server-v0.2.29-linux-x64.tar.gz',
      sha256: '80c5f32b0ec8a80a6662d845e9fe6ae0055f8725faae5fe0853e84d57b09d347',
    },
    app: {
      tag: 'ui-web-v0.2.29',
      name: 'happier-ui-web-v0.2.29-web-any.tar.gz',
      sha256: 'd5a0f0860b7305a00d3342d21e638f9c2f47e0fdf51bbac7388f999da98afa8d',
    },
  },
} as const;

export async function prepareReleasedContinuityJourney(version: ContinuityRelease, archiveDir: string, fixtureDir: string) {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('The released continuity journey pins Linux x64 Home and CLI artifacts');
  }

  async function unpack(component: 'home' | 'app' | 'cli') {
    // The 0.2.29 release also ships CLI 0.2.28.
    const { tag, name, sha256 } = component === 'cli' ? linuxX64Releases['0.2.28'].cli : linuxX64Releases[version][component];
    const cachedPath = join(archiveDir, name);
    let archivePath = cachedPath;
    if (!existsSync(cachedPath)) {
      archivePath = join(fixtureDir, name);
      const response = await fetch(`https://github.com/happier-dev/happier/releases/download/${tag}/${name}`);
      if (!response.ok || !response.body) throw new Error(`Could not download ${name} (HTTP ${response.status})`);
      const file = await open(archivePath, 'wx');
      try {
        for await (const chunk of response.body) await file.writeFile(chunk);
      } finally {
        await file.close();
      }
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
    if (hash.digest('hex') !== sha256) throw new Error(`Unexpected release archive checksum for ${name}`);
    const extractDir = join(fixtureDir, component);
    await mkdir(extractDir, { recursive: true });
    return await extractReleasePayloadRootFromArchive({ archivePath, archiveName: name, extractDir });
  }

  return { home: await unpack('home'), app: await unpack('app'), cli: await unpack('cli') };
}
