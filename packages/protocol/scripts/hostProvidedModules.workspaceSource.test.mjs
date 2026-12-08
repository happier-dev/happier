import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { deriveHostProvidedProtocolModules, HOST_PROVIDED_SUBPATHS_FILE } from './hostProvidedModules.mjs';

// Metro resolves workspace packages through their `happier-source` export. Protocol
// export generation runs before its workspace dependencies build their dist, so a
// new (still unbuilt) dependency must resolve from source here too.
test('analyzes runtime subpaths from workspace source and keeps the shared demo story out of host catalogs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'protocol-host-provided-'));
  const packageRoot = join(root, 'packages/protocol');
  try {
    const sdkRoot = join(root, 'packages/plugin-sdk');
    await mkdir(join(sdkRoot, 'src'), { recursive: true });
    await writeFile(join(sdkRoot, 'package.json'), JSON.stringify({ exports: { '.': './src/index.ts' } }));
    await writeFile(join(sdkRoot, 'src/index.ts'), "export { contract } from '@happier-dev/protocol/consumer';\n");
    const dependency = join(packageRoot, 'node_modules/@happier-dev/fixture-contracts');
    await mkdir(join(dependency, 'src'), { recursive: true });
    await mkdir(join(packageRoot, 'src'), { recursive: true });
    await mkdir(join(packageRoot, 'src/demo'), { recursive: true });
    await writeFile(join(dependency, 'package.json'), JSON.stringify({ name: '@happier-dev/fixture-contracts', type: 'module',
      exports: { './v1': { 'happier-source': './src/v1.ts', types: './dist/v1.d.ts', default: './dist/v1.js' } } }));
    await writeFile(join(dependency, 'src/v1.ts'), 'export const contract = 1;\n');
    await writeFile(join(packageRoot, 'src/consumer.ts'), "export { contract } from '@happier-dev/fixture-contracts/v1';\n");
    await writeFile(join(packageRoot, 'src/demo/story.ts'), 'export const story = "demo-only content";\n');
    const { files } = await deriveHostProvidedProtocolModules({
      packageRoot, publicSources: new Set(['consumer', 'demo/story']), exports: {},
    });
    const subpaths = files.find(file => file.path === join(packageRoot, HOST_PROVIDED_SUBPATHS_FILE));
    expect(subpaths?.next).toContain('@happier-dev/protocol/consumer');
    for (const file of files) expect(file.next).not.toContain('@happier-dev/protocol/demo/story');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
