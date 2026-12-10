import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE_CONDITION, SOURCE_RUNTIME_OUTPUT_OPTIONS, assertSourceRuntimeCode, readCliPrivateSourceEntries } from './sourceRuntimeEntries.mjs';

const esbuild = createRequire(import.meta.url)('esbuild');

// esbuild's ASCII charset escapes strings and drops comments, but keeps regex
// literals verbatim; one such literal makes V8 hold the whole chunk as UTF-16.
test('refuses emitted code whose regular expression keeps a Unicode character, accepts its escaped form', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'source-runtime-ascii-'));
  try {
    const build = async (name, source) => {
      await writeFile(join(dir, `${name}.ts`), source);
      const result = await esbuild.build({ entryPoints: [join(dir, `${name}.ts`)], outdir: join(dir, 'out'), bundle: true,
        format: 'esm', platform: 'node', metafile: true, logLevel: 'silent', ...SOURCE_RUNTIME_OUTPUT_OPTIONS });
      return Object.keys(result.metafile.outputs).map(file => join(process.cwd(), file));
    };
    const literal = await build('literal', "// comment — dropped\nexport const label = 'Envoyé';\nexport const rule = /^[─━]+$/u;\n");
    await assert.rejects(assertSourceRuntimeCode(literal), error => error.message.includes('literal.js'));
    const escaped = await build('escaped', "// comment — dropped\nexport const label = 'Envoyé';\nexport const rule = /^[\\u2500\\u2501]+$/u;\n");
    await assertSourceRuntimeCode(escaped);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('emits ASCII source-runtime code for the bundled Claude historical fork worker', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'source-runtime-claude-worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectDir = fileURLToPath(new URL('../plugins/claude/', import.meta.url));
  const manifest = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'));
  const entry = manifest.imports['#claude-fork-at-message-worker'];
  const publicPrefix = 'node_modules/@happier-dev/plugins-claude/dist';
  const entryPoints = readCliPrivateSourceEntries({
    projectDir, manifest: { imports: { '#claude-fork-at-message-worker': entry } }, publicPrefix,
  });
  const result = await esbuild.build({
    entryPoints, outdir: dir, bundle: true, splitting: true, format: 'esm', platform: 'node',
    target: 'node20', conditions: [SOURCE_CONDITION], metafile: true, logLevel: 'silent',
    ...SOURCE_RUNTIME_OUTPUT_OPTIONS,
  });
  assert.ok(Object.keys(result.metafile.inputs).some(path => /[/\\]claude-agent-sdk[/\\]sdk\.mjs$/.test(path)));
  const worker = join(dir, publicPrefix, entry.default.slice('./dist/'.length));
  const outputs = Object.keys(result.metafile.outputs).map(file => resolve(file));
  assert.ok(outputs.includes(worker));
  await assertSourceRuntimeCode(outputs);
});
