import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { commitLocalImportClosure, commitProducerClosure, createRevisionViewReader } from './commitProducerClosure.mjs';

// IMPL-MODEL 2026-11-16 20:22Z: require('@/assets/fonts/*.ttf') of tracked HEAD fonts was
// refused as "missing module": TypeScript resolution knows only modules, while the bundler
// loads tracked assets by path.
test('a tracked asset imported by path or path alias is present, an untracked one is missing', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-closure-assets-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const write = async (path, content) => { await mkdir(dirname(join(repo, path)), { recursive: true }); await writeFile(join(repo, path), content); };
  git('init', '--quiet');
  git('config', 'user.name', 'Closure Test');
  git('config', 'user.email', 'closure@example.invalid');
  await write('tsconfig.json', JSON.stringify({ compilerOptions: { module: 'esnext', moduleResolution: 'bundler',
    baseUrl: '.', paths: { '@/*': ['./src/*'] } }, include: ['src/**/*.ts'] }));
  await write('src/assets/fonts/Inter.ttf', 'font-bytes');
  await write('src/assets/logo.png', 'png-bytes');
  await write('src/index.ts', 'export const zero = 0;\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  await write('src/fonts.ts', [
    "export const inter = require('@/assets/fonts/Inter.ttf');",
    "import logo from './assets/logo.png';",
    "export const missing = require('@/assets/fonts/Absent.ttf');",
    'export { logo };', '',
  ].join('\n'));
  git('add', '-A');
  git('commit', '--quiet', '-m', 'consumer');
  const tree = git('rev-parse', 'HEAD').trim();
  const { findings } = commitProducerClosure({ repo, base, tree });
  assert.deepEqual(findings, ['missing module: src/fonts.ts -> @/assets/fonts/Absent.ttf']);
});

test('publication accepts package aliases into node_modules and still refuses missing local producers', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-closure-package-alias-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = async (path, content) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  };
  git('init', '--quiet');
  git('config', 'user.name', 'Closure Test');
  git('config', 'user.email', 'closure@example.invalid');
  await write('apps/ui/tsconfig.json', JSON.stringify({ compilerOptions: { jsx: 'react-jsx', paths: {
    react: ['./node_modules/@types/react'],
    'react/jsx-runtime': ['./node_modules/@types/react/jsx-runtime'],
    'zod/*': ['../../node_modules/zod/*'],
    '@/*': ['./src/*'],
    'workspace-alias': ['../../node_modules/@fixture/widget/missing'],
  } } }));
  await write('packages/widget/package.json', JSON.stringify({ name: '@fixture/widget', exports: { '.': './index.ts' } }));
  await write('packages/widget/index.ts', 'export const present = true;\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const consumer = 'apps/ui/src/panel.tsx';
  await write(consumer, [
    'import * as React from "react";',
    'import { jsx } from "react/jsx-runtime";',
    'import { z } from "zod/v4";',
    'import "./missing";',
    'import "@/missing";',
    'import "@fixture/widget/missing";',
    'import "workspace-alias";',
    'export const Panel = () => <div>{String(React && jsx && z)}</div>;',
    '',
  ].join('\n'));
  git('add', '--', consumer);
  const tree = git('write-tree');
  const expected = ['./missing', '@/missing', '@fixture/widget/missing', 'workspace-alias']
    .map(specifier => `missing module: ${consumer} -> ${specifier}`).sort();
  for (const trackedOnly of [true, false]) {
    const readView = createRevisionViewReader(repo, { trackedOnly });
    assert.deepEqual(commitProducerClosure({ repo, base, tree, readView }).findings, expected);
  }
});

test('the commit fast path names a dirty producer when the packet uses its new field or bare export', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-closure-stranded-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = (file, content) => writeFile(join(repo, file), content);
  git('init', '--quiet');
  git('config', 'user.name', 'Closure Test');
  git('config', 'user.email', 'closure@example.invalid');
  await write('producer.ts', 'export interface Environment { name: string; entries: string[]; transport: object }\nexport const existing = 1;\n');
  await write('barrel.ts', 'export type { Environment } from "./producer";\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  await write('producer.ts', 'export interface Environment { name: string; entries: string[]; transport: { privateKey?: string }; eventsPublicKey?: string }\nexport const existing = 1;\nexport function registerManagedRelay() {}\n');
  await write('consumer.ts', [
    'import { existing } from "./producer";',
    'import type { Environment as Config } from "./barrel";',
    "export type Entry = Config['entries'][number];",
    "export type SigningKey = Config['transport']['privateKey'];",
    'export function relay(next: Config, unrelated: { eventsPublicKey: string }) {',
    '  registerManagedRelay();',
    '  return [existing, next.eventsPublicKey, unrelated.eventsPublicKey];',
    '}',
  ].join('\n'));
  git('add', 'consumer.ts');
  git('commit', '-qm', 'consumer only');
  const tree = git('rev-parse', 'HEAD');
  const { findings } = commitLocalImportClosure({ repo, base, tree, readView: createRevisionViewReader(repo, { trackedOnly: true }) });
  assert.equal(findings.length, 3, JSON.stringify(findings));
  for (const name of ['registerManagedRelay', 'eventsPublicKey', 'privateKey']) {
    assert.ok(findings.some(finding => finding.includes('consumer.ts') && finding.includes(name) && finding.includes('producer.ts')), JSON.stringify(findings));
  }
  await write('producer.ts', 'export interface Environment { entries:');
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(commitLocalImportClosure({ repo, base, tree, readView: createRevisionViewReader(repo, { trackedOnly: true }) }).findings, []);
  assert.match(warn.mock.calls[0]?.arguments[0], /skipped uncommitted producer checks for consumer\.ts: producer\.ts/u);
  warn.mock.restore();
  await write('producer.ts', 'export interface Environment { name: string }\nexport function registerManagedRelay() {}\n');
  await write('consumer.ts', 'import { registerManagedRelay } from "./producer";\nexport const relay = registerManagedRelay;');
  git('add', 'producer.ts', 'consumer.ts');
  assert.deepEqual(commitLocalImportClosure({ repo, base, tree: git('write-tree'), readView: createRevisionViewReader(repo, { trackedOnly: true }) }).findings, []);
});

test('the commit fast path refuses removing the Linear webhook export while deliveryStore still imports it', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-closure-linear-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const directory = 'apps/server/sources/app/plugins/webhooks';
  const routingPath = `${directory}/routingKind.ts`;
  const write = (file, content) => writeFile(join(repo, directory, file), content);
  git('init', '--quiet');
  git('config', 'user.name', 'Closure Test');
  git('config', 'user.email', 'closure@example.invalid');
  await mkdir(join(repo, directory), { recursive: true });
  const symbol = 'isHostedSharedAppWebhookSetupV1';
  const routing = `export function ${symbol}(setup: { kind: string }) { return setup.kind === "sharedApp"; }\n`;
  const delivery = `import { ${symbol} } from "./routingKind";\nexport const hosted = ${symbol}({ kind: "sharedApp" });\n`;
  await write('routingKind.ts', routing);
  await write('deliveryStore.ts', delivery);
  await write('other.ts', routing);
  await write('otherConsumer.ts', delivery.replace('./routingKind', './other'));
  await write('tsconfig.json', JSON.stringify({ compilerOptions: { paths: { 'webhook-route': ['./defaultProducer.ts'] } } }));
  await write('defaultProducer.ts', 'export default true;\n');
  await write('defaultConsumer.ts', 'import route from "webhook-route"; export { route };\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const check = () => commitLocalImportClosure({
    repo, base, tree: git('write-tree'), readView: createRevisionViewReader(repo, { trackedOnly: true }),
  }).findings;

  const replacement = 'isHostedSharedAppWebhookRouteV1';
  const renamedRouting = routing.replaceAll(symbol, replacement);
  const refusal = `missing export: ${directory}/deliveryStore.ts imports { ${symbol} } from ./routingKind`;
  await write('routingKind.ts', 'export const routingKind = "linear";\n');
  git('add', routingPath);
  // A concurrent restoration on disk is invisible to the reverse check.
  await write('routingKind.ts', routing);
  assert.deepEqual(check(), [refusal]);

  await write('routingKind.ts', renamedRouting);
  git('add', routingPath);
  assert.deepEqual(check(), [refusal]);

  await write('routingKind.ts', 'export function bad(');
  git('add', routingPath);
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(check(), []);
  assert.ok(warn.mock.calls.some(call => call.arguments[0].includes(routingPath)));
  warn.mock.restore();

  await write('routingKind.ts', renamedRouting);
  await write('deliveryStore.ts', delivery.replaceAll(symbol, replacement));
  git('add', directory);
  assert.deepEqual(check(), []);

  await write('defaultProducer.ts', 'export const route = true;\n');
  git('add', `${directory}/defaultProducer.ts`);
  assert.deepEqual(check(), [`missing export: ${directory}/defaultConsumer.ts imports { default } from webhook-route`]);
});
