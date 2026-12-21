import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { deriveHostProvidedProtocolModules, HOST_PROVIDED_SUBPATHS_FILE } from './hostProvidedModules.mjs';
import { generateProtocolExports } from './generate-exports.mjs';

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

test('publishes the schema validator without exposing its implementation through package exports or plugin hosts', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'protocol-host-provided-schema-')));
  const packageRoot = join(root, 'packages/protocol');
  try {
    const source = 'plugins/actions';
    const compiler = `${source}/jsonSchemaValidation`;
    const defaultEngine = `${source}/jsonSchemaEngine`;
    const browserEngine = `${source}/jsonSchemaEngine.browser`;
    const keywords = `${source}/jsonSchemaKeywords`;
    const publicAlias = './plugins/actions/json-schema-validation';
    await mkdir(join(packageRoot, 'src', source), { recursive: true });
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/protocol', type: 'module' }));
    await writeFile(join(packageRoot, 'tsconfig.json'), JSON.stringify({ include: ['src/**/*.ts'] }));
    await writeFile(join(packageRoot, 'export-aliases.json'), JSON.stringify({ [publicAlias]: `./src/${compiler}.ts` }));
    await writeFile(join(packageRoot, 'src/package.json'), JSON.stringify({
      imports: { '#protocol-json-schema-engine': {
        browser: `./${browserEngine}.ts`, default: `./${defaultEngine}.ts`,
      } },
    }));
    await writeFile(join(packageRoot, `src/${compiler}.ts`), "export { validate } from '#protocol-json-schema-engine';\n");
    for (const engine of [defaultEngine, browserEngine]) {
      await writeFile(join(packageRoot, `src/${engine}.ts`), "export { validate } from './jsonSchemaKeywords.js';\n");
    }
    await writeFile(join(packageRoot, `src/${keywords}.ts`), 'export const validate = () => true;\n');

    const manifest = await generateProtocolExports({ packageRoot });
    expect(manifest.exports[publicAlias]['happier-source']).toBe(`./src/${compiler}.ts`);
    for (const implementation of [defaultEngine, browserEngine, keywords]) {
      expect(manifest.exports[`./${implementation}`]).toBeNull();
    }
    for (const table of ['Subpaths', 'Modules', 'ModuleLoaders']) {
      const file = join(packageRoot, 'src/plugins/ui', `hostProvidedProtocol${table}.generated.ts`);
      const contents = await readFile(file, 'utf8');
      expect(contents).toContain("'@happier-dev/protocol/plugins/actions/json-schema-validation'");
      for (const implementation of [defaultEngine, browserEngine, keywords]) {
        expect(contents).not.toContain(`'@happier-dev/protocol/${implementation}'`);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('keeps the ZIP native entry host-loadable while refusing ordinary Node URL imports', async () => {
  const packageRoot = await realpath(await mkdtemp(join(tmpdir(), 'protocol-host-provided-zip-')));
  try {
    const zipScope = join(packageRoot, 'node_modules/@zip.js');
    const zipRoot = dirname(createRequire(import.meta.url).resolve('@zip.js/zip.js/package.json'));
    await mkdir(zipScope, { recursive: true });
    await symlink(zipRoot, join(zipScope, 'zip.js'), 'junction');
    await mkdir(join(packageRoot, 'src/plugins/ui'), { recursive: true });
    await writeFile(join(packageRoot, HOST_PROVIDED_SUBPATHS_FILE), "'@happier-dev/protocol/archive'\n");
    await writeFile(join(packageRoot, 'src/archive.ts'), "export const loadZip = () => import('@zip.js/zip.js');\n");
    await writeFile(join(packageRoot, 'src/nodeUrl.ts'), "export const loadUrl = () => require('node:url');\n");

    const { files } = await deriveHostProvidedProtocolModules({
      packageRoot, publicSources: new Set(['archive', 'nodeUrl']), exports: {},
    });
    const subpaths = files.find(file => file.path === join(packageRoot, HOST_PROVIDED_SUBPATHS_FILE));
    expect(subpaths?.next).toContain('@happier-dev/protocol/archive');
    expect(subpaths?.next).not.toContain('@happier-dev/protocol/nodeUrl');
  } finally {
    await rm(packageRoot, { recursive: true, force: true });
  }
});
