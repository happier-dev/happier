import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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

function resolvesToTypeScriptSource(target) {
  const isSource = (path) => /\.(?:[cm]?ts|tsx)$/.test(path) && !/\.d\.[cm]?ts$/.test(path) && existsSync(path);
  return [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts')].some(isSource);
}

test('CLI editor roots keep composed fixtures outside its package compiler', () => {
  const cliRoot = resolve(repoRoot, 'apps/cli');
  const cli = readProject('tsconfig.json', cliRoot);
  assert.deepEqual(cli.fileNames.filter(file => file.includes('.composed.')), [],
    'CLI editor roots must honor the existing composition boundary');
  assert.ok(cli.fileNames.includes(resolve(cliRoot, 'src/index.ts')));
  assert.ok(cli.fileNames.some(file => file.endsWith('.test.ts')), 'Ordinary CLI tests remain checked');
});

test('UI compiler roots keep cross-app composition in its existing Vitest lanes', () => {
  const ui = readProject('tsconfig.json', resolve(repoRoot, 'apps/ui'));
  const crossAppEdges = [];
  for (const file of ui.fileNames) {
    const source = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of source.importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = resolve(dirname(file), fileName);
      for (const app of ['cli', 'server']) {
        const appPath = relative(resolve(repoRoot, `apps/${app}`), target);
        if (appPath && appPath !== '..' && !appPath.startsWith(`..${sep}`) && !isAbsolute(appPath)) {
          crossAppEdges.push(`${relative(repoRoot, file)} -> ${fileName}`);
        }
      }
    }
  }
  assert.deepEqual(crossAppEdges, [], 'Cross-app fixtures must use the excluded .composed. convention');
  assert.ok(ui.fileNames.some(file => file.endsWith('.test.ts') || file.endsWith('.test.tsx')),
    'Ordinary UI tests remain in the developer compiler');
});

test('server compiler roots keep cross-app composition in the test-only project', () => {
  const server = readProject('tsconfig.json');
  const vitest = readProject('tsconfig.vitest.json');
  const crossAppEdges = [];
  const browserRoots = [];
  const serverSources = resolve(serverRoot, 'sources');
  const cliSource = resolve(repoRoot, 'apps/cli/src');
  for (const file of server.fileNames) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    if (source.libReferenceDirectives.some(directive => directive.fileName === 'dom')) {
      browserRoots.push(relative(repoRoot, file));
    }
    function visit(node) {
      if (ts.isStringLiteralLike(node) && (node.text.startsWith('.') || node.text.startsWith('@/'))) {
        const target = node.text.startsWith('@/') ? resolve(serverSources, node.text.slice(2)) : resolve(dirname(file), node.text);
        const isInside = (root) => {
          const path = relative(root, target);
          return Boolean(path) && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
        };
        // Another app, or TypeScript source from any other workspace package,
        // would join the server program outside its rootDir.
        const isCliDeclaration = isInside(cliSource) && target.endsWith('.mjs')
          && existsSync(target.replace(/\.mjs$/, '.d.mts'));
        const crossesWorkspace = isInside(repoRoot) && !isInside(serverRoot)
          && (resolvesToTypeScriptSource(target) || isCliDeclaration);
        const reachesComposedFixture = isInside(serverRoot) && target.includes('.composed.')
          && resolvesToTypeScriptSource(target);
        if (crossesWorkspace || reachesComposedFixture) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          crossAppEdges.push(`${relative(repoRoot, file)}:${line + 1} -> ${node.text}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(crossAppEdges, [], 'Cross-app fixtures must use the excluded .composed. convention');
  assert.deepEqual(browserRoots, [], 'Browser globals must stay out of the Node server compiler');
  const composed = vitest.fileNames.filter(file => file.includes('.composed.'));
  assert.ok(composed.length > 0, 'Vitest must still resolve composed fixtures');
  assert.ok(composed.every(file => !server.fileNames.includes(file)));
  assert.ok(server.fileNames.some(file => file.endsWith('.test.ts') || file.endsWith('.spec.ts')),
    'Ordinary server tests remain in the developer compiler');
  const browser = readProject('tsconfig.publicViewer.json');
  const viewerDir = resolve(serverRoot, 'sources/app/api/routes/share');
  for (const name of ['publicShareViewerBrowser.ts', 'publicShareViewerClient.test.ts']) {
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
