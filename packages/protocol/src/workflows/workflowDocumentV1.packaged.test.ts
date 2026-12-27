import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('reads and writes YAML when the YAML package is a split chunk, as in the packaged CLI', async () => {
  const outdir = await mkdtemp(join(tmpdir(), 'happier-workflow-yaml-'));
  try {
    await build({ entryPoints: [fileURLToPath(new URL('./workflowDocumentV1.ts', import.meta.url))], outdir, bundle: true,
      splitting: true, format: 'esm', platform: 'node', conditions: ['happier-source'], outExtension: { '.js': '.mjs' }, logLevel: 'silent',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
    const packaged = await import(pathToFileURL(join(outdir, 'workflowDocumentV1.mjs')).href) as typeof import('./workflowDocumentV1.js');

    const block = { id: 'one' };
    expect(await packaged.serializeWorkflowBlockYamlV1(block as never)).toContain('id: one');
    // Valid YAML that isn't a Workflow: refused for what it says, not as unreadable YAML.
    expect(await packaged.parseWorkflowDocumentYamlIngressV1('a: 1')).not.toMatchObject({ code: 'workflow_document_invalid_yaml' });
  } finally { await rm(outdir, { recursive: true, force: true }); }
});
