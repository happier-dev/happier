import { test } from 'vitest';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { makeEvent } from './eventStore';
import { importInbox } from './importInbox';

const execute = promisify(execFile);
const sourceModulePath = path.resolve('src/externalSources/importInbox.ts');
const eventStoreUrl = pathToFileURL(path.resolve('src/externalSources/eventStore.ts')).href;

async function prepareTransformedModule(
  root: string,
  transform: (code: string) => string,
): Promise<string> {
  let code = await fs.readFile(sourceModulePath, 'utf8');
  assert.ok(code.includes("from './eventStore'"), 'expected importInbox source to import eventStore');
  code = code.replace("from './eventStore'", `from '${eventStoreUrl}'`);
  code = transform(code);
  const file = path.join(root, 'import-inbox-under-test.mts');
  await fs.writeFile(file, code);
  return file;
}

async function runModuleScript(moduleFile: string, expression: string): Promise<string> {
  const script = [
    `const moduleUrl = ${JSON.stringify(pathToFileURL(moduleFile).href)};`,
    'const { importPinnedInbox } = await import(moduleUrl);',
    expression,
  ].join('\n');
  const result = await execute(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    timeout: 10_000,
  });
  return result.stdout;
}

test('directory replacement after pinning cannot traverse the replacement or unlink its files', {
  skip: process.platform === 'win32',
}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepet-pin-'));
  try {
    const external = path.join(root, 'source');
    const outside = path.join(root, 'outside');
    const destination = path.join(root, 'host');
    await fs.mkdir(path.join(external, 'inbox'), { recursive: true });
    await fs.mkdir(path.join(outside, 'inbox'), { recursive: true });
    const event = (id: string) => makeEvent({ sourceId: 'source', sessionId: id, runId: 'r', sequence: 1, kind: 'started' });
    await fs.writeFile(path.join(external, 'inbox', 'event.json'), JSON.stringify(event('allowed')));
    await fs.writeFile(path.join(outside, 'inbox', 'event.json'), JSON.stringify(event('outside')));
    const moduleFile = await prepareTransformedModule(root, (code) => {
      assert.ok(code.includes('process.chdir(inbox);'));
      return code.replace(
        'process.chdir(inbox);',
        `process.chdir(inbox);await (await import('node:fs/promises')).rename(externalRoot,externalRoot+'-moved');await (await import('node:fs/promises')).symlink(${JSON.stringify(outside)},externalRoot,'dir');`,
      );
    });
    const stdout = await runModuleScript(
      moduleFile,
      `console.log(JSON.stringify(await importPinnedInbox(${JSON.stringify(external)},'source',${JSON.stringify(destination)})));`,
    );
    assert.equal(JSON.parse(stdout).imported, 1);
    assert.equal(
      JSON.parse(await fs.readFile(path.join(outside, 'inbox', 'event.json'), 'utf8')).sessionId,
      'outside',
    );
    const files = await fs.readdir(path.join(destination, 'inbox'));
    assert.equal(
      JSON.parse(await fs.readFile(path.join(destination, 'inbox', files[0]!), 'utf8')).sessionId,
      'allowed',
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('unreadable file and cleanup failure do not block later external events', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepet-unreadable-'));
  const external = path.join(root, 'source');
  const destination = path.join(root, 'host');
  const inbox = path.join(external, 'inbox');
  await fs.mkdir(inbox, { recursive: true });
  try {
    const event = (id: string) => makeEvent({ sourceId: 'source', sessionId: id, runId: 'r', sequence: 1, kind: 'started' });
    await fs.writeFile(path.join(inbox, 'a.json'), JSON.stringify(event('unreadable')), { mode: 0o000 });
    await fs.writeFile(path.join(inbox, 'b.json'), JSON.stringify(event('good')));
    await fs.chmod(inbox, 0o500);
    const result = await importInbox(external, 'source', destination);
    assert.equal(result.imported, 1);
    assert.ok(result.rejected >= 1);
    assert.equal((await fs.readdir(path.join(destination, 'inbox'))).length, 1);
    assert.equal((await fs.readdir(inbox)).length, 2);
  } finally {
    await fs.chmod(inbox, 0o700);
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a same-name producer replacement during cleanup is retained for the next scan', {
  skip: process.platform === 'win32',
}, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepet-replaced-'));
  try {
    const external = path.join(root, 'source');
    const destination = path.join(root, 'host');
    await fs.mkdir(path.join(external, 'inbox'), { recursive: true });
    const event = (id: string) => makeEvent({ sourceId: 'source', sessionId: id, runId: 'r', sequence: 1, kind: 'started' });
    await fs.writeFile(path.join(external, 'inbox', 'event.json'), JSON.stringify(event('old')));
    const newer = path.join(root, 'new.json');
    await fs.writeFile(newer, JSON.stringify(event('new')));
    const moduleFile = await prepareTransformedModule(root, (code) => {
      assert.ok(code.includes('await rename(file, claim);'));
      return code.replace(
        'await rename(file, claim);',
        `await rename(${JSON.stringify(newer)},file);await rename(file,claim);`,
      );
    });
    await runModuleScript(
      moduleFile,
      `await importPinnedInbox(${JSON.stringify(external)},'source',${JSON.stringify(destination)});`,
    );
    assert.equal(
      JSON.parse(await fs.readFile(path.join(external, 'inbox', 'event.json'), 'utf8')).sessionId,
      'new',
    );
    const files = await fs.readdir(path.join(destination, 'inbox'));
    assert.equal(
      JSON.parse(await fs.readFile(path.join(destination, 'inbox', files[0]!), 'utf8')).sessionId,
      'old',
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
