import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { deriveCliTypecheckProjects } from '../../apps/cli/scripts/deriveTypecheckProjects.mjs';
import { prepareReferencedTypecheckDeclarations } from './prepareTypecheckSourceReferences.mjs';

for (const jsx of [false, true]) {
  test(`reference preparation reads projects per producer, preserving JSX=${jsx}`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'happier-reference-cost-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    // The loaded CLI preparation had 9896 reference edges to 17 producers.
    const edgeCount = jsx ? 18 : 9896;
    const ownerCount = jsx ? 2 : 17;
    const consumer = join(root, 'apps/cli/tsconfig.source.json');
    await mkdir(dirname(consumer), { recursive: true });
    const consumerFile = join(dirname(consumer), 'entry.ts');
    await writeFile(consumerFile, 'export const entry = true;');
    await writeFile(consumer, JSON.stringify({
      compilerOptions: { composite: true, declaration: true, emitDeclarationOnly: true, types: [] },
      files: [consumerFile], include: [],
    }));
    const foreignProjects = [];
    const required = [];
    for (let owner = 0; owner < ownerCount; owner++) {
      const directory = join(root, 'apps', `producer-${owner}`);
      await mkdir(directory, { recursive: true });
      const configPath = join(directory, 'tsconfig.json');
      const files = [];
      for (let edge = owner; edge < edgeCount; edge += ownerCount) {
        const file = join(directory, `entry-${edge}.${jsx && owner === ownerCount - 1 ? 'tsx' : 'ts'}`);
        await writeFile(file, 'export const value = true;');
        files.push(file);
        required.push({ configPath, file });
      }
      await writeFile(configPath, JSON.stringify({ compilerOptions: { types: [] }, files, include: [] }));
      foreignProjects.push({ configPath, files, references: [], ambientInputs: [], workspaceImports: new Set() });
    }
    const consumers = [consumer];
    if (jsx) {
      // Several independent partitions import the same producers.
      for (let index = 1; index < 5; index++) {
        const path = join(dirname(consumer), `tsconfig.partition-${index}.json`);
        await writeFile(path, await readFile(consumer));
        consumers.push(path);
      }
    }
    const inventory = {
      baseline: { configPath: consumer }, foreignProjects,
      sourceReferences: new Map(consumers.map(path => [path, required])),
    };
    let projectReads = 0;
    const read = ts.sys.readFile;
    // Observe the real filesystem boundary; retain real parsing and preparation.
    t.mock.method(ts.sys, 'readFile', (path, ...args) => {
      if (path.endsWith('tsconfig.consumer-declarations.json')) projectReads++;
      return read(path, ...args);
    });
    await prepareReferencedTypecheckDeclarations(consumers.map(project => ({ project })), dirname(consumer), inventory);
    t.diagnostic(`${edgeCount} edges / ${ownerCount} producers / ${projectReads} project reads`);
    // Reference writing, dependency order, implementation membership, and JSX.
    assert.ok(projectReads <= ownerCount * 4,
      `project reads must follow producer projects, not ${edgeCount} edges; observed ${projectReads}`);
    for (const path of consumers) {
      const prepared = JSON.parse(await readFile(path, 'utf8'));
      assert.equal(prepared.references.length, ownerCount);
      assert.equal(new Set(prepared.references.map(reference => reference.path)).size, ownerCount);
      assert.equal(prepared.compilerOptions.jsx, jsx ? 'preserve' : undefined);
    }
  });
}

test('planning reads a file once however many projects reach it, and still finds globals and namespace exports', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-plan-cost-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path, value) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), typeof value === 'string' ? value : JSON.stringify(value));
  };
  const compilerOptions = { strict: true, module: 'esnext', moduleResolution: 'bundler', target: 'es2022', types: [], noEmit: true, paths: { '@/*': ['./src/*'] } };
  const producers = ['server', 'docs', 'website'];
  for (const app of ['cli', ...producers]) await put(`apps/${app}/tsconfig.json`, { compilerOptions, include: ['src/**/*'] });
  for (const name of ['foundation', 'services', 'core', 'source', 'test', 'test-ui']) await put(`apps/cli/tsconfig.${name}.json`, { extends: './tsconfig.json', files: ['src/entry.ts'], include: [] });
  await put('apps/cli/src/entry.ts', 'export const entry = 1;');
  await put('apps/cli/src/composed.test.ts', producers.map(app => `import { ${app} } from '../../${app}/src/${app}';`).join('\n'));
  for (const app of producers) await put(`apps/${app}/src/${app}.ts`, `import { shared } from '../../../packages/shared/value';\nexport const ${app} = shared;`);
  await put('packages/shared/value.ts', "export * as shared from './inner';\nimport './ambient';");
  await put('packages/shared/inner.ts', 'export const inner = 1;');
  await put('packages/shared/ambient.ts', 'export {};\ndeclare\nglobal { interface SharedGlobal { value: 1 } }');
  const reads = new Map();
  const real = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...rest) => { reads.set(path, (reads.get(path) ?? 0) + 1); return real(path, ...rest); });
  syncBuiltinESMExports();
  const inventory = await deriveCliTypecheckProjects(join(root, 'apps/cli')).finally(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.deepEqual(['value', 'inner', 'ambient'].map(name => reads.get(join(root, `packages/shared/${name}.ts`))), [1, 1, 1]);
  const server = inventory.foreignProjects.find(({ configPath }) => configPath.startsWith(join(root, 'apps/server')));
  assert.ok(server.files.includes(join(root, 'packages/shared/inner.ts')), 'a namespace export is followed');
  assert.ok(server.ambientInputs.includes(join(root, 'packages/shared/ambient.ts')), 'a global declaration is an input');
});
