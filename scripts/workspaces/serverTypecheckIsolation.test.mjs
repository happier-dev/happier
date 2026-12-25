import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const serverRoot = resolve(repoRoot, 'apps/server');

function readProject(name, packageRoot = serverRoot) {
  const project = ts.getParsedCommandLineOfConfigFile(resolve(packageRoot, name), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  });
  assert.ok(project);
  assert.deepEqual(project.errors, []);
  return project;
}

test('CLI editor roots keep composed fixtures outside its package compiler', () => {
  const cliRoot = resolve(repoRoot, 'apps/cli');
  const cli = readProject('tsconfig.json', cliRoot);
  assert.deepEqual(cli.fileNames.filter(file => file.includes('.composed.')), [],
    'CLI editor roots must honor the existing composition boundary');
  assert.ok(cli.fileNames.includes(resolve(cliRoot, 'src/index.ts')));
  assert.ok(cli.fileNames.some(file => file.endsWith('.test.ts')), 'Ordinary CLI tests remain checked');
});

test('browser globals stay out of the Node server compiler and in the public viewer', () => {
  const server = readProject('tsconfig.json');
  const browserRoots = server.fileNames.filter(file => ts.preProcessFile(readFileSync(file, 'utf8'), true, true)
    .libReferenceDirectives.some(({ fileName }) => fileName === 'dom')).map(file => relative(repoRoot, file));
  assert.deepEqual(browserRoots, [], 'one file with the dom library gives browser globals to the whole Server program');
  assert.ok(server.fileNames.some(file => file.endsWith('.test.ts') || file.endsWith('.spec.ts')),
    'Ordinary server tests remain in the developer compiler');
  const browser = readProject('tsconfig.publicViewer.json');
  const viewerDir = resolve(serverRoot, 'sources/app/api/routes/share');
  for (const name of ['publicShareViewerBrowser.ts', 'publicShareViewerClient.test.ts', 'markdownReviewAnchors.test.ts', 'publicShareReviewClient.test.ts', 'publicShareReviewPanel.lifecycle.spec.ts']) {
    assert.ok(browser.fileNames.includes(resolve(viewerDir, name)), `${name} must remain typechecked`);
    assert.ok(!server.fileNames.includes(resolve(viewerDir, name)));
  }
  assert.ok(browser.options.lib.includes('lib.dom.d.ts'));
});

test('the public-viewer compiler has the Server storage ambient types', () => {
  const viewer = readProject('tsconfig.publicViewer.json');
  const ambient = resolve(serverRoot, 'sources/storage/types.ts');
  assert.ok(viewer.fileNames.includes(ambient),
    'Server source reached by the viewer must resolve PrismaJson session and usage types');
});

test('Server compiler projects resolve the Prisma declarations generated for their checkout', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'server-prisma-declarations-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const write = (root, path, text) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const installPrismaPackage = (nodeModules) => {
    write(nodeModules, '@prisma/client/package.json', '{"name":"@prisma/client","types":"default.d.ts"}');
    write(nodeModules, '@prisma/client/default.d.ts', "export * from '.prisma/client/default';\n");
  };
  const borrowed = join(fixture, 'borrowed');
  const owned = join(fixture, 'owned');
  const lenderModules = join(fixture, 'lender/node_modules');
  const declarations = 'export namespace Prisma { export type ReplicaModel = { id: string }; }\n'
    + 'export class PrismaClient { replica: { findFirst(): Prisma.ReplicaModel }; }\n';
  installPrismaPackage(lenderModules);
  installPrismaPackage(join(owned, 'node_modules'));
  write(owned, 'node_modules/.prisma/client/default.d.ts', declarations);
  write(borrowed, 'generated/default-client/index.js', 'module.exports = {};\n');
  write(borrowed, 'generated/default-client/index.d.ts', declarations);
  symlinkSync(lenderModules, join(borrowed, 'node_modules'), 'junction');

  for (const checkout of [owned, borrowed]) {
    for (const name of ['tsconfig.json', 'tsconfig.publicViewer.json']) {
      copyFileSync(join(serverRoot, name), join(checkout, name));
    }
    const probe = 'sources/storage/types.ts';
    write(checkout, probe, `
      import type { Prisma, PrismaClient } from '@prisma/client';
      export const readReplica = (client: PrismaClient): Prisma.ReplicaModel => client.replica.findFirst();
    `);
    for (const name of ['tsconfig.json', 'tsconfig.publicViewer.json']) {
      const { options } = readProject(name, checkout);
      const file = join(checkout, probe);
      const program = ts.createProgram([file], { ...options, noEmit: true, types: [] });
      const diagnostics = program.getSemanticDiagnostics(program.getSourceFile(file));
      assert.deepEqual(diagnostics.map(({ code, messageText }) => [code, ts.flattenDiagnosticMessageText(messageText, '\n')]),
        [], `${relative(fixture, checkout)} ${name} must read this checkout's Prisma declarations`);
    }
  }
});
