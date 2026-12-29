import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('reads and writes YAML when the YAML package is a split chunk, as in the packaged CLI', async () => {
  const outdir = await mkdtemp(join(tmpdir(), 'happier-workflow-yaml-'));
  try {
    await build({ entryPoints: [fileURLToPath(new URL('./workflowDocumentYaml.ts', import.meta.url))], outdir, bundle: true,
      splitting: true, format: 'esm', platform: 'node', conditions: ['happier-source'], outExtension: { '.js': '.mjs' }, logLevel: 'silent',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
    const packaged = await import(pathToFileURL(join(outdir, 'workflowDocumentYaml.mjs')).href) as typeof import('./workflowDocumentYaml.js');

    const blocks = [{ id: 'one' }];
    const yaml = await packaged.serializeWorkflowYaml(blocks);
    expect(yaml).toContain('id: one');
    await expect(packaged.readYamlDocument(yaml)).resolves.toEqual({ ok: true, value: blocks });
  } finally { await rm(outdir, { recursive: true, force: true }); }
}, 30_000);
